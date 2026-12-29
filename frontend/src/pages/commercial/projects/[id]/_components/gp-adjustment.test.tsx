import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import { SystemAccessContext } from "@/context/SystemAccessContext";
import GpAdjustmentCard from "./gp-adjustment-card";
import ApprovalsTab from "./approvals-tab";
import ApprovalTasks from "../../../approval-tasks";
import NotificationBell from "@/components/global/workflow/notification-bell";
import { CommercialProject, CommercialRevision } from "@/types/commercial";

// Overall GP adjustment (29 Dec 2026): the BOQ card, the Approvals tab, the tasks list and the bell.
const requestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => requestMock }));
vi.mock("@/context/UserContext", () => ({ useUser: () => ({ user: { _id: "u1", role: "operator" } }) }));

const project = { _id: "p1", projectCode: "PV-1", currency: "EGP", outcome: "Open" } as unknown as CommercialProject;
const revision = { _id: "r1", revisionNumber: 2, status: "Calculated", lastCalculatedAt: "2026-12-29T10:00:00Z", updatedAt: "x", boqLines: [] } as unknown as CommercialRevision;
const baseView = {
  optionKey: "A", blockedReason: null, canAdjust: true, canDecide: false,
  figures: { totalCost: 600, currentPrice: 1000, currentGpPct: 0.4 },
  adjustment: { active: false, targetGpPct: null, approval: null, problem: null },
  openRequest: null, requests: [],
};
const preview = (gp: number) => ({ totalCost: 600, currentPrice: 1000, currentGpPct: 0.4, targetGpPct: gp, adjustedPrice: 600 / (1 - gp), adjustedGpPct: gp, priceDifference: 600 / (1 - gp) - 1000, needsApproval: gp < 0.35, belowMinimum: gp < 0.35 });
const request = { _id: "q1", status: "pending", optionKey: "A", revisionNumber: 2, submittedAt: "2026-12-29T10:00:00Z", requestedByName: "Sara", requestedGpPct: 0.3, currentGpPct: 0.4, currentPrice: 1000, requestedPrice: 857.15, totalCost: 600 };

// Digits follow the machine's locale, as formatAmount does.
const egp = (n: number) => `${n.toLocaleString()} EGP`;

function Where() {
  const location = useLocation();
  return <p data-testid="where">{location.pathname + location.search}</p>;
}
function wrap(node: React.ReactNode, role = "commercial_director") {
  return render(
    <MemoryRouter initialEntries={["/start"]}>
      <MantineProvider>
        <LanguageProvider>
          <SystemAccessContext.Provider value={{ systems: { COMMERCIAL: { role } } as never, loading: false, error: "", reFetch: () => {} }}>
            <Routes>
              <Route path="*" element={<>{node}<Where /></>} />
            </Routes>
          </SystemAccessContext.Provider>
        </LanguageProvider>
      </MantineProvider>
    </MemoryRouter>
  );
}
const card = (role?: string, onChanged = vi.fn()) => wrap(<GpAdjustmentCard project={project} revision={revision} onChanged={onChanged} />, role);
const serve = (view: object = baseView) =>
  requestMock.mockImplementation(async (req: { url: string; method?: string; data?: { gpPct: number } }) => {
    if (req.url.endsWith("/preview")) return { data: { figures: preview(req.data!.gpPct) } };
    if (req.method === "POST") return { message: "ok", data: req.data!.gpPct >= 0.35 ? { applied: true, revision: { revisionNumber: 2 } } : { applied: false } };
    if (req.method === "PATCH") return { data: {} };
    return { data: view };
  });
const type = async (value: string) => {
  const input = await screen.findByLabelText("Target GP %");
  fireEvent.change(input, { target: { value } });
};

beforeEach(() => {
  requestMock.mockReset();
  serve();
});
afterEach(() => cleanup());

describe("Overall GP adjustment card", () => {
  it.each(["bdm", "sales", "technical", "procurement"])("is not shown to %s", (role) => {
    card(role);
    expect(screen.queryByTestId("gp-adjustment")).toBeNull();
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("shows the server figures, confirms old and new price and applies", async () => {
    const onChanged = vi.fn();
    card("commercial_director", onChanged);
    expect((await screen.findByTestId("gp-cost")).textContent).toBe(egp(600));
    await type("40");
    expect((await screen.findByTestId("gp-adjusted")).textContent).toBe(egp(1000));
    expect(screen.getByTestId("gp-rule").textContent).toBe("Applies directly");
    fireEvent.click(screen.getByTestId("gp-submit"));
    const confirm = (await screen.findByTestId("gp-confirm")).textContent;
    expect(confirm).toContain(`Old price: ${egp(1000)}`);
    expect(confirm).toContain("Sign-offs on this revision are reset");
    fireEvent.click(screen.getByTestId("gp-confirm-yes"));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    const post = requestMock.mock.calls.map((c) => c[0]).find((r) => r.method === "POST" && !r.url.endsWith("/preview"));
    expect(post.data).toMatchObject({ gpPct: 0.4, expectedCalculatedAt: revision.lastCalculatedAt });
  });

  it("says when the MD must approve and sends a request without changing the price", async () => {
    const onChanged = vi.fn();
    card("commercial_director", onChanged);
    await type("30");
    await waitFor(() => expect(screen.getByTestId("gp-rule").textContent).toBe("Needs the Managing Director's approval"));
    expect(screen.getByTestId("gp-submit").textContent).toBe("Send for approval");
    fireEvent.click(screen.getByTestId("gp-submit"));
    fireEvent.click(await screen.findByTestId("gp-confirm-yes"));
    await waitFor(() => expect(requestMock.mock.calls.filter((c) => c[0].url.endsWith("/revisions/r1")).length).toBeGreaterThan(2));
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("ignores an out-of-date preview", async () => {
    let release: (v: unknown) => void = () => {};
    requestMock.mockImplementation(async (req: { url: string; data?: { gpPct: number } }) => {
      if (!req.url.endsWith("/preview")) return { data: baseView };
      if (req.data!.gpPct === 0.3) return new Promise((r) => (release = r));
      return { data: { figures: preview(req.data!.gpPct) } };
    });
    card();
    await type("30");
    await waitFor(() => expect(requestMock.mock.calls.some((c) => c[0].data?.gpPct === 0.3)).toBe(true));
    await type("50");
    await screen.findByText(egp(1200));
    release({ data: { figures: preview(0.3) } });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId("gp-adjusted").textContent).toBe(egp(1200));
  });

  it("shows the pending request with withdraw and hides the form", async () => {
    serve({ ...baseView, openRequest: { ...request, canWithdraw: true } });
    card();
    fireEvent.click(await screen.findByTestId("gp-withdraw"));
    await waitFor(() => expect(requestMock.mock.calls.some((c) => c[0].url === "commercial/gp-adjustments/requests/q1/withdraw")).toBe(true));
    expect(screen.queryByLabelText("Target GP %")).toBeNull();
  });

  it("shows the last rejection and resets an active adjustment", async () => {
    serve({ ...baseView, adjustment: { active: true, targetGpPct: 0.4, approval: null, problem: null }, requests: [{ ...request, status: "rejected", comment: "too low", decidedByName: "Ahmed" }] });
    card();
    expect((await screen.findByTestId("gp-last")).textContent).toContain("too low");
    fireEvent.click(screen.getByTestId("gp-reset"));
    fireEvent.click(await screen.findByTestId("gp-confirm-yes"));
    await waitFor(() => expect(requestMock.mock.calls.some((c) => c[0].url === "commercial/revisions/r1/target-price" && c[0].data.reset === true)).toBe(true));
  });
});

describe("Approvals tab GP requests", () => {
  const workflow = { revisionId: "r1", revisionNumber: 2, isCurrent: true, workflowVersion: 3, workflowStatus: "Awaiting", fullyApproved: false, finalApproval: null, stages: [], timeline: [], gpRequests: [{ ...request, canDecide: true }] };

  it("shows current and requested figures; rejecting needs a comment", async () => {
    requestMock.mockImplementation(async (req: { method?: string }) => ({ data: req.method === "PATCH" ? {} : workflow }));
    const onChanged = vi.fn();
    wrap(<ApprovalsTab revision={revision} onChanged={onChanged} />, "md");
    const panel = (await screen.findByTestId("gp-requests")).textContent;
    expect(panel).toContain("40% → 30%");
    expect(panel).toContain(`${egp(1000)} → ${egp(857.15)}`);
    expect(panel).toContain(egp(600));
    fireEvent.click(screen.getByTestId("gp-reject"));
    expect(screen.getByTestId("gp-request-error")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "too low" } });
    fireEvent.click(screen.getByTestId("gp-reject"));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    const patch = requestMock.mock.calls.map((c) => c[0]).find((r) => r.method === "PATCH");
    expect(patch).toMatchObject({ url: "commercial/gp-adjustments/requests/q1", data: { status: "rejected", comment: "too low" } });
  });
});

describe("Approval tasks and the bell", () => {
  it("lists a GP request and opens the deal's Approvals tab", async () => {
    requestMock.mockResolvedValue({ data: { tasks: [{ kind: "gp", requestId: "q1", optionKey: "A", projectId: "p1", revisionId: "r1", revisionNumber: 2, projectName: "Roof", category: "On-Grid C&I", stage: "GP", status: "Pending", currentGpPct: 0.4, requestedGpPct: 0.3, currentPrice: 1000, requestedPrice: 857.15 }] } });
    wrap(<ApprovalTasks />, "md");
    const row = await screen.findByTestId("approval-task-GP");
    expect(row.textContent).toContain("40% → 30%");
    expect(row.textContent).toContain(`${egp(1000)} → ${egp(857.15)}`);
    fireEvent.click(row);
    expect(screen.getByTestId("where").textContent).toBe("/dealengine/projects/p1?tab=approvals");
  });

  it("opens a GP notification on the deal's Approvals tab", async () => {
    requestMock.mockResolvedValue({ unread: 1, data: [{ _id: "n1", entity: "CommercialGpRequest", entityId: "p1", titleEn: "GP approval needed", titleAr: "-", bodyEn: "", bodyAr: "", readAt: null, createdAt: "2026-12-29T10:00:00Z" }] });
    wrap(<NotificationBell />, "md");
    fireEvent.click(screen.getByTestId("notification-bell"));
    fireEvent.click(await screen.findByText("GP approval needed"));
    expect(screen.getByTestId("where").textContent).toBe("/dealengine/projects/p1?tab=approvals");
  });
});
