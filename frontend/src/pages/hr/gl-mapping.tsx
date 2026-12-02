import { useEffect, useMemo, useState } from "react";
import { Loader, Select } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useHr } from "./hr-context";
import { Panel } from "./ui";
import { GlRef, useGlMapping } from "./gl-mapping-data";

// HR > ERP link: payroll account mapping. Every value is a REAL database reference picked from the
// live Chart of Accounts (and, for expense lines, the Expense Categories) - loaded from
// GET hr/erp/mapping (services/hr/hrGlMapping.js), never typed text or a hardcoded list. The server
// validates every choice again on save and on posting.

const TYPE_LABEL: Record<string, string> = { expense: "Expense", cogs: "Cost of goods sold", liability: "Liability" };

export function GlMappingPanel({ gl, onSaved }: { gl: ReturnType<typeof useGlMapping>; onSaved?: () => void }) {
  const { call, toast } = useHr();
  const { language } = useLanguage();
  const { data, loading, error, reload } = gl;
  const [sel, setSel] = useState<Record<string, GlRef>>({});
  const [touched, setTouched] = useState<Record<string, { account?: boolean; category?: boolean }>>({});
  const [saving, setSaving] = useState(false);

  // Pre-fill from the saved (or converted) mapping whenever it is (re)loaded - the current selection
  // is always what the server holds.
  useEffect(() => {
    if (!data) return;
    setSel(Object.fromEntries(data.mapping.map((r) => [r.key, { account: r.account?.id || null, category: r.category?.id || null }])));
    setTouched({});
  }, [data]);

  const nameOf = (x: { name: string; nameAr?: string | null }) => (language === "ar-EG" && x.nameAr ? x.nameAr : x.name);

  const accountData = useMemo(() => {
    if (!data) return {} as Record<string, { group: string; items: { value: string; label: string }[] }[]>;
    const out: Record<string, { group: string; items: { value: string; label: string }[] }[]> = {};
    for (const row of data.mapping) {
      const types = data.options.eligibleTypes[row.kind] || [];
      const current = sel[row.key]?.account;
      out[row.key] = types
        .map((t) => ({
          group: TYPE_LABEL[t] || t,
          items: data.options.accounts
            .filter((a) => a.type === t && (a.isActive || a.id === current))
            .map((a) => ({ value: a.id, label: `${a.code} - ${nameOf(a)}${a.isActive ? "" : " (inactive)"}` })),
        }))
        .filter((g) => g.items.length);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, sel, language]);

  const categoryData = (key: string) => {
    const current = sel[key]?.category;
    return (data?.options.categories || [])
      .filter((c) => c.isActive || c.id === current)
      .map((c) => ({ value: c.id, label: `${nameOf(c)}${c.isActive ? "" : " (inactive)"}` }));
  };

  if (loading && !data)
    return (
      <Panel title="Account mapping">
        <div className="row2 sub">
          <Loader size="sm" /> Loading the Chart of Accounts and Expense Categories...
        </div>
      </Panel>
    );
  if (error && !data)
    return (
      <Panel title="Account mapping">
        <div className="glmap-err">{error}</div>
        <button className="btn" onClick={reload} style={{ marginTop: 8 }}>
          Try again
        </button>
      </Panel>
    );
  if (!data) return null;

  const set = (key: string, field: "account" | "category", v: string | null) => {
    setSel((o) => ({ ...o, [key]: { ...(o[key] || { account: null, category: null }), [field]: v || null } }));
    setTouched((o) => ({ ...o, [key]: { ...(o[key] || {}), [field]: true } }));
  };
  const dirty = data.legacy || data.mapping.some((r) => (r.account?.id || null) !== (sel[r.key]?.account ?? null) || (r.category?.id || null) !== (sel[r.key]?.category ?? null));
  const unmapped = data.mapping.filter((r) => !sel[r.key]?.account).length;

  const save = async () => {
    setSaving(true);
    try {
      const glOut: Record<string, GlRef> = {};
      data.mapping.forEach((r) => (glOut[r.key] = { account: sel[r.key]?.account || null, category: r.kind === "expense" ? sel[r.key]?.category || null : null }));
      await call("PUT", "erp/mapping", { gl: glOut });
      toast("Account mapping saved");
      await reload();
      onSaved?.();
    } catch {
      /* the error is already shown by call() */
    } finally {
      setSaving(false);
    }
  };

  const noAccounts = (key: string) => !(accountData[key] || []).length;

  return (
    <Panel title="Account mapping" small={unmapped ? `${unmapped} of ${data.mapping.length} not mapped` : "All mapped"}>
      {data.legacy && (
        <div className="glmap-note">
          This month&apos;s mapping was saved in the old text format. It has been pre-filled from the matching Chart of Accounts accounts and Expense Categories where they exist; review the
          selections below and save to store them.
          {data.conversion.some((c) => !c.resolved) && <> Mappings with no matching account show their old text and need an account selected.</>}
        </div>
      )}
      {!data.options.accounts.length && <div className="glmap-err">The Chart of Accounts has no expense or liability accounts yet. Add them under Accounting &gt; Chart of Accounts first.</div>}
      {data.groups.map((g) => {
        const rows = data.mapping.filter((r) => r.group === g.id);
        if (!rows.length) return null;
        return (
          <div className="glmap-group" key={g.id}>
            <h4>{g.label}</h4>
            {rows.map((r) => {
              const accErr = touched[r.key]?.account ? (!sel[r.key]?.account ? "No account selected." : null) : r.accountError;
              const catErr = touched[r.key]?.category ? null : r.categoryError;
              return (
                <div className="glmap-row" key={r.key} data-testid={`gl-${r.key}`}>
                  <div className="glmap-label">
                    {r.label}
                    <span className="sub">{r.kind === "expense" ? "Debit (expense)" : "Credit (liability)"}</span>
                  </div>
                  <div className="glmap-fields">
                    <Select
                      aria-label={`${r.label} account`}
                      placeholder={noAccounts(r.key) ? "No eligible accounts in the Chart of Accounts" : "Select an account (code or name)"}
                      data={accountData[r.key] || []}
                      value={sel[r.key]?.account || null}
                      onChange={(v) => set(r.key, "account", v)}
                      searchable
                      clearable
                      disabled={!data.canEdit || noAccounts(r.key)}
                      nothingFoundMessage="No matching account"
                      error={accErr || undefined}
                      data-testid={`gl-${r.key}-account`}
                    />
                    {r.kind === "expense" && (
                      <Select
                        aria-label={`${r.label} expense category`}
                        placeholder={data.options.categories.length ? "Expense category (optional)" : "No expense categories defined"}
                        data={categoryData(r.key)}
                        value={sel[r.key]?.category || null}
                        onChange={(v) => set(r.key, "category", v)}
                        searchable
                        clearable
                        disabled={!data.canEdit || !data.options.categories.length}
                        nothingFoundMessage="No matching category"
                        error={catErr || undefined}
                        data-testid={`gl-${r.key}-category`}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
      {data.canEdit && (
        <div className="row2" style={{ marginTop: 12 }}>
          <button className="btn primary" onClick={save} disabled={saving || !dirty} data-testid="gl-save">
            {saving ? "Saving..." : "Save account mapping"}
          </button>
          <span className="sub">One mapping for every payroll month{data.savedAt ? ` - last saved ${new Date(data.savedAt).toLocaleString()}${data.savedBy ? ` by ${data.savedBy}` : ""}` : ""}.</span>
        </div>
      )}
    </Panel>
  );
}
