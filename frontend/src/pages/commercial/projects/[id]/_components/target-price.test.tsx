import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import { SystemAccessContext } from "@/context/SystemAccessContext";
import BoqTab from "./boq-tab";
import PricingTab from "./pricing-tab";
import { CommercialProject, CommercialRevision } from "@/types/commercial";

// DE-CR-CAT-01 Rev 03, B-11: the target price is offered to the roles the API accepts it from.
const requestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => requestMock }));

const project = { _id: "p1", projectCode: "SLT-1", currency: "EGP", category: "Solar Lighting", outcome: "Open" } as unknown as CommercialProject;
const line = { lineNo: "M1", component: "Solar light", description: "", unit: "pc", qty: 2, unitPrice: 100, total: 200, costGroup: "Manual", source: "manual", manualLineId: "m1", section: "lights", supplierNameTyped: "Nile Lights" };
const revision = (pricing: Record<string, unknown> = { netExclVat: 400, cogs: 200, grossProfit: 200, grossProfitPct: 0.5 }, over: Record<string, unknown> = {}) =>
  ({
    _id: "r1", revisionNumber: 1, isCurrent: true, status: "Calculated", engineeringMode: "basic", engineeringInput: {}, engineeringResult: {},
    boqLines: [line], boqTotal: 200, pricing, manualLines: [], updatedAt: "2026-12-25T10:00:00Z", ...over,
  }) as unknown as CommercialRevision;

function wrap(node: React.ReactNode, role: string) {
  return render(
    <MantineProvider>
      <LanguageProvider>
        <SystemAccessContext.Provider value={{ systems: { COMMERCIAL: { role } } as never, loading: false, error: "", reFetch: () => {} }}>{node}</SystemAccessContext.Provider>
      </LanguageProvider>
    </MantineProvider>
  );
}
const boq = (role: string, rev = revision()) => wrap(<BoqTab project={project} revision={rev} onChanged={vi.fn()} />, role);

beforeEach(() => {
  requestMock.mockReset();
  requestMock.mockResolvedValue({ data: [] });
});
afterEach(() => cleanup());

describe("Target price on the BOQ tab", () => {
  it.each(["md", "commercial_director", "bdm", "sales"])("%s sees it", (role) => {
    boq(role);
    expect(screen.getByTestId("target-price")).toBeTruthy();
    expect(screen.getByText("Target GP %")).toBeTruthy();
  });

  it.each(["technical", "procurement", "marketing"])("%s does not", (role) => {
    boq(role);
    expect(screen.queryByTestId("target-price")).toBeNull();
  });

  it("offers only the net price when the server sends no GP", () => {
    boq("sales", revision({ netExclVat: 400, cogs: 200 }));
    expect(screen.getByTestId("target-price").textContent).toContain("Target net price");
    expect(screen.getByTestId("target-price").textContent).not.toMatch(/GP/);
  });

  it("is not offered on a draft", () => {
    boq("sales", revision(undefined, { status: "Draft" }));
    expect(screen.queryByTestId("target-price")).toBeNull();
  });

  it("a typed supplier is not labelled as not supplier-priced", () => {
    boq("md");
    expect(screen.getByTestId("boq-line-typed-supplier").textContent).toBe("Nile Lights");
    expect(screen.queryByTestId("boq-line-supplier-state")).toBeNull();
  });
});

describe("Pricing tab (MD)", () => {
  it("keeps the target price and names the typed supplier", async () => {
    requestMock.mockImplementation(async (req: { url: string }) =>
      req.url.endsWith("/pricing-breakdown")
        ? {
            data: {
              lines: [{ component: "Solar light", description: "", unit: "pc", qty: 2, supplierOffers: [], bestSupplier: null, selectedSupplier: null }],
              totals: { unpricedLines: [] },
              project: {},
            },
          }
        : { data: [] }
    );
    wrap(<PricingTab project={project} revision={revision()} onChanged={vi.fn()} />, "md");
    expect((await screen.findByTestId("pricing-line-supplier")).textContent).toBe("Nile Lights");
    expect(screen.getByTestId("target-price").textContent).toContain("Target GP %");
  });
});
