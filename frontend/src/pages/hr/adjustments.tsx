import { useMemo, useState } from "react";
import { ComboboxParsedItem, OptionsFilter, Select } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { fmt, HrState, mLabel, useHr } from "./hr-context";
import { Inp, Sel, useFormVals } from "./ui";
import { adjustmentAccounts, chosenAccountText, defaultAdjustmentAccount, useGlMapping } from "./gl-mapping-data";

type Gl = ReturnType<typeof useGlMapping>;
type Adjustment = HrState["adjustments"][number];

// The dropdown's groups by account type, in this order.
const ACCOUNT_GROUPS = [
  ["expense", "Expenses", "المصروفات"],
  ["cogs", "Cost of sales", "تكلفة المبيعات"],
  ["asset", "Assets", "الأصول"],
  ["liability", "Liabilities", "الخصوم"],
  ["equity", "Equity", "حقوق الملكية"],
  ["revenue", "Revenue", "الإيرادات"],
] as const;

/** The account an adjustment is posted to. "" = the default: the account mapped on HR > ERP link. */
export function AdjustmentAccountSelect({ gl, value, onChange, label, type, testId }: { gl: Gl; value: string; onChange: (v: string) => void; label: string; type?: string; testId: string }) {
  const { translate, language } = useLanguage();
  const { data, error } = gl;
  // Built once per mapping load: a select is rendered on every employee row and the chart is long.
  const { options, filter, shown } = useMemo(() => {
    const mapped = data && defaultAdjustmentAccount(data, type);
    const accounts = data ? adjustmentAccounts(data) : [];
    const first = { value: "", label: mapped ? `${mapped} (${translate("default", "افتراضي")})` : translate("Default payroll account", "حساب الرواتب الافتراضي") };
    const groups = ACCOUNT_GROUPS.map(([t, en, ar]) => ({
      group: translate(en, ar),
      items: accounts.filter((a) => a.type === t).map((a) => ({ value: a.id, label: `${a.code} - ${language === "ar-EG" && a.nameAr ? a.nameAr : a.name}` })),
    })).filter((g) => g.items.length);
    // An account that can no longer be chosen still shows on the adjustment that has it.
    const stored = data && value && !accounts.some((a) => a.id === value) ? [{ value, label: chosenAccountText(data, value) }] : [];
    // Search finds an account by its code and either of its names, whichever one is shown.
    const names = new Map(accounts.map((a) => [a.id, `${a.code} - ${a.name}\n${a.code} - ${a.nameAr || ""}`.toLowerCase()]));
    const filter: OptionsFilter = ({ options, search }) => {
      const q = search.trim().toLowerCase();
      const hit = (o: { value: string; label: string }) => o.label.toLowerCase().includes(q) || !!names.get(o.value)?.includes(q);
      return options.flatMap<ComboboxParsedItem>((o) => {
        if (!("group" in o)) return hit(o) ? [o] : [];
        const items = o.items.filter(hit);
        return items.length ? [{ group: o.group, items }] : [];
      });
    };
    const shown = [first, ...stored, ...groups.flatMap((g) => g.items)].find((o) => o.value === value)?.label;
    return { options: [first, ...groups, ...stored], filter, shown };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- translate only changes with language
  }, [data, language, type, value]);
  return (
    <Select
      size="xs"
      w={210}
      maw="100%"
      aria-label={label}
      title={error || shown}
      data={options}
      filter={filter}
      value={value}
      onChange={(v) => onChange(v || "")}
      // Typing replaces the shown account, so it searches at once.
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.currentTarget.select()}
      allowDeselect={false}
      searchable
      disabled={!data}
      error={!!error}
      nothingFoundMessage={translate("No matching account", "لا يوجد حساب مطابق")}
      comboboxProps={{ width: "calc(min(320px, 100vw - 16px))", position: "bottom-end" }}
      data-testid={testId}
    />
  );
}

/** Adjustments of one employee in an open month: list, add, edit, remove. */
export function PayAdjustments({ empId, list, account = "" }: { empId: string; list: Adjustment[]; account?: string }) {
  const { month, call } = useHr();
  const { translate } = useLanguage();
  const gl = useGlMapping();
  const blank = { label: "", type: "add", amount: "", taxable: true, account };
  const adj = useFormVals(blank);
  const [editing, setEditing] = useState<string | null>(null);
  const reset = () => {
    setEditing(null);
    adj.setV(blank);
  };
  const save = () =>
    call(editing ? "PATCH" : "POST", editing ? `adjustments/${editing}` : "adjustments", { ...(editing ? {} : { empId, month }), ...adj.v })
      .then(reset)
      .catch(() => undefined); // shown by call()
  const edit = (a: Adjustment) => {
    setEditing(a._id);
    adj.setV({ label: a.label, type: a.type, amount: a.amount, taxable: a.taxable, account: a.account || "" });
  };
  return (
    <div className="sect" data-testid="pay-adjustments">
      <h4>
        {translate("Adjustments for", "تعديلات")} {mLabel(month)}
      </h4>
      {list.map((a) => (
        <div className="row2" key={a._id} data-testid={`pay-adj-${a._id}`}>
          <span>
            {a.type === "add" ? "+" : "-"}
            {fmt(a.amount)} {a.label}
            {gl.data && <span className="sub"> · {a.account ? chosenAccountText(gl.data, a.account) : `${defaultAdjustmentAccount(gl.data, a.type)} (${translate("default", "افتراضي")})`}</span>}
          </span>
          <button className="btn sm" onClick={() => edit(a)}>
            {translate("Edit", "تحرير")}
          </button>
          <button className="btn sm" onClick={() => call("DELETE", `adjustments/${a._id}`).then(() => editing === a._id && reset()).catch(() => undefined)}>
            {translate("Remove", "إزالة")}
          </button>
        </div>
      ))}
      <div className="fg">
        <Inp label={translate("Description", "الوصف")} k="label" f={adj} placeholder={translate("Bonus, advance, penalty", "مكافأة، سلفة، جزاء")} />
        <Sel label={translate("Type", "النوع")} k="type" f={adj} opts={[["add", translate("Addition", "إضافة")], ["ded", translate("Deduction", "خصم")]]} />
        <Inp label={translate("Amount (EGP)", "المبلغ (جنيه)")} k="amount" f={adj} type="number" />
        <label className="chk">
          <input type="checkbox" checked={!!adj.v.taxable} onChange={(ev) => adj.set("taxable", ev.target.checked)} /> {translate("Taxable", "خاضع للضريبة")}
        </label>
      </div>
      <div className="row2">
        <AdjustmentAccountSelect gl={gl} type={String(adj.v.type)} value={String(adj.v.account || "")} onChange={(v) => adj.set("account", v)} label={translate("Payroll account", "حساب الرواتب")} testId="pay-adj-account" />
        <button className="btn" data-testid="pay-adj-add" onClick={save}>
          {editing ? translate("Save adjustment", "حفظ التعديل") : translate("Add adjustment", "إضافة تعديل")}
        </button>
        {editing && (
          <button className="btn" onClick={reset}>
            {translate("Cancel", "إلغاء")}
          </button>
        )}
      </div>
    </div>
  );
}
