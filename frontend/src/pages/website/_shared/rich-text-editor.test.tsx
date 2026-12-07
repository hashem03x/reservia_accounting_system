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

function pasteHtml(el: Element, html: string) {
  const data = new Map([["text/html", html]]);
  const clipboardData = { getData: (type: string) => data.get(type) ?? "", types: ["text/html"], files: [] } as unknown as DataTransfer;
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", { value: clipboardData });
  fireEvent(el, event);
}

afterEach(cleanup);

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
