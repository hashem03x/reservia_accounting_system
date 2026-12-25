import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import { SystemAccessContext } from "@/context/SystemAccessContext";
import ApprovalFacts from "./approval-facts";
import { CommercialProject, CommercialRevision } from "@/types/commercial";

// DE-CR-CAT-01 Rev 03, 5.2: a typed line above the limit with no quote file is flagged to the approver.
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => vi.fn() }));
afterEach(() => cleanup());

const line = (component: string, total: number) => ({ lineNo: component, component, qty: 1, total, source: "manual" });
const revision = { _id: "r1", isCurrent: true, status: "Calculated", engineeringMode: "basic", boqLines: [line("Big pole", 188000), line("Small box", 23500), line("Exact limit", 50000)] } as unknown as CommercialRevision;

const fact = (role: string, state: Record<string, unknown>) => {
  render(
    <MantineProvider>
      <LanguageProvider>
        <SystemAccessContext.Provider value={{ systems: { COMMERCIAL: { role } } as never, loading: false, error: "", reFetch: () => {} }}>
          <ApprovalFacts project={{ _id: "p1", currency: "EGP", state } as unknown as CommercialProject} revision={revision} onChanged={vi.fn()} />
        </SystemAccessContext.Provider>
      </LanguageProvider>
    </MantineProvider>
  );
  return screen.queryByTestId("fact-no-quote")?.textContent ?? null;
};

describe("Lines with no quote file", () => {
  it("lists only lines above the limit and names it", () => {
    const text = fact("md", { quoteFileAboveEgp: 50000 });
    expect(text).toContain("Lines above 50,000 EGP with no quote file");
    expect(text).toContain("Big pole");
    expect(text).not.toContain("Small box");
    expect(text).not.toContain("Exact limit");
  });

  it("says None when nothing is above it", () => {
    expect(fact("md", { quoteFileAboveEgp: 200000 })).toContain("None");
  });

  it("is not shown to a role without costs", () => {
    expect(fact("procurement", { quoteFileAboveEgp: 50000 })).toBeNull();
  });

  it("lists every typed line when the server sends no limit", () => {
    const text = fact("md", {});
    expect(text).toContain("Small box");
    expect(text).toContain("Exact limit");
  });
});
