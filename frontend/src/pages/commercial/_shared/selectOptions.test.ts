import { test } from "node:test";
import assert from "node:assert/strict";
import { uniqueSelectOptions, materialSelectOptions, savedSelectionValue, selectionPayload, withSavedOption, SAVED_PREFIX } from "./selectOptions.ts";

// Engineering tab crash: "[@mantine/core] Duplicate options are not supported. Option with value
// "Jinko Solar 725 W" was provided more than once" - the PV module / inverter Selects used the model
// text as the option value, and two Price Book items shared that model.

type Item = { _id: string; key: string; brand: string; model: string; spec: string; n1: number | null; status: string; missingSpecs?: string[] };
const item = (o: Partial<Item> & { key: string }): Item => ({ _id: o.key, brand: "Jinko", model: "Jinko Solar 725 W", spec: "", n1: 725, status: "Available", missingSpecs: [], ...o });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asItems = (xs: Item[]) => xs as any[];
const label = (m: { brand: string; model: string; n1: number | null }) => `${m.brand} ${m.model} (${m.n1}W)`;
const values = (opts: { value: string }[]) => opts.map((o) => o.value);
const assertUnique = (opts: { value: string }[]) => assert.equal(new Set(values(opts)).size, opts.length, `duplicate values: ${values(opts).join(", ")}`);

test("1. a unique list of modules gives one option per item, unchanged labels", () => {
  const opts = materialSelectOptions(asItems([item({ key: "Jinko | JKM725 | 725W", model: "JKM725" }), item({ key: "Longi | LR5 | 550W", brand: "Longi", model: "LR5", n1: 550 })]), label);
  assert.deepEqual(opts, [
    { value: "Jinko | JKM725 | 725W", label: "Jinko JKM725 (725W)" },
    { value: "Longi | LR5 | 550W", label: "Longi LR5 (550W)" },
  ]);
});

test("2. the same item listed twice (same key / id) appears once", () => {
  const a = item({ key: "Jinko | Jinko Solar 725 W | 725W" });
  const opts = materialSelectOptions(asItems([a, { ...a }, a]), label);
  assert.equal(opts.length, 1);
  assertUnique(opts);
});

test("3. different items sharing a model and label stay two options, told apart by their key", () => {
  const a = item({ key: "Jinko | Jinko Solar 725 W | 725W", spec: "725W" });
  const b = item({ key: "Jinko | Jinko Solar 725 W | ", _id: "b" });
  const opts = materialSelectOptions(asItems([a, b]), label);
  assertUnique(opts);
  assert.deepEqual(values(opts), [a.key, b.key]);
  assert.notEqual(opts[0].label, opts[1].label);
  assert.match(opts[0].label, /\[Jinko \| Jinko Solar 725 W \| 725W\]$/);
});

test("4. items from different suppliers/brands with the same model keep their own identity (key), never merged", () => {
  const a = item({ key: "Jinko | Jinko Solar 725 W | ", brand: "Jinko" });
  const b = item({ key: "Jinko Solar | Jinko Solar 725 W | ", brand: "Jinko Solar" });
  const opts = materialSelectOptions(asItems([a, b]), label);
  assert.deepEqual(values(opts), [a.key, b.key]);
  // Labels already differ (brand), so no key suffix is added.
  assert.deepEqual(opts.map((o) => o.label), ["Jinko Jinko Solar 725 W (725W)", "Jinko Solar Jinko Solar 725 W (725W)"]);
});

test("5. an existing revision keeps its selection", () => {
  const a = item({ key: "A | Jinko Solar 725 W | x" });
  const b = item({ key: "B | Jinko Solar 725 W | y" });
  const c = item({ key: "C | Other | z", model: "Other" });
  const items = asItems([a, b, c]);
  // legacy revision (model only) with a unique model -> that item
  assert.equal(savedSelectionValue(items, { model: "Other" }), c.key);
  // legacy revision with a shared model -> the item its last calculation used (BOQ line key)
  assert.equal(savedSelectionValue(items, { model: a.model, usedKey: b.key }), b.key);
  // shared model and nothing says which -> kept as the saved text, never silently a.key or b.key
  assert.equal(savedSelectionValue(items, { model: a.model }), SAVED_PREFIX + a.model);
  // a stored key wins
  assert.equal(savedSelectionValue(items, { model: a.model, key: a.key, usedKey: b.key }), a.key);
  // a stored key no longer listed is NOT swapped for another item with the same model
  assert.equal(savedSelectionValue(asItems([b]), { model: a.model, key: a.key }), SAVED_PREFIX + a.model);
  // a model no longer in the Price Book stays shown (disabled placeholder option)
  const v = savedSelectionValue(items, { model: "Gone 600" });
  assert.equal(v, SAVED_PREFIX + "Gone 600");
  const data = withSavedOption(materialSelectOptions(items, label), v, (m) => `${m} (saved selection)`);
  assert.deepEqual(data[0], { value: SAVED_PREFIX + "Gone 600", label: "Gone 600 (saved selection)", disabled: true });
  assertUnique(data);
  // nothing saved -> empty
  assert.equal(savedSelectionValue(items, {}), null);
});

test("5b. payload: unambiguous selections send exactly what they sent before (model only)", () => {
  const a = item({ key: "A | Jinko Solar 725 W | x" });
  const b = item({ key: "B | Jinko Solar 725 W | y" });
  const c = item({ key: "C | Other | z", model: "Other" });
  const items = asItems([a, b, c]);
  assert.deepEqual(selectionPayload(items, c.key, "Other"), { model: "Other" });
  assert.deepEqual(selectionPayload(items, b.key, a.model), { model: a.model, key: b.key });
  // a revision that already stored a key keeps sending it
  assert.deepEqual(selectionPayload(items, c.key, "Other", c.key), { model: "Other", key: c.key });
  // the kept saved choice: the model as before, plus its stored key when there was one
  assert.deepEqual(selectionPayload(items, SAVED_PREFIX + "Gone 600", "Gone 600"), { model: "Gone 600" });
  assert.deepEqual(selectionPayload(asItems([b]), SAVED_PREFIX + a.model, a.model, a.key), { model: a.model, key: a.key });
  assert.deepEqual(selectionPayload(items, null, "x"), { model: "" });
});

test("6. missing or invalid option values are dropped, never passed to Mantine", () => {
  const opts = uniqueSelectOptions([
    { value: "a", label: "A" },
    { value: "a", label: "A again" },
    { value: "", label: "blank" },
    { value: "   ", label: "spaces" },
    { value: null, label: "null" },
    { value: 5, label: "number" },
    null,
    undefined,
    { value: "b" },
    { value: "c", label: "C", disabled: true },
  ]);
  assert.deepEqual(opts, [{ value: "a", label: "A" }, { value: "b", label: "b" }, { value: "c", label: "C", disabled: true }]);
  // Price Book items without a usable key are skipped
  const items = asItems([item({ key: "" }), { ...item({ key: "x" }), key: undefined }, null, item({ key: "ok" })]);
  assert.deepEqual(values(materialSelectOptions(items, label)), ["ok"]);
  assert.deepEqual(materialSelectOptions(asItems([]), label), []);
});

test("7. disabled (needs technical data) items stay listed and disabled, still unique", () => {
  const a = item({ key: "A | M | ", status: "PLACEHOLDER" });
  const b = item({ key: "B | M | " });
  const opts = materialSelectOptions(asItems([a, b]), label, (m) => m.status === "PLACEHOLDER");
  assertUnique(opts);
  assert.equal(opts[0].disabled, true);
  assert.equal(opts[1].disabled, undefined);
});
