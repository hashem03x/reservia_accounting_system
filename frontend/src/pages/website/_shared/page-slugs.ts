// Website CMS - separate English and Arabic page slugs (1 Dec 2026). Client-side mirror of
// backend/server/utils/website/pageSlugs.js, used only for instant hints in the editor; the backend
// validates again and is the authority (uniqueness per language is checked there).
//
// A page's English address is its `path` ("/solar-solutions", or "/lp/villas" inside a folder); the
// English slug is the path's last segment. The Arabic version uses the same folder with its own
// `slugAr`; an empty Arabic slug means the Arabic page keeps the English address (how every page
// worked before).

export type Translate = (en: string, ar: string) => string;

export const SLUG_MAX = 120;

/** Text after the last "/" ("/lp/villas" -> "villas", "/" -> ""). Works on an unfinished path too. */
export function lastSegment(path: string): string {
  const p = path || "/";
  return p.slice(p.lastIndexOf("/") + 1);
}

/** Text before the last "/" ("/lp/villas" -> "/lp", "/villas" -> ""). */
export function folderOf(path: string): string {
  const p = path || "/";
  const i = p.lastIndexOf("/");
  return i <= 0 ? "" : p.slice(0, i);
}

/** Folder + slug, kept exactly as typed so the two inputs round-trip while the editor types. */
export function joinPath(folder: string, slug: string): string {
  const f = (folder || "").trim();
  return `${f && !f.startsWith("/") ? "/" : ""}${f}/${slug}`;
}

/** Spaces / underscores -> hyphens, Latin letters lower-cased, repeated hyphens collapsed. */
export function normalizeSlugAr(raw: string): string {
  return String(raw ?? "")
    .normalize("NFC")
    .trim()
    .replace(/[\s_]+/g, "-")
    .toLowerCase()
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function slugEnProblem(slug: string, t: Translate): string | null {
  if (!slug) return t("The English slug is required.", "المعرّف الإنجليزي مطلوب.");
  if (slug.length > SLUG_MAX) return t(`At most ${SLUG_MAX} characters.`, `بحد أقصى ${SLUG_MAX} حرفًا.`);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return t("Lowercase English letters, digits and single hyphens only.", "حروف إنجليزية صغيرة وأرقام وشرطات مفردة فقط.");
  return null;
}

/** For the value AS IT WILL BE SAVED (normalizeSlugAr applied). '' = no Arabic slug: fine. */
export function slugArProblem(slug: string, t: Translate): string | null {
  if (!slug) return null;
  if (slug.length > SLUG_MAX) return t(`At most ${SLUG_MAX} characters.`, `بحد أقصى ${SLUG_MAX} حرفًا.`);
  if (!/^[\p{Script=Arabic}a-z0-9-]+$/u.test(slug) || /[\p{P}\p{S}]/u.test(slug.replace(/-/g, ""))) {
    return t("Arabic or English letters, digits and hyphens only (no slashes or punctuation).", "حروف عربية أو إنجليزية وأرقام وشرطات فقط (بدون شرطات مائلة أو علامات ترقيم).");
  }
  return null;
}

export function folderProblem(folder: string, t: Translate): string | null {
  if (!folder) return null;
  if (!/^(\/[a-z0-9]+(?:-[a-z0-9]+)*)+$/.test(folder)) return t("A folder looks like /lp or /services/solar (lowercase English).", "المجلد يكون مثل ‎/lp أو ‎/services/solar (حروف إنجليزية صغيرة).");
  return null;
}

/** The Arabic address of a page (folder + Arabic slug, or the English path when there is none). */
export function arabicPath(path: string, slugAr: string): string {
  const ar = normalizeSlugAr(slugAr);
  return ar ? joinPath(folderOf(path), ar) : path;
}
