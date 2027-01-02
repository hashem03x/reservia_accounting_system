import { useCallback, useEffect, useState } from "react";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import { useLanguage } from "@/context/LanguageContext";

// Data side of HR > ERP link's account mapping (gl-mapping.tsx): GET hr/erp/mapping returns THE
// mapping (one, global - the same for every payroll month) as the real records plus every dropdown
// option (services/hr/hrGlMapping.js). It is loaded once, not again on every month change.

export type GlRef = { account: string | null; category: string | null; legacy?: string };
type AccountOpt = { id: string; code: string; name: string; nameAr?: string | null; type: string; isActive: boolean };
/** Every account of the chart; `error` says why an adjustment may not go to it (null = it may). */
type AdjustmentAccountOpt = AccountOpt & { error: string | null };
type CategoryOpt = { id: string; name: string; nameAr?: string | null; isActive: boolean };
export type GlRow = {
  key: string; label: string; group: string; kind: "expense" | "liability";
  account: (AccountOpt & { missing?: undefined }) | { id: string; missing: true } | null;
  category: (CategoryOpt & { missing?: undefined }) | { id: string; missing: true } | null;
  legacy?: string; accountError: string | null; categoryError: string | null;
};
export type GlMapping = {
  month: string; global?: boolean; savedAt?: string | null; savedBy?: string | null; groups: { id: string; label: string }[]; mapping: GlRow[]; legacy: boolean; canEdit: boolean;
  conversion: { key: string; from: string; resolved: boolean; notes: string[] }[];
  options: { accounts: AccountOpt[]; categories: CategoryOpt[]; eligibleTypes: Record<string, string[]>; adjustmentAccounts: AdjustmentAccountOpt[] };
};

/** Loads the global mapping + options (one mapping for every payroll month); `reload` after a save. */
export function useGlMapping(enabled = true) {
  const privateRequest = usePrivateRequest();
  const { language } = useLanguage();
  const [data, setData] = useState<GlMapping | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await privateRequest({ url: "hr/erp/mapping", language });
      const d = res.data as GlMapping;
      // A server not updated yet sends no adjustmentAccounts: only the default can be used then.
      setData({ ...d, options: { ...d.options, adjustmentAccounts: d.options.adjustmentAccounts || [] } });
    } catch (e) {
      setError((e as Error).message || "Could not load the Chart of Accounts.");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);
  useEffect(() => {
    if (enabled) reload();
  }, [reload, enabled]);
  return { data, loading, error, reload };
}

/** "code - name" for a mapped account, as the journal preview shows it. */
export function accountText(row?: GlRow) {
  if (!row?.account) return row?.legacy ? `(unmapped: "${row.legacy}")` : "(unmapped)";
  if (row.account.missing) return "(account no longer exists)";
  return `${row.account.code} - ${row.account.name}`;
}

/** The mapped Expense Category's name ("" when none). */
export function categoryText(row?: GlRow) {
  if (!row?.category) return "";
  return row.category.missing ? "(category no longer exists)" : row.category.name;
}

/** The accounts an adjustment may go to, as the server judged them (it checks again on save and posting). */
export const adjustmentAccounts = (data: GlMapping) => data.options.adjustmentAccounts.filter((a) => !a.error);

/** The mapped account an adjustment uses when none is chosen: additions follow Allowances, deductions Salaries. */
export function defaultAdjustmentAccount(data: GlMapping, type?: string) {
  const text = (key: string) => accountText(data.mapping.find((m) => m.key === key));
  if (type) return text(type === "ded" ? "sal" : "allow");
  return text("sal") === text("allow") ? text("sal") : null;
}

export function chosenAccountText(data: GlMapping, id: string) {
  const a = data.options.adjustmentAccounts.find((x) => x.id === id);
  return a ? `${a.code} - ${a.name}${a.isActive ? "" : " (inactive)"}` : "(account no longer exists)";
}
export const chosenAccountOk = (data: GlMapping, id: string) => adjustmentAccounts(data).some((a) => a.id === id);

// A select holds one string: the account id, plus the mapping key it was chosen under when there is one
// (several keys may share an account).
export const encodeChoice = (account: string, accountKey?: string | null) => (account && accountKey ? `${account}:${accountKey}` : account);
export const decodeChoice = (value: string) => {
  const [account, accountKey] = value.split(":");
  return { account, accountKey: accountKey || null };
};

/** A stored account, with its payroll classification when a mapping key is stored with it. */
export function choiceText(data: GlMapping, id: string, accountKey?: string | null) {
  const row = data.mapping.find((m) => m.key === accountKey);
  return `${chosenAccountText(data, id)}${row ? ` (${row.label})` : ""}`;
}
