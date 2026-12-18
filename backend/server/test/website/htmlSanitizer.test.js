const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeBlogBody } = require('../../utils/website/htmlSanitizer');

// Word-paste table fix - the real table markup the CMS's @tiptap/extension-table produces must
// survive sanitization on save (structure, not just text), while everything the sanitizer already
// protected against (script injection, non-https sources, disallowed attributes) stays blocked -
// including through a table cell, which is the one new place rich HTML can now carry a payload.

test('a real table (tableWrapper div, thead/tbody, th/td, colspan/rowspan) passes through intact', () => {
  const html =
    '<div class="tableWrapper"><table><thead><tr><th>الماركة</th><th>القدرة (واط)</th></tr></thead>' +
    '<tbody><tr><td>Jinko</td><td colspan="2">5,251</td></tr><tr><td rowspan="2">Longi</td><td>5,696</td></tr></tbody></table></div>';
  assert.equal(sanitizeBlogBody(html), html);
});

test('Arabic and English text, numbers with commas, and bold/links inside cells are preserved', () => {
  const html = '<table><tbody><tr><td><strong>Jinko</strong></td><td><a href="https://example.com">5,251 جنيه</a></td></tr></tbody></table>';
  assert.equal(sanitizeBlogBody(html), '<table><tbody><tr><td><strong>Jinko</strong></td><td><a href="https://example.com" rel="noopener noreferrer">5,251 جنيه</a></td></tr></tbody></table>');
});

test('a bare div (no tableWrapper class) is kept but any other class is stripped - never a generic styling hook', () => {
  const out = sanitizeBlogBody('<div class="tableWrapper evil-hook">x</div>');
  assert.equal(out, '<div class="tableWrapper">x</div>');
  const out2 = sanitizeBlogBody('<div class="not-the-wrapper">x</div>');
  assert.equal(out2, '<div>x</div>');
});

test('a script tag inside a table cell is removed, not just escaped', () => {
  const out = sanitizeBlogBody('<table><tbody><tr><td>Jinko<script>alert(1)</script></td></tr></tbody></table>');
  assert.ok(!out.includes('<script'));
  assert.ok(!out.includes('alert'));
  assert.match(out, /<td>Jinko<\/td>/);
});

test('an onclick/onerror attribute on a table cell or the table itself is stripped', () => {
  const out = sanitizeBlogBody('<table onmouseover="alert(1)"><tbody><tr><td onclick="alert(1)">x</td></tr></tbody></table>');
  assert.ok(!out.includes('onclick'));
  assert.ok(!out.includes('onmouseover'));
});

test('a style attribute on table/td (Word cruft and TipTap width hints alike) is stripped, never carried through', () => {
  const out = sanitizeBlogBody('<table style="min-width:400px"><tbody><tr><td style="width:50px">x</td></tr></tbody></table>');
  assert.equal(out, '<table><tbody><tr><td>x</td></tr></tbody></table>');
});

test('colgroup/col (cosmetic column-width hints only, no real content) are dropped without losing the table structure around them', () => {
  const out = sanitizeBlogBody('<table><colgroup><col style="width:25px"><col style="width:25px"></colgroup><tbody><tr><td>a</td><td>b</td></tr></tbody></table>');
  assert.equal(out, '<table><tbody><tr><td>a</td><td>b</td></tr></tbody></table>');
});

test('an http (non-https) image inside a table cell is still refused, same as outside a table', () => {
  const out = sanitizeBlogBody('<table><tbody><tr><td><img src="http://example.com/x.png" alt="x"></td></tr></tbody></table>');
  assert.ok(!out.includes('http://'), 'the disallowed-scheme src never survives, in or out of a table');
});

test('existing non-table content is unaffected (regression guard)', () => {
  const html = '<h2>عنوان</h2><p>Some <strong>bold</strong> text with a <a href="https://example.com">link</a>.</p><ul><li>one</li><li>two</li></ul>';
  assert.equal(sanitizeBlogBody(html), '<h2>عنوان</h2><p>Some <strong>bold</strong> text with a <a href="https://example.com" rel="noopener noreferrer">link</a>.</p><ul><li>one</li><li>two</li></ul>');
});

// Blog-image fix: what an <img> keeps, and when it is removed whole (never an empty <img />).
test('a Media Library image (https) keeps src, alt, title and numeric width/height; style and event handlers are stripped', () => {
  const out = sanitizeBlogBody('<img src="https://res.cloudinary.com/x/image/upload/v1/a.png" alt="Panel" title="T" width="1200" height="800" style="width:9px" onerror="alert(1)">');
  assert.equal(out, '<img src="https://res.cloudinary.com/x/image/upload/v1/a.png" alt="Panel" title="T" width="1200" height="800" />');
  assert.equal(sanitizeBlogBody('<img src="https://a.com/x.png" width="100%" height="0">'), '<img src="https://a.com/x.png" />');
});

test('an image whose source is not a public URL (file:, data:, blob:, http:, javascript:, protocol-relative) is removed entirely and counted', () => {
  const { sanitizeBlogBodyReport } = require('../../utils/website/htmlSanitizer');
  const srcs = ['file:///C:/Users/x/clip_image002.png', 'data:image/png;base64,iVBORw0KGgo=', 'blob:https://portal/1234', 'http://example.com/x.png', 'javascript:alert(1)', '//cdn.example.com/x.png'];
  for (const src of srcs) {
    const r = sanitizeBlogBodyReport(`<p>a<img src="${src}" alt="x">b</p>`);
    assert.equal(r.html, '<p>ab</p>', src);
    assert.equal(r.droppedImages, 1, src);
  }
  assert.equal(sanitizeBlogBodyReport('<img alt="no src">').html, '');
});

test('a site-relative image path is kept; the local media driver URL only outside production', () => {
  assert.equal(sanitizeBlogBody('<img src="/media/a.png" alt="">'), '<img src="/media/a.png" alt="" />');
  const prev = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'development';
    assert.equal(sanitizeBlogBody('<img src="http://localhost:5055/website-media/a.png">'), '<img src="http://localhost:5055/website-media/a.png" />');
    process.env.NODE_ENV = 'production';
    assert.equal(sanitizeBlogBody('<img src="http://localhost:5055/website-media/a.png">'), '');
  } finally {
    process.env.NODE_ENV = prev;
  }
});
