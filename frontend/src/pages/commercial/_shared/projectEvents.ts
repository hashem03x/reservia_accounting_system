import { useEffect, useRef } from "react";

// Deal Engine - "the set of active projects changed" (a project was archived, restored or deleted).
// Pages that show portfolio totals (the dashboard's Estimated Project Value) re-fetch on it, so the
// figures update at once - in this tab (window event) and in any other open tab (BroadcastChannel).
const EVENT = "rsv:commercial-projects-changed";
const CHANNEL = "rsv-commercial-projects";

export function notifyCommercialProjectsChanged() {
  window.dispatchEvent(new Event(EVENT));
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage(EVENT);
    channel.close();
  }
}

/** Calls `onChange` when projects are archived / restored / deleted, and when the tab regains focus. */
export function useCommercialProjectsChanged(onChange: () => void) {
  const handler = useRef(onChange);
  handler.current = onChange;

  useEffect(() => {
    const run = () => handler.current();
    const onVisible = () => document.visibilityState === "visible" && run();
    window.addEventListener(EVENT, run);
    document.addEventListener("visibilitychange", onVisible);
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL) : null;
    channel?.addEventListener("message", run);
    return () => {
      window.removeEventListener(EVENT, run);
      document.removeEventListener("visibilitychange", onVisible);
      channel?.close();
    };
  }, []);
}
