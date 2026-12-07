import { test } from "node:test";
import assert from "node:assert/strict";
import { blogArabicPath, normalizeSlugAr, slugArProblem } from "./blog-slugs.ts";

const t = (en: string) => en;

test("blog Arabic slug: normalised, validated, and its own flat address (no folder)", () => {
  assert.equal(normalizeSlugAr("  نصائح الطاقة  الشمسية "), "نصائح-الطاقة-الشمسية");
  assert.equal(slugArProblem("نصائح-الطاقة-الشمسية", t), null);
  assert.equal(slugArProblem("", t), null);
  assert.ok(slugArProblem("نصائح/شمس", t));
  assert.equal(blogArabicPath("solar-tips", "نصائح"), "/blog/نصائح");
  assert.equal(blogArabicPath("solar-tips", ""), "/blog/solar-tips", "no Arabic slug = English address");
  assert.equal(blogArabicPath("solar-tips", "  solar tips  "), "/blog/solar-tips", "normalised the same way before comparing");
});
