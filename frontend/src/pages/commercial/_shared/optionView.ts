import { createContext, useContext } from "react";

// Developer Note Rev 01, P2 (17 Dec 2026): the proposal option (A | B | C) the user is editing on a
// Deal Engine project page. usePrivateRequest adds it as `?option=` to every
// `commercial/revisions/...` request made inside the page, so the backend (middleware
// commercialOptionScope) reads and writes that option only - recalculate, line pricing, supplier /
// vendor choice, manual lines, item picks, refresh prices, apply pricing config, BOQ export. null
// (outside a project page, or a single-option deal) = no parameter, exactly as before.
export const OptionViewContext = createContext<string | null>(null);

export const useOptionView = () => useContext(OptionViewContext);

const SCOPED_URL = /^\/?commercial\/revisions\//;
// Purchase requests always read the accepted option (the server ignores the option there too).
const ACCEPTED_OPTION_ONLY = /\/boq-lines\/[^/]+\/(create-pr|procurement-status)$/;

/** The request params with `option` added when the URL is a revision endpoint and an option is being edited. */
export function withOptionParam<P extends Record<string, string | number | boolean>>(url: string, params: P, optionKey: string | null): P {
  if (!optionKey || !SCOPED_URL.test(url) || ACCEPTED_OPTION_ONLY.test(url) || "option" in params) return params;
  return { ...params, option: optionKey };
}
