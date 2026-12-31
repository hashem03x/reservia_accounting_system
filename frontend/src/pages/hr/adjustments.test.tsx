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
const CASH = { id: "cash", code: "10000001", name: "Staff Advances", nameAr: "سلف العاملين", type: "asset", isActive: true };
const DUE = { id: "due", code: "20000009", name: "Due to Staff", type: "liability", isActive: true };
const PARENT = { id: "par", code: "10000000", name: "Current Assets", type: "asset", isActive: true, error: "10000000 Current Assets is a parent account" };
const chart = [PARENT, CASH, DUE, ...accounts].map((a) => ({ nameAr: null, error: a.id === "old" ? "4 Old is inactive" : a.id === "pay" ? "3 Salaries Payable is used by the payroll mapping" : null, ...a }));
const mapped = (key: string) => ({ key, label: key, group: "salary", kind: "expense", account: GA, category: null, accountError: null, categoryError: null });
const mapping = { groups: [], mapping: ["sal", "allow", "net"].map(mapped), legacy: false, canEdit: false, conversion: [], options: { accounts, categories: [], eligibleTypes: { expense: ["expense", "cogs"], liability: ["liability"] }, adjustmentAccounts: chart } };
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

describe("Adjustment account dropdown", () => {
  const open = async () => {
    show(<PayAdjustments empId="e1" list={[]} />);
    await waitFor(() => expect(input("pay-adj-account").disabled).toBe(false));
    fireEvent.click(input("pay-adj-account"));
    await screen.findByText("50000002 - Labour Wages");
  };
  const offered = () => screen.queryAllByRole("option", { hidden: true }).filter((o) => o.tagName !== "OPTION").map((o) => o.textContent); // not the Type <select>'s

  it("offers every eligible account under its type, default first, and no ineligible one", async () => {
    await open();
    expect(offered()).toEqual(["40000003 - G&A Expenses (default)", "40000003 - G&A Expenses", "50000002 - Labour Wages", "10000001 - Staff Advances", "20000009 - Due to Staff"]);
    const group = (name: string) => screen.getByText(name).parentElement!.textContent;
    expect(group("Assets")).toBe("Assets10000001 - Staff Advances");
    expect(group("Liabilities")).toBe("Liabilities20000009 - Due to Staff");
    expect(screen.queryByText("Equity")).toBeNull();
    expect(screen.queryByText("Revenue")).toBeNull();
  });

  it("searches by code, English name and Arabic name", async () => {
    await open();
    for (const q of ["10000001", "staff adv", "سلف"]) {
      fireEvent.change(input("pay-adj-account"), { target: { value: q } });
      expect(offered()).toEqual(["10000001 - Staff Advances"]);
      expect(screen.getByText("Assets")).toBeTruthy();
      expect(screen.queryByText("Expenses")).toBeNull();
    }
  });

  it("selects the shown account when opened, so typing replaces it", async () => {
    await open();
    const i = input("pay-adj-account");
    expect(i.value.slice(i.selectionStart!, i.selectionEnd!)).toBe("40000003 - G&A Expenses (default)");
  });

  it("changes the account of an edited adjustment", async () => {
    show(<PayAdjustments empId="e1" list={[{ _id: "a1", empId: "e1", label: "Advance", type: "ded", amount: 100, taxable: true, account: "lab" }]} />);
    await waitFor(() => expect(input("pay-adj-account").disabled).toBe(false));
    fireEvent.click(screen.getByText("Edit"));
    expect(input("pay-adj-account").value).toBe("50000002 - Labour Wages");
    fireEvent.click(input("pay-adj-account"));
    fireEvent.click(await screen.findByText("10000001 - Staff Advances"));
    fireEvent.click(screen.getByText("Save adjustment"));
    await waitFor(() => expect(hr.call).toHaveBeenCalledWith("PATCH", "adjustments/a1", { label: "Advance", type: "ded", amount: 100, taxable: true, account: "cash" }));
  });

  it("keeps a stored account that is no longer eligible selected, and sends it unchanged", async () => {
    show(<PayAdjustments empId="e1" list={[{ _id: "a1", empId: "e1", label: "Penalty", type: "ded", amount: 100, taxable: true, account: "old" }]} />);
    await waitFor(() => expect(input("pay-adj-account").disabled).toBe(false));
    fireEvent.click(screen.getByText("Edit"));
    expect(input("pay-adj-account").value).toBe("4 - Old (inactive)");
    fireEvent.click(screen.getByText("Save adjustment"));
    await waitFor(() => expect(hr.call).toHaveBeenCalledWith("PATCH", "adjustments/a1", { label: "Penalty", type: "ded", amount: 100, taxable: true, account: "old" }));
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

  it("shows no expense category on a chosen account that is not an expense", async () => {
    const category = { id: "c1", name: "Payroll costs", isActive: true };
    hr.request.mockResolvedValue({ data: { ...mapping, mapping: mapping.mapping.map((m) => ({ ...m, category })) } });
    hr.state = stateOf({ role: "finance" }, "approved", [row({ ded: 100, net: 900, adjAccounts: [{ account: "lab", type: "ded", amount: 70 }, { account: "cash", type: "ded", amount: 30 }] })]);
    show(<Erp />);
    const cells = async (name: string) => (await screen.findByText(name)).closest("tr")!.querySelectorAll("td");
    expect((await cells("10000001 - Staff Advances"))[1].textContent).toBe("");
    expect((await cells("50000002 - Labour Wages"))[1].textContent).toBe("Payroll costs");
  });
});
