import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import { SystemAccessContext } from "@/context/SystemAccessContext";
import BoqTab from "./boq-tab";
import { BoqLine, CommercialProject, CommercialRevision } from "@/types/commercial";

// Part A3 (30 Nov 2026): category addition % and discount % on each BOQ line, the selling columns and
// the price summary under the BOQ (selling roles only - never the Technical Engineer). Only the network
// seam is mocked.
const privateRequestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => privateRequestMock }));
vi.mock("../../../_shared/recalcNotice", () => ({ notifyRecalculated: vi.fn(), newRequestId: () => "req-1" }));

const line = (o: Partial<BoqLine>): BoqLine => ({
  lineNo: 1, component: "PV Modules", description: "Jinko", materialItemKey: null, unit: "pcs", qty: 10, unitPrice: 1000, total: 10000, costGroup: "Equipment",
  source: "auto", autoQty: null, autoUnitPrice: null, flag: null, notes: "", orderedQty: 0, categoryAdditionPct: 0.19, discountPct: 0, unitSellingPrice: 1479.29, lineSellingTotal: 14792.9, belowCost: false, ...o,
});
const pricing = { cogs: 12000, netExclVat: 16000, vatPct: 0.14, vatAmt: 2240, grossInclVat: 18240, perKwpExclVat: 533.33, perKwpInclVat: 608, grossProfit: 3500, grossProfitPct: 0.22, operatingProfit: 2000, operatingProfitPct: 0.125, categoryAdditionAmt: 2000, categoryAdditionPct: 0.17, discountAmt: 300, discountPct: 0.02 };
const project = { _id: "p1", projectCode: "P-1", currency: "EGP", category: "On-Grid C&I", outcome: "Open" } as unknown as CommercialProject;
const revision = (lines: BoqLine[], extra: Record<string, unknown> = {}) =>
  ({ _id: "r1", revisionNumber: 1, isCurrent: true, status: "Calculated", engineeringInput: {}, boqLines: lines, boqTotal: 12000, pricing, lastCalculatedAt: "2026-11-29T10:00:00Z", ...extra }) as unknown as CommercialRevision;

function renderTab(rev: CommercialRevision, role: string) {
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

describe("BOQ per-line pricing (Part A3)", () => {
  it("selling roles see the line selling figures, a below-cost flag and the price summary", () => {
    renderTab(revision([line({}), line({ component: "Inverter", lineNo: 2, total: 2000, discountPct: 0.5, lineSellingTotal: 1300, belowCost: true })]), "sales");
    expect(screen.getAllByTestId("boq-line-selling-total")[0].textContent).toContain("14,792.9");
    expect(screen.getByTestId("boq-line-below-cost")).toBeTruthy();
    expect(screen.getByTestId("boq-price-summary").textContent).toContain("16,000");
    expect(screen.getByTestId("boq-below-cost").textContent).toContain("Inverter");
    expect((screen.getAllByTestId("boq-line-category-addition")[0] as HTMLInputElement).value).toBe("19%");
  });

  it("the Technical Engineer edits the percentages but sees no selling price or summary; saving sends fractions to line-pricing", async () => {
    privateRequestMock.mockImplementation(async (req: { url: string }) => (req.url.endsWith("/line-pricing") ? { message: "1 BOQ line(s) re-priced.", data: {} } : { data: [] }));
    const { onChanged } = renderTab(revision([line({ unitSellingPrice: undefined, lineSellingTotal: undefined, belowCost: undefined })], { pricing: { categoryAdditionPct: 0.19, discountPct: 0 } }), "technical");
    expect(screen.queryByTestId("boq-line-selling-total")).toBeNull();
    expect(screen.queryByTestId("boq-price-summary")).toBeNull();
    expect(screen.queryByText("Price after discount")).toBeNull();
    expect(screen.queryByText("Price after category addition")).toBeNull();
    expect(screen.queryByTestId("boq-line-after-category-addition")).toBeNull();
    fireEvent.change(screen.getByTestId("boq-line-category-addition"), { target: { value: "10" } });
    fireEvent.change(screen.getByTestId("boq-line-discount"), { target: { value: "5" } });
    fireEvent.click(screen.getByTestId("boq-save-line-pricing"));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    const call = privateRequestMock.mock.calls.find((c) => String(c[0].url).endsWith("/line-pricing"));
    expect(call?.[0]).toMatchObject({ url: "commercial/revisions/r1/line-pricing", method: "PATCH", data: { lines: [{ component: "PV Modules", categoryAdditionPct: 0.1, discountPct: 0.05 }] } });
  });

  it("1 Dec 2026: the two selling columns - price after category addition, then after discount (final); an old line derives the first from its discount", () => {
    renderTab(revision([line({ discountPct: 0.1, lineSellingTotal: 13313.61, unitSellingPrice: 1331.361, lineAfterCategoryAddition: 14792.9, unitAfterCategoryAddition: 1479.29 }), line({ component: "Inverter", lineNo: 2, discountPct: 0.2, lineSellingTotal: 800, unitSellingPrice: 80 })]), "md");
    expect(screen.getByText("Price after category addition")).toBeTruthy();
    expect(screen.getByText("Price after discount")).toBeTruthy();
    const ca = screen.getAllByTestId("boq-line-after-category-addition");
    const fin = screen.getAllByTestId("boq-line-selling-total");
    expect(ca[0].textContent).toContain("14,792.9");
    expect(fin[0].textContent).toContain("13,313.61");
    expect(ca[1].textContent).toContain("1,000"); // 800 / (1 - 20%)
    expect(fin[1].textContent).toContain("800");
    expect(screen.getByTestId("boq-after-category-addition-total").textContent).toContain("15,792.9");
  });

  it("2 Dec 2026: an unsaved discount is previewed on the LINE COST (not the marked-up price), in the selling and Final Line Total columns; Recalculate waits until it is saved or discarded", () => {
    renderTab(revision([line({ lineAfterCategoryAddition: 14792.9 })]), "md");
    // Final Line Total = line total + category addition - discount = 10,000 + 19% x 10,000 - 0
    expect(screen.getByTestId("boq-line-final-total").textContent).toContain("11,900");
    fireEvent.change(screen.getByTestId("boq-line-discount"), { target: { value: "10" } });
    // 10% of the 10,000 line cost comes off: 14,792.9 - 1,000 (never 10% of the marked-up 14,792.9)
    expect(screen.getByTestId("boq-line-selling-total").textContent).toContain("13,792.9");
    expect(screen.getByTestId("boq-line-final-total").textContent).toContain("10,900");
    expect(screen.getByTestId("boq-final-lines-total").textContent).toContain("10,900");
    expect(screen.getByTestId("boq-line-after-category-addition").textContent).toContain("14,792.9");
    expect(screen.getByTestId("boq-line-selling-unsaved")).toBeTruthy();
    expect((screen.getByTestId("boq-recalculate") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("boq-discard-line-pricing"));
    expect(screen.getByTestId("boq-line-selling-total").textContent).toContain("14,792.9");
    expect((screen.getByTestId("boq-recalculate") as HTMLButtonElement).disabled).toBe(false);
  });

  it("1 Dec 2026: Add BOQ line (BOQ editors only); added lines get Edit / Remove and are edited there, not inline; the DC breaker gets the Price Book picker", async () => {
    const added = line({ component: "Monitoring dongle", lineNo: "M1" as never, source: "manual", manualLineId: "m1", qty: 2, unitPrice: 1500, total: 3000 });
    const dc = line({ component: "DC Circuit Breaker", lineNo: "7.1" as never, qty: null as never, unitPrice: null as never, total: null as never, lineSellingTotal: null as never, flag: "Manual entry required" });
    const rev = revision([line({}), dc, added], { manualLines: [{ _id: "m1", component: "Monitoring dongle", unit: "pcs", qty: 2, unitPrice: 1500 }] });
    renderTab(rev, "md");
    expect(screen.getByTestId("boq-add-line")).toBeTruthy();
    expect(screen.getByTestId("boq-manual-line-edit")).toBeTruthy();
    expect(screen.getByTestId("boq-manual-line-remove")).toBeTruthy();
    expect(screen.getByTestId("boq-dc-breaker-choose").textContent).toContain("Choose Price Book item");
    const row = screen.getByTestId("boq-line-Monitoring dongle");
    expect((row.querySelector("input") as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("boq-add-line"));
    await waitFor(() => expect(screen.getByTestId("boq-line-modal")).toBeTruthy());
    cleanup();
    renderTab(rev, "sales");
    expect(screen.queryByTestId("boq-add-line")).toBeNull();
    expect(screen.queryByTestId("boq-manual-line-edit")).toBeNull();
    expect(screen.queryByTestId("boq-dc-breaker-choose")).toBeNull();
  });

  it("Marketing views the percentages read-only (no save)", () => {
    renderTab(revision([line({})]), "marketing");
    expect((screen.getByTestId("boq-line-discount") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByTestId("boq-save-line-pricing")).toBeNull();
  });
});
