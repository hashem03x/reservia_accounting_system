import { useEffect, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import { fmt, useHr } from "./hr-context";
import { Empty, Inp, Modal, Panel, Top, useFormVals } from "./ui";

// HR Salary & Budget Overhaul (6 Dec 2026, Part 2) - company-wide and department salary budgets.
// Every figure here is the backend's (services/hr/hrBudgetService.js), which itself reuses
// hrPayrollService.payRows (the SAME calculation the Payroll page uses) for every actual-cost
// number - nothing is computed independently in this file. MD and HR can set a budget; MD, HR and
// Finance can view (services/hr/hrCore.js#canSeePay roles - the same gate as every other pay screen).

type MonthRow = { month: string; actualCost: number; headcount: number };
type Budget = { annualAmount: number; monthlyAmount: number; note?: string; setAt?: string } | null;
type CompanySummary = {
  year: number; budget: Budget; actualMonthlyCostLatest: number; monthly: MonthRow[];
  actualAnnualCostSoFar: number; remainingBudget: number | null; utilizationPct: number | null; forecastYearEndCost: number | null; forecastBasis: string;
};
type DeptSummary = CompanySummary & { department: string; currentHeadcount: number; vacantPositions: null };

const pct = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? `${Math.round(v * 1000) / 10}%` : "-");

export function Budgets() {
  const { state } = useHr();
  const { translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const currentYear = state?.today ? Number(state.today.slice(0, 4)) : new Date().getFullYear();
  const [year, setYear] = useState(currentYear);
  const [company, setCompany] = useState<CompanySummary | null>(null);
  const [departments, setDepartments] = useState<DeptSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{ scope: "company" | "department"; department?: string } | null>(null);
  const [reload, setReload] = useState(0);

  const canManage = state?.role === "md" || state?.role === "hr";

  useEffect(() => {
    if (!state?.canSeePay) return;
    let canceled = false;
    setLoading(true);
    setError("");
    privateRequest({ url: "hr/budgets/departments", params: { year: String(year) } })
      .then((res) => {
        if (canceled) return;
        const data = res.data as { company: CompanySummary; departments: DeptSummary[] };
        setCompany(data.company);
        setDepartments(data.departments);
      })
      .catch((e: Error) => !canceled && setError(e.message || "Could not load the budget."))
      .finally(() => !canceled && setLoading(false));
    return () => {
      canceled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year, state?.canSeePay, reload]);

  if (!state) return null;
  if (!state.canSeePay)
    return (
      <>
        <Top title={translate("Salary budgets", "ميزانيات الرواتب")} />
        <Empty title={translate("Not available to your role", "غير متاح لدورك")} />
      </>
    );

  return (
    <>
      <Top title={translate("Salary budgets", "ميزانيات الرواتب")}>
        <select value={year} onChange={(e) => setYear(Number(e.target.value))} data-testid="budget-year">
          {[currentYear - 1, currentYear, currentYear + 1].map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </Top>

      {error ? (
        <Empty title={translate("Could not load the budget", "تعذر تحميل الميزانية")} text={error} />
      ) : loading && !company ? (
        <div className="sub">{translate("Loading...", "جاري التحميل...")}</div>
      ) : (
        <>
          <Panel
            title={translate("Company-wide", "على مستوى الشركة")}
            small={canManage ? <button className="btn" onClick={() => setEditing({ scope: "company" })} data-testid="budget-set-company">{translate("Set budget", "تحديد الميزانية")}</button> : undefined}
          >
            {company && <BudgetSummaryCard summary={company} translate={translate} />}
          </Panel>

          <Panel title={translate("By department", "حسب القسم")}>
            <div className="tablewrap">
              <table data-testid="budget-dept-table">
                <thead>
                  <tr>
                    <th>{translate("Department", "القسم")}</th>
                    <th className="num">{translate("Headcount", "عدد الموظفين")}</th>
                    <th className="num">{translate("Annual budget", "الميزانية السنوية")}</th>
                    <th className="num">{translate("Actual (year to date)", "الفعلي (منذ بداية السنة)")}</th>
                    <th className="num">{translate("Remaining", "المتبقي")}</th>
                    <th className="num">{translate("Utilization", "نسبة الاستخدام")}</th>
                    <th className="num">{translate("Forecast year-end", "التوقع لنهاية السنة")}</th>
                    {canManage && <th />}
                  </tr>
                </thead>
                <tbody>
                  {departments.map((d) => (
                    <tr key={d.department} data-testid={`budget-dept-row-${d.department}`}>
                      <td>{d.department}</td>
                      <td className="num">{d.currentHeadcount}</td>
                      <td className="num">{d.budget ? fmt(d.budget.annualAmount) : <span className="sub">{translate("not set", "غير محدد")}</span>}</td>
                      <td className="num">{fmt(d.actualAnnualCostSoFar)}</td>
                      <td className="num" style={d.remainingBudget != null && d.remainingBudget < 0 ? { color: "var(--danger, #c0392b)" } : undefined}>
                        {d.remainingBudget != null ? fmt(d.remainingBudget) : "-"}
                      </td>
                      <td className="num">{pct(d.utilizationPct)}</td>
                      <td className="num">{d.forecastYearEndCost != null ? fmt(d.forecastYearEndCost) : "-"}</td>
                      {canManage && (
                        <td>
                          <button className="btn" onClick={() => setEditing({ scope: "department", department: d.department })} data-testid={`budget-set-${d.department}`}>
                            {translate("Set", "تحديد")}
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="sub" style={{ marginTop: 6 }}>
              {translate(
                "Vacant positions are not shown - there is no approved-headcount/position list in this system to compare against, so this is never guessed.",
                "لا تُعرض الوظائف الشاغرة - لا يوجد نظام قوائم وظائف معتمدة لمقارنتها به، لذا لا تُقدَّر تخمينًا."
              )}
            </div>
          </Panel>
        </>
      )}

      {editing && (
        <SetBudgetModal
          editing={editing}
          year={year}
          current={editing.scope === "company" ? company?.budget : departments.find((d) => d.department === editing.department)?.budget}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            setReload((r) => r + 1);
          }}
        />
      )}
    </>
  );
}

function BudgetSummaryCard({ summary, translate }: { summary: CompanySummary; translate: (en: string, ar: string) => string }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 24 }} data-testid="budget-company-summary">
      <Stat label={translate("Annual budget", "الميزانية السنوية")} value={summary.budget ? fmt(summary.budget.annualAmount) : translate("Not set", "غير محددة")} />
      <Stat label={translate("Monthly budget", "الميزانية الشهرية")} value={summary.budget ? fmt(summary.budget.monthlyAmount) : "-"} />
      <Stat label={translate("Actual (latest month)", "الفعلي (آخر شهر)")} value={fmt(summary.actualMonthlyCostLatest)} />
      <Stat label={translate("Actual (year to date)", "الفعلي (منذ بداية السنة)")} value={fmt(summary.actualAnnualCostSoFar)} />
      <Stat label={translate("Remaining budget", "الميزانية المتبقية")} value={summary.remainingBudget != null ? fmt(summary.remainingBudget) : "-"} />
      <Stat label={translate("Utilization", "نسبة الاستخدام")} value={pct(summary.utilizationPct)} />
      <Stat label={translate("Forecast year-end", "التوقع لنهاية السنة")} value={summary.forecastYearEndCost != null ? fmt(summary.forecastYearEndCost) : "-"} hint={summary.forecastBasis} />
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <div className="sub">{label}</div>
      <div style={{ fontSize: 20, fontWeight: 600 }}>{value}</div>
      {hint && <div className="sub" style={{ fontSize: 11 }}>{hint}</div>}
    </div>
  );
}

function SetBudgetModal({
  editing, year, current, onClose, onSaved,
}: {
  editing: { scope: "company" | "department"; department?: string };
  year: number;
  current?: Budget;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { translate } = useLanguage();
  const { call, toast } = useHr();
  const f = useFormVals({ annualAmount: current?.annualAmount ?? "", note: "" });
  const [saving, setSaving] = useState(false);
  const label = editing.scope === "company" ? translate("company-wide", "على مستوى الشركة") : editing.department || "";

  const save = async () => {
    const n = Number(f.v.annualAmount);
    if (!Number.isFinite(n) || n < 0) {
      toast(translate("Enter a valid, non-negative amount.", "أدخل مبلغًا صحيحًا غير سالب."));
      return;
    }
    if (String(f.v.note || "").trim().length < 3) {
      toast(translate("Give a reason for this budget.", "اذكر سبب تحديد هذه الميزانية."));
      return;
    }
    setSaving(true);
    try {
      await call("POST", "budgets", { scope: editing.scope, department: editing.department, year, annualAmount: n, note: String(f.v.note).trim() });
      onSaved();
    } catch {
      /* call() already toasts the error */
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={`${translate("Set the annual salary budget", "تحديد الميزانية السنوية")} ${year} - ${label}`} onClose={onClose}>
      <div className="fg">
        <Inp label={translate("Annual amount (EGP)", "المبلغ السنوي (ج.م)")} k="annualAmount" f={f} type="number" min={0} />
        <Inp label={translate("Reason / approval reference", "السبب / مرجع الموافقة")} k="note" f={f} placeholder={translate("e.g. Approved by the MD on...", "مثال: موافقة العضو المنتدب في...")} full />
      </div>
      <div className="row2">
        <button className="btn primary" disabled={saving} onClick={save} data-testid="budget-save">
          {saving ? translate("Saving...", "جار الحفظ...") : translate("Save", "حفظ")}
        </button>
      </div>
    </Modal>
  );
}

// Kept for future wiring into a per-employee drawer (Payroll/People) - the API already exists
// (services/hr/hrBudgetService.js#employeeBudgetImpact / GET hr/budgets/employees/:id) and is
// covered by backend tests; this helper is exported so that wiring is a one-line addition, not a
// second implementation, whenever an employee-level budget drawer is actually built.
export function useEmployeeBudgetImpact(employeeId: string | null, month: string) {
  const privateRequest = usePrivateRequest();
  const [data, setData] = useState<{ grossSalary: number; employerInsurance: number; totalEmploymentCost: number; monthlyBudgetImpact: number; annualBudgetImpact: number } | null>(null);
  useEffect(() => {
    if (!employeeId) {
      setData(null);
      return;
    }
    let canceled = false;
    privateRequest({ url: `hr/budgets/employees/${employeeId}`, params: { month } })
      .then((res) => !canceled && setData(res.data as typeof data))
      .catch(() => !canceled && setData(null));
    return () => {
      canceled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId, month]);
  return data;
}
