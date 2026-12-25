import { describe, it, expect } from "vitest";
import engine from "../../../../../../../backend/server/services/commercial/lightingEngine.js?raw";
import { ERROR_AR, WARNING_TEXT_AR, errorAr, warningAr } from "./lighting-messages";

const all = (pattern: RegExp, source = engine) => Array.from(source.matchAll(pattern), (m) => m[1]);
const enums = engine.slice(engine.indexOf("const ENUMS = {"), engine.indexOf("const EXTRAS"));
const fields = [...new Set([...all(/^ {2}(\w+): \[/gm, enums), ...all(/\bnum\('(\w+)'/g), ...all(/\bfail\('(\w+)'/g)])];
const codes = [...new Set(all(/\bwarn\('(\w+)'/g))];
const arabic = /[\u0600-\u06FF]/;

describe("lighting engine messages in Arabic", () => {
  it("reads the engine's fields and codes, with none built in a way this list would miss", () => {
    expect(fields.length).toBeGreaterThan(40);
    expect(codes.length).toBeGreaterThan(15);
    // `k` is the two generic validators: the ENUMS loop and num()
    expect(all(/\bfail\(([^'\s][^,]*),/g).filter((a) => a !== "field, message")).toEqual(["k", "k"]);
    expect(all(/\bwarn\(([^'\s)][^,]*),/g)).toEqual([]);
    expect(engine).not.toMatch(/(errors|warnings)\.push\((?!\{ (field, message|code, message, needsReason) \})/);
  });

  it("has Arabic for every field error and every warning code", () => {
    expect(fields.filter((f) => !ERROR_AR[f] || !arabic.test(errorAr(f, "")))).toEqual([]);
    expect(codes.filter((c) => !WARNING_TEXT_AR[c] || !arabic.test(warningAr(c, "", {})))).toEqual([]);
  });

  it("tells apart the fields with several messages", () => {
    const pairs: [string, string, string][] = [
      ["lightKey", "Choose the light model.", "The light model has no battery Wh. Add it in the Price Book."],
      ["hoursDimmed", "Enter a number 0 to 14.", "Full hours plus dimmed hours must be 14 or less."],
      ["foundationLengthM", "Above the foundation table: the engineer types the size.", "Enter length, width and depth of the foundation, or none of them."],
    ];
    for (const [field, a, b] of pairs) expect(errorAr(field, a)).not.toBe(errorAr(field, b));
  });

  it("quotes only figures the result holds, and falls back to the engine text", () => {
    expect(warningAr("panel_below_needed", "", { panelNeededWp: 132, panelWp: 105 })).toContain("132");
    expect(warningAr("panel_below_needed", "", {})).not.toMatch(/\d/);
    expect(warningAr("new_code", "Engine text.", {})).toBe("Engine text.");
    expect(errorAr("newField", "Engine text.")).toBe("Engine text.");
  });
});
