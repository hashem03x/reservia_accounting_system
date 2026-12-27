// The pay table and drawer only display what the server computed: paid days and taxable-pay components.
import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Payroll, PayDrawer } from "./views-pay";

const hr = vi.hoisted(() => ({ state: null as unknown }));
vi.mock("./hr-context", async (orig) => ({
  ...(await orig<typeof import("./hr-context")>()),
  useHr: () => ({ state: hr.state, month: "2026-12", call: vi.fn(), toast: vi.fn(), openPdf: vi.fn() }),
}));
vi.mock("./ui", async (orig) => ({ ...(await orig<typeof import("./ui")>()), useModal: () => ({ close: vi.fn(), open: vi.fn(), go: vi.fn() }) }));
vi.mock("@/context/LanguageContext", () => ({ useLanguage: () => ({ language: "en", translate: (en: string) => en }) }));

const row = (extra: object, trace: object) => ({
  id: "e1", name: "Test Person", t: { present: 9, absent: 0, uleave: 0, leave: 0, sick: 0, emp: 12, late: 0 }, otHours: 0, nVisits: 0,
  basic: 10706.67, transport: 1466.67, earn: 13640, net: 11220.61, cost: 13640, insEr: 0, insEmp: 673.57, insBase: 16700, tax: 1739, taxProrated: 1739, taxFullMonthEquivalent: 1739,
  taxTrace: { method: "prorated", periodTaxableEarnings: 13640, insuranceDeducted: 673.57, incomeGroup: "A", annualTax: 0, brackets: [], ...trace },
  ...extra,
});
const show = (r: object) => {
  hr.state = { cfg: { perDiemTaxable: false }, role: "finance", payroll: { status: "closed", rows: [r] }, employees: [], adjustments: [], visits: [], expenses: [] };
  render(
    <MantineProvider>
      <PayDrawer id="e1" />
    </MantineProvider>
  );
};

describe("PayDrawer", () => {
  afterEach(cleanup);
  it("shows the paid days and the nonzero taxable parts from the server", () => {
    show(row({ payDays: 11, partMonth: true }, { components: { fixed: 13640, absence: 0, late: 0, overtime: 0, commission: 0, additions: 0, site: 0, reimbursements: 0 } }));
    expect(screen.getByText("Basic gross salary (part month, 11 of 30 days)")).toBeTruthy();
    const taxable = within(screen.getByTestId("pay-taxable"));
    expect(taxable.getByText("Fixed pay including fixed allowances")).toBeTruthy();
    expect(taxable.queryByText("Overtime")).toBeNull();
    expect(taxable.getByText("-674")).toBeTruthy();
  });

  it("keeps the old wording for a row frozen without the new fields", () => {
    show(row({}, {}));
    expect(screen.getByText("Basic gross salary (part month)")).toBeTruthy();
    expect(screen.queryByTestId("pay-taxable")).toBeNull();
    expect(screen.queryByTestId("pay-tax-steps")).toBeNull();
  });

  it("shows each step of the annualized-by-days tax exactly as the server sent it", () => {
    // Deliberately not consistent with each other: the drawer must not derive any of them.
    show(row({ tax: 3795.69, taxProrated: 1111, taxFullMonthEquivalent: 2222 }, {
      method: "annualizedDays", periodTaxableEarnings: 18880, workedDays: 11, monthlyEquivalent: 51490.909, annualGross: 617890.909, annualInsurance: 123,
      personalExemptionApplied: 20000, netOfPersonalExemption: 597890.909, roundedAnnualIncome: 597890, annualTax: 124222.5, monthlyTax: 10351.875, periodTax: 3795.6875,
    }));
    const cells = [...screen.getByTestId("pay-tax-steps").querySelectorAll("tr")].map((tr) => [...tr.children].map((td) => td.textContent));
    expect(cells.slice(1)).toEqual([
      ["Taxable pay for the period", "18,880.00"],
      ["Days paid (of 30)", "11"],
      ["Monthly equivalent", "51,490.91"],
      ["Annual gross", "617,890.91"],
      ["Annual insurance", "123.00"],
      ["Personal exemption", "20,000.00"],
      ["Annual taxable income", "597,890.91"],
      ["Annual taxable income, rounded down", "597,890.00"],
      ["Annual tax", "124,222.50"],
      ["Monthly tax", "10,351.88"],
      ["Income tax for the period", "3,795.69"],
    ]);
    expect(screen.queryByText(/Income tax by method/)).toBeNull();
  });
});

describe("Payroll table insurance", () => {
  afterEach(cleanup);
  it("shows a word instead of -0 and totals the employee share only", () => {
    const rows = [
      { id: "a", code: "A", insEmp: 1100, insEr: 1875, insCategory: "employee", insStatus: "due" },
      { id: "b", code: "B", insEmp: 0, insEr: 0, insCategory: "none", insStatus: "notInsured" },
      { id: "c", code: "C", insEmp: 0, insEr: 0, insCategory: "none", insStatus: "review" },
      { id: "d", code: "D", insEmp: 0, insEr: 0, insCategory: "employee", insStatus: "notDue", insNotDue: "joined" },
      { id: "e", code: "E", insEmp: 0, insEr: 0, insCategory: "employee", insStatus: "misconfigured" },
      // Frozen before the status existed.
      { id: "f", code: "F", insEmp: 0, insEr: 0, insCategory: "none" },
    ].map((r) => row(r, {}));
    hr.state = { cfg: {}, role: "finance", canSeePay: true, time: {}, payroll: { status: "closed", rows, issues: [], log: [] }, employees: [], adjustments: [], visits: [], expenses: [] };
    render(
      <MantineProvider>
        <Payroll />
      </MantineProvider>
    );
    expect(rows.map((r) => screen.getByTestId(`pay-ins-${(r as unknown as { code: string }).code}`).textContent)).toEqual([
      "-1,100", "Not insured", "Check setup", "Not due (joined mid-month)", "Check setup", "Not insured",
    ]);
    expect(screen.getByTestId("pay-total-ins").textContent).toBe("-1,100");
  });
});
