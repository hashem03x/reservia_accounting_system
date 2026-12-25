import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import { SystemAccessContext } from "@/context/SystemAccessContext";
import BoqTab from "./boq-tab";
import BoqLineModal, { BoqLineModalMode } from "./boq-line-modal";
import BoqTemplateModal from "./boq-template-modal";
import { BoqLine, CommercialProject, CommercialRevision } from "@/types/commercial";

// DE-CR-CAT-01 Rev 03, section 5: a BOQ made of hand-typed lines only, the line form of table 5.2 and the
// template grid. Only the network seam is mocked.
const requestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => requestMock }));
vi.mock("../../../_shared/recalcNotice", () => ({ notifyRecalculated: vi.fn(), newRequestId: () => "req-1" }));

const project = { _id: "p1", projectCode: "SLT-1", currency: "EGP", category: "Solar Lighting", outcome: "Open" } as unknown as CommercialProject;
const manual = (o: Partial<BoqLine>): BoqLine =>
  ({ lineNo: "M1", component: "Solar light", description: "", materialItemKey: null, unit: "pc", qty: 47, unitPrice: null, total: null, costGroup: "Manual", source: "manual", manualLineId: "m1", section: "lights", flag: null, notes: "", ...o }) as BoqLine;
const revision = (lines: BoqLine[]) =>
  ({
    _id: "r1", revisionNumber: 1, isCurrent: true, status: "Calculated", engineeringMode: "basic", engineeringInput: {}, engineeringResult: {},
    boqLines: lines, boqTotal: 0, pricing: { netExclVat: 0, cogs: 0 }, manualLines: lines.map((l) => ({ _id: l.manualLineId, component: l.component, unit: l.unit, qty: l.qty })),
    updatedAt: "2026-12-25T10:00:00Z",
  }) as unknown as CommercialRevision;

function wrap(node: React.ReactNode, role = "md") {
  return render(
    <MantineProvider>
      <LanguageProvider>
        <SystemAccessContext.Provider value={{ systems: { COMMERCIAL: { role } } as never, loading: false, error: "", reFetch: () => {} }}>{node}</SystemAccessContext.Provider>
      </LanguageProvider>
    </MantineProvider>
  );
}
const lineModal = (mode: BoqLineModalMode, canTypeCost = true) =>
  wrap(<BoqLineModal opened onClose={vi.fn()} mode={mode} projectId="p1" revisionId={null} category="Solar Lighting" currency="EGP" canTypeCost={canTypeCost} onSaved={vi.fn()} />);
const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
const calls = (end: string) => requestMock.mock.calls.filter(([c]) => String(c.url).endsWith(end));

beforeEach(() => {
  requestMock.mockReset();
  requestMock.mockResolvedValue({ data: [] });
});
afterEach(() => cleanup());

describe("BOQ tab with manual lines only", () => {
  it("groups by section, shows Price needed and never a zero price", async () => {
    wrap(<BoqTab project={project} revision={revision([manual({})])} onChanged={vi.fn()} onAddEngineering={vi.fn()} />);
    expect(screen.getByTestId("boq-section-main-lights").textContent).toContain("Light equipment");
    expect(screen.getByTestId("boq-line-status").textContent).toBe("Price needed");
    expect(screen.queryByTestId("boq-price-summary")).toBeNull();
    for (const id of ["boq-total", "boq-final-lines-total", "boq-subtotal-final-main-lights"]) expect(screen.getByTestId(id).textContent).toBe("-");
    for (const id of ["boq-manual-line-edit", "boq-add-line", "boq-load-template", "boq-add-engineering"]) expect(screen.getByTestId(id)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More actions for Solar light" }));
    for (const id of ["boq-manual-line-copy", "boq-manual-line-up", "boq-manual-line-down", "boq-manual-line-remove"]) expect(await screen.findByTestId(id)).toBeTruthy();
    expect(screen.queryByTestId("boq-line-remove")).toBeNull();
  });

  it("does not repeat the item name as the description of a generated lighting line", () => {
    const generated = (component: string, description: string) => manual({ component, description, source: "auto", manualLineId: undefined });
    wrap(<BoqTab project={project} revision={revision([generated("Site survey", " site SURVEY "), generated("Pole", "Steel pole, 8 m")])} onChanged={vi.fn()} />);
    expect(screen.getAllByTestId("boq-line-description").map((e) => e.textContent)).toEqual(["Steel pole, 8 m"]);
  });

  it("a PV scope's generated lines come first, with no Other heading or section subtotal", () => {
    const pvProject = { ...project, category: "On-Grid C&I" } as CommercialProject;
    const generated = (component: string) => manual({ component, source: "auto", manualLineId: undefined, section: undefined });
    const lines = [manual({ component: "Crane", section: "installation" }), generated("PV module"), generated("Inverter"), manual({ component: "Light", scopeKey: "lighting", manualLineId: "m2" })];
    const combined = { ...revision(lines), extraScopes: [{ key: "lighting", category: "Solar Lighting" }] } as unknown as CommercialRevision;
    wrap(<BoqTab project={pvProject} revision={combined} onChanged={vi.fn()} />);
    expect(screen.getByTestId("boq-scope-main")).toBeTruthy();
    expect(screen.queryByTestId("boq-section-main-other")).toBeNull();
    expect(screen.queryByTestId("boq-subtotal-main-other")).toBeNull();
    expect(screen.getByTestId("boq-subtotal-main-installation")).toBeTruthy();
    expect(screen.getByTestId("boq-section-lighting-lights")).toBeTruthy();
    const rows = Array.from(document.querySelectorAll("tbody tr[data-testid]"), (r) => r.getAttribute("data-testid"));
    expect(rows.filter((id) => /^boq-(line|section)-/.test(id!))).toEqual(["boq-line-PV module", "boq-line-Inverter", "boq-section-main-installation", "boq-line-Crane", "boq-section-lighting-lights", "boq-line-Light"]);
  });

  it("an empty BOQ offers the ways to add lines", () => {
    wrap(<BoqTab project={project} revision={revision([])} onChanged={vi.fn()} onAddEngineering={vi.fn()} />);
    expect(screen.getByText("No BOQ lines yet.")).toBeTruthy();
    expect(screen.getByTestId("boq-add-line")).toBeTruthy();
    expect(screen.getByTestId("boq-load-template")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/NaN|undefined/);
  });

  it("a role without cost access gets no cost, price status or price summary", () => {
    wrap(<BoqTab project={project} revision={revision([manual({ unitPrice: undefined, total: undefined })])} onChanged={vi.fn()} />, "procurement");
    expect(screen.queryByTestId("boq-line-status")).toBeNull();
    expect(screen.queryByTestId("boq-total")).toBeNull();
    expect(screen.queryByTestId("boq-manual-line-price-book")).toBeNull();
  });
});

describe("BOQ line form", () => {
  it("requires the fields of table 5.2", () => {
    lineModal({ kind: "add" });
    fireEvent.click(screen.getByTestId("boq-line-save"));
    for (const message of ["Enter the item name.", "Choose the section.", "Enter the customer description.", "Quantity must be above 0."]) expect(screen.getByText(message)).toBeTruthy();
    expect(calls("/manual-lines")).toHaveLength(0);
  });

  it("whole numbers for pieces, and a 0 cost needs a reason", () => {
    lineModal({ kind: "add" });
    type("boq-line-qty", "2.5");
    type("boq-line-unit-cost", "0");
    fireEvent.click(screen.getByTestId("boq-line-save"));
    expect(screen.getByText("Whole numbers only for pc and set.")).toBeTruthy();
    expect(screen.getByText("A cost of 0 needs a reason.")).toBeTruthy();
  });

  it("a client line hides the cost, supplier and Price Book fields", () => {
    lineModal({ kind: "add" });
    expect(screen.getByTestId("boq-line-quote-valid")).toBeTruthy();
    fireEvent.click(screen.getByTestId("boq-line-by-client"));
    for (const id of ["boq-line-unit-cost", "boq-line-vat", "boq-line-item", "boq-line-supplier-name", "boq-line-quote-valid"]) expect(screen.queryByTestId(id)).toBeNull();
  });

  it("saves a line with a blank cost, creating revision 1 through the project", async () => {
    lineModal({
      kind: "edit",
      line: { _id: "m1", component: "Pole", unit: "pc", qty: 47, section: "poles", customerDescription: "Steel pole, 8 m" },
    } as BoqLineModalMode);
    fireEvent.click(screen.getByTestId("boq-line-save"));
    await waitFor(() => expect(calls("/manual-lines/m1")).toHaveLength(1));
    expect(calls("/manual-lines/m1")[0][0].data).toMatchObject({ component: "Pole", section: "poles", qty: 47, unitPrice: null, showToCustomer: true });
  });
});

describe("BOQ template grid", () => {
  it("adds only the rows given a quantity and leaves a blank cost blank", async () => {
    requestMock.mockImplementation(async (req: { url: string }) =>
      req.url.endsWith("/boq-template")
        ? {
            data: {
              sections: [{ key: "lights", en: "Light equipment", ar: "" }],
              lines: [
                { templateCode: "LB-06", section: "lights", component: "Solar light", unit: "pc", unitCost: null },
                { templateCode: "LB-09", section: "lights", component: "Cable", unit: "m", unitCost: 40 },
              ],
            },
          }
        : { data: { added: 1, rejected: [] } }
    );
    const onSaved = vi.fn();
    wrap(<BoqTemplateModal opened onClose={vi.fn()} projectId="p1" canTypeCost onSaved={onSaved} />);
    await screen.findByTestId("template-qty-LB-06");
    type("template-qty-LB-06", "47");
    fireEvent.click(screen.getByTestId("template-save"));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const { lines } = calls("/manual-lines/bulk")[0][0].data;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ templateCode: "LB-06", qty: 47, unit: "pc" });
    expect(lines[0]).not.toHaveProperty("unitPrice");
  });
});
