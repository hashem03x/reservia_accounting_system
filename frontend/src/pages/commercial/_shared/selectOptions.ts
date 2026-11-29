import type { MaterialItem } from "@/types/commercial";

// Mantine Select throws "Duplicate options are not supported" when two options share a value, which
// crashes the whole tab. Price Book items are therefore offered by their unique Price Book `key`
// (brand | model | spec - unique in the database), never by display text such as the model, which
// two items can share (e.g. a supplier upload that created a second item for the same model under a
// different brand or spec). Pure helpers - unit tested in selectOptions.test.ts.

export type SelectOption = { value: string; label: string; disabled?: boolean };

/** Value prefix for a saved selection that is not (or not unambiguously) in the current list. */
export const SAVED_PREFIX = "saved::";

/**
 * Every value once, in order (the first wins); options with a missing, non-string or blank value are
 * dropped (Mantine requires string values). A missing label falls back to the value.
 */
export function uniqueSelectOptions(options: ReadonlyArray<{ value?: unknown; label?: unknown; disabled?: boolean } | null | undefined>): SelectOption[] {
  const seen = new Set<string>();
  const out: SelectOption[] = [];
  for (const o of options || []) {
    if (!o || typeof o.value !== "string" || !o.value.trim() || seen.has(o.value)) continue;
    seen.add(o.value);
    const label = typeof o.label === "string" && o.label.trim() ? o.label : o.value;
    out.push(o.disabled ? { value: o.value, label, disabled: true } : { value: o.value, label });
  }
  return out;
}

/**
 * Select options for Price Book items: value = the item's unique key, so two different items always
 * stay two options. The same item listed twice appears once. When two different items would show
 * the same label, both labels get their key appended so the estimator can tell them apart.
 */
export function materialSelectOptions(items: ReadonlyArray<MaterialItem | null | undefined>, label: (m: MaterialItem) => string, disabled?: (m: MaterialItem) => boolean): SelectOption[] {
  const byKey = new Map<string, MaterialItem>();
  for (const m of items || []) {
    if (m && typeof m.key === "string" && m.key.trim() && !byKey.has(m.key)) byKey.set(m.key, m);
  }
  const rows = [...byKey.values()].map((m) => ({ m, label: label(m) }));
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.label, (counts.get(r.label) || 0) + 1);
  return uniqueSelectOptions(rows.map(({ m, label: l }) => ({ value: m.key, label: (counts.get(l) || 0) > 1 ? `${l} [${m.key}]` : l, disabled: disabled ? disabled(m) : false })));
}

/** Price Book items whose model text equals `model` (exact, as the engines compare it). */
export function itemsWithModel(items: ReadonlyArray<MaterialItem>, model: string | null | undefined): MaterialItem[] {
  return model ? items.filter((m) => m && m.model === model) : [];
}

/**
 * The Select value for a saved engine selection. Revisions store the model (pvModuleModel,
 * inverterModel) and - when the model alone did not identify one item - the Price Book key.
 *  - a saved key still in the list -> that key;
 *  - otherwise the item the last calculation actually used (`usedKey`, the BOQ line's
 *    materialItemKey) when it has the saved model, else the only listed item with that model;
 *  - otherwise (no longer listed, or several items share the model and nothing says which) a
 *    SAVED_PREFIX placeholder, so the field keeps showing the saved choice instead of going blank or
 *    silently switching to another item. Submitting it sends the model alone, as before.
 */
export function savedSelectionValue(items: ReadonlyArray<MaterialItem>, saved: { key?: string | null; model?: string | null; usedKey?: string | null }): string | null {
  const { key, model, usedKey } = saved;
  if (key && items.some((m) => m && m.key === key)) return key;
  // A saved key that is no longer listed is never swapped for another item with the same model.
  if (key) return SAVED_PREFIX + (model || key);
  if (!model) return null;
  const same = itemsWithModel(items, model);
  if (usedKey && same.some((m) => m.key === usedKey)) return usedKey;
  if (same.length === 1) return same[0].key;
  return SAVED_PREFIX + model;
}

/** Adds the placeholder option for a SAVED_PREFIX value (disabled: it can be kept, not re-picked). */
export function withSavedOption(options: SelectOption[], value: string | null, label: (saved: string) => string): SelectOption[] {
  if (!value || !value.startsWith(SAVED_PREFIX) || options.some((o) => o.value === value)) return options;
  return [{ value, label: label(value.slice(SAVED_PREFIX.length)), disabled: true }, ...options];
}

/**
 * What to send for a Select over Price Book items: the model (the existing contract) and the key
 * only when it is needed - the model is shared by several listed items, or the revision already
 * stored this key. An unambiguous selection sends exactly what it sent before this fix, so existing
 * revisions recalculate to the same input.
 */
export function selectionPayload(items: ReadonlyArray<MaterialItem>, value: string | null, fallbackModel: string, storedKey?: string | null): { model: string; key?: string } {
  if (!value) return { model: "" };
  // The saved choice kept as it was: its stored key too, so the server reports that exact item
  // (archived, incomplete...) instead of falling back to another item with the same model.
  const kept = storedKey ? { model: fallbackModel, key: storedKey } : { model: fallbackModel };
  if (value.startsWith(SAVED_PREFIX)) return kept;
  const item = items.find((m) => m && m.key === value);
  if (!item) return kept;
  const ambiguous = itemsWithModel(items, item.model).length > 1;
  return ambiguous || storedKey === item.key ? { model: item.model, key: item.key } : { model: item.model };
}
