'use strict';

const sanitizeHtml = require('sanitize-html');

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

function sanitizeBlogBody(html) {
  return sanitizeHtml(html || '', {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: { a: ['href', 'target', 'rel'], img: ['src', 'alt'], div: ['class'], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'] },
    // Only the editor's own wrapper class ever survives on a div - never an arbitrary class/CSS hook.
    allowedClasses: { div: ['tableWrapper'] },
    allowedSchemes: ['https'],
    allowedSchemesByTag: { img: ['https'] },
    transformTags: {
      a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer' }),
    },
  });
}

module.exports = { sanitizeBlogBody, ALLOWED_TAGS };
