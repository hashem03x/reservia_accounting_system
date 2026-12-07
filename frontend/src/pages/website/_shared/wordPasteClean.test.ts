import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

// node --test runs this file directly under Node (no browser/jsdom global) - give it one, same as
// the component tests get from vitest's jsdom environment, so DOMParser exists for the function
// under test. See package.json's test:unit script for how this file is invoked.
const dom = new JSDOM("<!doctype html><html><body></body></html>");
(globalThis as unknown as { DOMParser: typeof DOMParser }).DOMParser = dom.window.DOMParser;

const { cleanWordPasteHtml } = await import("./wordPasteClean.ts");

test("a plain-text paste (no tags) is returned unchanged", () => {
  assert.equal(cleanWordPasteHtml("just text"), "just text");
  assert.equal(cleanWordPasteHtml(""), "");
});

test("Word's <style>, <xml> metadata and conditional comments are removed; real content is untouched", () => {
  const html =
    '<html><head><style>p.MsoNormal{margin:0}</style></head><body>' +
    '<!--[if gte mso 9]><xml><o:OfficeDocumentSettings></o:OfficeDocumentSettings></xml><![endif]-->' +
    '<p class="MsoNormal">Real text</p>' +
    "</body></html>";
  const out = cleanWordPasteHtml(html);
  assert.ok(!out.includes("MsoNormal") || out.includes("Real text"));
  assert.ok(!out.includes("<style"));
  assert.ok(!out.includes("<xml"));
  assert.ok(!out.includes("OfficeDocumentSettings"));
  assert.match(out, /Real text/);
});

test("Office-namespaced elements (o:p, w:sdt, v:shape) are removed, keeping surrounding real text", () => {
  const out = cleanWordPasteHtml('<p>Before<o:p>&nbsp;</o:p>After</p><w:sdt>junk</w:sdt><v:shape>x</v:shape>');
  assert.ok(!/<(o|w|v):/i.test(out));
  assert.match(out, /Before/);
  assert.match(out, /After/);
});

test("a paragraph whose entire content is a lone backslash is removed; a real sentence containing a backslash is kept", () => {
  assert.equal(cleanWordPasteHtml("<p>\\</p><p>Real paragraph</p>"), "<p>Real paragraph</p>");
  const kept = cleanWordPasteHtml("<p>Path is C:\\folder\\file, see above.</p>");
  assert.match(kept, /C:\\folder\\file/);
});

test("empty / whitespace-only / non-breaking-space-only paragraphs are removed; a paragraph with real text is kept", () => {
  const out = cleanWordPasteHtml("<p></p><p>&nbsp;</p><p>   </p><p>Keep me</p>");
  assert.equal(out, "<p>Keep me</p>");
});

test("a noise-only span/bold wrapper nested in a paragraph collapses the whole paragraph (fixed-point over nested wrappers)", () => {
  const out = cleanWordPasteHtml('<p><span style="mso-spacerun:yes">&nbsp;</span></p><p><b>\\</b></p><p>Keep</p>');
  assert.equal(out, "<p>Keep</p>");
});

test("a real table is never touched - no cell, row or the table itself is removed for being 'empty'", () => {
  const html = "<table><tbody><tr><td></td><td>Jinko</td></tr><tr><td>590</td><td>8.90</td></tr></tbody></table>";
  assert.equal(cleanWordPasteHtml(html), html);
});

test("an empty list item is kept (an intentional blank entry), not deleted like a stray paragraph", () => {
  const out = cleanWordPasteHtml("<ul><li>one</li><li></li><li>two</li></ul>");
  assert.equal(out, "<ul><li>one</li><li></li><li>two</li></ul>");
});

test("Arabic text, numbers with commas, bold and links survive untouched", () => {
  const html = '<p><strong>الماركة</strong> Jinko - <a href="https://example.com">5,251 جنيه</a></p>';
  assert.equal(cleanWordPasteHtml(html), html);
});
