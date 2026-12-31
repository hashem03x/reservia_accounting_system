import { useState } from "react";
import { Select } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { fmt, HrState, mLabel, useHr } from "./hr-context";
import { Inp, Sel, useFormVals } from "./ui";
import { adjustmentAccounts, chosenAccountText, defaultAdjustmentAccount, useGlMapping } from "./gl-mapping-data";

type Gl = ReturnType<typeof useGlMapping>;
type Adjustment = HrState["adjustments"][number];

/** The account an adjustment is posted to. "" = the default: the account mapped on HR > ERP link. */
export function AdjustmentAccountSelect({ gl, value, onChange, label, type, testId }: { gl: Gl; value: string; onChange: (v: string) => void; label: string; type?: string; testId: string }) {
  const { translate, language } = useLanguage();
  const { data, error } = gl;
  const mapped = data && defaultAdjustmentAccount(data, type);
  const accounts = data ? adjustmentAccounts(data) : [];
  const options = [
    { value: "", label: mapped ? `${mapped} (${translate("default", "افتراضي")})` : translate("Default payroll account", "حساب الرواتب الافتراضي") },
    ...accounts.map((a) => ({ value: a.id, label: `${a.code} - ${language === "ar-EG" && a.nameAr ? a.nameAr : a.name}` })),
  ];
  // An account that can no longer be chosen still shows on the adjustment that has it.
  if (data && value && !accounts.some((a) => a.id === value)) options.push({ value, label: chosenAccountText(data, value) });
  const shown = options.find((o) => o.value === value)?.label;
  return (
    <Select
      size="xs"
      w={210}
      aria-label={label}
      title={error || shown}
      data={options}
      value={value}
      onChange={(v) => onChange(v || "")}
      allowDeselect={false}
      searchable
      disabled={!data}
      error={!!error}
      nothingFoundMessage={translate("No matching account", "لا يوجد حساب مطابق")}
      comboboxProps={{ width: 320, position: "bottom-end" }}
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
