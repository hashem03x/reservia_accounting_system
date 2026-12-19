import { useCallback, useEffect, useRef, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { useUser } from "@/context/UserContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import { AppNotification, WorkflowDocument, WorkflowEntryPoint, WorkflowEntryPoints, WorkflowModuleKey } from "@/types/workflow";
import { failureMessage } from "./workflow-labels";

/** Identifies one attempt: a retried request with the same id is never applied twice by the server. */
export const newRequestId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

// Which modules run a workflow, asked once and shared by every form and list for a minute.
const ENTRY_TTL = 60_000;
let cache: { user: string; at: number; request: Promise<WorkflowEntryPoints> } | null = null;
/** After an administrator (de)activates a workflow in this tab. */
export const forgetWorkflowEntry = () => {
  cache = null;
};

/**
 * Whether new documents of this module go through a workflow, and what the user may do at its first
 * stage. `ready` is false until the answer is known. If it cannot be read, the form behaves as it
 * always has - the server refuses a direct save of a module whose workflow is active.
 */
export function useWorkflowEntry(module: WorkflowModuleKey): { ready: boolean; entry: WorkflowEntryPoint } {
  const { user } = useUser();
  const privateRequest = usePrivateRequest();
  const [state, setState] = useState<{ ready: boolean; entry: WorkflowEntryPoint }>({ ready: false, entry: { active: false } });
  const userId = user?._id || "";

  useEffect(() => {
    let cancelled = false;
    if (!cache || cache.user !== userId || Date.now() - cache.at > ENTRY_TTL) {
      const request = Promise.resolve(privateRequest({ url: "workflow/entry" })).then((res) => (res?.data || {}) as WorkflowEntryPoints);
      cache = { user: userId, at: Date.now(), request };
      request.catch(() => (cache = null));
    }
    cache.request
      .then((points) => !cancelled && setState({ ready: true, entry: points?.[module] || { active: false } }))
      .catch(() => !cancelled && setState({ ready: true, entry: { active: false } }));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [module, userId]);

  return state;
}

/** The workflow of a real document (null: it never went through one). */
export function useDocumentWorkflow(module: WorkflowModuleKey, documentId?: string) {
  const { language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [workflow, setWorkflow] = useState<WorkflowDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    if (!documentId) return;
    setError("");
    try {
      const res = await privateRequest({ url: `workflow/by-document/${module}/${documentId}`, language });
      setWorkflow(res?.data || null);
    } catch (err) {
      setError(failureMessage(err, language));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [module, documentId, language]);
  useEffect(() => {
    reload();
  }, [reload]);

  return { workflow, setWorkflow, loading, error, reload };
}

const POLL_MS = 60_000;

/** The signed-in user's notifications: the unread count is refreshed every minute while the tab is visible. */
export function useNotifications() {
  const { language } = useLanguage();
  const { user } = useUser();
  const privateRequest = usePrivateRequest();
  const [unread, setUnread] = useState(0);
  const [rows, setRows] = useState<AppNotification[] | null>(null);
  const [error, setError] = useState("");
  const latest = useRef(privateRequest);
  latest.current = privateRequest;

  const refresh = useCallback(
    async (withRows: boolean) => {
      try {
        const res = await latest.current({ url: "notifications", params: { limit: withRows ? 20 : 1 }, language });
        setUnread(Number(res?.unread) || 0);
        if (withRows) setRows(res?.data || []);
        setError("");
      } catch (err) {
        if (withRows) setError(failureMessage(err, language));
      }
    },
    [language],
  );

  useEffect(() => {
    if (!user?._id) return;
    refresh(false);
    const timer = window.setInterval(() => document.visibilityState === "visible" && refresh(false), POLL_MS);
    return () => window.clearInterval(timer);
  }, [user?._id, refresh]);

  const markRead = useCallback(
    async (target: { ids: string[] } | { all: true }) => {
      try {
        const res = await latest.current({ url: "notifications/read", method: "POST", data: target, language });
        setUnread(Number(res?.unread) || 0);
        const now = new Date().toISOString();
        setRows((list) => list && list.map((n) => ("all" in target || target.ids.includes(n._id) ? { ...n, readAt: n.readAt || now } : n)));
      } catch (err) {
        setError(failureMessage(err, language));
      }
    },
    [language],
  );

  return { unread, rows, error, refresh, markRead };
}
