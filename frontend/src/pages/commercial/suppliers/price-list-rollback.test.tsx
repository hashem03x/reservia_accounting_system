import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import { SystemAccessContext } from "@/context/SystemAccessContext";
import PriceListUpload from "./price-list-upload";

// A5 (30 Nov 2026): upload history shows "Loading" while it loads; Roll back asks first (file name,
// number of prices, "this restores the earlier prices"), then shows progress and stays locked until
// the server says it is done. Only the network seam is mocked.
const privateRequestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => privateRequestMock }));

const upload = (o: Record<string, unknown> = {}) => ({
  _id: "u1", supplierCode: "SUP-0001", supplierName: "Al Hoda", fileName: "hoda-nov.xlsx", validityDate: null, mapping: {}, headers: [], summary: {},
  status: "confirmed", uploadedByName: "MD", createdAt: "2026-11-29T10:00:00Z", confirmedAt: "2026-11-29T10:05:00Z", flaggedRevisions: 0, counts: { rows: 475, errors: 0, imported: 475 }, ...o,
});

function renderIt() {
  render(
    <MantineProvider>
      <LanguageProvider>
        <SystemAccessContext.Provider value={{ systems: { COMMERCIAL: { role: "md" } } as never, loading: false, error: "", reFetch: () => {} }}>
          <PriceListUpload supplierId="s1" canEdit onChanged={() => {}} />
        </SystemAccessContext.Provider>
      </LanguageProvider>
    </MantineProvider>
  );
}

beforeEach(() => privateRequestMock.mockReset());
afterEach(() => cleanup());

describe("Supplier price list history and rollback (A5)", () => {
  it("shows Loading (not 'No uploads yet') while the history loads", async () => {
    privateRequestMock.mockImplementation(() => new Promise((r) => setTimeout(() => r({ data: [] }), 150)));
    renderIt();
    expect(screen.getByTestId("price-list-history-loading")).toBeTruthy();
    expect(screen.queryByText("No uploads yet.")).toBeNull();
    await waitFor(() => expect(screen.getByText("No uploads yet.")).toBeTruthy());
  });

  it("asks for confirmation (file, number of prices), then locks the upload and shows progress until done", async () => {
    let status = { status: "rollingBack", prices: 475, rollback: { done: 150, total: 475 } };
    privateRequestMock.mockImplementation(async (req?: { url: string; method?: string }) => {
      const url = req?.url || "";
      if (url === "commercial/suppliers/s1/price-lists") return { data: [upload()] };
      if (url.endsWith("/rollback")) return { message: "Rolling back...", data: { _id: "u1", status: "rollingBack" } };
      if (url.endsWith("/status")) return { data: status };
      return { data: {} };
    });
    renderIt();
    await waitFor(() => expect(screen.getByTestId("price-list-rollback")).toBeTruthy());
    fireEvent.click(screen.getByTestId("price-list-rollback"));
    await waitFor(() => expect(screen.getByText(/This restores the earlier prices/)).toBeTruthy());
    expect(screen.getAllByText("hoda-nov.xlsx").length).toBeGreaterThanOrEqual(2); // the history row and the dialog
    expect(screen.getByText(/475 price\(s\)/)).toBeTruthy();
    expect(privateRequestMock.mock.calls.some((c) => String(c[0]?.url).endsWith("/rollback"))).toBe(false);

    fireEvent.click(screen.getByTestId("price-list-rollback-go"));
    await waitFor(() => expect(screen.getByTestId("price-list-rollback-progress")).toBeTruthy());
    expect(screen.queryByTestId("price-list-rollback")).toBeNull();
    await waitFor(() => expect(screen.getByText("150 / 475")).toBeTruthy());

    status = { status: "rolledBack", prices: 475, rollback: { done: 475, total: 475 } };
    await waitFor(() => expect(privateRequestMock.mock.calls.filter((c) => c[0]?.url === "commercial/suppliers/s1/price-lists").length).toBeGreaterThan(1), { timeout: 4000 });
  });
});
