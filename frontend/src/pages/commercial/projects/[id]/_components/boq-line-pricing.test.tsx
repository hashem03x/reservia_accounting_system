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
    expect(screen.queryByText("Unit selling price")).toBeNull();
    fireEvent.change(screen.getByTestId("boq-line-category-addition"), { target: { value: "10" } });
    fireEvent.change(screen.getByTestId("boq-line-discount"), { target: { value: "5" } });
    fireEvent.click(screen.getByTestId("boq-save-line-pricing"));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    const call = privateRequestMock.mock.calls.find((c) => String(c[0].url).endsWith("/line-pricing"));
    expect(call?.[0]).toMatchObject({ url: "commercial/revisions/r1/line-pricing", method: "PATCH", data: { lines: [{ component: "PV Modules", categoryAdditionPct: 0.1, discountPct: 0.05 }] } });
  });

  it("Marketing views the percentages read-only (no save)", () => {
    renderTab(revision([line({})]), "marketing");
    expect((screen.getByTestId("boq-line-discount") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByTestId("boq-save-line-pricing")).toBeNull();
  });
});
