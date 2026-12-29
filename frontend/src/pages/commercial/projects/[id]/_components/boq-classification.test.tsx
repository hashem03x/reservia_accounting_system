import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import { SystemAccessContext } from "@/context/SystemAccessContext";
import BoqTab from "./boq-tab";
import BoqLineModal, { BoqLineModalMode } from "./boq-line-modal";
import { BoqLine, CommercialProject, CommercialRevision } from "@/types/commercial";

// Included / Optional / Excluded lines on the BOQ tab. Only the network seam is mocked.
const requestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => requestMock }));
vi.mock("../../../_shared/recalcNotice", () => ({ notifyRecalculated: vi.fn(), newRequestId: () => "req-1" }));
vi.mock("./gp-adjustment-card", () => ({ default: () => null }));

const project = { _id: "p1", projectCode: "SLT-1", currency: "EGP", category: "Solar Lighting", outcome: "Open" } as unknown as CommercialProject;
const line = (component: string, total: number, o: Partial<BoqLine> = {}): BoqLine =>
  ({ lineNo: component, component, description: "", materialItemKey: null, unit: "pc", qty: 1, unitPrice: total, total, netTotal: total, finalLineTotal: total, costGroup: "Manual", source: "manual", manualLineId: component, section: "lights", flag: null, notes: "", ...o }) as BoqLine;
const amounts = (net: number) => ({ netExclVat: net, vatAmt: net * 0.14, grossInclVat: net * 1.14 });
const offerTotals = { base: amounts(750000), optional: amounts(75000), withAllOptions: amounts(825000), counts: { included: 1, optional: 1, excluded: 1 } };
const MIXED = [line("Lamp", 1000), line("Pole", 300, { classification: "optional" }), line("Crane", 50, { classification: "excluded" })];
const revision = (lines: BoqLine[], extra: Record<string, unknown> = {}) =>
  ({
    _id: "r1", revisionNumber: 1, isCurrent: true, status: "Calculated", engineeringMode: "basic", engineeringInput: {}, engineeringResult: {},
    boqLines: lines, boqTotal: 1000, pricing: { netExclVat: 750000, cogs: 1000 }, manualLines: [], updatedAt: "2026-12-29T10:00:00Z", ...extra,
  }) as unknown as CommercialRevision;

function wrap(rev: CommercialRevision, role = "md") {
  return render(
    <MantineProvider>
      <LanguageProvider>
        <SystemAccessContext.Provider value={{ systems: { COMMERCIAL: { role } } as never, loading: false, error: "", reFetch: () => {} }}>
          <BoqTab project={project} revision={rev} onChanged={vi.fn()} />
        </SystemAccessContext.Provider>
      </LanguageProvider>
    </MantineProvider>
  );
}
const n = (v: number) => v.toLocaleString(); // the money format follows the machine locale
const controls = () => screen.queryAllByTestId("boq-line-classification") as HTMLButtonElement[];
const patches = () => requestMock.mock.calls.filter(([c]) => String(c.url).endsWith("/classification"));
const choose = async (kind: string) => {
  fireEvent.click(controls()[0]);
  fireEvent.click(await screen.findByTestId(`boq-class-${kind}`));
};

beforeEach(() => {
  requestMock.mockReset();
  requestMock.mockResolvedValue({ data: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("BOQ line classification", () => {
  it("labels optional and excluded lines in words and totals the included ones only", () => {
    wrap(revision(MIXED, { offerTotals }));
    expect(screen.getAllByTestId("boq-line-class").map((e) => e.textContent)).toEqual(["Optional - priced separately", "Excluded - not offered"]);
    for (const id of ["boq-final-lines-total", "boq-subtotal-final-main-lights"]) expect(screen.getByTestId(id).textContent).toContain(n(1000));
    expect(screen.getByTestId("boq-final-lines-total").textContent).not.toContain(n(1350));
    expect(screen.getByTestId("offer-totals-base").textContent).toContain(n(855000));
    expect(screen.getByTestId("offer-totals-all").textContent).toContain(n(825000));
    expect(screen.getByTestId("offer-totals-excluded").textContent).toMatch(/1$/);
  });

  it("keeps the summary as before without offer totals", () => {
    wrap(revision([line("Lamp", 1000)]));
    expect(screen.queryByTestId("offer-totals")).toBeNull();
    expect(screen.queryByTestId("boq-line-class")).toBeNull();
    expect(controls()).toHaveLength(1);
  });

  it("saves a choice with the line's scope", async () => {
    wrap(revision([line("Lamp", 1000)]));
    await choose("optional");
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0][0]).toMatchObject({ url: "commercial/revisions/r1/boq-lines/Lamp/classification", method: "PATCH", data: { classification: "optional", scopeKey: "main" } });
  });

  it("asks before excluding", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    wrap(revision([line("Lamp", 1000)]));
    await choose("excluded");
    expect(confirm).toHaveBeenCalledOnce();
    expect(patches()).toHaveLength(0);
  });

  it("is disabled with a reason for locked, by-client and ordered lines", () => {
    wrap(revision([line("Valve", 10, { locked: true }), line("Roof", 0, { byClient: true }), line("Pump", 10, { orderedQty: 1 })]));
    expect(controls().map((c) => c.disabled)).toEqual([true, true, true]);
    for (const reason of ["Safety item - always included", "Done by the client", "Already in a purchase request"]) expect(screen.getByText(reason)).toBeTruthy();
  });

  it("shows no control and no new money to a role without edit or selling access", () => {
    wrap(revision(MIXED.map((l) => ({ ...l, unitPrice: undefined, total: undefined }) as unknown as BoqLine)), "procurement");
    expect(controls()).toHaveLength(0);
    expect(screen.queryByTestId("offer-totals")).toBeNull();
    expect(screen.getAllByTestId("boq-line-class")).toHaveLength(2);
  });
});

describe("BOQ line form", () => {
  it("sends the line's classification when it is saved", async () => {
    const stored = { _id: "m1", component: "Pole", unit: "pc", qty: 4, section: "poles", customerDescription: "Steel pole", classification: "optional" };
    render(
      <MantineProvider>
        <LanguageProvider>
          <BoqLineModal opened onClose={vi.fn()} mode={{ kind: "edit", line: stored } as BoqLineModalMode} projectId="p1" revisionId="r1" category="Solar Lighting" currency="EGP" canTypeCost onSaved={vi.fn()} />
        </LanguageProvider>
      </MantineProvider>
    );
    fireEvent.click(screen.getByTestId("boq-line-save"));
    await waitFor(() => expect(requestMock.mock.calls.some(([c]) => String(c.url).endsWith("/manual-lines/m1"))).toBe(true));
    const call = requestMock.mock.calls.find(([c]) => String(c.url).endsWith("/manual-lines/m1"));
    expect(call![0].data).toMatchObject({ classification: "optional" });
  });
});
