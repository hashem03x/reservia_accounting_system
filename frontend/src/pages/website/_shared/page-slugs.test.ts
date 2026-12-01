import { test } from "node:test";
import assert from "node:assert/strict";
import { arabicPath, folderOf, folderProblem, joinPath, lastSegment, normalizeSlugAr, slugArProblem, slugEnProblem } from "./page-slugs.ts";

const t = (en: string) => en;

test("folder + English slug round-trip while typing", () => {
  assert.equal(folderOf("/solar-solutions"), "");
  assert.equal(lastSegment("/solar-solutions"), "solar-solutions");
  assert.equal(folderOf("/lp/villas"), "/lp");
  assert.equal(lastSegment("/lp/villas"), "villas");
  assert.equal(joinPath("/lp", "villas"), "/lp/villas");
  assert.equal(joinPath("", "about"), "/about");
  assert.equal(joinPath("lp", "x"), "/lp/x");
  // An emptied slug keeps the folder (the inputs do not jump).
  const p = joinPath("/lp", "");
  assert.equal(folderOf(p), "/lp");
  assert.equal(lastSegment(p), "");
});

test("Arabic slug: normalised, validated, and its own address", () => {
  assert.equal(normalizeSlugAr("  حلول الطاقة  الشمسية "), "حلول-الطاقة-الشمسية");
  assert.equal(slugArProblem("حلول-الطاقة-الشمسية", t), null);
  assert.equal(slugArProblem("", t), null);
  assert.ok(slugArProblem("حلول/شمس", t));
  assert.ok(slugArProblem("حلول،شمس", t));
  assert.equal(arabicPath("/lp/villas", "فلل"), "/lp/فلل");
  assert.equal(arabicPath("/about", ""), "/about", "no Arabic slug = English address");
});

test("English slug and folder rules", () => {
  assert.equal(slugEnProblem("solar-solutions", t), null);
  assert.ok(slugEnProblem("", t));
  assert.ok(slugEnProblem("Solar", t));
  assert.ok(slugEnProblem("a--b", t));
  assert.equal(folderProblem("", t), null);
  assert.equal(folderProblem("/lp/campaigns", t), null);
  assert.ok(folderProblem("/lp/", t));
});
