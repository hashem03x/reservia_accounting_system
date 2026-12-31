// Payroll adjustments: the account next to Adjust, what is sent, and the journal preview split.
import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PayAdjustments } from "./adjustments";
import { Erp, Payroll } from "./views-pay";

const hr = vi.hoisted(() => ({ state: null as unknown, call: vi.fn(), open: vi.fn(), request: vi.fn() }));
vi.mock("./hr-context", async (orig) => ({
  ...(await orig<typeof import("./hr-context")>()),
  useHr: () => ({ state: hr.state, month: "2026-12", ready: true, call: hr.call, toast: vi.fn(), openPdf: vi.fn(), download: vi.fn() }),
}));
vi.mock("./ui", async (orig) => ({ ...(await orig<typeof import("./ui")>()), useModal: () => ({ close: vi.fn(), open: hr.open, go: vi.fn() }) }));
vi.mock("@/context/LanguageContext", () => ({ useLanguage: () => ({ language: "en", translate: (en: string) => en }) }));
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => hr.request }));

const GA = { id: "ga", code: "40000003", name: "G&A Expenses", type: "expense", isActive: true };
const LABOUR = { id: "lab", code: "50000002", name: "Labour Wages", type: "cogs", isActive: true };
const accounts = [GA, LABOUR, { id: "old", code: "4", name: "Old", type: "expense", isActive: false }, { id: "pay", code: "3", name: "Salaries Payable", type: "liability", isActive: true }];
const mapped = (key: string) => ({ key, label: key, group: "salary", kind: "expense", account: GA, category: null, accountError: null, categoryError: null });
const mapping = { groups: [], mapping: ["sal", "allow", "net"].map(mapped), legacy: false, canEdit: false, conversion: [], options: { accounts, categories: [], eligibleTypes: { expense: ["expense", "cogs"], liability: ["liability"] } } };
const row = (extra: object = {}) => ({
  id: "e1", code: "E1", name: "Test Person", role: "", t: { present: 9 }, otHours: 0, basic: 1000, transport: 0, incentive: 0, other: 0, comm: 0, otPay: 0, site: 0, reimb: 0, insEr: 0, insEmp: 0, insOwner: 0,
  absDed: 0, lateDed: 0, addTx: 0, addNo: 0, ded: 0, martyrsAmt: 0, tax: 0, net: 1000, cost: 1000, fixed: 1000, ...extra,
});
const stateOf = (over: object = {}, status = "draft", rows: object[] = [row()]) => ({ cfg: {}, role: "hr", canSeePay: true, time: {}, employees: [], adjustments: [], visits: [], expenses: [], payroll: { status, rows, issues: [], log: [], erp: null }, ...over });
const show = (ui: React.ReactElement) => render(<MantineProvider>{ui}</MantineProvider>);
const input = (id: string) => screen.getByTestId(id) as HTMLInputElement;

beforeEach(() => {
  hr.call.mockReset().mockResolvedValue({ data: {} });
  hr.open.mockReset();
  hr.request.mockReset().mockResolvedValue({ data: mapping });
});
afterEach(cleanup);

describe("Payroll table", () => {
  it("defaults to the mapped G&A account and opens Adjust with the account chosen", async () => {
    hr.state = stateOf();
    show(<Payroll />);
    await waitFor(() => expect(input("pay-adj-account-E1").value).toBe("40000003 - G&A Expenses (default)"));
    fireEvent.click(screen.getByTestId("pay-adjust-E1"));
    expect(hr.open).toHaveBeenLastCalledWith({ type: "pay", id: "e1", account: "" });
    fireEvent.click(input("pay-adj-account-E1"));
    expect(screen.queryByText("3 - Salaries Payable")).toBeNull();
    expect(screen.queryByText(/4 - Old/)).toBeNull();
    fireEvent.click(await screen.findByText("50000002 - Labour Wages"));
    expect(input("pay-adj-account-E1").value).toBe("50000002 - Labour Wages");
    fireEvent.click(screen.getByTestId("pay-adjust-E1"));
    expect(hr.open).toHaveBeenLastCalledWith({ type: "pay", id: "e1", account: "lab" });
  });

  it("is not offered once the month left draft, nor to Finance", () => {
    for (const s of [stateOf({}, "approved"), stateOf({ role: "finance" })]) {
      hr.state = s;
      show(<Payroll />);
      expect(screen.queryByTestId("pay-adjust-E1")).toBeNull();
      expect(hr.request).not.toHaveBeenCalled();
      cleanup();
    }
  });
});

describe("PayAdjustments", () => {
  const list = [{ _id: "a1", empId: "e1", label: "Penalty", type: "ded", amount: 100, taxable: true, account: "lab" }, { _id: "a2", empId: "e1", label: "Bonus", type: "add", amount: 50, taxable: true, account: null }];

  it("sends the chosen account with a new adjustment", async () => {
    show(<PayAdjustments empId="e1" list={list} account="lab" />);
    await waitFor(() => expect(input("pay-adj-account").value).toBe("50000002 - Labour Wages"));
    expect(screen.getByTestId("pay-adj-a1").textContent).toContain("50000002 - Labour Wages");
    expect(screen.getByTestId("pay-adj-a2").textContent).toContain("40000003 - G&A Expenses (default)");
    fireEvent.change(input("f-label"), { target: { value: "Late" } });
    fireEvent.change(input("f-amount"), { target: { value: "20" } });
    fireEvent.click(screen.getByTestId("pay-adj-add"));
    await waitFor(() => expect(hr.call).toHaveBeenCalledWith("POST", "adjustments", { empId: "e1", month: "2026-12", label: "Late", type: "add", amount: 20, taxable: true, account: "lab" }));
  });

  it("keeps an adjustment's account when it is edited", async () => {
    show(<PayAdjustments empId="e1" list={list} />);
    await waitFor(() => expect(input("pay-adj-account").disabled).toBe(false));
    fireEvent.click(within(screen.getByTestId("pay-adj-a1")).getByText("Edit"));
    expect(input("pay-adj-account").value).toBe("50000002 - Labour Wages");
    fireEvent.change(input("f-amount"), { target: { value: "120" } });
    fireEvent.click(screen.getByText("Save adjustment"));
    await waitFor(() => expect(hr.call).toHaveBeenCalledWith("PATCH", "adjustments/a1", { label: "Penalty", type: "ded", amount: 120, taxable: true, account: "lab" }));
  });
});

describe("ERP link journal preview", () => {
  it("shows a chosen account on its own line, with the same total", async () => {
    hr.state = stateOf({ role: "finance" }, "approved", [row({ ded: 100, net: 900, adjAccounts: [{ account: "lab", type: "ded", amount: 70 }] })]);
    show(<Erp />);
    const cell = await screen.findByText("50000002 - Labour Wages");
    expect(cell.closest("tr")!.textContent).toContain("70");
    const rest = screen.getByText("Manual payroll adjustments (deductions)").closest("tr")!;
    expect(rest.textContent).toContain("40000003 - G&A Expenses");
    expect(rest.textContent).toContain("30");
  });
});
