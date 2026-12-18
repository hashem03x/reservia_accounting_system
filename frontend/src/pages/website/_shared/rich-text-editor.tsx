import { useEffect, useRef, useState } from "react";
import { useEditor, useEditorState, EditorContent, type Editor } from "@tiptap/react";
import { createDocument, getHTMLFromFragment } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TiptapImage from "@tiptap/extension-image";
import { Table, TableRow, TableHeader, TableCell } from "@tiptap/extension-table";
import type { Level } from "@tiptap/extension-heading";
import { ActionIcon, Divider, Select, Tooltip } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { WebsiteImageRef } from "@/types/website";
import { MediaPicker } from "./media-picker";
import { cleanWordPasteHtml } from "./wordPasteClean";
import { classifyImageSrc, inlineWordImages, isImageOnlyHtml, uploadFileName } from "./pastedImages";
import { notifyError } from "@/utils/helpers/notifiers";

// Website Management - Blog Management's rich-text body editor. The one real inline-formatting
// editor in this codebase (TipTap/ProseMirror) - nothing like it exists elsewhere, because nothing
// else needs genuine inline bold/italic/links-within-a-sentence; every other CMS text field is
// plain text (the Section Builder's "richtext" field kind is a plain Textarea) or admin-only raw
// Custom Code (access-gated, not an authoring surface). `value`/`onChange` carry raw HTML strings;
// the backend sanitizes on save (server/utils/website/htmlSanitizer.js) - this editor's own job is
// just to produce clean-ish HTML through TipTap's own schema, not to be the security boundary.

const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const;

/** Uploads one image file to the Media Library; resolves with its public URL (and library alt text). */
export type UploadEditorImage = (file: File) => Promise<{ url: string; altEn?: string; altAr?: string }>;

/** How TipTap itself serialises `html` (e.g. `<img ... />` -> `<img ...>`, a table's colgroup). */
function editorSerialisation(ed: Editor, html: string): string | null {
  try {
    return withoutTrailingEmpty(getHTMLFromFragment(createDocument(html || "", ed.schema).content, ed.schema));
  } catch {
    return null;
  }
}
/** StarterKit's trailing-node plugin adds an empty paragraph after a final image/table - not an edit. */
const withoutTrailingEmpty = (html: string) => html.replace(/(<p><\/p>)+$/, "");

const imageFilesOf = (dt: DataTransfer | null | undefined): File[] => Array.from(dt?.files || []).filter((f) => /^image\/(png|jpe?g|gif|webp|avif)$/i.test(f.type));

function Toolbar({ editor, onInsertImage, uploading }: { editor: Editor; onInsertImage: () => void; uploading: number }) {
  const { translate } = useLanguage();
  // TipTap v3 does not re-render on every transaction - subscribe to what the toolbar shows, so
  // clicking into a table or onto an image (a selection-only change) updates its buttons.
  useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      image: e.isActive("image"),
      table: e.isActive("table"),
      link: e.isActive("link"),
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      heading: HEADING_LEVELS.find((l) => e.isActive("heading", { level: l })) ?? 0,
    }),
  });
  const headingValue = HEADING_LEVELS.find((l) => editor.isActive("heading", { level: l }));

  const setHeading = (v: string | null) => {
    const level = v ? Number(v) : 0;
    if (!level) editor.chain().focus().setParagraph().run();
    else editor.chain().focus().toggleHeading({ level: level as 1 | 2 | 3 | 4 | 5 | 6 }).run();
  };

  const toggleLink = () => {
    const current = editor.getAttributes("link").href as string | undefined;
    // eslint-disable-next-line no-alert
    const url = window.prompt(translate("Link URL (leave empty to remove)", "رابط الصفحة (اتركه فارغًا للإزالة)"), current || "https://");
    if (url === null) return;
    if (!url.trim()) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href: url.trim() }).run();
  };

  const editImageAlt = () => {
    const current = (editor.getAttributes("image").alt as string | undefined) || "";
    const alt = window.prompt(translate("Describe the image (alt text, for accessibility and SEO)", "صف الصورة (النص البديل، لإمكانية الوصول وتحسين البحث)"), current);
    if (alt === null) return;
    editor.chain().focus().updateAttributes("image", { alt: alt.trim() }).run();
  };

  const Btn = ({ onClick, active, label, children }: { onClick: () => void; active?: boolean; label: string; children: React.ReactNode }) => (
    <Tooltip label={label}>
      <ActionIcon variant={active ? "filled" : "subtle"} color={active ? "teal" : "gray"} onClick={onClick} aria-label={label}>
        {children}
      </ActionIcon>
    </Tooltip>
  );

  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-gray-200 bg-gray-50 p-1.5" data-testid="rte-toolbar">
      <Select
        size="xs"
        w={150}
        value={headingValue ? String(headingValue) : "0"}
        onChange={setHeading}
        allowDeselect={false}
        data={[
          { value: "0", label: translate("Paragraph", "فقرة") },
          ...HEADING_LEVELS.map((l) => ({ value: String(l), label: `H${l}` })),
        ]}
        data-testid="rte-heading"
      />
      <Divider orientation="vertical" />
      <Btn onClick={() => editor.chain().focus().toggleBold().run()} active={editor.isActive("bold")} label={translate("Bold", "عريض")}>
        <strong>B</strong>
      </Btn>
      <Btn onClick={() => editor.chain().focus().toggleItalic().run()} active={editor.isActive("italic")} label={translate("Italic", "مائل")}>
        <em>I</em>
      </Btn>
      <Divider orientation="vertical" />
      <Btn onClick={() => editor.chain().focus().toggleBulletList().run()} active={editor.isActive("bulletList")} label={translate("Bullet list", "قائمة نقطية")}>
        •
      </Btn>
      <Btn onClick={() => editor.chain().focus().toggleOrderedList().run()} active={editor.isActive("orderedList")} label={translate("Numbered list", "قائمة مرقمة")}>
        1.
      </Btn>
      <Btn onClick={() => editor.chain().focus().toggleBlockquote().run()} active={editor.isActive("blockquote")} label={translate("Blockquote", "اقتباس")}>
        ❝
      </Btn>
      <Btn onClick={() => editor.chain().focus().setHorizontalRule().run()} label={translate("Separator", "خط فاصل")}>
        ―
      </Btn>
      <Divider orientation="vertical" />
      <Btn onClick={toggleLink} active={editor.isActive("link")} label={translate("Link", "رابط")}>
        🔗
      </Btn>
      <Btn onClick={onInsertImage} label={translate("Insert image", "إدراج صورة")}>
        🖼
      </Btn>
      {editor.isActive("image") && (
        <Btn onClick={editImageAlt} label={translate("Image alt text", "النص البديل للصورة")}>
          Alt
        </Btn>
      )}
      {uploading > 0 && (
        <span className="ms-1 text-xs text-gray-600" data-testid="rte-uploading">
          {translate(`Uploading ${uploading} image(s)...`, `جاري رفع ${uploading} صورة...`)}
        </span>
      )}
      <Divider orientation="vertical" />
      <Btn onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} label={translate("Insert table", "إدراج جدول")}>
        ▦
      </Btn>
      {editor.isActive("table") && (
        <>
          <Btn onClick={() => editor.chain().focus().addRowAfter().run()} label={translate("Add row below", "إضافة صف أسفل")}>
            +▭
          </Btn>
          <Btn onClick={() => editor.chain().focus().deleteRow().run()} label={translate("Delete row", "حذف الصف")}>
            −▭
          </Btn>
          <Btn onClick={() => editor.chain().focus().addColumnAfter().run()} label={translate("Add column after", "إضافة عمود بعد")}>
            +▯
          </Btn>
          <Btn onClick={() => editor.chain().focus().deleteColumn().run()} label={translate("Delete column", "حذف العمود")}>
            −▯
          </Btn>
          <Btn onClick={() => editor.chain().focus().toggleHeaderRow().run()} label={translate("Toggle header row", "تبديل صف العنوان")}>
            H▭
          </Btn>
          <Btn onClick={() => editor.chain().focus().deleteTable().run()} label={translate("Delete table", "حذف الجدول")}>
            🗑▦
          </Btn>
        </>
      )}
    </div>
  );
}

export default function RichTextEditor({
  value,
  onChange,
  dir = "ltr",
  disabled,
  testId,
  uploadImage,
  onBusyChange,
}: {
  value: string;
  onChange: (html: string) => void;
  dir?: "ltr" | "rtl";
  disabled?: boolean;
  testId?: string;
  /** Pasted/dropped images (data:/blob: sources, image files) are uploaded with this - see pastedImages.ts. */
  uploadImage?: UploadEditorImage;
  /** True while pasted images are still uploading - the page must not save until they have public URLs. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const { language, translate } = useLanguage();
  const [mediaOpen, setMediaOpen] = useState(false);
  const [uploading, setUploading] = useState(0);
  // Images that arrive by paste or drop (blog-image fix). Word's clipboard RTF is read in the DOM
  // paste handler, which runs BEFORE ProseMirror's own paste handling calls transformPastedHTML.
  const rtfRef = useRef("");
  // What the parent currently holds (raw) and how the editor serialises it - see onUpdate.
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const seenRawRef = useRef<string | null>(null);
  const seenHtmlRef = useRef<string | null>(null);
  const inflight = useRef(new Set<string>());
  const uploadRef = useRef(uploadImage);
  uploadRef.current = uploadImage;
  const busyRef = useRef(onBusyChange);
  busyRef.current = onBusyChange;
  // The En/Ar bodies share ONE editor instance (see the sync effect below), so the language-dependent
  // bits read refs - the editor's own callbacks are created once, on its first render.
  const dirRef = useRef(dir);
  dirRef.current = dir;
  const pickAlt = (m: { altEn?: string; altAr?: string }) => (dirRef.current === "rtl" ? m.altAr || m.altEn : m.altEn || m.altAr) || "";

  useEffect(() => {
    busyRef.current?.(uploading > 0);
  }, [uploading]);

  const warnUnusable = (count: number) =>
    notifyError({
      language,
      message: translate(
        `${count} pasted image(s) could not be imported - their file is on your computer (for example inside a Word document), which the website cannot load. Save the picture and add it with the Image button.`,
        `تعذر استيراد ${count} صورة ملصقة - ملفها موجود على جهازك (مثل داخل مستند Word) ولا يمكن للموقع تحميله. احفظ الصورة وأضفها بزر الصورة.`
      ),
    });

  /** Uploads image files and inserts them at `pos` (paste of a copied picture, or a drop). */
  async function insertFiles(ed: Editor, files: File[], pos: number) {
    const upload = uploadRef.current;
    if (!upload || !files.length) return;
    setUploading((n) => n + files.length);
    try {
      const results = await Promise.allSettled(files.map((f, i) => upload(new File([f], uploadFileName(f.type, i), { type: f.type }))));
      const nodes = results.flatMap((r) => (r.status === "fulfilled" && r.value?.url ? [{ type: "image", attrs: { src: r.value.url, alt: pickAlt(r.value) } }] : []));
      const failed = results.length - nodes.length;
      if (nodes.length && !ed.isDestroyed) ed.chain().focus().insertContentAt(Math.min(pos, ed.state.doc.content.size), nodes).run();
      if (failed) notifyError({ language, message: translate(`${failed} image(s) could not be uploaded.`, `تعذر رفع ${failed} صورة.`) });
    } finally {
      setUploading((n) => n - files.length);
    }
  }

  /**
   * After any change: an image whose source the website could never load is removed (with a
   * warning), and a data:/blob: image is uploaded to the Media Library and its src swapped for the
   * returned public URL. Otherwise the save-time sanitizer drops it and it silently disappears.
   */
  function processImages(ed: Editor) {
    if (ed.isDestroyed || !ed.isEditable) return;
    const toUpload = new Set<string>();
    const unusable: { from: number; to: number }[] = [];
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name !== "image") return;
      const src = String(node.attrs.src || "");
      const kind = classifyImageSrc(src);
      if (kind === "unusable" || (kind === "upload" && !uploadRef.current)) unusable.push({ from: pos, to: pos + node.nodeSize });
      else if (kind === "upload" && !inflight.current.has(src)) toUpload.add(src);
    });
    if (unusable.length) {
      const tr = ed.state.tr;
      for (const r of unusable.reverse()) tr.delete(r.from, r.to);
      ed.view.dispatch(tr);
      warnUnusable(unusable.length);
    }
    let i = 0;
    for (const src of toUpload) {
      const index = i++;
      inflight.current.add(src);
      setUploading((n) => n + 1);
      (async () => {
        let url = "";
        let alt = "";
        try {
          const blob = await (await fetch(src)).blob();
          const res = await uploadRef.current!(new File([blob], uploadFileName(blob.type || "image/png", index), { type: blob.type || "image/png" }));
          url = res?.url || "";
          alt = pickAlt(res || {});
        } catch {
          url = "";
        }
        if (!ed.isDestroyed) {
          const tr = ed.state.tr;
          const hits: { pos: number; size: number; attrs: Record<string, unknown> }[] = [];
          ed.state.doc.descendants((node, pos) => {
            if (node.type.name === "image" && node.attrs.src === src) hits.push({ pos, size: node.nodeSize, attrs: node.attrs });
          });
          for (const h of hits.reverse()) {
            if (url) tr.setNodeMarkup(h.pos, undefined, { ...h.attrs, src: url, alt: h.attrs.alt || alt });
            else tr.delete(h.pos, h.pos + h.size);
          }
          if (tr.docChanged) ed.view.dispatch(tr);
          if (!url && hits.length) notifyError({ language, message: translate("A pasted image could not be uploaded and was removed. Add it with the Image button.", "تعذر رفع صورة ملصقة وتمت إزالتها. أضفها بزر الصورة.") });
        }
        inflight.current.delete(src);
        if (src.startsWith("blob:")) URL.revokeObjectURL(src);
        setUploading((n) => n - 1);
      })();
    }
  }

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: HEADING_LEVELS as unknown as Level[] }, link: { openOnClick: false, autolink: true } }),
      // allowBase64: a pasted data: image is parsed (and shown) so processImages() can upload it -
      // it never reaches the saved HTML as a data: URI.
      TiptapImage.configure({ inline: false, allowBase64: true }),
      // Word-paste fix (table structure was being flattened into paragraphs): registering the
      // table node types gives ProseMirror's own clipboard/DOM parser real <table>/<tr>/<th>/<td>
      // rules to match against, instead of falling back to plain text in paragraphs. `resizable:
      // false` keeps saved HTML free of per-column inline widths; `renderWrapper: true` wraps the
      // saved <table> in a <div class="tableWrapper"> for the public site's responsive horizontal
      // scroll (server/utils/website/htmlSanitizer.js allows exactly that one wrapper class).
      Table.configure({ resizable: false, renderWrapper: true }),
      TableRow,
      TableHeader,
      TableCell,
    ],
    content: value || "",
    editable: !disabled,
    onUpdate: ({ editor: e }) => {
      const html = e.getHTML();
      // Deferred: a transaction dispatched from inside this update callback can be swallowed (the
      // paste that triggered it may still be in TipTap's transaction capture).
      if (/<img[^>]+src="(?!https:\/\/)/i.test(html)) setTimeout(() => processImages(e), 0);
      // A post whose saved body has an image or a table fired an update right after loading, with
      // only TipTap's re-serialisation of the SAME content (`<img ... />` -> `<img ...>`, colgroup
      // widths). Passing that up marked the post "Unsaved changes", which disabled Publish ("Save
      // first") - and saving did not clear it. Only real edits are reported now.
      const raw = valueRef.current || "";
      if (seenRawRef.current !== raw) {
        seenRawRef.current = raw;
        seenHtmlRef.current = raw === html ? withoutTrailingEmpty(html) : editorSerialisation(e, raw);
      }
      if (withoutTrailingEmpty(html) === seenHtmlRef.current) return;
      seenRawRef.current = html;
      seenHtmlRef.current = withoutTrailingEmpty(html);
      onChangeRef.current(html);
    },
    editorProps: {
      transformPastedHTML: (html) => {
        // Word's file:/// pictures become data: images from the clipboard RTF (uploaded right after by
        // processImages); any it cannot resolve are removed and reported there.
        const { html: out } = inlineWordImages(cleanWordPasteHtml(html), rtfRef.current);
        rtfRef.current = "";
        return out;
      },
      handleDOMEvents: {
        paste: (view, event) => {
          const data = (event as ClipboardEvent).clipboardData;
          rtfRef.current = data?.getData("text/rtf") || "";
          const files = imageFilesOf(data);
          if (files.length && uploadRef.current && isImageOnlyHtml(data?.getData("text/html"))) {
            event.preventDefault();
            if (editorRef.current) void insertFiles(editorRef.current, files, view.state.selection.from);
            return true;
          }
          return false;
        },
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved || !uploadRef.current) return false;
        const files = imageFilesOf((event as DragEvent).dataTransfer);
        if (!files.length) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY })?.pos ?? view.state.selection.from;
        if (editorRef.current) void insertFiles(editorRef.current, files, pos);
        return true;
      },
    },
  });
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  // The language tab switch (En/Ar body) swaps `value` out from under the SAME editor instance -
  // keep the document in sync without fighting the user's own typing (only when genuinely external).
  useEffect(() => {
    if (!editor) return;
    if (editor.getHTML() !== (value || "")) editor.commands.setContent(value || "", { emitUpdate: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, value]);

  useEffect(() => {
    editor?.setEditable(!disabled);
  }, [editor, disabled]);

  if (!editor) return null;

  return (
    <div className="overflow-hidden rounded-md border border-gray-200" data-testid={testId}>
      {!disabled && <Toolbar editor={editor} onInsertImage={() => setMediaOpen(true)} uploading={uploading} />}
      <EditorContent
        editor={editor}
        dir={dir}
        className="rte-content min-h-[220px] max-h-[520px] overflow-y-auto px-3 py-2 text-sm [&_.ProseMirror]:outline-none [&_.ProseMirror]:min-h-[200px] [&_.tableWrapper]:my-3 [&_.tableWrapper]:overflow-x-auto [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-gray-300 [&_td]:p-2 [&_th]:border [&_th]:border-gray-300 [&_th]:bg-gray-100 [&_th]:p-2 [&_th]:font-semibold [&_th]:text-start [&_img]:my-3 [&_img]:h-auto [&_img]:max-w-full [&_img.ProseMirror-selectednode]:outline [&_img.ProseMirror-selectednode]:outline-2 [&_img.ProseMirror-selectednode]:outline-teal-500"
      />
      <MediaPicker
        opened={mediaOpen}
        onClose={() => setMediaOpen(false)}
        onPick={(m) => {
          const ref: WebsiteImageRef = { url: m.url, publicId: m.publicId, altEn: m.altEn || undefined, altAr: m.altAr || undefined };
          // Alt text in the body's own language (the Arabic body gets the library's Arabic alt).
          if (ref?.url) editor.chain().focus().setImage({ src: ref.url, alt: pickAlt(ref) }).run();
        }}
      />
    </div>
  );
}
