'use strict';

// Website CMS - language-specific page addresses (1 Dec 2026).
//
// A page's ENGLISH address is its `path` (e.g. "/solar-solutions", or "/lp/villas" inside a folder);
// the English slug is that path's last segment. Its ARABIC address uses the same folder with the
// page's own `slugAr` (e.g. "/حلول-الطاقة-الشمسية"); an empty `slugAr` means the Arabic version keeps
// the English address - exactly how every page worked before, so existing pages need no migration.
// The two slugs are independent: changing one never changes the other.

const { normalizePath, localePath } = require('./seoResolver');

const SLUG_EN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SLUG_MAX = 120;

/** "/lp/villas" -> "villas", "/" -> "" */
function lastSegment(path) {
  const p = normalizePath(path);
  return p === '/' ? '' : p.slice(p.lastIndexOf('/') + 1);
}

/** "/lp/villas" -> "/lp", "/villas" -> "" */
function folderOf(path) {
  const p = normalizePath(path);
  const i = p.lastIndexOf('/');
  return i <= 0 ? '' : p.slice(0, i);
}

/** Folder + slug -> path: ("/lp", "villas") -> "/lp/villas"; ("", "x") -> "/x" */
function joinPath(folder, slug) {
  return normalizePath(`${folder || ''}/${slug}`);
}

/**
 * Normalises an Arabic slug as typed: Unicode NFC, spaces / underscores to hyphens, Latin letters
 * lower-cased, repeated hyphens collapsed, no leading / trailing hyphen. '' stays '' (= no Arabic slug).
 */
function normalizeSlugAr(raw) {
  return String(raw ?? '')
    .normalize('NFC')
    .trim()
    .replace(/[\s_]+/g, '-')
    .toLowerCase()
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Why an Arabic slug is not usable, or null. Arabic or Latin letters, digits and hyphens only. */
function slugArProblem(slug) {
  if (!slug) return null;
  if (slug.length > SLUG_MAX) return `The Arabic slug can be at most ${SLUG_MAX} characters.`;
  if (!/^[\p{Script=Arabic}a-z0-9-]+$/u.test(slug) || /[\p{P}\p{S}]/u.test(slug.replace(/-/g, ''))) {
    return 'The Arabic slug may only contain Arabic or English letters, digits and hyphens (no spaces, slashes or punctuation).';
  }
  if (!/[\p{L}\p{N}]/u.test(slug)) return 'The Arabic slug needs at least one letter or digit.';
  return null;
}

/** Why an English slug is not usable, or null. */
function slugEnProblem(slug) {
  if (!slug) return 'The English slug is required.';
  if (slug.length > SLUG_MAX) return `The English slug can be at most ${SLUG_MAX} characters.`;
  if (!SLUG_EN.test(slug)) return 'The English slug may only contain lowercase English letters, digits and single hyphens.';
  return null;
}

/** The page's address in each language: { en, ar, slugEn, slugAr } (slugAr '' = Arabic keeps the English address). */
function pagePaths(page) {
  const en = localePath(page, 'en');
  const ar = localePath(page, 'ar');
  return { en, ar, slugEn: lastSegment(en), slugAr: ar === en ? '' : String(page.slugAr || '') };
}

/** A page as the API returns it: plus the derived English slug and both addresses. */
function withSlugs(page) {
  const p = typeof page.toObject === 'function' ? page.toObject() : page;
  const paths = pagePaths(p);
  return { ...p, slugEn: paths.slugEn, slugAr: paths.slugAr, pathAr: paths.ar };
}

module.exports = { SLUG_EN, SLUG_MAX, lastSegment, folderOf, joinPath, normalizeSlugAr, slugArProblem, slugEnProblem, pagePaths, withSlugs };
