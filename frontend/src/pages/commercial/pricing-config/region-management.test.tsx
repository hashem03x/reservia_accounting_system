import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import RegionsYieldCard from "./regions-yield-card";
import RatesMatrixCard from "./rates-matrix-card";
import ProjectHistoryCard from "../projects/[id]/_components/project-history-card";
import { DealEngineSettings, ProjectEditHistoryEntry, RegionTableRow } from "@/types/commercial";

// Region Management (18 Dec 2026) - UI side. The one network seam (usePrivateRequest) is mocked; the
// server's own rules (per-region merge, bands, repricing, approval reset) are covered by the backend
// test regionManagement.test.js.
const privateRequestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => privateRequestMock }));

const engine = { yield: { defaultKwhPerKwp: 1734, byRegion: { "Cairo - 10th of Ramadan": 1734 }, basis: "" }, distanceBands: { nearMaxKm: 150, mediumMaxKm: 400 } } as unknown as DealEngineSettings;
const row = (region: string, extra: Partial<RegionTableRow> = {}): RegionTableRow => ({
  region,
  transportBasis: "distance",
  bands: ["Far"],
  areas: [{ name: "Dahab", distanceKm: 590, band: "Far" }],
  installFrom: null,
  yieldFrom: null,
  areasCustomised: false,
  yield: { own: null, effective: 1734, source: "default", followsRegion: null, updatedAt: null },
  ...extra,
});
const regions: RegionTableRow[] = [
  row("Cairo - 10th of Ramadan", { transportBasis: "cairo", bands: ["Cairo"], areas: [{ name: "Cairo", distanceKm: 0, band: "Cairo" }], yield: { own: 1734, effective: 1734, source: "region", followsRegion: null, updatedAt: "2026-12-18T09:00:00Z" } }),
  row("Giza", { transportBasis: "cairo", bands: ["Cairo"], yieldFrom: "Cairo - 10th of Ramadan", areas: [{ name: "6th of October", distanceKm: 35, band: "Cairo" }, { name: "Sheikh Zayed", distanceKm: 30, band: "Cairo" }], yield: { own: null, effective: 1734, source: "region", followsRegion: "Cairo - 10th of Ramadan", updatedAt: null } }),
  row("South Sinai", { areas: [{ name: "Sharm El Sheikh", distanceKm: 500, band: "Far" }, { name: "Dahab", distanceKm: 590, band: "Far" }] }),
];

const wrap = (ui: React.ReactNode) =>
  render(
    <MantineProvider>
      <LanguageProvider>{ui}</LanguageProvider>
    </MantineProvider>,
  );

beforeEach(() => privateRequestMock.mockReset());
afterEach(() => cleanup());

describe("Regions & yield card", () => {
  it("lists every region with its areas, band and yield source - Dahab under South Sinai, Giza on Cairo rates following Cairo's yield", () => {
    wrap(<RegionsYieldCard regions={regions} engine={engine} canManage onSaved={vi.fn()} />);
    const giza = screen.getByTestId("region-row-1");
    expect(within(giza).getByText("Cairo rates")).toBeTruthy();
    expect(within(giza).getByText(/6th of October · 35 km/)).toBeTruthy();
    expect(within(giza).getByText(/follows Cairo - 10th of Ramadan/)).toBeTruthy();
    const sinai = screen.getByTestId("region-row-2");
    expect(within(sinai).getByText(/Dahab · 590 km · Far/)).toBeTruthy();
    expect(within(sinai).getByText(/Egypt default/)).toBeTruthy();
  });

  it("saves ONE region's yield only - another region is never sent, so it cannot change", async () => {
    privateRequestMock.mockResolvedValue({ data: {} });
    const onSaved = vi.fn();
    wrap(<RegionsYieldCard regions={regions} engine={engine} canManage onSaved={onSaved} />);
    fireEvent.click(screen.getByTestId("region-edit-2"));
    fireEvent.change(await screen.findByTestId("region-yield-input"), { target: { value: "2050" } });
    fireEvent.click(screen.getByTestId("region-save"));
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalledTimes(1));
    const body = privateRequestMock.mock.calls[0][0].data;
    expect(body.engine).toEqual({ yield: { byRegion: { "South Sinai": 2050 } } });
    expect(onSaved).toHaveBeenCalled();
  });

  it("adding an area sends that region's area list only, and an area without its distance is refused before saving", async () => {
    privateRequestMock.mockResolvedValue({ data: {} });
    wrap(<RegionsYieldCard regions={regions} engine={engine} canManage onSaved={vi.fn()} />);
    fireEvent.click(screen.getByTestId("region-edit-2"));
    fireEvent.click(await screen.findByTestId("region-area-add"));
    fireEvent.change(screen.getByTestId("region-area-name-2"), { target: { value: "Nuweiba" } });
    fireEvent.click(screen.getByTestId("region-save"));
    expect(await screen.findByText(/Every area needs a name and its road distance/)).toBeTruthy();
    expect(privateRequestMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("region-area-km-2"), { target: { value: "620" } });
    fireEvent.click(screen.getByTestId("region-save"));
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalledTimes(1));
    const body = privateRequestMock.mock.calls[0][0].data;
    expect(body.engine.regionAreas).toEqual({ "South Sinai": [{ name: "Sharm El Sheikh", distanceKm: 500 }, { name: "Dahab", distanceKm: 590 }, { name: "Nuweiba", distanceKm: 620 }] });
    expect(Object.keys(body.engine.yield.byRegion)).toEqual(["South Sinai"]);
  });

  it("a project's own configuration edits yields only (areas and band limits are global), and a non-MD cannot edit", () => {
    wrap(<RegionsYieldCard regions={regions} engine={engine} canManage={false} onSaved={vi.fn()} areasEditable={false} />);
    expect(screen.queryByTestId("band-limits")).toBeNull();
    expect((screen.getByTestId("region-edit-0") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Rates Matrix - distance bands", () => {
  const view = {
    country: "Egypt",
    canManage: true,
    bands: ["<=15", "15-50", "50-150", "150-500", ">500"],
    mountingTypes: ["Fixed"],
    requiredRegions: ["Sharqia - Ismailia", "South Sinai"],
    transportRowRegions: ["Sharqia - Ismailia"],
    scheduled: [],
    history: [],
    referenceAvailable: true,
    active: {
      _id: "m1",
      version: 3,
      source: "manual",
      note: "",
      effectiveDate: "2026-12-01T00:00:00Z",
      createdAt: "2026-12-01T00:00:00Z",
      regions: [
        { region: "Sharqia - Ismailia", install: [440, 430, 420, 410, 400], transport: [1800, 4000, 7000, 9000, 12000], transportBasis: "distance", legacy: true, installSeededFrom: null },
        { region: "South Sinai", install: [480, 470, 460, 450, 440], transport: null, transportBasis: "distance", legacy: false, installSeededFrom: "Qena - Luxor - Aswan" },
      ],
      transportRatesEgpByBand: { Near: null, Medium: null, Far: null },
      travelFareEgpByBand: { Near: null, Medium: null, Far: null },
      mountingStructureRatesEgpPerKwp: { Fixed: 100 },
    },
  };

  it("an added region has no transport row of its own (priced by band); blank bands are flagged and sent as not set - no invented rates", async () => {
    privateRequestMock.mockImplementation((cfg?: { method?: string }) => Promise.resolve({ data: cfg?.method === "POST" ? {} : view }));
    wrap(<RatesMatrixCard country="Egypt" />);
    expect(await screen.findByTestId("rm-transport-band-1")).toBeTruthy();
    expect(screen.getByText(/Prefilled from Qena - Luxor - Aswan/)).toBeTruthy();
    expect(screen.getByTestId("rm-bands-missing").textContent).toMatch(/Near, Medium, Far/);
    for (let b = 0; b < 5; b++) fireEvent.change(screen.getByTestId(`rm-band-Far-${b}`), { target: { value: String(10000 + b * 1000) } });
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(privateRequestMock.mock.calls.some(([c]) => c?.method === "POST")).toBe(true));
    const body = privateRequestMock.mock.calls.find(([c]) => c?.method === "POST")![0].data;
    expect(body.transportRatesEgpByBand).toEqual({ Near: null, Medium: null, Far: [10000, 11000, 12000, 13000, 14000] });
    expect(body.regions.find((r: { region: string }) => r.region === "South Sinai").transport).toEqual([]);
    expect(body.regions.find((r: { region: string }) => r.region === "Sharqia - Ismailia").transport).toEqual([1800, 4000, 7000, 9000, 12000]);
  });
});

describe("Project history", () => {
  const regionEntry: ProjectEditHistoryEntry = {
    at: "2026-12-18T10:30:00Z",
    byName: "Ahmed",
    changes: [
      { field: "region", from: "Sharqia - Ismailia", to: "South Sinai" },
      { field: "area", from: "Ismailia", to: "Dahab" },
    ],
    revisionReset: true,
    kind: "region",
    reason: "Site is in Dahab",
    approvalsReset: ["stage1", "stage2"],
    repricing: {
      status: "repriced",
      revisionNumber: 2,
      options: [{ key: "A", name: "Option A", before: { band: null, transportSource: "region", yieldKwhPerKwp: 1734, transport: 7000, netExclVat: 1000000, grossProfitPct: 0.3 }, after: { band: "Far", transportSource: "band", yieldKwhPerKwp: 2050, transport: 14000, netExclVat: 1010000, grossProfitPct: 0.29 } }],
    },
  };
  const editEntry: ProjectEditHistoryEntry = { at: "2026-12-17T08:00:00Z", byName: "Sara", changes: [{ field: "name", from: "Villa", to: "Villa Dahab" }], revisionReset: false, kind: "edit" };

  it("shows a region change as a pricing-impacting event: old -> new region and area, user, time, reason, approvals reset and the repricing", () => {
    wrap(<ProjectHistoryCard history={[editEntry, regionEntry]} showMoney showCosts />);
    const items = screen.getAllByRole("listitem").filter((li) => li.dataset.testid?.startsWith("history-"));
    expect(items[0].dataset.testid).toBe("history-region"); // newest first
    const r = items[0];
    expect(within(r).getByText("Pricing impact")).toBeTruthy();
    expect(within(r).getByText("Sharqia - Ismailia")).toBeTruthy();
    expect(within(r).getByText("South Sinai")).toBeTruthy();
    expect(within(r).getByText("Ismailia")).toBeTruthy();
    expect(within(r).getByText("Dahab")).toBeTruthy();
    expect(within(r).getByText(/Ahmed · 18 Dec 2026/)).toBeTruthy();
    expect(within(r).getByText(/Site is in Dahab/)).toBeTruthy();
    expect(within(r).getByTestId("history-approvals-reset").textContent).toMatch(/Stage 1, Stage 2/);
    expect(within(r).getByTestId("history-repriced")).toBeTruthy();
    expect(within(r).getByText("Far")).toBeTruthy();
    expect(within(r).getByText("2050")).toBeTruthy();
    expect(within(r).getByText(/Gross margin/)).toBeTruthy();
    expect(items[1].dataset.testid).toBe("history-edit");
    expect(within(items[1]).queryByText("Pricing impact")).toBeNull();
  });

  it("hides selling and cost figures from roles that may not see them, and shows a failed repricing plainly", () => {
    const failed: ProjectEditHistoryEntry = { ...regionEntry, repricing: { status: "failed", error: "Enter the Far band transport rates in the Rates Matrix." } };
    wrap(<ProjectHistoryCard history={[regionEntry, failed]} showMoney={false} showCosts={false} />);
    expect(screen.queryByText(/Gross margin/)).toBeNull();
    expect(screen.queryByText(/^Transport$/)).toBeNull();
    expect(screen.getByTestId("history-reprice-failed").textContent).toMatch(/Far band transport rates/);
  });
});
