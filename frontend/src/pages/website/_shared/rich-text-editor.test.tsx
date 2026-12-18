import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import RichTextEditor from "./rich-text-editor";

const wrap = (ui: React.ReactNode) =>
  render(
    <MantineProvider>
      <LanguageProvider>{ui}</LanguageProvider>
    </MantineProvider>
  );

// Word-paste table fix: a realistic Word clipboard HTML snippet (Office namespace cruft,
// MsoNormal/MsoNormalTable classes, a conditional-comment <xml> block, and a noise-only paragraph)
// pasted into the real, exported editor component must produce an actual <table> in its output, not
// flattened paragraphs - and the surrounding junk must be gone. Mocks only the MediaPicker's own
// network seam (it does its own fetch on mount); the editor and its extensions are the real thing.
vi.mock("./media-picker", () => ({ MediaPicker: () => null }));
const notifyErrorMock = vi.fn();
vi.mock("@/utils/helpers/notifiers", () => ({ notifyError: (...a: unknown[]) => notifyErrorMock(...a), notifySuccess: vi.fn() }));

const WORD_TABLE_HTML = `
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">
<head><style>p.MsoNormal{margin:0cm}</style></head>
<body lang=AR-SA dir=RTL>
<!--[if gte mso 9]><xml><o:OfficeDocumentSettings></o:OfficeDocumentSettings></xml><![endif]-->
<p class=MsoNormal>\\</p>
<table class=MsoNormalTable border=1 cellspacing=0 cellpadding=0 style='border-collapse:collapse'>
 <tr>
  <td style='border:solid windowtext 1.0pt'><p class=MsoNormal align=center><b><span lang=AR-SA>الماركة</span></b></p></td>
  <td style='border:solid windowtext 1.0pt'><p class=MsoNormal align=center><b><span>القدرة (واط)</span></b></p></td>
 </tr>
 <tr>
  <td><p class=MsoNormal><span lang=EN-US>Jinko</span></p></td>
  <td><p class=MsoNormal><span>590</span></p></td>
 </tr>
 <tr>
  <td><p class=MsoNormal><span lang=EN-US>Longi</span></p></td>
  <td><p class=MsoNormal><span>5,696</span></p></td>
 </tr>
</table>
</body></html>`;

function pasteHtml(el: Element, html: string, extra: Record<string, string> = {}) {
  const data = new Map([["text/html", html], ...Object.entries(extra)]);
  const clipboardData = { getData: (type: string) => data.get(type) ?? "", types: ["text/html"], files: [] } as unknown as DataTransfer;
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", { value: clipboardData });
  fireEvent(el, event);
}

afterEach(() => {
  cleanup();
  notifyErrorMock.mockReset();
});

describe("RichTextEditor - Word table paste", () => {
  it("a table pasted from Word becomes a real <table>, not flattened paragraphs; Office/style cruft and a stray backslash paragraph are removed", async () => {
    const onChange = vi.fn();
    wrap(<RichTextEditor value="" onChange={onChange} testId="rte" />);
    const prosemirror = await waitFor(() => screen.getByTestId("rte").querySelector(".ProseMirror") as HTMLElement);
    expect(prosemirror).toBeTruthy();

    pasteHtml(prosemirror, WORD_TABLE_HTML);

    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const html = onChange.mock.calls[onChange.mock.calls.length - 1][0] as string;
    expect(html).toMatch(/<table/);
    expect(html).toMatch(/<td[^>]*>.*?Jinko/);
    expect(html).toMatch(/5,696/);
    expect(html).toMatch(/القدرة/);
    expect(html).not.toMatch(/MsoNormal/);
    expect(html).not.toMatch(/<style/);
    expect(html).not.toMatch(/OfficeDocumentSettings/);
    expect(html).not.toMatch(/<o:/i);
  });

  it("the Insert Table toolbar button creates a table with a header row", async () => {
    const onChange = vi.fn();
    wrap(<RichTextEditor value="" onChange={onChange} testId="rte2" />);
    fireEvent.click(screen.getByRole("button", { name: "Insert table" }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const html = onChange.mock.calls[onChange.mock.calls.length - 1][0] as string;
    expect(html).toMatch(/<table/);
    expect(html).toMatch(/<th/);
  });
});

// Blog-image fix: images that arrive by paste must end up as Media Library URLs, or be removed with
// a warning - never shown in the editor and then silently dropped by the save-time sanitizer.
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
const PNG_HEX = Array.from(atob(PNG_B64), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
const lastHtml = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls[fn.mock.calls.length - 1][0] as string;

describe("RichTextEditor - pasted images", () => {
  it("a pasted data: image is uploaded to the Media Library and its src replaced by the public URL", async () => {
    const onChange = vi.fn();
    const uploadImage = vi.fn(async (file: File) => {
      expect(file.type).toBe("image/png");
      expect(file.name).toMatch(/\.png$/);
      return { url: "https://res.cloudinary.com/demo/image/upload/v1/website/media/pasted.png" };
    });
    wrap(<RichTextEditor value="" onChange={onChange} testId="rte3" uploadImage={uploadImage} />);
    const pm = await waitFor(() => screen.getByTestId("rte3").querySelector(".ProseMirror") as HTMLElement);
    pasteHtml(pm, `<p>Before</p><img src="data:image/png;base64,${PNG_B64}" alt="Panel"><p>After</p>`);
    await waitFor(() => expect(lastHtml(onChange)).toContain('src="https://res.cloudinary.com/demo/image/upload/v1/website/media/pasted.png"'));
    expect(uploadImage).toHaveBeenCalledTimes(1);
    expect(lastHtml(onChange)).not.toContain("data:");
    expect(lastHtml(onChange)).toContain('alt="Panel"');
  });

  it("a Word paste: file:/// pictures are taken from the clipboard RTF, in order, and uploaded", async () => {
    const onChange = vi.fn();
    let n = 0;
    const uploadImage = vi.fn(async () => ({ url: `https://res.cloudinary.com/demo/image/upload/v1/website/media/word-${++n}.png` }));
    wrap(<RichTextEditor value="" onChange={onChange} testId="rte4" uploadImage={uploadImage} />);
    const pm = await waitFor(() => screen.getByTestId("rte4").querySelector(".ProseMirror") as HTMLElement);
    // Two DIFFERENT pictures (identical ones are uploaded once and share the URL).
    const pict = (tag: number) => `{\\*\\shppict{\\pict\\picw1\\pich1\\pngblip\\bliptag${tag}{\\*\\blipuid 0123456789abcdef0123456789abcdef}${PNG_HEX}${tag === 2 ? "00" : ""}}}`;
    const html = `<p class=MsoNormal>One</p><p class=MsoNormal><img width=600 height=300 src="file:///C:/Users/u/AppData/Local/Temp/msohtmlclip1/01/clip_image002.png"></p><p class=MsoNormal>Two</p><p class=MsoNormal><img src="file:///C:/Users/u/AppData/Local/Temp/msohtmlclip1/01/clip_image004.png"></p>`;
    pasteHtml(pm, html, { "text/rtf": `{\\rtf1 ${pict(1)} text ${pict(2)}}` });
    await waitFor(() => expect(lastHtml(onChange)).toContain("word-2.png"));
    const out = lastHtml(onChange);
    expect(uploadImage).toHaveBeenCalledTimes(2);
    expect(out).not.toMatch(/file:|data:/);
    expect(out.indexOf("One")).toBeLessThan(out.indexOf("word-"));
    expect(out).toMatch(/Two/);
  });

  it("a pasted image the browser cannot read (file:/// without RTF pictures) is removed and the editor says so", async () => {
    const onChange = vi.fn();
    const uploadImage = vi.fn();
    wrap(<RichTextEditor value="" onChange={onChange} testId="rte5" uploadImage={uploadImage} />);
    const pm = await waitFor(() => screen.getByTestId("rte5").querySelector(".ProseMirror") as HTMLElement);
    pasteHtml(pm, '<p>Text</p><img src="file:///C:/Users/u/clip_image002.png"><p>More</p>');
    await waitFor(() => expect(notifyErrorMock).toHaveBeenCalled());
    expect(lastHtml(onChange)).not.toContain("<img");
    expect(lastHtml(onChange)).toContain("More");
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it("existing https images are left alone (no upload, no removal)", async () => {
    const onChange = vi.fn();
    const uploadImage = vi.fn();
    wrap(<RichTextEditor value='<p>a</p><img src="https://res.cloudinary.com/demo/image/upload/v1/a.png" alt="A">' onChange={onChange} testId="rte6" uploadImage={uploadImage} />);
    const pm = await waitFor(() => screen.getByTestId("rte6").querySelector(".ProseMirror") as HTMLElement);
    pasteHtml(pm, "<p>more text</p>");
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(lastHtml(onChange)).toContain('src="https://res.cloudinary.com/demo/image/upload/v1/a.png"');
    expect(uploadImage).not.toHaveBeenCalled();
    expect(notifyErrorMock).not.toHaveBeenCalled();
  });
});
