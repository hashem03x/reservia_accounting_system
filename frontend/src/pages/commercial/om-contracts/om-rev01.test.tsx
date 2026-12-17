import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import { FeasibilityOmIndicator, OmContractsPanel, OmSectionCard } from "@/pages/commercial/projects/[id]/_components/om-project-panels";
import LeadOmFields, { EMPTY_LEAD_OM, leadOmPayload } from "@/pages/crm/_shared/lead-om-fields";
import { dealTypeLabel, isOmDealType, sizeLabel } from "@/pages/crm/_shared/lead-size";
import { CommercialProject, CommercialRevision } from "@/types/commercial";

// Developer Note Rev 01, Part A (DE-CR-OM-01) - UI side: the BOQ O&M section (M4), "Add O&M contract"
// on a Won project (M5), the O&M lead fields (M1-M3). The network seam is mocked; the rules are in the
// backend test test/commercial/omContractsRev01.test.js.
const privateRequestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => privateRequestMock }));
const navigateMock = vi.fn();
vi.mock("react-router-dom", async (orig) => ({ ...(await orig<typeof import("react-router-dom")>()), useNavigate: () => navigateMock }));

const t = (en: string) => en;
const wrap = (ui: React.ReactNode) =>
  render(
    <MemoryRouter>
      <MantineProvider>
        <LanguageProvider>{ui}</LanguageProvider>
      </MantineProvider>
    </MemoryRouter>
  );
const POLICY = { tiers: [{ value: "standard", label: "Standard", scope: { text: "", visitsPerYear: 2, cleaningsPerYear: 4, responseHours: 48 } }], segments: [], terms: [1, 3, 5], costLineTypes: [], paymentTerms: "Quarterly in advance", renewalReminderDays: 60 };

beforeEach(() => {
  privateRequestMock.mockReset();
  navigateMock.mockReset();
});
afterEach(() => cleanup());

describe("Client retest 18 Dec 2026: Feasibility O&M indicator", () => {
  const rev = { _id: "r1", updatedAt: "x", viewOptionKey: "C" } as unknown as CommercialRevision;
  it("shows included / tier / term / yearly fee of the option being viewed, and that O&M is not in the EPC cost", async () => {
    privateRequestMock.mockResolvedValue({ data: { section: { enabled: true, tier: "standard", termYears: 3 }, offer: { enabled: true, kwp: 100, tier: "standard", segment: "commercial", termYears: 3, ratePerKwpYear: 400, rateFee: 40000, minimumFee: 60000, minimumFeeApplied: true, yearlyFee: 60000, pricePerKwpYear: 600, contractValue: 180000 }, note: "" } });
    wrap(<FeasibilityOmIndicator revision={rev} />);
    await waitFor(() => expect(screen.getByTestId("feasibility-om-included").textContent).toBe("Yes"));
    expect(screen.getByTestId("feasibility-om-tier").textContent).toBe("Standard");
    expect(screen.getByTestId("feasibility-om-term").textContent).toBe("3 years");
    expect(screen.getByTestId("feasibility-om-fee").textContent).toMatch(/60,000/);
    expect(screen.getByTestId("feasibility-om").textContent).toMatch(/not included in the project cost/);
  });
  it("an option without O&M says No; a role that cannot see the fee still sees included / tier / term", async () => {
    privateRequestMock.mockResolvedValue({ data: { section: { enabled: false }, offer: null, note: "" } });
    wrap(<FeasibilityOmIndicator revision={rev} />);
    await waitFor(() => expect(screen.getByTestId("feasibility-om-included").textContent).toBe("No"));
    expect(screen.queryByTestId("feasibility-om-tier")).toBeNull();
    cleanup();
    privateRequestMock.mockRejectedValue(new Error("403"));
    wrap(<FeasibilityOmIndicator revision={{ ...rev, omSection: { enabled: true, tier: "premium", termYears: 5 } } as unknown as CommercialRevision} />);
    await waitFor(() => expect(screen.getByTestId("feasibility-om-tier").textContent).toBe("Premium"));
    expect(screen.queryByTestId("feasibility-om-fee")).toBeNull();
  });
});

describe("M1 / L6 deal types", () => {
  it("has the four deal types; O&M contract and Service call are about an installed system", () => {
    expect(["new_system", "om_contract", "expansion", "service_call"].map((d) => dealTypeLabel(t)(d as never))).toEqual(["New system", "O&M contract", "Expansion", "Service call"]);
    expect(isOmDealType("om_contract")).toBe(true);
    expect(isOmDealType("service_call")).toBe(true);
    expect(isOmDealType("expansion")).toBe(false);
    expect(sizeLabel(t, "service_call")).toBe("Installed system size (kWp)");
  });
});

describe("M4 O&M section on the BOQ", () => {
  it("is off by default; switching it on sends tier and term; the fee is shown as a separate annual fee", async () => {
    privateRequestMock.mockImplementation(({ url, method }: { url: string; method?: string }) => {
      if (url.endsWith("/policy")) return Promise.resolve({ data: POLICY });
      if (method === "PATCH")
        return Promise.resolve({ data: { section: { enabled: true, tier: "standard", termYears: 1 }, offer: { enabled: true, kwp: 100, tier: "standard", segment: "commercial", termYears: 3, ratePerKwpYear: 400, rateFee: 40000, minimumFee: 60000, minimumFeeApplied: true, yearlyFee: 60000, pricePerKwpYear: 600, contractValue: 180000, escalationPct: 0.1, minimumFeeNote: "Minimum annual fee applied: 100 kWp x EGP 400 = EGP 40,000 is below the EGP 60,000 minimum, so the yearly fee is EGP 60,000." }, note: "A separate annual fee" } });
      return Promise.resolve({ data: { section: { enabled: false }, offer: null, note: "A separate annual fee" } });
    });
    wrap(<OmSectionCard revision={{ _id: "r1" } as CommercialRevision} canEdit />);
    const toggle = (await screen.findByTestId("om-section-toggle")) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalledWith(expect.objectContaining({ url: "commercial/revisions/r1/om-section", method: "PATCH", data: { enabled: true, tier: "standard", termYears: 1, segment: null } })));
    // M-T2 (MD decision 17 Dec 2026): 100 kWp factory Standard, 3 years - the EGP 60,000 minimum applies, 180,000 over the term, with a note on the BOQ line.
    await waitFor(() => expect(screen.getByTestId("om-section-offer").textContent).toMatch(/180,000/));
    expect(screen.getByTestId("om-section-minimum-fee").textContent).toMatch(/Minimum annual fee applied: 100 kWp x EGP 400 = EGP 40,000 is below the EGP 60,000 minimum/);
    expect(screen.getByTestId("om-section-offer").textContent).toMatch(/Yearly escalation: 10%/);
  });

  it("shows nothing to a role the API refuses the fee to", async () => {
    privateRequestMock.mockImplementation(({ url }: { url: string }) => (url.endsWith("/policy") ? Promise.resolve({ data: POLICY }) : Promise.reject(new Error("The O&M fee is selling information."))));
    wrap(<OmSectionCard revision={{ _id: "r1" } as CommercialRevision} canEdit={false} />);
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalled());
    expect(screen.queryByTestId("om-section")).toBeNull();
  });
});

describe("M5 Add O&M contract", () => {
  it("is offered on a Won project to the roles allowed, and creates the child contract", async () => {
    privateRequestMock.mockImplementation(({ method }: { method?: string }) =>
      method === "POST" ? Promise.resolve({ data: { _id: "om1", dealNumber: "DEAL-2026-008-OM1" } }) : Promise.resolve({ data: [] })
    );
    wrap(<OmContractsPanel project={{ _id: "p1", outcome: "Won" } as CommercialProject} canAdd />);
    fireEvent.click(await screen.findByTestId("om-add-contract"));
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalledWith(expect.objectContaining({ url: "commercial/om-contracts/from-project/p1", method: "POST" })));
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith("/dealengine/om-contracts/om1"));
  });

  it("is not offered on an open project", async () => {
    privateRequestMock.mockResolvedValue({ data: [] });
    wrap(<OmContractsPanel project={{ _id: "p1", outcome: "Open" } as CommercialProject} canAdd />);
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalled());
    expect(screen.queryByTestId("om-add-contract")).toBeNull();
  });
});

describe("M2 / M3 O&M lead fields", () => {
  it("search links an existing customer and lists their projects; a third-party system warns about the condition survey", async () => {
    privateRequestMock.mockResolvedValue({ data: [{ _id: "c1", name: "Nile Farms", phone: "0100", customerNumber: 12, projects: [{ _id: "pr1", projectCode: "PMP-000003", name: "Pump", dealNumber: "DEAL-2026-003", outcome: "Won" }] }] });
    const onChange = vi.fn();
    wrap(<LeadOmFields value={EMPTY_LEAD_OM} onChange={onChange} />);
    expect(screen.getByText(/needs a condition survey before pricing/)).toBeTruthy();
    fireEvent.change(screen.getByTestId("lead-om-customer-search"), { target: { value: "Nile" } });
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalledWith(expect.objectContaining({ url: "crm/leads/customer-search", params: { keyword: "Nile" } })), { timeout: 2000 });
    expect(leadOmPayload({ ...EMPTY_LEAD_OM, omInverterBrand: " SMA ", omCommissioningYear: 2021, customer: "c1" })).toEqual({ omInverterBrand: "SMA", omCommissioningYear: 2021, omBuiltByReservia: false, customer: "c1", omProject: null });
  });
});
