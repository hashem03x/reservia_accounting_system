// Website Blog - images that arrive in the rich-text editor by paste or drop instead of through the
// Image button (Media Library). Only a public URL survives the backend's save-time sanitizer
// (server/utils/website/htmlSanitizer.js: https, a site-relative path, or the dev-only local media
// URL), so an image whose source is a data:/blob: URI must be uploaded to the Media Library first,
// and one whose source the browser cannot read at all (a Word desktop paste's file:///C:/... path,
// plain http) cannot be kept. Before this, such images showed in the editor and silently vanished
// on save. Pure functions - no DOM, no React - so they run under `node --test`.

export type ImageSrcKind = "persistent" | "upload" | "unusable";

const DEV_MEDIA = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i;

/** What has to happen to an <img src> before the post is saved. */
export function classifyImageSrc(src: string | null | undefined): ImageSrcKind {
  const s = (src || "").trim();
  if (!s) return "unusable";
  if (/^https:\/\//i.test(s) || /^\/(?!\/)/.test(s) || DEV_MEDIA.test(s)) return "persistent";
  if (/^data:image\/(png|jpe?g|gif|webp|avif);base64,/i.test(s) || /^blob:/i.test(s)) return "upload";
  return "unusable";
}

export type RtfImage = { type: "image/png" | "image/jpeg"; hex: string };

// Word puts every picture of a copied selection into the clipboard's RTF flavour as hex data,
// while the HTML flavour only has file:///.../clip_imageNNN.png paths a web page may not read. The
// same extraction CKEditor's paste-from-Office uses: each {\pict ... \bliptagN ... <hex>} group, in
// document order; only PNG/JPEG blips (the WMF/EMF fallbacks in \nonshppict are skipped).
const PICT_HEADER = /{\\pict[\s\S]+?\\bliptag-?\d+(\\blipupi-?\d+)?({\\\*\\blipuid\s?[\da-fA-F]+)?[\s}]*?/;
const PICT = new RegExp(`(?:(${PICT_HEADER.source}))([\\da-fA-F\\s]+)\\}`, "g");

export function extractRtfImages(rtf: string | null | undefined): RtfImage[] {
  if (!rtf) return [];
  const out: RtfImage[] = [];
  for (const group of rtf.match(PICT) || []) {
    const type = group.includes("\\pngblip") ? "image/png" : group.includes("\\jpegblip") ? "image/jpeg" : null;
    if (!type) continue;
    const hex = group.replace(PICT_HEADER, "").replace(/[^\da-fA-F]/g, "");
    if (hex.length >= 16 && hex.length % 2 === 0) out.push({ type, hex });
  }
  return out;
}

function hexToBase64(hex: string): string {
  let bin = "";
  for (let i = 0; i < hex.length; i += 2) bin += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  return btoa(bin);
}

export function rtfImageToDataUrl(img: RtfImage): string {
  return `data:${img.type};base64,${hexToBase64(img.hex)}`;
}

// src="file:...", src='file:...' or Word's unquoted src=file:... inside an <img> tag.
const FILE_IMG = /(<img\b[^>]*?\bsrc\s*=\s*)(?:"file:[^"]*"|'file:[^']*'|file:[^\s>]+)/gi;

/**
 * Replaces a Word paste's file:/// image sources, in order, with the pictures from the clipboard's
 * RTF. Only when the counts match exactly - a partial mapping could put the wrong picture in the
 * wrong place, so otherwise nothing is replaced (the caller reports those images instead).
 */
export function inlineWordImages(html: string, rtf: string | null | undefined): { html: string; replaced: number; unresolved: number } {
  const total = (html.match(FILE_IMG) || []).length;
  if (!total) return { html, replaced: 0, unresolved: 0 };
  const images = extractRtfImages(rtf);
  if (images.length !== total) return { html, replaced: 0, unresolved: total };
  let i = 0;
  const next = html.replace(FILE_IMG, (_m, head: string) => `${head}"${rtfImageToDataUrl(images[i++])}"`);
  return { html: next, replaced: total, unresolved: 0 };
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif" };

/** A file name the Media Library accepts (its upload filter checks MIME type AND extension). */
export function uploadFileName(mime: string, index: number, base = "blog-image"): string {
  const ext = EXT[mime.toLowerCase()] || "png";
  return `${base}-${Date.now()}-${index}.${ext}`;
}

/** Clipboard HTML that is nothing but image tags (copying a single picture) - upload the files instead. */
export function isImageOnlyHtml(html: string | null | undefined): boolean {
  if (!html) return true;
  const withoutImages = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<img\b[^>]*>/gi, "");
  return !withoutImages.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
}
