import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import LeadModal from "@/components/global/lead-modal";
import { LeadSizeField } from "./lead-size-field";
import { isSizeMissing, sizeError, sizeLabel } from "./lead-size";
import { CapacityCheckRow, capacityGap } from "@/pages/commercial/projects/[id]/_components/overview-tab";

// Developer Note Rev 01, Part C (17 Dec 2026) - the lead size and comments, UI side. The network seam
// (usePrivateRequest) is mocked; the server rules are covered by backend test/crm/leadSizeCommentsRev01.test.js.
const privateRequestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => privateRequestMock }));
vi.mock("@/context/SystemAccessContext", () => ({ useSystemAccess: () => ({ systems: { CRM: { role: "bdm" } } }) }));

const t = (en: string) => en;
const wrap = (ui: React.ReactNode) =>
  render(
    <MantineProvider>
      <LanguageProvider>{ui}</LanguageProvider>
    </MantineProvider>
  );

beforeEach(() => privateRequestMock.mockReset());
afterEach(() => cleanup());

describe("lead-size rules (L2 / L4 / L6)", () => {
  it("names the field, per deal type, and checks above 0 / two decimals", () => {
    expect(sizeLabel(t, "new_system")).toBe("Approx. system size (kWp)");
    expect(sizeLabel(t, "om_contract")).toBe("Installed system size (kWp)");
    expect(sizeError(t, "", "new_system")).toMatch(/^Approx\. system size \(kWp\) is required/);
    expect(sizeError(t, 0, "om_contract")).toMatch(/^Installed system size \(kWp\) must be a number above 0/);
    expect(sizeError(t, 7.125, "new_system")).toMatch(/at most two decimals/);
    expect(sizeError(t, 7.25, "new_system")).toBeNull();
    expect(isSizeMissing({ systemSizeKwp: null })).toBe(true);
    expect(isSizeMissing({ systemSizeKwp: 12 })).toBe(false);
  });
});

describe("New Lead (L-T1, L1, L2)", () => {
  function fillRequired() {
    fireEvent.change(screen.getByLabelText(/^Phone/), { target: { value: "01012345678" } });
  }

  it("L-T1: is not saved without a size - the message names the field, and nothing is sent", async () => {
    wrap(<LeadModal opened close={() => {}} callback={() => {}} />);
    fillRequired();
    const form = screen.getByTestId("lead-size-input").closest("form") as HTMLFormElement;
    fireEvent.submit(form);
    await waitFor(() => expect(screen.getAllByText(/Approx\. system size \(kWp\) is required/).length).toBeGreaterThan(0));
    expect(privateRequestMock).not.toHaveBeenCalledWith(expect.objectContaining({ url: "crm/leads", method: "POST" }));
  });

  it("L-T1 retest: Create Lead is disabled while the size is missing or invalid, with the message beside the field; a valid size enables it", async () => {
    wrap(<LeadModal opened close={() => {}} callback={() => {}} />);
    fillRequired();
    const button = screen.getByTestId("lead-create-submit") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByTestId("lead-create-size-blocked").textContent).toMatch(/Approx\. system size \(kWp\) is required/);
    // The message is on the field itself too (Mantine renders the error under the input).
    expect(screen.getAllByText(/Approx\. system size \(kWp\) is required/).length).toBeGreaterThan(1);
    fireEvent.change(screen.getByTestId("lead-size-input"), { target: { value: "0" } });
    await waitFor(() => expect(screen.getByTestId("lead-create-size-blocked").textContent).toMatch(/must be a number above 0/));
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByTestId("lead-size-input"), { target: { value: "12.5" } });
    await waitFor(() => expect(screen.queryByTestId("lead-create-size-blocked")).toBeNull()); // the size no longer blocks it (channel and source still apply)
  });

  it("L6: an O&M contract lead asks for the Installed system size", async () => {
    wrap(<LeadModal opened close={() => {}} callback={() => {}} />);
    expect(screen.getByLabelText(/Approx\. system size \(kWp\)/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("lead-deal-type"));
    fireEvent.click(await screen.findByText("O&M contract"));
    await waitFor(() => expect(screen.getByLabelText(/Installed system size \(kWp\)/)).toBeTruthy());
  });

  it("L1 + L2: a lead with a size is sent with its size, deal type and comment", async () => {
    privateRequestMock.mockResolvedValue({ data: { _id: "l1" } });
    wrap(<LeadModal opened close={() => {}} callback={() => {}} />);
    fillRequired();
    fireEvent.change(screen.getByTestId("lead-size-input"), { target: { value: "7.5" } });
    fireEvent.change(screen.getByTestId("lead-comments"), { target: { value: "Call after 5 pm." } });
    fireEvent.submit(screen.getByTestId("lead-size-input").closest("form") as HTMLFormElement);
    await waitFor(() =>
      expect(privateRequestMock).toHaveBeenCalledWith(
        expect.objectContaining({ url: "crm/leads", method: "POST", data: expect.objectContaining({ systemSizeKwp: 7.5, dealType: "new_system", comments: "Call after 5 pm." }) })
      )
    );
  });
});

describe("Size helper (L3 / L-T2 / L-T3)", () => {
  it("asks the server for a suggestion from the bill and fills the field only when the user presses Use", async () => {
    privateRequestMock.mockResolvedValue({ data: { kwp: 7, basis: "EGP 3500 a month on the household tariff" } });
    const onChange = vi.fn();
    wrap(<LeadSizeField value="" onChange={onChange} dealType="new_system" segment="villa" />);
    fireEvent.click(screen.getByTestId("lead-size-helper-toggle"));
    fireEvent.change(screen.getByTestId("lead-size-helper-bill"), { target: { value: "3500" } });
    fireEvent.click(screen.getByTestId("lead-size-helper-suggest"));
    await waitFor(() => expect(screen.getByTestId("lead-size-suggestion").textContent).toMatch(/7 kWp/));
    expect(privateRequestMock).toHaveBeenCalledWith(expect.objectContaining({ url: "crm/leads/size-suggestion", method: "POST", data: expect.objectContaining({ segment: "villa", monthlyBillEgp: 3500 }) }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("lead-size-use-suggestion"));
    expect(onChange).toHaveBeenCalledWith(7);
  });

  it("a farm asks for the pump horsepower", async () => {
    privateRequestMock.mockResolvedValue({ data: { kwp: 41.8, basis: "40 HP x 0.746 x 1.4" } });
    wrap(<LeadSizeField value="" onChange={() => {}} dealType="new_system" segment="farm" />);
    fireEvent.click(screen.getByTestId("lead-size-helper-toggle"));
    fireEvent.change(screen.getByTestId("lead-size-helper-hp"), { target: { value: "40" } });
    fireEvent.click(screen.getByTestId("lead-size-helper-suggest"));
    await waitFor(() => expect(screen.getByTestId("lead-size-suggestion").textContent).toMatch(/41\.8 kWp/));
    expect(privateRequestMock).toHaveBeenCalledWith(expect.objectContaining({ data: { segment: "farm", pumpHp: 40 } }));
  });
});

describe("Estimate vs design (L5 / L-T6)", () => {
  it("lead 50 kWp, design 80 kWp -> +60% and flagged; within 30% not flagged; nothing without both figures", () => {
    expect(capacityGap(50, 80)).toEqual({ gapPct: 0.6, flag: true });
    expect(capacityGap(100, 130).flag).toBe(false);
    wrap(<CapacityCheckRow estimatedKwp={50} designKwp={80} />);
    const row = screen.getByTestId("capacity-check");
    expect(row.textContent).toMatch(/\+60%/);
    expect(row.textContent).toMatch(/gap above 30%/);
    cleanup();
    // Client retest 18 Dec 2026: the row is always shown, saying which figure is missing (no flag).
    wrap(<CapacityCheckRow estimatedKwp={null} designKwp={80} />);
    const missing = screen.getByTestId("capacity-check");
    expect(missing.textContent).toMatch(/not entered on the CRM lead/);
    expect(missing.textContent).not.toMatch(/gap above 30%/);
  });
});

describe("Category on the lead (DE-CR-CAT-01, T-02)", () => {
  it("a water heating lead asks for litres per day, never kWp, and sends the size in that unit", async () => {
    const categories = [{ name: "Solar Water Heating", nameAr: null, aliases: [], sizeLabelEn: "Approx. litres per day", sizeLabelAr: "", sizeUnit: "L/day", isPv: false, active: true }];
    privateRequestMock.mockImplementation(async (req?: { url: string }) => ({ data: req?.url === "crm/leads/categories" ? categories : { _id: "l1" } }));
    wrap(<LeadModal opened close={() => {}} callback={() => {}} />);
    fireEvent.change(screen.getByLabelText(/^Phone/), { target: { value: "01012345678" } });
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId("lead-category"));
    fireEvent.click(await screen.findByText("Solar Water Heating"));
    expect(screen.getByLabelText(/Approx\. litres per day/)).toBeTruthy();
    expect(screen.queryByText(/kWp/)).toBeNull();
    fireEvent.change(screen.getByTestId("lead-size-input"), { target: { value: "500" } });
    fireEvent.submit(screen.getByTestId("lead-size-input").closest("form") as HTMLFormElement);
    await waitFor(() => expect(privateRequestMock).toHaveBeenCalledWith(expect.objectContaining({ url: "crm/leads", method: "POST", data: expect.objectContaining({ category: "Solar Water Heating", sizeValue: 500 }) })));
    const sent = privateRequestMock.mock.calls.map(([r]) => r).find((r) => r.method === "POST");
    expect(sent.data.systemSizeKwp).toBeUndefined();
  });
});
