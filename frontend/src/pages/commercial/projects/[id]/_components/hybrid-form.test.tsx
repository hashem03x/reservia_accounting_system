import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import HybridForm from "./hybrid-form";
import { CommercialProject, CommercialRevision } from "@/types/commercial";

// Hybrid (30 Nov 2026, A2): the engineer picks the hybrid inverter and lithium battery manually from the
// Price Book and enters the quantities - the form sizes nothing. Balance-of-system lines carry unit
// costs, so only a cost editor sends them. Only the network seam and the role are mocked.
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
const revision = (engineeringInput: Record<string, unknown>) => ({ _id: "r1", engineeringInput, boqLines: [] }) as unknown as CommercialRevision;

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

beforeEach(() => {
  privateRequestMock.mockReset();
  privateRequestMock.mockImplementation(async (req: { url: string; params?: { category?: string } }) => {
    if (req.url === "commercial/materials") {
      const c = req.params?.category;
      return { data: c === "Hybrid Inverter" ? INV : c === "Lithium Batteries" ? BAT : c === "PV Modules" ? PV : [] };
    }
    return { data: {} };
  });
  Object.assign(access, { canSeeCosts: true, canEditCosts: true, canSeePricing: false });
});
afterEach(cleanup);

describe("Hybrid engineering form (manual Price Book selection)", () => {
  it("says no sizing rules exist and refuses to calculate without an inverter and a battery", async () => {
    wrap(<HybridForm project={project} revision={null} onSaved={() => {}} />);
    await materialsLoaded();
    expect(screen.getByText(/Hybrid sizing rules are not approved yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Calculate & Create Revision" }));
    await waitFor(() => expect(screen.getByText("Select the hybrid inverter and the lithium battery from the Price Book.")).toBeTruthy());
    expect(sent()).toBeUndefined();
  });

  it("sends exactly the picked keys and typed quantities (and the engineer's balance-of-system lines)", async () => {
    const input = {
      hybridInverterKey: INV[0].key, hybridInverterQty: 2, batteryKey: BAT[0].key, batteryQty: 4, pvModuleKey: PV[0].key, pvModuleQty: 20,
      balanceOfSystem: [{ component: "Installation", unit: "lot", qty: 1, unitPrice: 15000 }],
    };
    wrap(<HybridForm project={project} revision={revision(input)} onSaved={() => {}} />);
    await materialsLoaded();
    await waitFor(() => expect(screen.getByDisplayValue(/Deye SUN-12K - 12 kW/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()!.engineeringInput).toEqual(input);
  });

  it("a role that may not set costs never sends the balance-of-system lines (the server keeps the stored ones)", async () => {
    Object.assign(access, { canSeeCosts: false, canEditCosts: false, canSeePricing: true });
    const input = { hybridInverterKey: INV[0].key, hybridInverterQty: 1, batteryKey: BAT[0].key, batteryQty: 2, balanceOfSystem: [{ component: "Installation", unit: "lot", qty: 1 }] };
    wrap(<HybridForm project={project} revision={revision(input)} onSaved={() => {}} />);
    await materialsLoaded();
    expect(screen.queryByText("Unit cost")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()!.engineeringInput.balanceOfSystem).toBeUndefined();
    expect(sent()!.engineeringInput.batteryQty).toBe(2);
  });
  it("sends the balance-of-system inputs that drive the derived BOQ lines (structure, strings, phases, AC route, crew)", async () => {
    const input = {
      hybridInverterKey: INV[0].key, hybridInverterQty: 1, batteryKey: BAT[0].key, batteryQty: 3, pvModuleKey: PV[0].key, pvModuleQty: 20,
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
    const input = { hybridInverterKey: INV[0].key, hybridInverterQty: 1, batteryKey: BAT[0].key, batteryQty: 2, dcProtectionPrice: 3200, balanceOfSystem: [] };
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
});
