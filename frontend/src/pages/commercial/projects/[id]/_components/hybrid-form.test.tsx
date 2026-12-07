import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import HybridForm from "./hybrid-form";
import { CommercialProject, CommercialRevision } from "@/types/commercial";

// Hybrid Sizing and Feasibility Rules (approved 6 Dec 2026, rule-set version 1): the engineer picks
// WHICH hybrid inverter/battery/PV MODEL from the Price Book; the backend computes the QUANTITY from
// the mandatory engineering inputs below - the form never sends a typed quantity. Only the network
// seam and the role are mocked.
const privateRequestMock = vi.fn();
const access = { canSeeCosts: true, canEditCosts: true, canSeePricing: false };
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => privateRequestMock }));
vi.mock("../../../_shared/recalcNotice", () => ({ notifyRecalculated: vi.fn(), newRequestId: () => "req-1" }));
vi.mock("../../../_shared/usePricingAccess", () => ({ default: () => access }));

const mat = (o: { key: string } & Record<string, unknown>) => ({ _id: o.key, spec: "", unit: "pcs", n1: null, n2: null, attrs: {}, currency: "EGP", status: "Available", missingSpecs: [], ...o });
const INV = [mat({ key: "Deye | SUN-12K | ", brand: "Deye", model: "SUN-12K", attrs: { ratedKw: 12 } })];
const BAT = [mat({ key: "Pylontech | US5000 | ", brand: "Pylontech", model: "US5000", attrs: { voltageV: 48, capacityAh: 100 } })];
const PV = [mat({ key: "Jinko | JKM575N | ", brand: "Jinko", model: "JKM575N", attrs: { pmaxW: 575 } })];

const project = { _id: "p1", category: "Hybrid", currency: "EGP", country: "Egypt" } as unknown as CommercialProject;
const revision = (engineeringInput: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ _id: "r1", engineeringInput, boqLines: [], ...extra }) as unknown as CommercialRevision;

// The mandatory sizing inputs (section 13) - shared by every "existing revision" fixture below so
// the form's useState initializers (which read straight from engineeringInput) pre-fill them without
// needing to simulate typing into every Mantine field individually.
const MANDATORY = {
  dailyEnergyKwh: 100, peakLoadKw: 15, dataSource: "Bills", criticalLoadKw: 9, nightSharePct: 30, siteType: "Commercial site",
  dieselPriceEgpPerLitre: 20, generatorLitresPerKwh: 0.3, generatorSizeKva: 20, availableAreaM2: 1000,
};

const wrap = (ui: React.ReactNode) =>
  render(
    <MantineProvider>
      <LanguageProvider>{ui}</LanguageProvider>
    </MantineProvider>
  );
const sent = () => {
  const call = privateRequestMock.mock.calls.find((c) => c[0].method === "PATCH" || c[0].method === "POST");
  return call?.[0].data as { engineeringInput: Record<string, unknown> } | undefined;
};
const materialsLoaded = () => waitFor(() => expect(privateRequestMock.mock.calls.filter((c) => c[0].url === "commercial/materials").length).toBeGreaterThanOrEqual(3));

const HYBRID_RULES = {
  backupHoursCommercial: 4, backupHoursRemoteCamp: 12, defaultDodPct: 80, inverterSizingFactor: 1.25,
  maxDcAcRatio: 1.3, dcAcRatioFlagCeiling: 1.5, paybackPassYears: 6, paybackFlagCeilingYears: 8,
  marketBenchmarkMeanYears: 5, marketBenchmarkMinYears: 4, marketBenchmarkMaxYears: 6,
};
const HYBRID_CONFIG_VIEW = {
  rules: HYBRID_RULES, global: HYBRID_RULES, globalVersion: 1, canManage: true,
  scope: { projectVersion: 0, overrides: [], updatedAt: null, updatedByName: null, note: "" },
  overrides: [],
};

beforeEach(() => {
  privateRequestMock.mockReset();
  privateRequestMock.mockImplementation(async (req: { url: string; params?: { category?: string } }) => {
    if (req.url === "commercial/materials") {
      const c = req.params?.category;
      return { data: c === "Hybrid Inverter" ? INV : c === "Lithium Batteries" ? BAT : c === "PV Modules" ? PV : [] };
    }
    if (req.url === `commercial/projects/${project._id}/hybrid-config`) return { data: HYBRID_CONFIG_VIEW };
    return { data: {} };
  });
  Object.assign(access, { canSeeCosts: true, canEditCosts: true, canSeePricing: false });
});
afterEach(cleanup);

describe("Hybrid engineering form (sized by the approved Hybrid Sizing and Feasibility Rules)", () => {
  it("explains that quantities are computed automatically, and leaving the inverter/battery blank is allowed (auto-selection) while a missing mandatory engineering input still blocks submission", async () => {
    wrap(<HybridForm project={project} revision={null} onSaved={() => {}} />);
    await materialsLoaded();
    expect(screen.getByText(/computed automatically from the engineering inputs below, never typed/)).toBeTruthy();
    // Hybrid Deal Engine completion (6 Dec 2026): the inverter/battery model is optional now - a
    // blank pick lets the backend auto-select the cheapest valid one, so nothing blocks on them.
    expect(screen.getAllByText(/leave blank to auto-select the cheapest valid one/).length).toBeGreaterThanOrEqual(2);
    fireEvent.click(screen.getByRole("button", { name: "Calculate & Create Revision" }));
    await waitFor(() => expect(screen.getByText("Daily energy use (kWh) is required.")).toBeTruthy());
    expect(sent()).toBeUndefined();
  });

  it("sends null inverter/battery keys when left blank, letting the backend auto-select", async () => {
    wrap(<HybridForm project={project} revision={revision(MANDATORY)} onSaved={() => {}} />);
    await materialsLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()!.engineeringInput).toMatchObject({ hybridInverterKey: null, batteryKey: null, pvModuleKey: null });
  });

  it("shows the Automatic Selection card once the backend has chosen (or the engineer pinned) a battery and inverter", async () => {
    const input = { hybridInverterKey: INV[0].key, batteryKey: BAT[0].key, ...MANDATORY, balanceOfSystem: [] };
    const battery = {
      key: BAT[0].key, brand: "Pylontech", model: "US5000", qty: 2, unitPrice: 42500, totalCost: 85000,
      selectionMethod: "manual", supplierName: "SolarCo", supplierCode: "SUP-1", voltageV: 48, capacityAh: 100, totalKwh: 9.6, nameplateKwhRequired: 45, dodPctUsed: 80,
    };
    const inverter = {
      key: INV[0].key, brand: "Deye", model: "SUN-12K", qty: 1, unitPrice: 60000, totalCost: 60000,
      selectionMethod: "auto", supplierName: "SolarCo", supplierCode: "SUP-1", ratedKw: 12, totalKw: 12, minKwRequired: 11.3,
    };
    wrap(<HybridForm project={project} revision={revision(input, { engineeringResult: { battery, inverter } })} onSaved={() => {}} />);
    await materialsLoaded();
    expect(screen.getByTestId("hybrid-auto-selection")).toBeTruthy();
    expect(screen.getByTestId("hybrid-selected-battery").textContent).toMatch(/Pylontech US5000/);
    expect(screen.getByTestId("hybrid-selected-battery").textContent).toMatch(/Pinned/);
    expect(screen.getByTestId("hybrid-selected-inverter").textContent).toMatch(/Deye SUN-12K/);
    expect(screen.getByTestId("hybrid-selected-inverter").textContent).toMatch(/Auto-selected/);
  });

  it("Project Hybrid Rules panel shows the global value, the effective-for-this-project value, and marks overrides", async () => {
    wrap(<HybridForm project={project} revision={null} onSaved={() => {}} />);
    await materialsLoaded();
    const panel = await waitFor(() => screen.getByTestId("hybrid-project-rules"));
    expect(panel.textContent).toMatch(/Backup hours - commercial site/);
    expect(screen.queryByText("Overridden")).toBeNull();
  });

  it("sends the picked keys and the mandatory sizing inputs - never a typed quantity", async () => {
    const input = {
      hybridInverterKey: INV[0].key, batteryKey: BAT[0].key, pvModuleKey: PV[0].key, ...MANDATORY,
      balanceOfSystem: [{ component: "Installation", unit: "lot", qty: 1, unitPrice: 15000 }],
    };
    wrap(<HybridForm project={project} revision={revision(input)} onSaved={() => {}} />);
    await materialsLoaded();
    await waitFor(() => expect(screen.getByDisplayValue(/Deye SUN-12K - 12 kW/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(sent()).toBeTruthy());
    const out = sent()!.engineeringInput;
    expect(out).toMatchObject({ hybridInverterKey: INV[0].key, batteryKey: BAT[0].key, pvModuleKey: PV[0].key, ...MANDATORY });
    expect(out.hybridInverterQty).toBeUndefined();
    expect(out.batteryQty).toBeUndefined();
    expect(out.pvModuleQty).toBeUndefined();
  });

  it("a role that may not set costs never sends the balance-of-system lines (the server keeps the stored ones)", async () => {
    Object.assign(access, { canSeeCosts: false, canEditCosts: false, canSeePricing: true });
    const input = { hybridInverterKey: INV[0].key, batteryKey: BAT[0].key, ...MANDATORY, balanceOfSystem: [{ component: "Installation", unit: "lot", qty: 1 }] };
    wrap(<HybridForm project={project} revision={revision(input)} onSaved={() => {}} />);
    await materialsLoaded();
    expect(screen.queryByText("Unit cost")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()!.engineeringInput.balanceOfSystem).toBeUndefined();
    expect(sent()!.engineeringInput.criticalLoadKw).toBe(9);
  });

  it("sends the balance-of-system inputs that drive the derived BOQ lines (structure, strings, phases, AC route, crew)", async () => {
    const input = {
      hybridInverterKey: INV[0].key, batteryKey: BAT[0].key, pvModuleKey: PV[0].key, ...MANDATORY,
      structureType: "Rooftop", modulesPerString: 10, acPhases: 3, acLengthM: 25, siteCrew: 2, siteDays: 3,
      balanceOfSystem: [],
    };
    wrap(<HybridForm project={project} revision={revision(input)} onSaved={() => {}} />);
    await materialsLoaded();
    expect(screen.getByTestId("hybrid-bos-inputs")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()!.engineeringInput).toEqual(input);
  });

  it("Off-Grid BOQ item DC protection / combiner: a cost editor sends its price (new revision starts at 2,500); a selling-only role neither sees nor sends it", async () => {
    const input = { hybridInverterKey: INV[0].key, batteryKey: BAT[0].key, ...MANDATORY, dcProtectionPrice: 3200, balanceOfSystem: [] };
    wrap(<HybridForm project={project} revision={revision(input)} onSaved={() => {}} />);
    await materialsLoaded();
    expect((screen.getByTestId("hybrid-dc-protection-price") as HTMLInputElement).value).toMatch(/3,?200/);
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()!.engineeringInput.dcProtectionPrice).toBe(3200);
    cleanup();
    privateRequestMock.mockClear();

    wrap(<HybridForm project={project} revision={null} onSaved={() => {}} />);
    await materialsLoaded();
    expect((screen.getByTestId("hybrid-dc-protection-price") as HTMLInputElement).value).toMatch(/2,?500/);
    cleanup();
    privateRequestMock.mockClear();

    Object.assign(access, { canSeeCosts: false, canEditCosts: false, canSeePricing: true });
    wrap(<HybridForm project={project} revision={revision(input)} onSaved={() => {}} />);
    await materialsLoaded();
    expect(screen.queryByTestId("hybrid-dc-protection-price")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()!.engineeringInput.dcProtectionPrice).toBeUndefined();
  });

  it("refuses a backup-hours override with no reason, and sends the reason once given", async () => {
    const input = { hybridInverterKey: INV[0].key, batteryKey: BAT[0].key, ...MANDATORY, backupHours: 6, balanceOfSystem: [] };
    wrap(<HybridForm project={project} revision={revision(input)} onSaved={() => {}} />);
    await materialsLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(screen.getByText(/Backup hours were overridden/)).toBeTruthy());
    expect(sent()).toBeUndefined();

    fireEvent.change(screen.getByTestId("hybrid-backup-override-reason"), { target: { value: "Shorter outages observed on survey" } });
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()!.engineeringInput.backupHours).toBe(6);
    expect(sent()!.engineeringInput.backupHoursOverrideReason).toBe("Shorter outages observed on survey");
  });

  it("shows the Sizing Results and Feasibility card once the backend has calculated them, never recomputing the numbers itself", async () => {
    const input = { hybridInverterKey: INV[0].key, batteryKey: BAT[0].key, ...MANDATORY, balanceOfSystem: [] };
    const hybridSizing = {
      ruleSetVersion: 1,
      backupHours: { used: 4, default: 4, overridden: false, overrideReason: null },
      dod: { pctUsed: 80, fromBatteryData: false, default: 80 },
      battery: { usableKwh: 36, nameplateKwh: 45, powerCheckOk: true },
      inverter: { minKw: 11.3 },
      pv: { daytimeKwh: 70, dailyTargetKwh: 106, requiredKwpBeforeAreaCap: 22.3, achievableKwp: 22.3, fitsArea: true, areaShortfallKwp: 0, requiredAreaM2: null, hybridPvKwp: 15.6, onGridPvKwp: 6.7, dcAcRatio: 1.3 },
      generatorRetained: true,
    };
    const feasibility = {
      type: "hybrid", status: "PASS WITH FLAG",
      reasons: [{ rule: "Simple payback", level: "FLAG", text: "Simple payback 6.5 years is over 6 and up to 8 years." }],
      payback: { years: 6.5, annualSavings: 100000, reason: null, marketBenchmark: { meanYears: 5, minYears: 4, maxYears: 6 } },
      capexInclVat: 650000,
    };
    wrap(<HybridForm project={project} revision={revision(input, { engineeringResult: { hybridSizing }, feasibility })} onSaved={() => {}} />);
    await materialsLoaded();
    expect(screen.getByTestId("hybrid-sizing-results")).toBeTruthy();
    expect(screen.getByText("36 kWh")).toBeTruthy();
    expect(screen.getByText("45 kWh")).toBeTruthy();
    const card = screen.getByTestId("hybrid-feasibility-card");
    expect(card).toBeTruthy();
    expect(screen.getByTestId("hybrid-feasibility-status").textContent).toBe("PASS WITH FLAG");
    expect(screen.getByTestId("hybrid-feasibility-reasons").textContent).toMatch(/Simple payback 6.5 years/);
  });
});
