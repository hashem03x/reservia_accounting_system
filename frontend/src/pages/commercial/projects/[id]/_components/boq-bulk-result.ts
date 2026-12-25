/** POST commercial/projects/:id/manual-lines/bulk. `row` is the 1-based position in the lines sent. */
export type BulkResult = { added: number | unknown[]; rejected?: { row: number; reason: string }[] };

export const addedCount = (r: BulkResult) => (Array.isArray(r.added) ? r.added.length : Number(r.added) || 0);

/** Cells copied from Excel are tab-separated: sent to the server as CSV, so one set of rules reads both. */
export function pastedToCsv(text: string) {
  if (!text.includes("\t")) return text;
  return text
    .replace(/\r/g, "")
    .split("\n")
    .filter((r) => r.trim())
    .map((r) => r.split("\t").map((c) => `"${c.replace(/"/g, '""')}"`).join(","))
    .join("\n");
}
