import { describe, it, expect } from "vitest";
import engine from "../../../../../../../backend/server/services/commercial/waterHeatingEngine.js?raw";
import { errorText, warningText } from "./water-heating-messages";
import { WARNING_TITLES } from "./water-heating-model";

// Reads the engine's source, so a code, field or sentence added there fails here until it has Arabic.
const ARABIC = /[؀-ۿ]/;
const calls = [...engine.matchAll(/\b(warn|fail|incomplete)\('(\w+)',(.*)\);/g)].map(([, kind, key, rest]) => ({
  kind,
  key,
  // ${...} stands for a number the engine puts in.
  messages: [...rest.matchAll(/'([^'\\]*)'|`([^`]*)`/g)].map((m) => (m[1] ?? m[2]).replace(/\$\{[^}]*\}/g, "5")).filter((m) => m.includes(" ")),
}));
const bounded = [...engine.matchAll(/\b(ranged|required)\('(\w+)', (.+?), (-?[\d.]+), ([\w.]+)[,)]/g)].map(([, kind, field, labels, min, max]) => ({
  kind,
  field,
  labels: [...(labels.split("?").pop() as string).matchAll(/'([^']+)'/g)].map((m) => m[1]),
  min,
  max: max === "Infinity" ? null : "5",
}));
const choices = [...engine.matchAll(/\bchoice\('(\w+)'/g)].map((m) => m[1]);

const errors = [
  ...calls.filter((c) => c.kind !== "warn").flatMap((c) => c.messages.map((message) => ({ field: c.key, message }))),
  ...bounded.flatMap((b) =>
    b.labels.flatMap((label) => [
      { field: b.field, message: b.max ? `${label} must be between ${b.min} and ${b.max}.` : `${label} must be ${b.min} or more.` },
      ...(b.kind === "required" ? [{ field: b.field, message: `Enter ${label.toLowerCase()}.` }] : []),
    ])
  ),
  ...choices.map((field) => ({ field, message: '"x" is not one of the choices.' })),
];
const warnings = calls.filter((c) => c.kind === "warn").flatMap((c) => c.messages.map((message) => ({ code: c.key, message })));

describe("Arabic wording of the water heating engine messages", () => {
  it("finds the engine's messages", () => {
    // Every call that names its field or code is read; the rest are the three generic ones above.
    expect(calls.length).toBe((engine.match(/\b(warn|fail|incomplete)\('/g) || []).length);
    expect(calls.every((c) => c.messages.length > 0)).toBe(true);
    expect(bounded.length).toBe((engine.match(/\b(ranged|required)\('/g) || []).length);
    expect(bounded.every((b) => b.labels.length > 0)).toBe(true);
    expect(warnings.length).toBeGreaterThanOrEqual(22);
    expect(choices.length).toBeGreaterThanOrEqual(10);
  });

  it("has Arabic for every error", () => {
    expect(errors.filter((e) => !ARABIC.test(errorText(e, "ar-EG")))).toEqual([]);
  });

  it("has Arabic text and a title for every warning code", () => {
    expect(warnings.filter((w) => !ARABIC.test(warningText(w, "ar-EG")) || !ARABIC.test(WARNING_TITLES[w.code]?.[1] || ""))).toEqual([]);
  });

  it("keeps the engine's numbers, leaves English as it is and never returns blank", () => {
    const below = { code: "SOLAR_FRACTION_BELOW_TARGET", message: "Solar fraction reached is 65.8%, below the 70% target." };
    expect(warningText(below, "ar-EG")).toContain("65.8%");
    expect(warningText(below, "ar-EG")).toContain("70%");
    expect(warningText(below, "en-US")).toBe(below.message);
    expect(warningText({ ...below, message: "Below target." }, "ar-EG")).not.toMatch(/undefined/);
    const range = { field: "coldC", message: "Cold water temperature must be between 5 and 35." };
    expect(errorText(range, "ar-EG")).toContain("بين 5 و35");
    expect(errorText(range, "en-US")).toBe(range.message);
    expect(errorText({ field: "somethingNew", message: "New rule." }, "ar-EG")).toBe("New rule.");
    expect(warningText({ code: "NEW_CODE", message: "New warning." }, "ar-EG")).toBe("New warning.");
  });
});
