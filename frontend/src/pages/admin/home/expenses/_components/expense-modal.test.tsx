import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import { WarehousesContext } from "@/context/WarehousesContext";
import { forgetWorkflowEntry } from "@/components/global/workflow/use-workflow";
import ExpenseModal from "./expense-modal";

// Charges in the Add Expense form: a mandatory cash account, shown as Paid with nothing remaining,
// none of the vendor / VAT / withholding / payment controls, and nothing left over in the request.
// The server's own checks are covered by backend chargesExpense.test.js.
const requestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => requestMock }));
vi.mock("@/context/UserContext", () => ({ useUser: () => ({ user: { _id: "u1", role: "admin" } }) }));
vi.mock("@/hooks/useWarehouseHelpers", () => ({ default: () => ({ updateWarehouseBalanceById: vi.fn() }) }));
// Mantine's Select does not open reliably inside the app's Modal under jsdom.
vi.mock("@/components/ui/modal", () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const byUrl: Record<string, unknown> = {
  "expenses/account-options": [{ _id: "exp1", code: "61000001", name: "Office Rent" }],
  "accounts/cash-equivalent-eligible": [{ _id: "cash1", code: "11000001", name: "Bank Misr" }],
  "expense-categories": [],
};

beforeEach(() => {
  forgetWorkflowEntry();
  requestMock.mockReset();
  requestMock.mockImplementation(({ url, method }: { url: string; method?: string }) =>
    Promise.resolve({ data: method === "POST" ? { _id: "new1" } : (byUrl[url] ?? []) }),
  );
});
afterEach(() => cleanup());

const open = () =>
  render(
    <MemoryRouter>
      <MantineProvider>
        <LanguageProvider>
          <WarehousesContext.Provider value={{ data: [], setData: vi.fn(), loading: false, error: "", reFetch: vi.fn() } as never}>
            <ExpenseModal opened close={vi.fn()} callback={vi.fn()} />
          </WarehousesContext.Provider>
        </LanguageProvider>
      </MantineProvider>
    </MemoryRouter>,
  );

const input = (name: RegExp) => screen.getByRole("textbox", { name }) as HTMLInputElement;
const choose = async (label: RegExp, option: RegExp) => {
  await waitFor(() => expect(input(label).disabled).toBe(false)); // options load after the control appears
  fireEvent.click(input(label));
  fireEvent.click(await screen.findByRole("option", { name: option }));
};
const create = () => screen.getByRole("button", { name: /^Create$/ }) as HTMLButtonElement;

describe("ExpenseModal - charges", () => {
  it("swaps in the mandatory cash account, shows Paid / remaining 0 and sends only the charges fields", async () => {
    open();
    // Something entered for another type first: none of it may reach the request.
    fireEvent.change(input(/VAT %/i), { target: { value: "14" } });
    fireEvent.click(screen.getByLabelText(/Pay now/i));
    await choose(/Expense Type/i, /^Charges$/);

    expect(screen.queryByRole("textbox", { name: /VAT %/i })).toBeNull();
    expect(screen.queryByRole("textbox", { name: /Withholding/i })).toBeNull();
    expect(screen.queryByRole("textbox", { name: /^Vendor/i })).toBeNull();
    expect(screen.queryByRole("textbox", { name: /Liability Account/i })).toBeNull();
    expect(screen.queryByLabelText(/Pay now/i)).toBeNull();
    expect(screen.queryByRole("textbox", { name: /Warehouse/i })).toBeNull();
    expect(screen.getByTestId("expense-charges-summary").textContent).toMatch(/Status: Paid - Remaining: 0/);

    await choose(/^Expense Account/i, /Office Rent/);
    fireEvent.change(input(/^Amount/i), { target: { value: "500" } });
    expect(create().disabled).toBe(true); // no cash account yet
    await choose(/Cash & Cash Equivalent Account/i, /Bank Misr/);
    await waitFor(() => expect(create().disabled).toBe(false));
    fireEvent.click(create());

    await waitFor(() => expect(requestMock.mock.calls.some(([a]) => a.method === "POST")).toBe(true));
    const sent = JSON.parse(JSON.stringify(requestMock.mock.calls.find(([a]) => a.method === "POST")![0].data));
    expect(sent).toEqual({ expenseType: "charges", expenseAccount: "exp1", cashAccount: "cash1", amount: 500, date: sent.date });
  });

  it("switching back to another type restores its controls and drops the cash account", async () => {
    open();
    await choose(/Expense Type/i, /^Charges$/);
    await choose(/Cash & Cash Equivalent Account/i, /Bank Misr/);
    await choose(/Expense Type/i, /Salary Expense/);
    expect(screen.queryByRole("textbox", { name: /Cash & Cash Equivalent Account/i })).toBeNull();
    expect(input(/VAT %/i)).toBeTruthy();
    expect(screen.getByLabelText(/Pay now/i)).toBeTruthy();
    await choose(/Expense Type/i, /^Charges$/);
    expect(input(/Cash & Cash Equivalent Account/i).value).toBe("");
  });
});
