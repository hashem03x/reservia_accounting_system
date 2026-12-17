import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import OptionSwitcher, { capacityLabel } from "./option-switcher";
import { ExecutiveReviewPanel, OptionTierPanel } from "./option-set-approval";
import ErrorWithItemLinks, { materialsLinkFor } from "../../../_shared/ErrorWithItemLinks";
import { withOptionParam } from "../../../_shared/optionView";
import { CommercialProject, CommercialRevision, CommercialRevisionOption } from "@/types/commercial";

// Developer Note Rev 01 (17 Dec 2026) - Part B (P1, P2, P3, P4, P5, P6) and P9, UI side. The one
// network seam (usePrivateRequest) is mocked; the server's own rules are covered by the backend
// test optionsDevNoteRev01.test.js.
const privateRequestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => privateRequestMock }));

const opt = (key: "A" | "B" | "C", extra: Partial<CommercialRevisionOption> = {}): CommercialRevisionOption => ({
  key,
  name: { A: "Essential", B: "Plus", C: "Max" }[key],
  isRecommended: false,
  engineeringInput: {},
  engineeringResult: {},
  boqLines: [],
  boqTotal: 100000,
  pricing: { netExclVat: 1000000, grossInclVat: 1140000, grossProfitPct: 0.36 } as CommercialRevisionOption["pricing"],
  feasibility: null,
  dieselComparison: null,
  mdRequired: false,
  includeInProposal: true,
  ...extra,
});

const project = { _id: "p1", currency: "EGP", outcome: "Open", selectedOptionKey: "B" } as unknown as CommercialProject;
const revisionWith = (options: CommercialRevisionOption[]) => ({ _id: "rev1", options, releaseStatus: "NOT RELEASED" }) as unknown as CommercialRevision;

function renderSwitcher(options: CommercialRevisionOption[], props: { viewKey?: string; onSelect?: (k: string) => void } = {}) {
  const onChanged = vi.fn();
  render(
    <MantineProvider>
      <LanguageProvider>
        <OptionSwitcher project={project} revision={revisionWith(options)} canManage onChanged={onChanged} {...props} />
      </LanguageProvider>
    </MantineProvider>
  );
  return { onChanged };
}

async function openActions(key: string) {
  fireEvent.click(within(screen.getByTestId(`option-row-${key}`)).getByRole("button", { name: /Actions/i }));
  await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
}

beforeEach(() => privateRequestMock.mockReset());
afterEach(() => cleanup());

describe("P4 capacity", () => {
  it("shows design kWp, plus battery kWh for a hybrid option, and '-' when the result has neither (never estimated)", () => {
    expect(capacityLabel(opt("A", { capacity: { designKwp: 120, batteryKwh: null } }))).toBe("120 kWp");
    expect(capacityLabel(opt("B", { capacity: { designKwp: 50.5, batteryKwh: 215 } }))).toBe("50.5 kWp + 215 kWh");
    expect(capacityLabel(opt("C", { capacity: { designKwp: null, batteryKwh: null } }))).toBe("-");
  });
});

describe("OptionSwitcher (P1, P2, P3, P5)", () => {
  const three = () => [opt("A", { isRecommended: true, capacity: { designKwp: 100, batteryKwh: 200 } }), opt("B"), opt("C")];

  it("P5: offers 'Set as Recommended' (not on the Recommended option)", async () => {
    privateRequestMock.mockResolvedValue({ data: {} });
    renderSwitcher(three());
    expect(screen.getByTestId("option-capacity-A").textContent).toBe("100 kWp + 200 kWh");
    await openActions("A");
    expect(screen.queryByText("Set as Recommended")).toBeNull();
    fireEvent.keyDown(document.activeElement || document.body, { key: "Escape" });
    cleanup();
    renderSwitcher(three());
    await openActions("C");
    fireEvent.click(screen.getByText("Set as Recommended"));
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalledWith(expect.objectContaining({ url: "commercial/revisions/rev1/options/C/recommend", method: "PATCH" })));
  });

  it("P3: no Remove for the Recommended (A) or the accepted (B) option; removing C asks first, names it and says it cannot be undone", async () => {
    privateRequestMock.mockResolvedValue({ data: {} });
    renderSwitcher(three());
    await openActions("A");
    expect(screen.queryByText("Remove option")).toBeNull();
    cleanup();
    renderSwitcher(three());
    await openActions("B");
    expect(screen.queryByText("Remove option")).toBeNull();
    cleanup();
    renderSwitcher(three());
    await openActions("C");
    fireEvent.click(screen.getByText("Remove option"));
    const confirm = await screen.findByTestId("remove-option-confirm");
    expect(confirm.textContent).toMatch(/Option C \(Max\)/);
    expect(confirm.textContent).toMatch(/cannot be undone/);
    expect(privateRequestMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalledWith(expect.objectContaining({ url: "commercial/revisions/rev1/options/C", method: "DELETE" })));
  });

  it("P1: include checkbox - the Recommended option is locked in; another can be toggled; the last included one is locked", async () => {
    privateRequestMock.mockResolvedValue({ data: {} });
    renderSwitcher(three());
    expect((screen.getByTestId("option-include-A") as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("option-include-C"));
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalledWith(expect.objectContaining({ url: "commercial/revisions/rev1/options/C/include", method: "PATCH", data: { include: false } })));
    cleanup();
    // Only B is included and it is not Recommended -> it is the last one, so it is locked too.
    renderSwitcher([opt("A", { isRecommended: false, includeInProposal: false }), opt("B"), opt("C", { includeInProposal: false })]);
    expect((screen.getByTestId("option-include-B") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId("option-include-C") as HTMLInputElement).disabled).toBe(false);
  });

  it("P2: clicking a row selects that option for editing; the edited row is marked", () => {
    const onSelect = vi.fn();
    renderSwitcher(three(), { viewKey: "B", onSelect });
    expect(within(screen.getByTestId("option-row-B")).getByText("Editing")).toBeTruthy();
    fireEvent.click(screen.getByTestId("option-row-C"));
    expect(onSelect).toHaveBeenCalledWith("C");
  });
});

describe("P2 option-scoped requests", () => {
  it("adds ?option= to revision endpoints only - never to purchase requests, approvals or proposals, never when no option is edited", () => {
    expect(withOptionParam("commercial/revisions/r1/line-pricing", {}, "B")).toEqual({ option: "B" });
    expect(withOptionParam("commercial/revisions/project/p1", { a: 1 }, "C")).toEqual({ a: 1, option: "C" });
    expect(withOptionParam("commercial/revisions/r1/boq-lines/PV%20Modules/create-pr", {}, "B")).toEqual({});
    expect(withOptionParam("commercial/revisions/r1/boq-lines/PV%20Modules/procurement-status", {}, "B")).toEqual({});
    expect(withOptionParam("commercial/approvals/r1/workflow", {}, "B")).toEqual({});
    expect(withOptionParam("commercial/proposals/revision/r1", {}, "B")).toEqual({});
    expect(withOptionParam("commercial/revisions/r1", {}, null)).toEqual({});
  });
});

describe("P6 / P1 approvals", () => {
  const wrap = (ui: React.ReactNode) =>
    render(
      <MantineProvider>
        <LanguageProvider>{ui}</LanguageProvider>
      </MantineProvider>
    );

  it("P6: shows which option sets the tier, with its GP", () => {
    wrap(
      <OptionTierPanel
        tier={{ optionCount: 3, setBy: { key: "C", name: "Max", gpPct: 0.36 }, text: "Tier set by option C, GP 36.0%", tier: "MD", note: null, perOption: [] }}
      />
    );
    expect(screen.getByTestId("option-tier-text").textContent).toBe("Tier set by option C, GP 36.0%");
  });

  it("client retest 18 Dec 2026: the Executive Review has the O&M rows per option, separate from the EPC price", () => {
    const base = {
      isRecommended: false, includeInProposal: true, designKwp: 100, batteryKwh: null, yearlyGenerationKwh: 173400, netExclVat: 5000000, grossInclVat: 5700000, perKwpExclVat: 50000,
      paybackLabel: "4.0 years", cogs: 3000000, grossProfitPct: 0.36, ebitdaPctOfNet: 0.12, tier: "MD", mdReasons: [],
    };
    wrap(
      <ExecutiveReviewPanel
        review={{ thresholdEgp: 1500000, tierText: null, options: [
          { ...base, key: "A", name: "Essential", omIncluded: false },
          { ...base, key: "C", name: "Max", omIncluded: true, omTier: "Standard", omTermYears: 3, omYearlyFee: 60000, omContractValue: 180000 },
        ] }}
      />
    );
    const table = screen.getByTestId("executive-review");
    const rowText = (label: string) => [...table.querySelectorAll("tr")].find((tr) => tr.textContent?.startsWith(label))?.textContent || "";
    expect(rowText("O&M included")).toMatch(/NoYes$/);
    expect(rowText("O&M tier")).toMatch(/-Standard$/);
    expect(rowText("O&M duration")).toMatch(/-3 years$/);
    expect(rowText("O&M yearly fee")).toMatch(/60,000/);
    expect(rowText("O&M contract value")).toMatch(/180,000/);
    expect(rowText("Price excl. VAT")).toMatch(/5,000,000.*5,000,000/);
  });

  it("P6: nothing for a single-option deal", () => {
    wrap(<OptionTierPanel tier={{ optionCount: 1, setBy: null, text: "", tier: null, perOption: [] }} />);
    expect(screen.queryByTestId("option-tier")).toBeNull();
  });

  it("P1: the Executive Review shows the options side by side", () => {
    const row = (key: "A" | "B", gp: number) => ({
      key, name: key === "A" ? "Essential" : "Plus", isRecommended: key === "A", includeInProposal: true,
      designKwp: 500, batteryKwh: null, yearlyGenerationKwh: 975500, netExclVat: 9000000, grossInclVat: 10260000, perKwpExclVat: 18000,
      paybackLabel: "3.4 years", cogs: 6000000, grossProfitPct: gp, ebitdaPctOfNet: 0.12, tier: "MD", mdReasons: ["Net price above EGP 1,500,000"],
    });
    wrap(<ExecutiveReviewPanel review={{ thresholdEgp: 1500000, tierText: "Tier set by option B, GP 30.0%", options: [row("A", 0.36), row("B", 0.3)] }} />);
    expect(screen.getByTestId("executive-review-head-A").textContent).toMatch(/Essential/);
    expect(screen.getByTestId("executive-review-head-B").textContent).toMatch(/Plus/);
    expect(screen.getByText("36.0%")).toBeTruthy();
    expect(screen.getByText("30.0%")).toBeTruthy();
  });
});

describe("P9 missing technical data links to the item", () => {
  it("links each named Price Book item to Materials, searched by its model", () => {
    render(
      <MemoryRouter>
        <ErrorWithItemLinks error={'Price Book item "NoData | B1 | 2" (lithium battery) is missing technical data: capacity (Ah); rated discharge power (kW).'} />
      </MemoryRouter>
    );
    const link = screen.getByRole("link", { name: "NoData | B1 | 2" });
    expect(link.getAttribute("href")).toBe("/dealengine/materials?q=B1");
    expect(screen.getByRole("alert").textContent).toMatch(/capacity \(Ah\); rated discharge power \(kW\)/);
    expect(materialsLinkFor("Single")).toBe("/dealengine/materials?q=Single");
  });

  it("renders plain errors unchanged, and nothing without an error", () => {
    const { container } = render(
      <MemoryRouter>
        <ErrorWithItemLinks error="Daily energy use (kWh) is required." />
        <ErrorWithItemLinks error="" />
      </MemoryRouter>
    );
    expect(container.textContent).toBe("Daily energy use (kWh) is required.");
    expect(screen.queryByRole("link")).toBeNull();
  });
});
