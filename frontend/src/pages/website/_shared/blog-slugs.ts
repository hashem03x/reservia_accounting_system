// Website Blog - separate English and Arabic post slugs. Client-side mirror of
// backend/server/utils/website/blogSlugs.js, used only for instant hints in the editor; the backend
// validates again and is the authority (uniqueness is checked there). A blog post has no folder
// (unlike a page): its English address is always "/blog/" + its own `slug`; the Arabic version uses
// its own `slugAr`, or the English address when empty (how every post worked before this field
// existed). Reuses the exact Arabic-slug normalisation/validation rules from page-slugs.ts.

import { normalizeSlugAr } from "./page-slugs.ts";

export { normalizeSlugAr, slugArProblem } from "./page-slugs.ts";
export type { Translate } from "./page-slugs.ts";

/** The post's Arabic address ("/blog/" + its own Arabic slug, or the English address when there is none). */
export function blogArabicPath(slug: string, slugAr: string): string {
  const ar = normalizeSlugAr(slugAr);
  return ar ? `/blog/${ar}` : `/blog/${slug}`;
}
