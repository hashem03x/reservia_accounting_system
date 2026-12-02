import { useCallback, useEffect, useState } from "react";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import { useLanguage } from "@/context/LanguageContext";

// Data side of HR > ERP link's account mapping (gl-mapping.tsx): GET hr/erp/mapping returns THE
// mapping (one, global - the same for every payroll month) as the real records plus every dropdown
// option (services/hr/hrGlMapping.js). It is loaded once, not again on every month change.

export type GlRef = { account: string | null; category: string | null; legacy?: string };
type AccountOpt = { id: string; code: string; name: string; nameAr?: string | null; type: string; isActive: boolean };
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
  options: { accounts: AccountOpt[]; categories: CategoryOpt[]; eligibleTypes: Record<string, string[]> };
};

/** Loads the global mapping + options (one mapping for every payroll month); `reload` after a save. */
export function useGlMapping() {
  const privateRequest = usePrivateRequest();
  const { language } = useLanguage();
  const [data, setData] = useState<GlMapping | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await privateRequest({ url: "hr/erp/mapping", language });
      setData(res.data as GlMapping);
    } catch (e) {
      setError((e as Error).message || "Could not load the Chart of Accounts.");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);
  useEffect(() => {
    reload();
  }, [reload]);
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

