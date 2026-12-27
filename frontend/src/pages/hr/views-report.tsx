import { Fragment, useEffect, useMemo, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import { fmt, insWord, InsStatus, mLabel, useHr } from "./hr-context";
import { Empty, Panel, Top } from "./ui";

// Employee payroll report (1 Dec 2026): every employee's payroll month by month - what each run paid
// them and what it cost - with totals, filters, search and a CSV export. Closed months come from the
// locked register (exactly what was paid); open months appear only when asked for, as the live
// calculation. Backend: services/hr/hrEmployeeReportService.js (pay roles only; CSV for MD and HR).

type Figures = { fixed: number; otPay: number; comm: number; site: number; reimb: number; additions: number; deductions: number; insEmp: number; insOwner?: number; insStatus?: InsStatus | ""; insNotDue?: string; martyrsAmt: number; tax: number; net: number; insEr: number; cost: number };
type MonthLine = Figures & { month: string; status: string; frozen: boolean; daysPresent: number; unpaidDays: number; otHours: number };
type EmployeeRow = { id: string; code: string; name: string; dept: string; role: string; status: string; months: MonthLine[]; totals: Figures; monthsPaid: number; averageNet: number };
type Report = { from: string; to: string; includeOpen: boolean; months: { month: string; status: string; frozen: boolean }[]; departments: string[]; employees: EmployeeRow[]; totals: Figures };

const addMonths = (m: string, k: number) => {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(y, mo - 1 + k, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

export function EmployeeReport() {
  const { state, download } = useHr();
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const current = state?.today ? state.today.slice(0, 7) : new Date().toISOString().slice(0, 7);
  const [from, setFrom] = useState(addMonths(current, -11));
  const [to, setTo] = useState(current);
  const [q, setQ] = useState("");
  const [dept, setDept] = useState("");
  const [status, setStatus] = useState("");
  const [includeOpen, setIncludeOpen] = useState(false);
  const [data, setData] = useState<Report | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const params = useMemo(() => {
    const p: Record<string, string> = { from, to };
    if (dept) p.dept = dept;
    if (status) p.status = status;
    if (includeOpen) p.includeOpen = "1";
    return p;
  }, [from, to, dept, status, includeOpen]);

  useEffect(() => {
    if (!state?.canSeePay) return;
    let canceled = false;
    setLoading(true);
    setError("");
    privateRequest({ url: "hr/reports/employees", params, language })
      .then((res) => !canceled && setData(res.data as Report))
      .catch((e: Error) => !canceled && setError(e.message || "Could not load the report."))
      .finally(() => !canceled && setLoading(false));
    return () => {
      canceled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, state?.canSeePay]);

  if (!state) return null;
  if (!state.canSeePay)
    return (
      <>
        <Top title={translate("Employee report", "تقرير الموظفين")} />
        <Empty title={translate("Not available to your role", "غير متاح لدورك")} />
      </>
    );

  // Search is applied in the browser on the loaded report (name or code), so typing is instant; the
  // CSV export sends the same search to the server.
  const needle = q.trim().toLowerCase();
  const shown = (data?.employees || []).filter((e) => !needle || e.name.toLowerCase().includes(needle) || String(e.code).toLowerCase().includes(needle));
  const totals = shown.reduce(
    (t, e) => ({ net: t.net + e.totals.net, cost: t.cost + e.totals.cost, tax: t.tax + e.totals.tax, ins: t.ins + e.totals.insEmp + (e.totals.insOwner || 0) }),
    { net: 0, cost: 0, tax: 0, ins: 0 }
  );
  const canExport = state.role === "md" || state.role === "hr";
  const csvQuery = new URLSearchParams({ ...params, ...(needle ? { q: q.trim() } : {}) }).toString();

  return (
    <>
      <Top title={translate("Employee report", "تقرير الموظفين")}>
        {canExport && (
          <button className="btn" data-testid="emp-report-csv" onClick={() => download(`reports/employees.csv?${csvQuery}`, `reservia_employee_payroll_${from}_${to}.csv`)}>
            {translate("Export CSV", "تصدير CSV")}
          </button>
        )}
      </Top>
      <Panel title={translate("Filters", "عوامل التصفية")}>
        <div className="row" style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "flex-end" }} data-testid="emp-report-filters">
          <label>
            <div className="sub">{translate("From", "من")}</div>
            <input type="month" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} data-testid="emp-report-from" />
          </label>
          <label>
            <div className="sub">{translate("To", "إلى")}</div>
            <input type="month" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} data-testid="emp-report-to" />
          </label>
          <label style={{ flex: "1 1 200px" }}>
            <div className="sub">{translate("Search name or code", "بحث بالاسم أو الكود")}</div>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={translate("e.g. Ahmed or E-004", "مثال: أحمد أو E-004")} data-testid="emp-report-search" />
          </label>
          <label>
            <div className="sub">{translate("Department", "القسم")}</div>
            <select value={dept} onChange={(e) => setDept(e.target.value)} data-testid="emp-report-dept">
              <option value="">{translate("All", "الكل")}</option>
              {(data?.departments || []).map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <label>
            <div className="sub">{translate("Employees", "الموظفون")}</div>
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">{translate("Current and former", "الحاليون والسابقون")}</option>
              <option value="Active">{translate("Current only", "الحاليون فقط")}</option>
              <option value="Left">{translate("Former only", "السابقون فقط")}</option>
            </select>
          </label>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input type="checkbox" checked={includeOpen} onChange={(e) => setIncludeOpen(e.target.checked)} data-testid="emp-report-open" />
            {translate("Include months not closed yet", "تضمين الشهور غير المغلقة")}
          </label>
        </div>
        <div className="sub" style={{ marginTop: 6 }}>
          {translate(
            "Closed months show exactly what the locked register paid. Months not closed yet are the live calculation and can still change.",
            "الشهور المغلقة تعرض ما صُرف فعلاً حسب السجل المقفل. الشهور غير المغلقة حساب مباشر وقد تتغير."
          )}
        </div>
      </Panel>

      {error ? (
        <Empty title={translate("Could not load the report", "تعذر تحميل التقرير")} text={error} />
      ) : loading && !data ? (
        <div className="sub">{translate("Loading...", "جاري التحميل...")}</div>
      ) : !data || !data.months.length ? (
        <Empty title={translate("No payroll months in this range", "لا توجد شهور رواتب في هذه الفترة")} text={translate("Only closed months are shown unless you include the open ones.", "تظهر الشهور المغلقة فقط ما لم تضمّن الشهور المفتوحة.")} />
      ) : (
        <Panel
          title={translate(`${shown.length} employees, ${data.months.length} months (${mLabel(data.from)} to ${mLabel(data.to)})`, `${shown.length} موظف، ${data.months.length} شهر`)}
          small={`${translate("Net paid", "صافي المدفوع")} ${fmt(totals.net)} | ${translate("Employer cost", "تكلفة صاحب العمل")} ${fmt(totals.cost)} | ${translate("Income tax", "ضريبة الدخل")} ${fmt(totals.tax)} | ${translate("Insurance (employee and owner)", "التأمينات (موظف ومالك)")} ${fmt(totals.ins)}`}
        >
          <div className="tablewrap">
            <table data-testid="emp-report-table">
              <thead>
                <tr>
                  <th />
                  <th>{translate("Code", "الكود")}</th>
                  <th>{translate("Employee", "الموظف")}</th>
                  <th>{translate("Department", "القسم")}</th>
                  <th className="num">{translate("Months", "الشهور")}</th>
                  <th className="num">{translate("Gross earnings", "إجمالي المستحقات")}</th>
                  <th className="num">{translate("Deductions", "الخصومات")}</th>
                  <th className="num">{translate("Insurance", "التأمينات")}</th>
                  <th className="num">{translate("Income tax", "ضريبة الدخل")}</th>
                  <th className="num">{translate("Net paid", "صافي المدفوع")}</th>
                  <th className="num">{translate("Average net", "متوسط الصافي")}</th>
                  <th className="num">{translate("Employer cost", "تكلفة صاحب العمل")}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((e) => {
                  const t = e.totals;
                  const gross = t.fixed + t.otPay + t.comm + t.site + t.reimb + t.additions;
                  const isOpen = !!open[e.id];
                  return (
                    <Fragment key={e.id}>
                      <tr style={{ cursor: "pointer" }} onClick={() => setOpen((o) => ({ ...o, [e.id]: !o[e.id] }))} data-testid={`emp-report-row-${e.code}`}>
                        <td>{isOpen ? "▾" : "▸"}</td>
                        <td>{e.code}</td>
                        <td>
                          {e.name}
                          {e.status === "Left" && <span className="sub"> ({translate("left", "غادر")})</span>}
                        </td>
                        <td>{e.dept}</td>
                        <td className="num">{e.monthsPaid}</td>
                        <td className="num">{fmt(gross)}</td>
                        <td className="num">{fmt(t.deductions)}</td>
                        <td className="num">{fmt(t.insEmp + (t.insOwner || 0) + t.martyrsAmt)}</td>
                        <td className="num">{fmt(t.tax)}</td>
                        <td className="num">
                          <b>{fmt(t.net)}</b>
                        </td>
                        <td className="num">{fmt(e.averageNet)}</td>
                        <td className="num">{fmt(t.cost)}</td>
                      </tr>
                      {isOpen && (
                        <tr>
                          <td />
                          <td colSpan={11}>
                            <table data-testid={`emp-report-months-${e.code}`}>
                              <thead>
                                <tr>
                                  <th>{translate("Month", "الشهر")}</th>
                                  <th>{translate("Status", "الحالة")}</th>
                                  <th className="num">{translate("Days", "الأيام")}</th>
                                  <th className="num">{translate("Fixed", "الثابت")}</th>
                                  <th className="num">{translate("Overtime", "الإضافي")}</th>
                                  <th className="num">{translate("Commission", "العمولة")}</th>
                                  <th className="num">{translate("Site", "الزيارات")}</th>
                                  <th className="num">{translate("Reimb.", "المصروفات")}</th>
                                  <th className="num">{translate("Additions", "الإضافات")}</th>
                                  <th className="num">{translate("Deductions", "الخصومات")}</th>
                                  <th className="num">{translate("Insurance", "التأمينات")}</th>
                                  <th className="num">{translate("Martyrs Fund", "صندوق الشهداء")}</th>
                                  <th className="num">{translate("Tax", "الضريبة")}</th>
                                  <th className="num">{translate("Net", "الصافي")}</th>
                                  <th className="num">{translate("Employer cost", "تكلفة صاحب العمل")}</th>
                                </tr>
                              </thead>
                              <tbody>
                                {e.months.map((l) => (
                                  <tr key={l.month}>
                                    <td>{mLabel(l.month)}</td>
                                    <td>{l.frozen ? translate("Closed", "مغلق") : <span className="sub">{translate(`${l.status} (live)`, `${l.status} (مباشر)`)}</span>}</td>
                                    <td className="num">{l.daysPresent}</td>
                                    <td className="num">{fmt(l.fixed)}</td>
                                    <td className="num">{fmt(l.otPay)}</td>
                                    <td className="num">{fmt(l.comm)}</td>
                                    <td className="num">{fmt(l.site)}</td>
                                    <td className="num">{fmt(l.reimb)}</td>
                                    <td className="num">{fmt(l.additions)}</td>
                                    <td className="num">{fmt(l.deductions)}</td>
                                    <td className="num">{insWord(l) ? <span className="sub">{translate(...insWord(l)!)}</span> : fmt(l.insEmp + (l.insOwner || 0))}</td>
                                    <td className="num">{fmt(l.martyrsAmt)}</td>
                                    <td className="num">{fmt(l.tax)}</td>
                                    <td className="num">
                                      <b>{fmt(l.net)}</b>
                                    </td>
                                    <td className="num">{fmt(l.cost)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </>
  );
}
