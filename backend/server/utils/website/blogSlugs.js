'use strict';

// Website Blog - language-specific post addresses. A simpler sibling of utils/website/pageSlugs.js:
// a blog post has no folder hierarchy, so its ENGLISH address is always "/blog/" + its own `slug`.
// Its ARABIC address is "/blog/" + `slugAr` when set, otherwise the same as the English address -
// '' (the default, and every post created before this field existed) means the Arabic version
// keeps the English address, exactly how every post worked before. The two slugs are independent:
// changing one never changes the other.

const { normalizeSlugAr, slugArProblem } = require('./pageSlugs');

/** The post's address in each language: { en, ar, slugEn, slugAr } (slugAr '' = Arabic keeps the English address). */
function blogPostPaths(post) {
  const slugEn = String((post && post.slug) || '');
  const en = `/blog/${slugEn}`;
  const raw = String((post && post.slugAr) || '').trim();
  const ar = raw ? `/blog/${raw}` : en;
  return { en, ar, slugEn, slugAr: ar === en ? '' : raw };
}

/** A blog post as the API returns it: plus the derived English slug and both addresses. */
function withBlogSlugs(post) {
  const p = typeof post.toObject === 'function' ? post.toObject() : post;
  const paths = blogPostPaths(p);
  return { ...p, slugEn: paths.slugEn, slugAr: paths.slugAr, pathEn: paths.en, pathAr: paths.ar };
}

module.exports = { blogPostPaths, withBlogSlugs, normalizeSlugAr, slugArProblem };
