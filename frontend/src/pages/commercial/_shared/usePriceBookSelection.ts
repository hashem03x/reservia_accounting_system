import { useState } from "react";
import { MaterialItem } from "@/types/commercial";
import { savedSelectionValue, selectionPayload, withSavedOption, SelectOption } from "./selectOptions";

/**
 * A Select over Price Book items (selectOptions.ts) that keeps a revision's saved choice: until the
 * estimator picks another item, the value is derived from the saved model/key and the item the last
 * calculation used, so it never goes blank or switches item just because the list changed.
 */
export default function usePriceBookSelection(items: MaterialItem[], saved: { model?: unknown; key?: unknown; usedKey?: string | null }) {
  const model = typeof saved.model === "string" ? saved.model : "";
  const key = typeof saved.key === "string" && saved.key ? saved.key : null;
  const [picked, setPicked] = useState<string | null | undefined>(undefined); // undefined = untouched
  const value = picked !== undefined ? picked : savedSelectionValue(items, { key, model, usedKey: saved.usedKey ?? null });
  return {
    value,
    setValue: (v: string | null) => setPicked(v || null),
    /** The options plus, when needed, the saved choice as a disabled entry labelled by `label`. */
    data: (options: SelectOption[], label: (saved: string) => string) => withSavedOption(options, value, label),
    /** { model, key? } to send - see selectionPayload. */
    payload: () => selectionPayload(items, value, model, key),
  };
}

/** The Price Book key the last calculation used for a BOQ component (null when none recorded). */
export function boqItemKey(revision: { boqLines?: { component: string; materialItemKey: string | null }[] } | null, component: string): string | null {
  return revision?.boqLines?.find((l) => l.component === component)?.materialItemKey || null;
}
