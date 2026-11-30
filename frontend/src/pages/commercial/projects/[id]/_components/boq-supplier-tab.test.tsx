import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import { SystemAccessContext } from "@/context/SystemAccessContext";
import BoqTab from "./boq-tab";
import { BoqLine, CommercialProject, CommercialRevision, SupplierOffer } from "@/types/commercial";

// Supplier-aware BOQ tab: Best Price vs selected supplier per line, the costing summary, the comparison
// drawer, Select (with the shown price, so the server can refuse a moved price) and Reset to Best Price.
// Only the network seam is mocked; the API decides everything shown here.
const privateRequestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => privateRequestMock }));
vi.mock("../../../_shared/recalcNotice", () => ({ notifyRecalculated: vi.fn(), newRequestId: () => "req-1" }));

const offer = (supplier: string, unitPrice: number, extra: Partial<SupplierOffer> = {}): SupplierOffer => ({
  supplier, supplierCode: `SUP-${supplier.toUpperCase()}`, supplierName: `Supplier ${supplier.toUpperCase()}`, supplierStatus: "Approved", unitPrice, currency: "EGP", foreignPrice: null, fxRate: null, unit: null,
  availability: "In stock", leadTimeDays: null, minQuantity: null, checkedAt: "2026-11-20T00:00:00Z", validUntil: "2026-12-31T00:00:00Z", stale: false, staleReason: null, eligible: true, valid: true, issues: [], ...extra,
});
const A = offer("a", 1200);
const B = offer("b", 1350);
const C = offer("c", 1450);
const E = offer("e", 900, { supplierStatus: "Suspended", eligible: false, valid: false, issues: ["supplier is Suspended"] });

const baseLine = (o: Partial<BoqLine>): BoqLine => ({
  lineNo: 1, component: "PV Modules", description: "JinkoSolar JKM475M-7RL3", materialItemKey: "JinkoSolar | JKM475M-7RL3 | 475W", unit: "pcs", qty: 10, unitPrice: 1200, total: 12000, costGroup: "Equipment",
  source: "auto", autoQty: null, autoUnitPrice: null, flag: null, notes: "", priceSource: "supplier", supplierCode: "SUP-A", supplierName: "Supplier A", orderedQty: 0, ...o,
});
const comparison = (o: Record<string, unknown> = {}) => ({
  version: "v", materialItemKey: "JinkoSolar | JKM475M-7RL3 | 475W", status: "best", best: A, selected: A, offers: [A, B, C, E], tie: [], validCount: 3, selectable: true, notSelectableReason: null, priceDifference: 0, notice: null, selection: null, ...o,
});
const summary = { items: 3, materialLines: 2, materialQty: 11, bestPriceTotal: 42000, selectedTotal: 43500, bestPriceSavings: 3500, manualOverrideCost: 1500, manualCount: 1, missingSupplierPriceCount: 1, unpricedCount: 0, reviewCount: 0, invalidSelectionCount: 0, tieCount: 0, comparedCount: 1, multiOfferCount: 1, fullyPriced: true };

const project = { _id: "p1", projectCode: "P-1", currency: "EGP", category: "On-Grid C&I", outcome: "Open" } as unknown as CommercialProject;
const revision = (lines: BoqLine[], extra: Record<string, unknown> = {}) =>
  ({ _id: "r1", revisionNumber: 1, isCurrent: true, status: "Calculated", engineeringInput: { kWp: 30 }, boqLines: lines, boqTotal: 43500, supplierSummary: summary, lastCalculatedAt: "2026-11-29T10:00:00Z", ...extra }) as unknown as CommercialRevision;

function renderTab(rev: CommercialRevision, role = "md") {
  const onChanged = vi.fn();
  render(
    <MantineProvider>
      <LanguageProvider>
        <SystemAccessContext.Provider value={{ systems: { COMMERCIAL: { role } } as never, loading: false, error: "", reFetch: () => {} }}>
          <BoqTab project={project} revision={rev} onChanged={onChanged} />
        </SystemAccessContext.Provider>
      </LanguageProvider>
    </MantineProvider>
  );
  return { onChanged };
}

beforeEach(() => {
  privateRequestMock.mockReset();
  privateRequestMock.mockResolvedValue({ data: [] });
});
afterEach(() => cleanup());

describe("Supplier-aware BOQ tab", () => {
  it("shows Best Price and the selected supplier separately, with the costing summary", () => {
    renderTab(revision([baseLine({ supplierComparison: comparison() as never })]));
    expect(screen.getByTestId("boq-supplier-summary")).toBeTruthy();
    expect(screen.getByTestId("summary-best-total").textContent).toContain("42,000");
    expect(screen.getByTestId("summary-selected-total").textContent).toContain("43,500");
    expect(screen.getByTestId("summary-override-cost").textContent).toContain("+1,500");
    const best = screen.getByTestId("boq-line-best");
    expect(best.textContent).toContain("1,200");
    expect(best.textContent).toContain("SUP-A");
    expect(screen.getByTestId("boq-line-supplier-state").textContent).toBe("Best price");
    expect(screen.getByTestId("boq-compare-suppliers").textContent).toContain("Compare 4 offers");
  });

  it("a manual override: Best Price kept (A), selected B, +150 per unit, Manual badge", () => {
    const line = baseLine({ unitPrice: 1350, total: 13500, supplierCode: "SUP-B", supplierName: "Supplier B", supplierComparison: comparison({ status: "manual", selected: B, priceDifference: 150, selection: { mode: "manual", supplier: "b", supplierCode: "SUP-B" } }) as never });
    renderTab(revision([line]));
    expect(screen.getByTestId("boq-line-best").textContent).toContain("SUP-A");
    expect(screen.getByTestId("boq-line-supplier").textContent).toContain("SUP-B");
    expect(screen.getByTestId("boq-line-supplier-state").textContent).toBe("Manual selection");
    expect(screen.getByTestId("boq-line-difference").textContent).toContain("+150");
    expect(screen.getByTestId("boq-line-total").textContent).toContain("13,500");
  });

  it("the comparison drawer selects a supplier with the price it shows, and resets to Best Price", async () => {
    privateRequestMock.mockImplementation(async (req: { url: string; method?: string }) => (req.method === "PATCH" ? { data: {}, message: "ok" } : { data: [] }));
    const { onChanged } = renderTab(revision([baseLine({ supplierComparison: comparison() as never })]));
    fireEvent.click(screen.getByTestId("boq-compare-suppliers"));
    const table = await screen.findByTestId("comparison-table");
    expect(within(table).getByTestId("offer-SUP-E").textContent).toContain("Supplier not eligible");
    expect(within(table).queryByTestId("select-offer-SUP-E")).toBeNull();
    expect(within(table).queryByTestId("select-offer-SUP-A")).toBeNull();
    fireEvent.click(within(table).getByTestId("select-offer-SUP-B"));
    await waitFor(() => expect(privateRequestMock.mock.calls.some((c) => c[0].method === "PATCH")).toBe(true));
    const call = privateRequestMock.mock.calls.find((c) => c[0].method === "PATCH")![0];
    expect(call.url).toBe("commercial/revisions/r1/boq-lines/PV%20Modules/supplier");
    expect(call.data).toEqual({ supplierId: "b", expectedUnitPrice: 1350 });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("Reset to Best Price sends supplierId null", async () => {
    privateRequestMock.mockImplementation(async (req: { method?: string }) => (req.method === "PATCH" ? { data: {} } : { data: [] }));
    const line = baseLine({ unitPrice: 1350, total: 13500, supplierCode: "SUP-B", supplierComparison: comparison({ status: "manual", selected: B, priceDifference: 150, selection: { mode: "manual", supplier: "b", supplierCode: "SUP-B", selectedByName: "Omar" } }) as never });
    renderTab(revision([line]));
    fireEvent.click(screen.getByTestId("boq-compare-suppliers"));
    fireEvent.click(await screen.findByTestId("reset-best-price"));
    await waitFor(() => expect(privateRequestMock.mock.calls.some((c) => c[0].method === "PATCH")).toBe(true));
    expect(privateRequestMock.mock.calls.find((c) => c[0].method === "PATCH")![0].data).toEqual({ supplierId: null });
  });

  it("an invalid manual selection is shown, and a line with no supplier offer says so", () => {
    const invalid = baseLine({ supplierComparison: comparison({ status: "selection-invalid", selection: { mode: "manual", supplier: "b", supplierCode: "SUP-B", invalidReason: "SUP-B's offer is no longer valid: supplier is Suspended." } }) as never });
    const noOffer = baseLine({ component: "AC Circuit Breaker", materialItemKey: "Local | MCB 50 A |", priceSource: "reference", supplierCode: null, supplierComparison: comparison({ status: "reference", best: null, selected: null, offers: [], validCount: 0, selectable: false }) as never });
    renderTab(revision([invalid, noOffer]));
    expect(screen.getByTestId("boq-invalid-selection").textContent).toContain("Suspended");
    expect(screen.getAllByTestId("boq-line-supplier-state").map((n) => n.textContent)).toEqual(["Selection invalid", "No supplier price available"]);
  });

  it("30 Nov (B3): the Technical Engineer sees costs and the supplier comparison, and may change the supplier (cost editor)", () => {
    renderTab(revision([baseLine({ supplierComparison: comparison() as never })]), "technical");
    expect(screen.getByTestId("boq-line-best").textContent).toContain("1,200");
    expect(screen.getByTestId("boq-line-total").textContent).toContain("12,000");
    expect(screen.getByTestId("boq-compare-suppliers").getAttribute("data-variant")).toBe("light");
  });

  it("a role without cost access (Procurement) gets the technical BOQ: no prices, no suppliers' offers, no summary", () => {
    const line = baseLine({ unitPrice: null, total: null, priceSource: null, supplierCode: null, supplierName: null, supplierComparison: null });
    renderTab(revision([line], { boqTotal: undefined, supplierSummary: undefined }), "procurement");
    expect(screen.queryByTestId("boq-supplier-summary")).toBeNull();
    expect(screen.queryByText("Best price")).toBeNull();
    expect(screen.queryByTestId("boq-compare-suppliers")).toBeNull();
    expect(screen.queryByTestId("boq-total")).toBeNull();
  });
});
