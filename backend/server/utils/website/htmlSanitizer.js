'use strict';

const sanitizeHtml = require('sanitize-html');
const { isSafeMediaUrl } = require('./sectionValidation');

// Website Management - the real, allowlist-based defense for blog post bodies (the one field in
// this codebase that is deliberately meant to carry rich HTML from the CMS's TipTap editor, not
// plain text). Every other website-management text field is rendered as a React child on the
// public site (never `dangerouslySetInnerHTML`) or is admin-only trusted Custom Code (access-gated,
// not sanitized - see websiteCustomCodeModel.js's own header comment) - this is the first and only
// place genuinely user-authored HTML needs real sanitization. Called on SAVE (blogPostController.js
// create/update), never on read, so revisions always store already-sanitized HTML.
//
// Tables (Word-paste fix): the CMS editor's @tiptap/extension-table renders a real table as
// `<div class="tableWrapper"><table><tbody><tr><th>..</th></tr><tr><td colspan="2">..</td></tr>
// </tbody></table></div>` - TipTap's own node specs never add a <thead> (header rows stay in
// <tbody>, which is still valid HTML5 and reads correctly to assistive tech), and with
// `resizable: false` the only inline styling it adds is cosmetic column-width hints on a <colgroup>
// we don't allow through at all (no structural loss - colgroup/col carry no content, only styling).
// `colspan`/`rowspan` on th/td are real structure (merged cells) and are allowed through; no other
// attribute (in particular no `style`, which Word's own cruft and TipTap's width hints both abuse)
// is ever let through on any table tag.
const ALLOWED_TAGS = [
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'u', 's', 'ul', 'ol', 'li', 'blockquote', 'hr', 'a', 'img', 'br',
  'div', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
];

// Images (blog-image fix): an <img> keeps its src only when it is a URL the public website can
// actually load for every visitor - https (the Media Library's Cloudinary delivery URL), a site-
// relative path, or (development only, never in production) the local media driver's
// http://localhost URL - the SAME rule as every other website media field (sectionValidation.js
// isSafeMediaUrl). Anything else (file:///C:/... from a Word paste, data:/blob: URIs, plain http)
// used to be reduced to an empty <img /> that the editor then silently dropped on the next load;
// now the whole tag is removed and counted, so the save response can say so instead of losing an
// image without a word. width/height are layout hints only (numbers), kept for CLS-free rendering.
const IMG_SRC_MAX = 2048;
const safeImgSrc = src => {
  const s = typeof src === 'string' ? src.trim() : '';
  return s && s.length <= IMG_SRC_MAX && isSafeMediaUrl(s) ? s : null;
};
const DIMENSION = /^[1-9][0-9]{0,4}$/;

/** Sanitizes a blog body and reports how many images were removed because their source is unusable. */
function sanitizeBlogBodyReport(html) {
  let droppedImages = 0;
  const out = sanitizeHtml(html || '', {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: { a: ['href', 'target', 'rel'], img: ['src', 'alt', 'title', 'width', 'height'], div: ['class'], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'] },
    // Only the editor's own wrapper class ever survives on a div - never an arbitrary class/CSS hook.
    allowedClasses: { div: ['tableWrapper'] },
    allowedSchemes: ['https'],
    // http is let through the scheme check for <img> only so the transform below can apply the
    // real rule (dev-only localhost); a public http image is still removed there.
    allowedSchemesByTag: { img: ['https', 'http'] },
    allowProtocolRelative: false,
    transformTags: {
      a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer' }),
      img: (tagName, attribs) => {
        const src = safeImgSrc(attribs.src);
        if (!src) {
          droppedImages += 1;
          return { tagName, attribs: {} };
        }
        const next = { src };
        if (typeof attribs.alt === 'string') next.alt = attribs.alt.slice(0, 300);
        if (typeof attribs.title === 'string' && attribs.title) next.title = attribs.title.slice(0, 300);
        if (DIMENSION.test(String(attribs.width || ''))) next.width = String(attribs.width);
        if (DIMENSION.test(String(attribs.height || ''))) next.height = String(attribs.height);
        return { tagName, attribs: next };
      },
    },
    // An image whose source was refused is removed entirely - never left as an empty <img />.
    exclusiveFilter: frame => frame.tag === 'img' && !frame.attribs.src,
  });
  return { html: out, droppedImages };
}

function sanitizeBlogBody(html) {
  return sanitizeBlogBodyReport(html).html;
}

module.exports = { sanitizeBlogBody, sanitizeBlogBodyReport, ALLOWED_TAGS };
