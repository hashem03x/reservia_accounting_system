import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import ScopeSettingsCard, { ScopeSettings } from "./scope-settings-card";
import RegionsYieldCard from "./regions-yield-card";
import ServiceRatesCard from "./service-rates-card";
import ProposalTextCard, { ProposalSettings } from "./proposal-text-card";
import { DealEngineSettings, RegionTableRow } from "@/types/commercial";

// DE-CR-CAT-01 settings cards. The network seam is mocked; the server's rules are covered by
// backend serviceRates.test.js.
const privateRequestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => privateRequestMock }));

const scopes = {
  shared: { contingencyPct: 0.05, sun: { worstMonthByRegion: { "Cairo - 10th of Ramadan": 3.4 }, yearlyByRegion: {} } },
  lighting: { defaultClass: "P3", classes: {}, foundations: [], om: { batteryReserve: true } },
  waterHeating: { litresPerPerson: {}, om: {} },
} as unknown as ScopeSettings;

const wrap = (ui: React.ReactNode) =>
  render(
    <MantineProvider>
      <LanguageProvider>{ui}</LanguageProvider>
    </MantineProvider>,
  );

beforeEach(() => privateRequestMock.mockReset());
afterEach(() => cleanup());

describe("Solar lighting and water heating settings", () => {
  it("sends only the changed setting, a percentage as its fraction, with the reason", async () => {
    privateRequestMock.mockResolvedValue({ data: {} });
    wrap(<ScopeSettingsCard scopes={scopes} canManage onSaved={vi.fn()} endpoint="commercial/pricing-config" />);
    fireEvent.click(screen.getByTestId("scope-group-shared"));
    fireEvent.change(await screen.findByTestId("scope-shared.contingencyPct"), { target: { value: "7" } });
    expect(screen.getAllByText("to be confirmed by the Managing Director").length).toBeGreaterThan(0);
    fireEvent.change(screen.getByTestId("scope-note"), { target: { value: "MD decision" } });
    fireEvent.click(screen.getByTestId("scope-save"));
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalledTimes(1));
    expect(privateRequestMock.mock.calls[0][0].data).toEqual({ note: "MD decision", scopes: { shared: { contingencyPct: 0.07 } } });
  });

  it("a region without a sun value says so, and saving one region keeps the others", async () => {
    privateRequestMock.mockResolvedValue({ data: {} });
    const region = { region: "Red Sea", transportBasis: "distance", bands: ["Far"], areas: [{ name: "Hurghada", distanceKm: 450, band: "Far" }], yieldFrom: null, yield: { own: null, effective: 1734, followsRegion: null, updatedAt: null } } as unknown as RegionTableRow;
    const engine = { yield: { defaultKwhPerKwp: 1734 }, distanceBands: { nearMaxKm: 150, mediumMaxKm: 400 } } as unknown as DealEngineSettings;
    wrap(<RegionsYieldCard regions={[region]} engine={engine} canManage onSaved={vi.fn()} sun={scopes.shared.sun} />);
    expect(screen.getByTestId("region-worstMonthByRegion-0").textContent).toBe("regional value not entered, Cairo used");
    fireEvent.click(screen.getByTestId("region-edit-0"));
    fireEvent.change(await screen.findByTestId("region-input-worstMonthByRegion"), { target: { value: "4.1" } });
    fireEvent.click(screen.getByTestId("region-save"));
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalledTimes(1));
    expect(privateRequestMock.mock.calls[0][0].data.scopes).toEqual({ shared: { sun: { worstMonthByRegion: { "Cairo - 10th of Ramadan": 3.4, "Red Sea": 4.1 } } } });
  });

  it("every rate starts as 'Rate not entered'", async () => {
    privateRequestMock.mockResolvedValue({ data: { keys: [{ key: "mason", group: "people", unit: "person-day", en: "Mason" }], bands: ["Near"], regions: [], current: null, history: [], jobAverages: null } });
    wrap(<ServiceRatesCard canManage />);
    expect((await screen.findByTestId("rate-mason")).getAttribute("placeholder")).toBe("Rate not entered");
  });
});

describe("Proposal text: lighting, water heating and budget offers", () => {
  it("saves the scope wording with the other proposal texts, one list item per line", async () => {
    privateRequestMock.mockResolvedValue({ data: {} });
    const none = { exclusions: [], clientDuties: [] };
    const proposal = {
      validityDays: 14, senderMailbox: "a@b.test", inclusions: "", exclusions: "", priceNote: "", deliveryWarranty: [], terms: ["One"],
      paymentTerms: { standard: "", small: "", smallDealMaxNetEgp: null },
      scopes: { budgetOffer: "Budget", manufacturerWarranty: "Maker", priceNote: "Price", delivery: "Delivery", terms: ["Term"], lighting: { exclusions: ["Grid cabling"], clientDuties: [] }, water_heating: { ...none, waterTreatmentExclusion: "Water treatment" }, generic: none },
    } as ProposalSettings;
    wrap(<ProposalTextCard proposal={proposal} canManage onSaved={vi.fn()} />);
    fireEvent.change(screen.getByTestId("scope-text-lighting.exclusions"), { target: { value: "Grid cabling\n\nBuried services" } });
    fireEvent.click(screen.getByTestId("proposal-text-save"));
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalledTimes(1));
    const call = privateRequestMock.mock.calls[0][0];
    expect([call.url, call.method]).toEqual(["commercial/pricing-config", "PUT"]);
    expect(call.data.proposal.scopes).toEqual({ ...proposal.scopes, lighting: { exclusions: ["Grid cabling", "Buried services"], clientDuties: [] } });
  });
});
