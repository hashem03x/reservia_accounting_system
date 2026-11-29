import { test } from "node:test";
import assert from "node:assert/strict";
import { canChooseSupplier, differenceFromBest, lineSupplierState, offerRowState } from "./boqSupplier.ts";

// Display rules of the supplier-aware BOQ. The backend decides the Best Price and the selection; these
// only name it - and must never mislabel the selected supplier as the best one.

type Offer = { supplier: string; supplierCode: string; unitPrice: number; eligible: boolean; valid: boolean };
const o = (supplier: string, unitPrice: number, extra: Partial<Offer> = {}): Offer => ({ supplier, supplierCode: `SUP-${supplier.toUpperCase()}`, unitPrice, eligible: true, valid: true, ...extra });
const A = o("a", 1200);
const B = o("b", 1350);
const C = o("c", 1450);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cmp = (extra: Record<string, unknown> = {}): any => ({ status: "best", best: A, selected: A, offers: [A, B, C], tie: [], validCount: 3, selectable: true, priceDifference: 0, ...extra });

test("line state: from the comparison; non-Price-Book lines are a rate, or unpriced without a price", () => {
  assert.equal(lineSupplierState({ supplierComparison: cmp(), unitPrice: 1200, total: 12000, materialItemKey: "k" }), "best");
  assert.equal(lineSupplierState({ supplierComparison: cmp({ status: "manual", selected: B }), unitPrice: 1350, total: 13500, materialItemKey: "k" }), "manual");
  assert.equal(lineSupplierState({ supplierComparison: null, unitPrice: 440, total: 13200, materialItemKey: null }), "rate");
  assert.equal(lineSupplierState({ supplierComparison: null, unitPrice: null, total: null, materialItemKey: null }), "unpriced");
});

test("offer rows: best, manually selected, higher, tie, not valid, not eligible - the selected supplier is never labelled best", () => {
  const manual = cmp({ status: "manual", selected: B, priceDifference: 150 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s = (offer: any, c = manual) => offerRowState(offer, c);
  assert.equal(s(A), "best");
  assert.equal(s(B), "selected");
  assert.equal(s(C), "higher");
  assert.equal(s(o("d", 900, { valid: false })), "not-valid");
  assert.equal(s(o("e", 500, { eligible: false, valid: false })), "not-eligible");
  const tie = cmp({ tie: ["SUP-G"] });
  assert.equal(offerRowState(o("g", 1200) as never, tie), "tie");
  assert.equal(differenceFromBest(B as never, manual), 150);
  assert.equal(differenceFromBest(A as never, manual), 0);
});

test("choosing a supplier: pricing role, current revision, a selectable line with a valid offer", () => {
  const line = { supplierComparison: cmp() };
  assert.equal(canChooseSupplier(line as never, { canSelect: true, locked: false }), true);
  assert.equal(canChooseSupplier(line as never, { canSelect: false, locked: false }), false);
  assert.equal(canChooseSupplier(line as never, { canSelect: true, locked: true }), false);
  assert.equal(canChooseSupplier({ supplierComparison: cmp({ selectable: false }) } as never, { canSelect: true, locked: false }), false);
  assert.equal(canChooseSupplier({ supplierComparison: cmp({ validCount: 0 }) } as never, { canSelect: true, locked: false }), false);
  assert.equal(canChooseSupplier({ supplierComparison: null } as never, { canSelect: true, locked: false }), false);
});
