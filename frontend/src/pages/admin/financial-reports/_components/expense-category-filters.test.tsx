import { useState } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import ExpenseCategoryFilters from "./expense-category-filters";
import { filterLine } from "./filter-labels";

// Expenses by Category filters: several categories, account options from the server narrowed by
// them, and account choices that stop being valid are dropped. Query behaviour is covered by backend
// expensesByCategoryFilters.test.js.
const requestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => requestMock }));

const travel = "a".repeat(24);
const rent = "1".repeat(24);
const fuel = "2".repeat(24);
const account = (_id: string, code: string, name: string, isActive = true) => ({ _id, code, name, isActive });

beforeEach(() => {
  requestMock.mockReset();
  requestMock.mockImplementation(({ url, params }: { url: string; params?: { category?: string } }) => {
    if (url === "expense-categories") return Promise.resolve({ data: [{ _id: travel, name: "Travel", isActive: true }] });
    const narrowed = [account(fuel, "61000002", "Fuel", false)];
    return Promise.resolve({ data: params?.category ? narrowed : [account(rent, "61000001", "Office Rent"), ...narrowed] });
  });
});
afterEach(() => cleanup());

let latest: Record<string, string> = {};
function Harness({ initial }: { initial: Record<string, string> }) {
  const [values, setValues] = useState(initial);
  latest = values;
  return <ExpenseCategoryFilters values={values} onChange={setValues} withAccount />;
}
const show = (initial: Record<string, string>) =>
  render(
    <MantineProvider>
      <LanguageProvider>
        <Harness initial={initial} />
      </LanguageProvider>
    </MantineProvider>,
  );
const pick = async (label: RegExp, option: RegExp) => {
  fireEvent.click(screen.getByRole("textbox", { name: label }));
  fireEvent.click(await screen.findByRole("option", { name: option }));
};

describe("Expenses by Category filters", () => {
  it("chooses several categories and drops the accounts they do not use", async () => {
    show({ account: `${rent},${fuel}` });
    await waitFor(() => expect(requestMock).toHaveBeenCalledWith(expect.objectContaining({ url: "accounting-reports/expense-category-accounts", params: {} })));
    expect(latest.account).toBe(`${rent},${fuel}`);

    await pick(/Expense Category/i, /Travel/);
    await waitFor(() => expect(latest.account).toBe(fuel));
    expect(latest.category).toBe(travel);
    await pick(/Expense Category/i, /No category/);
    await waitFor(() => expect(latest.category).toBe(`${travel},none`));
    await waitFor(() => expect(requestMock).toHaveBeenCalledWith(expect.objectContaining({ params: { category: `${travel},none` } })));
  });

  it("describes a multiple choice without raw ids", () => {
    const t = (en: string) => en;
    expect(filterLine("category", `${travel},none`, t)).toBe("Category: selected (2)");
    expect(filterLine("category", "none", t)).toBe("Category: No category");
    expect(filterLine("account", rent, t)).toBe("Account: selected");
  });
});
