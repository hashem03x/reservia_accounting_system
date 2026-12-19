import { useState } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import { WorkflowAction, WorkflowDocument, WorkflowTimelineStage } from "@/types/workflow";
import WorkflowActions from "./workflow-actions";
import WorkflowFormActions from "./workflow-form-actions";
import WorkflowTimeline from "./workflow-timeline";
import useWorkflowForm from "./use-workflow-form";
import { forgetWorkflowEntry } from "./use-workflow";
import { timeSince } from "./workflow-labels";

// The workflow's shared components. The network seam is mocked: what each button sends, and what a
// user sees for what the server answers. The server decides and re-checks everything
// (backend workflowLifecycle.test.js / workflowPosting.test.js).
const requestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => requestMock }));
vi.mock("@/context/UserContext", () => ({ useUser: () => ({ user: { _id: "u1", role: "moderator" } }) }));

const stage = (
  code: string,
  name: string,
  nameAr: string,
  extra: Partial<WorkflowTimelineStage> = {},
): WorkflowTimelineStage => ({
  code,
  name,
  nameAr,
  description: "",
  approvalRequired: false,
  isPosting: false,
  requiredFields: [],
  responsible: [{ kind: "role", role: "moderator" }],
  state: "pending",
  enteredAt: null,
  finishedAt: null,
  by: null,
  action: null,
  comment: null,
  canViewHistory: true,
  ...extra,
});
const entered = "2026-12-01T08:00:00.000Z";
const makeDoc = (actions: WorkflowAction[], extra: Partial<WorkflowDocument> = {}): WorkflowDocument =>
  ({
    _id: "w1",
    number: "WF-EXP-000001",
    module: "expense",
    moduleInfo: {
      key: "expense",
      label: { en: "Expenses", ar: "" },
      singular: { en: "Expense", ar: "" },
      postsToLedger: true,
    },
    definition: { _id: "d1", name: "Expenses workflow", version: 1 },
    status: "active",
    revision: 7,
    summary: { partyName: "Steel Co", amount: 11400, currency: "EGP" },
    documentNumber: null,
    currentStage: "review",
    stageEnteredAt: entered,
    assignee: null,
    stages: [
      stage("entry", "Data Entry", "إدخال البيانات", {
        state: "completed",
        enteredAt: entered,
        finishedAt: entered,
        by: { _id: "u1", name: "Clara" },
        action: "complete",
      }),
      stage("review", "Review", "المراجعة", { state: "current", enteredAt: entered }),
      stage("posting", "Posting", "الترحيل", { isPosting: true, canViewHistory: false }),
    ],
    actions,
    blocked: [],
    returnTargets: [{ code: "entry", name: "Data Entry" }],
    rejectTarget: { code: "entry", name: "Data Entry" },
    assignable: [],
    ...extra,
  }) as unknown as WorkflowDocument;

const wrap = (ui: React.ReactNode) =>
  render(
    <MemoryRouter>
      <MantineProvider>
        <LanguageProvider>{ui}</LanguageProvider>
      </MantineProvider>
    </MemoryRouter>,
  );
const sent = (url: string) => requestMock.mock.calls.map(([cfg]) => cfg).filter((cfg) => cfg.url.startsWith(url));

beforeEach(() => {
  requestMock.mockReset();
  forgetWorkflowEntry();
  localStorage.clear();
});
afterEach(() => cleanup());

describe("Workflow actions", () => {
  it("shows only the buttons the server allows, and why a granted one is closed", () => {
    wrap(
      <WorkflowActions
        document={makeDoc(["return"], { blocked: ["You do not have permission to post this kind of document."] })}
        onChange={vi.fn()}
        onReload={vi.fn()}
      />,
    );
    expect(screen.getByTestId("workflow-action-return")).toBeTruthy();
    for (const a of ["approve", "reject", "post", "complete", "park", "edit"])
      expect(screen.queryByTestId(`workflow-action-${a}`)).toBeNull();
    expect(screen.getByText(/do not have permission to post/)).toBeTruthy();
  });

  it("renders nothing for someone who can only look", () => {
    wrap(<WorkflowActions document={makeDoc([])} onChange={vi.fn()} onReload={vi.fn()} />);
    expect(screen.queryByTestId("workflow-actions")).toBeNull();
  });

  it("asks for a reason before rejecting, then sends it with the revision the user saw", async () => {
    const onChange = vi.fn();
    requestMock.mockResolvedValue({ data: makeDoc([]) });
    wrap(<WorkflowActions document={makeDoc(["approve", "reject"])} onChange={onChange} onReload={vi.fn()} />);
    fireEvent.click(screen.getByTestId("workflow-action-reject"));
    fireEvent.submit(await screen.findByTestId("workflow-dialog"));
    expect(await screen.findByText("Write the reason first.")).toBeTruthy();
    expect(requestMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("workflow-comment"), { target: { value: " Wrong month " } });
    fireEvent.submit(screen.getByTestId("workflow-dialog"));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const [call] = sent("workflow/instances/w1/actions/reject");
    expect(call.data).toMatchObject({ revision: 7, comment: "Wrong month" });
    expect(call.data.requestId).toBeTruthy();
  });

  it("retries with the same request id, so a posting is never repeated, and keeps the dialog open on failure", async () => {
    requestMock
      .mockRejectedValueOnce({ message: "The server did not answer." })
      .mockResolvedValueOnce({ data: makeDoc([]) });
    const onChange = vi.fn();
    wrap(<WorkflowActions document={makeDoc(["post"])} onChange={onChange} onReload={vi.fn()} />);
    fireEvent.click(screen.getByTestId("workflow-action-post"));
    fireEvent.submit(await screen.findByTestId("workflow-dialog"));
    expect(await screen.findByText("The server did not answer.")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.submit(screen.getByTestId("workflow-dialog"));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const calls = sent("workflow/instances/w1/actions/post");
    expect(calls).toHaveLength(2);
    expect(calls[0].data.requestId).toBe(calls[1].data.requestId);
  });
});

describe("Workflow timeline", () => {
  const history = [
    {
      _id: "h1",
      action: "complete",
      fromStage: "entry",
      fromStageName: "Data Entry",
      toStage: "review",
      toStageName: "Review",
      performedByName: "Clara",
      comment: "Receipt attached",
      at: entered,
    },
  ];

  it("marks each stage's state and opens the history of one", async () => {
    requestMock.mockResolvedValue({ data: history });
    wrap(<WorkflowTimeline document={makeDoc([])} />);
    expect(["entry", "review", "posting"].map((c) => screen.getByTestId(`workflow-stage-${c}`).dataset.state)).toEqual([
      "completed",
      "current",
      "pending",
    ]);
    fireEvent.click(within(screen.getByTestId("workflow-stage-entry")).getByRole("button"));
    expect(await screen.findByText("Receipt attached")).toBeTruthy();
    expect(sent("workflow/instances/w1/history")[0].params).toEqual({ stage: "entry" });
  });

  it("does not ask for the history of a stage the user may not see", async () => {
    wrap(<WorkflowTimeline document={makeDoc([])} />);
    fireEvent.click(within(screen.getByTestId("workflow-stage-posting")).getByRole("button"));
    expect(await screen.findByText(/visible to the people who work on it/)).toBeTruthy();
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("names the stages in Arabic, in the history too", async () => {
    localStorage.setItem("language", JSON.stringify("ar-EG"));
    requestMock.mockResolvedValue({ data: history });
    wrap(<WorkflowTimeline document={makeDoc([])} />);
    fireEvent.click(within(screen.getByTestId("workflow-stage-entry")).getByRole("button"));
    expect(await screen.findByText('من "إدخال البيانات" إلى "المراجعة"')).toBeTruthy();
  });
});

describe("Workflow on an existing form", () => {
  function Form() {
    const [amount, setAmount] = useState("");
    const form = useWorkflowForm({
      module: "expense",
      build: () => ({ amount }),
      validate: () => (amount ? "" : "Fill in the required fields first."),
      onDone: vi.fn(),
    });
    return (
      <>
        <input aria-label="amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <output>{form.errorFor("amount")}</output>
        {form.ready && (
          <WorkflowFormActions form={form}>
            <button>Create</button>
          </WorkflowFormActions>
        )}
      </>
    );
  }
  const entry = (expense: object) =>
    requestMock.mockImplementation((cfg: { url: string }) =>
      Promise.resolve({ data: cfg.url === "workflow/entry" ? { expense } : makeDoc([]) }),
    );
  const open = {
    active: true,
    stage: { code: "entry", name: "Data Entry", requiredFields: [{ key: "reference", label: { en: "Reference", ar: "" } }] },
    canStart: true,
    canPark: true,
    canComplete: true,
  };

  it("keeps the form's own button when the module has no active workflow", async () => {
    entry({ active: false });
    wrap(<Form />);
    expect(await screen.findByText("Create")).toBeTruthy();
    expect(screen.queryByTestId("workflow-form-actions")).toBeNull();
  });

  it("offers Save, Park and Save as Complete instead; Park takes an unfinished form, Complete does not", async () => {
    entry(open);
    wrap(<Form />);
    expect(await screen.findByTestId("workflow-form-actions")).toBeTruthy();
    expect(screen.queryByText("Create")).toBeNull();
    expect(screen.getByText(/Required to complete: Reference\./)).toBeTruthy();
    fireEvent.click(screen.getByTestId("workflow-form-complete"));
    expect(await screen.findByText("Fill in the required fields first.")).toBeTruthy();
    expect(sent("workflow/instances")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("workflow-form-park"));
    await waitFor(() => expect(sent("workflow/instances")).toHaveLength(1));
    expect(sent("workflow/instances")[0].data).toMatchObject({ module: "expense", action: "park", data: { amount: "" } });
  });

  it("shows the server's message beside the field it is about", async () => {
    requestMock.mockImplementation((cfg: { url: string }) =>
      cfg.url === "workflow/entry"
        ? Promise.resolve({ data: { expense: open } })
        : Promise.reject({
            message: "Some fields need attention.",
            validationErrors: [{ field: "amount", message: "Amount must be more than zero." }],
          }),
    );
    wrap(<Form />);
    fireEvent.change(screen.getByLabelText("amount"), { target: { value: "0" } });
    fireEvent.click(await screen.findByTestId("workflow-form-save"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Amount must be more than zero."));
  });

  it("tells someone who does not enter these documents, instead of offering buttons", async () => {
    entry({ ...open, canStart: false, canPark: false, canComplete: false });
    wrap(<Form />);
    expect(await screen.findByTestId("workflow-form-refused")).toBeTruthy();
    expect(screen.queryByTestId("workflow-form-save")).toBeNull();
  });
});

it("says how long a document has been waiting", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  expect(timeSince("2026-12-08T09:00:00Z", "en-US", now)).toBe("2 d 3 h");
  expect(timeSince("2026-12-10T11:59:40Z", "en-US", now)).toBe("just now");
});
