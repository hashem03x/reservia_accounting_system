// The pay drawer only displays what the server computed: paid days and taxable-pay components.
import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PayDrawer } from "./views-pay";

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
  });
});
