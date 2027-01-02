import { useEffect, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { canEdit, daysIn, fmt, insWord, minus, mLabel, PayRow, r1, r2, sum, useHr } from "./hr-context";
import { Drawer, Empty, Inp, Kpi, MonthBar, Panel, Pill, TaxBreakdownTable, Top, useFormVals, useModal } from "./ui";
import { GlMappingPanel } from "./gl-mapping";
import { accountText, categoryText, chosenAccountOk, chosenAccountText, decodeChoice, encodeChoice, useGlMapping } from "./gl-mapping-data";
import { AdjustmentAccountSelect, PayAdjustments } from "./adjustments";

// Reservia HR Portal - Payroll (approval flow, register, payslip drawer with targets and
// adjustments), ERP link and Reports: the reference prototype's vPay, payDrawer, vErp and vReports.
// Every figure comes from the server engine; this file only shows it and sends decisions.

export function Payroll() {
  const { state, month, call, toast, openPdf, download, ready } = useHr();
  const { translate } = useLanguage();
  const { open, go } = useModal();
  const [note, setNote] = useState("");
  const [override, setOverride] = useState(false);
  const [closePostDate, setClosePostDate] = useState("");
  // The account the next adjustment of an employee goes to; none = the mapped (default) account.
  const [adjAccount, setAdjAccount] = useState<Record<string, string>>({});
  const canAdjust = !!state?.canSeePay && state.payroll.status === "draft" && canEdit(state.role);
  const gl = useGlMapping(canAdjust);
  const STEPS: [string, string][] = [
    ["draft", translate("1. HR prepares", "1. التحضير من الموارد البشرية")],
    ["review", translate("2. Review", "2. المراجعة")],
    ["approved", translate("3. MD approved", "3. موافقة المدير العام")],
    ["closed", translate("4. Closed and paid", "4. مغلق ومدفوع")],
  ];
  const LOG_LABEL: Record<string, string> = {
    draft: translate("Sent back to HR", "أُعيد إلى الموارد البشرية"),
    review: translate("Submitted for review", "أُرسل للمراجعة"),
    approved: translate("Approved", "تمت الموافقة"),
    closed: translate("Closed and locked", "مغلق ومقفل"),
    reopen: translate("Reopened", "أُعيد فتحه"),
  };
  if (!state) return null;
  const head = (
    <Top title={translate("Payroll", "الرواتب")}>
      <MonthBar />
    </Top>
  );
  if (!state.canSeePay)
    return (
      <>
        {head}
        <Empty
          title={translate("Pay is not shown to your role", "الرواتب غير متاحة لدورك")}
          text={translate(
            "Line managers approve forms, claims and timesheets for their team. Payroll is prepared by HR, approved by the MD and read by Finance.",
            "يوافق المديرون المباشرون على النماذج والمطالبات وسجلات الدوام لفريقهم. تُحضَّر الرواتب من الموارد البشرية، ويوافق عليها المدير العام، ويطلع عليها قسم المالية."
          )}
        />
      </>
    );
  const rows = state.payroll.rows;
  if (!rows.length)
    return (
      <>
        {head}
        <Empty title={translate(`No employees on the payroll in ${mLabel(month)}`, `لا يوجد موظفون في كشف الرواتب لشهر ${mLabel(month)}`)} />
      </>
    );
  const st = state.payroll.status;
  const si = STEPS.findIndex((s) => s[0] === st);
  const role = state.role;
  const act = (path: string, body: Record<string, unknown> = {}, msg = translate("Done", "تم")) =>
    call("POST", `payroll/${month}/${path}`, body)
      .then((r) => {
        const erp = (r?.data as { erp?: { ok: boolean; reference?: string; error?: string } } | undefined)?.erp;
        toast(erp ? (erp.ok ? `${msg} - posted to ERP, journal entry #${erp.reference}` : `${msg} - ${erp.error}`) : msg);
        setNote("");
        setOverride(false);
      })
      .catch(() => undefined);
  const unrec = sum(Object.values(state.time), (t) => t.t.unrec);
  return (
    <>
      {head}
      <Panel title={translate("Approval flow", "مسار الموافقة")}>
        <div className="flow" data-testid="pay-flow">
          {STEPS.map((x, i) => (
            <span key={x[0]} className={i < si ? "ok" : i === si ? "on" : ""}>
              {x[1]}
            </span>
          ))}
        </div>
        <div className="row2" style={{ marginTop: 10 }}>
          {st !== "closed" && (role === "md" || role === "hr" || role === "finance") && (
            <input style={{ flex: "1 1 220px" }} placeholder={st === "draft" ? translate("Note (needed for an override)", "ملاحظة (مطلوبة للتجاوز)") : translate("Note or reason", "ملاحظة أو سبب")} value={note} onChange={(e) => setNote(e.target.value)} data-testid="pay-note" />
          )}
          {st === "closed" && role === "md" && <input style={{ flex: "1 1 220px" }} placeholder={translate("Reason for reopening", "سبب إعادة الفتح")} value={note} onChange={(e) => setNote(e.target.value)} data-testid="pay-note" />}
          {st === "draft" && canEdit(role) && (
            <>
              {unrec > 0 && (
                <label className="chk">
                  <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} data-testid="pay-override" /> {translate(`Submit with ${unrec} blank days`, `إرسال مع ${unrec} أيام فارغة`)}
                </label>
              )}
              <button className="btn primary" data-testid="pay-submit" onClick={() => act("submit", { override, note }, translate("Submitted for review", "أُرسل للمراجعة"))}>
                {translate("Submit for review", "إرسال للمراجعة")}
              </button>
            </>
          )}
          {st === "review" && role === "md" && (
            <button className="btn primary" data-testid="pay-approve" onClick={() => act("approve", { note }, translate("Approved", "تمت الموافقة"))}>
              {translate("Approve as MD", "الموافقة كمدير عام")}
            </button>
          )}
          {(st === "review" || st === "approved") && (role === "md" || role === "finance") && (
            <button className="btn" data-testid="pay-sendback" onClick={() => act("send-back", { note }, translate("Sent back to HR", "أُعيد إلى الموارد البشرية"))}>
              {translate("Send back to HR", "إعادة إلى الموارد البشرية")}
            </button>
          )}
          {st === "approved" && canEdit(role) && state.cfg.erpAuto && !state.payroll.erp?.ok && (
            <label className="chk" title={translate("Posted to the ERP on closing with this accounting date; leave empty to post later on ERP link", "يُرحَّل إلى نظام تخطيط الموارد عند الإغلاق بهذا التاريخ؛ اتركه فارغًا للترحيل لاحقًا")}>
              {translate("ERP post date", "تاريخ الترحيل")}{" "}
              <input type="date" value={closePostDate} onChange={(e) => setClosePostDate(e.target.value)} data-testid="pay-close-post-date" />
            </label>
          )}
          {st === "approved" && canEdit(role) && (
            <button className="btn primary" data-testid="pay-close" disabled={!ready} onClick={() => act("close", { note, ...(closePostDate ? { postDate: closePostDate } : {}) }, translate("Month closed", "تم إغلاق الشهر"))}>
              {translate("Close and lock month", "إغلاق وقفل الشهر")}
            </button>
          )}
          {st === "closed" && role === "md" && (
            <button className="btn" data-testid="pay-reopen" onClick={() => act("reopen", { note }, translate("Month reopened", "أُعيد فتح الشهر"))}>
              {translate("Reopen month", "إعادة فتح الشهر")}
            </button>
          )}
          <span style={{ marginLeft: "auto" }} className="row2">
            {canEdit(role) && (
              <button className="btn" onClick={() => download(`payroll/${month}/register.csv`)}>
                {translate("Register CSV", "ملف CSV للسجل")}
              </button>
            )}
            <button className="btn" data-testid="pay-register" onClick={() => openPdf(`payroll/${month}/register.pdf`)}>
              {translate("Print register", "طباعة السجل")}
            </button>
            <button className="btn" onClick={() => download(`payroll/${month}/journal.json`)}>
              {translate("ERP journal", "قيد نظام تخطيط الموارد")}
            </button>
            {st === "closed" && canEdit(role) && (
              <button className="btn" data-testid="pay-email-all" onClick={() => call("POST", `payroll/${month}/email`, {}).then((r) => toast(emailSummary(r.data))).catch(() => undefined)}>
                {translate("Email all payslips", "إرسال كل إيصالات الراتب بالبريد")}
              </button>
            )}
          </span>
        </div>
        {state.payroll.log.length ? (
          <div className="tl" style={{ marginTop: 10 }} data-testid="pay-log">
            {state.payroll.log.slice(-6).map((l, i) => (
              <div key={i}>
                <time>{String(l.at).slice(0, 10)}</time>
                <span>
                  {LOG_LABEL[l.s] || l.s} {translate("by", "من")} {l.byName}
                  {l.note ? `: ${l.note}` : ""}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="sub" style={{ marginTop: 8 }}>
            {translate("Each step is stamped with your name and the date.", "تُسجَّل كل خطوة باسمك والتاريخ.")}
          </div>
        )}
      </Panel>
      {state.payroll.issues.length > 0 && (
        <Panel title={translate("Before you close", "قبل الإغلاق")}>
          <div className="todo">
            {state.payroll.issues.map((i, n) => (
              <button key={n} onClick={() => go(i.view)}>
                <Pill c={i.level}>{i.level === "warn" ? translate("Fix", "تصحيح") : translate("Check", "تحقق")}</Pill>
                <span className="who">{i.text}</span>
              </button>
            ))}
          </div>
        </Panel>
      )}
      <div className="kpis">
        <Kpi label={translate("Net payout", "صافي المدفوع")} value={fmt(sum(rows, (r) => r.net))} sub={translate("EGP to employees", "جنيه للموظفين")} />
        <Kpi label={translate("Employer cost", "تكلفة الشركة")} value={fmt(sum(rows, (r) => r.cost))} sub={translate(`incl. insurance ${fmt(sum(rows, (r) => r.insEr))}`, `شامل التأمينات ${fmt(sum(rows, (r) => r.insEr))}`)} />
        <Kpi label={translate("Overtime", "العمل الإضافي")} value={fmt(sum(rows, (r) => r.otPay))} sub={translate(`${r1(sum(rows, (r) => r.otHours))} hours`, `${r1(sum(rows, (r) => r.otHours))} ساعة`)} />
        <Kpi label={translate("Commission", "العمولة")} value={fmt(sum(rows, (r) => r.comm))} sub={translate(`targets entered for ${rows.filter((r) => r.tgt != null).length} of ${rows.filter((r) => r.commBase).length} eligible`, `أُدخلت الأهداف لـ ${rows.filter((r) => r.tgt != null).length} من ${rows.filter((r) => r.commBase).length} مؤهلين`)} />
        <Kpi label={translate("Site and travel", "الموقع والسفر")} value={fmt(sum(rows, (r) => r.site) + sum(rows, (r) => r.reimb))} sub={translate(`${sum(rows, (r) => r.nVisits)} visits, ${sum(rows, (r) => r.nExp)} claims`, `${sum(rows, (r) => r.nVisits)} زيارة، ${sum(rows, (r) => r.nExp)} مطالبة`)} />
        <Kpi label={translate("Insurance and tax withheld", "التأمينات والضرائب المحجوزة")} value={fmt(sum(rows, (r) => r.insEmp + (r.insOwner || 0)) + sum(rows, (r) => r.martyrsAmt) + sum(rows, (r) => r.tax))} sub={translate("for the authorities", "للجهات الرسمية")} />
      </div>
      <div className="tablewrap">
        <table data-testid="pay-table">
          <thead>
            <tr>
              <th>{translate("Employee", "الموظف")}</th>
              <th className="num">{translate("Fixed pay", "الراتب الثابت")}</th>
              <th className="num">{translate("Commission", "العمولة")}</th>
              <th className="num">{translate("Absence", "الغياب")}</th>
              <th className="num">{translate("Overtime", "العمل الإضافي")}</th>
              <th className="num">{translate("Site", "الموقع")}</th>
              <th className="num">{translate("Reimb.", "الاسترداد")}</th>
              <th className="num">{translate("Adjust.", "التعديل")}</th>
              <th className="num">{translate("Insurance", "التأمين")}</th>
              <th className="num">{translate("Tax", "الضريبة")}</th>
              <th className="num">{translate("Net", "الصافي")}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} onClick={() => open({ type: "pay", id: r.id })} data-testid={`pay-row-${r.code}`}>
                <td>
                  <b>{r.name}</b>
                  <div className="sub">
                    {r.role} · {translate(`${r.t.present} days, ${r1(r.otHours)} OT h`, `${r.t.present} يوم، ${r1(r.otHours)} ساعة إضافية`)}
                  </div>
                </td>
                <td className="num">{fmt(r.fixed)}</td>
                <td className="num">{r.comm ? fmt(r.comm) : r.tgt == null && r.commBase ? <span className="warnline">{translate("target?", "الهدف؟")}</span> : ""}</td>
                <td className="num">{r.absDed + r.lateDed ? `-${fmt(r.absDed + r.lateDed)}` : ""}</td>
                <td className="num">{r.otPay ? fmt(r.otPay) : ""}</td>
                <td className="num">{r.site ? fmt(r.site) : ""}</td>
                <td className="num">{r.reimb ? fmt(r.reimb) : ""}</td>
                <td className="num">{r.addTx + r.addNo - r.ded ? fmt(r.addTx + r.addNo - r.ded) : ""}</td>
                <td className="num" data-testid={`pay-ins-${r.code}`}>
                  {insWord(r) ? (
                    <span className={r.insStatus === "review" || r.insStatus === "misconfigured" ? "warnline" : "sub"}>{translate(...insWord(r)!)}</span>
                  ) : (
                    minus(r.insEmp + (r.insOwner || 0))
                  )}
                  {r.insCategory === "owner" && <span className="sub"> {translate("owner", "مالك")}</span>}
                </td>
                <td className="num">-{fmt(r.tax)}</td>
                <td className="num">
                  <b>{fmt(r.net)}</b>
                </td>
                <td onClick={(e) => e.stopPropagation()}>
                  <div className="payacts">
                    {canAdjust && (
                      <>
                        <AdjustmentAccountSelect gl={gl} value={adjAccount[r.id] || ""} onChange={(v) => setAdjAccount((o) => ({ ...o, [r.id]: v }))} label={translate(`Adjustment account for ${r.name}`, `حساب التعديل لـ ${r.name}`)} testId={`pay-adj-account-${r.code}`} />
                        <button className="btn sm" data-testid={`pay-adjust-${r.code}`} onClick={() => open({ type: "pay", id: r.id, ...decodeChoice(adjAccount[r.id] || "") })}>
                          {translate("Adjust", "تعديل")}
                        </button>
                      </>
                    )}
                    <button className="btn sm" onClick={() => openPdf(`payroll/${month}/payslips/${r.id}.pdf`)}>
                      {translate("Payslip", "إيصال الراتب")}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>
                <b>{translate("Total", "الإجمالي")}</b>
              </td>
              <td className="num">{fmt(sum(rows, (r) => r.fixed))}</td>
              <td className="num">{fmt(sum(rows, (r) => r.comm))}</td>
              <td className="num">-{fmt(sum(rows, (r) => r.absDed + r.lateDed))}</td>
              <td className="num">{fmt(sum(rows, (r) => r.otPay))}</td>
              <td className="num">{fmt(sum(rows, (r) => r.site))}</td>
              <td className="num">{fmt(sum(rows, (r) => r.reimb))}</td>
              <td className="num">{fmt(sum(rows, (r) => r.addTx + r.addNo - r.ded))}</td>
              <td className="num" data-testid="pay-total-ins">{minus(sum(rows, (r) => r.insEmp + (r.insOwner || 0)))}</td>
              <td className="num">-{fmt(sum(rows, (r) => r.tax))}</td>
              <td className="num">
                <b data-testid="pay-total-net">{fmt(sum(rows, (r) => r.net))}</b>
              </td>
              <td></td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="sub">
        {translate(
          `Month convention: 30 days.${state.cfg.skipDay31 ? " For people who join or leave during the month, the 31st is not an extra paid day." : ""} Fixed pay = basic gross + transport + incentive monthly payout + other, from each contract. Commission is paid ${state.cfg.commPro ? "pro rata to the target achieved" : "in full when the target reaches 100%"}. Overtime hourly rate = monthly ${state.cfg.otBase === "gross" ? "total wage" : "basic pay"} / 30 / ${state.cfg.stdHours}. Reimbursements (transport, accommodation, meals on receipts) are ${state.cfg.reimbTaxable ? "taxed" : "not taxed"}. Rates for overtime, insurance and tax are in Settings and should be confirmed with your accountant before the first run.`,
          `قاعدة الشهر: 30 يوماً.${state.cfg.skipDay31 ? " لمن يلتحق أو يترك العمل خلال الشهر، لا يُعد يوم 31 يومًا إضافيًا مدفوعًا." : ""} الراتب الثابت = الأساسي الإجمالي + النقل + الحافز الشهري + أخرى، من كل عقد. تُدفع العمولة ${state.cfg.commPro ? "بالتناسب مع الهدف المحقق" : "بالكامل عند بلوغ الهدف 100%"}. سعر ساعة العمل الإضافي = ${state.cfg.otBase === "gross" ? "الأجر الإجمالي" : "الراتب الأساسي"} الشهري / 30 / ${state.cfg.stdHours}. المبالغ المستردة (النقل، الإقامة، الوجبات بإيصالات) ${state.cfg.reimbTaxable ? "خاضعة للضريبة" : "غير خاضعة للضريبة"}. معدلات العمل الإضافي والتأمين والضريبة موجودة في الإعدادات ويجب تأكيدها مع المحاسب قبل أول تشغيل.`
        )}
      </div>
    </>
  );
}

function emailSummary(results: { status: string; name?: string; error?: string }[]) {
  const sent = results.filter((r) => r.status === "sent").length;
  const failed = results.filter((r) => r.status !== "sent");
  return `${sent} payslip${sent === 1 ? "" : "s"} emailed${failed.length ? `; failed: ${failed.map((f) => `${f.name} (${f.error})`).join(", ")}` : ""}`;
}

export function PayDrawer({ id, account, accountKey }: { id: string; account?: string; accountKey?: string | null }) {
  const { state, month, call, toast, openPdf } = useHr();
  const { close } = useModal();
  const { translate } = useLanguage();
  const r = state?.payroll.rows.find((x) => x.id === id);
  const [pct, setPct] = useState<string>(r?.tgt == null ? "" : String(r.tgt));
  useEffect(() => setPct(r?.tgt == null ? "" : String(r?.tgt)), [r?.tgt]);
  if (!state || !r) return null;
  const c = state.cfg;
  const open = state.payroll.status === "draft" && canEdit(state.role);
  const e = state.employees.find((x) => x._id === id);
  const ad = state.adjustments.filter((a) => a.empId === id);
  const vs = state.visits.filter((v) => v.employee === id && v.status === "Done" && v.date.slice(0, 7) === month);
  const ex = state.expenses.filter((x) => x.employee === id && x.status === "Approved" && String(x.payMonth || x.date).slice(0, 7) === month);
  const L = (a: string, b: string, cls?: string) => (
    <tr className={cls} key={a + b}>
      <td>{a}</td>
      <td className="num">{b}</td>
    </tr>
  );
  const ot = (h: number, m: number, label: string) => (h ? L(`${label}: ${r1(h)} h x ${r2(r.hr * m)}`, fmt(r.hr * h * m)) : null);
  // Paid days and the per diem note come from the server; rows frozen before them keep the old wording.
  const partMonth = r.payDays == null ? r.t.emp < daysIn(month) : !!r.partMonth && r.payDays < 30;
  const partLabel = !partMonth ? "" : r.payDays == null ? " (part month)" : ` (part month, ${r.payDays} of 30 days)`;
  const pdUntaxed = !!r.siteTaxed && c.perDiemTaxable === false;
  const parts = r.taxTrace.components;
  const taxable: [string, number][] = parts
    ? [
        ["Fixed pay including fixed allowances", parts.fixed],
        ["Absence", parts.absence],
        ["Late arrival", parts.late],
        ["Overtime", parts.overtime],
        ["Commission", parts.commission],
        ["Taxable additions", parts.additions],
        [c.perDiemTaxable === false ? "Site allowance" : "Site allowance and per diem", parts.site],
        ["Taxed reimbursements", parts.reimbursements],
      ]
    : [];
  // The annualized-by-days calculation, step by step: every figure comes from the server.
  const tt = r.taxTrace;
  const money = (n?: number) => (n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const steps: [string, string][] =
    tt.method === "annualizedDays"
      ? [
          [translate("Taxable pay for the period", "الأجر الخاضع للضريبة عن الفترة"), money(tt.periodTaxableEarnings)],
          [translate("Days paid (of 30)", "الأيام المدفوعة (من 30)"), String(tt.workedDays)],
          [translate("Monthly equivalent", "المعادل الشهري"), money(tt.monthlyEquivalent)],
          [translate("Annual gross", "الإجمالي السنوي"), money(tt.annualGross)],
          [translate("Annual insurance", "التأمين السنوي"), money(tt.annualInsurance)],
          [translate("Personal exemption", "الإعفاء الشخصي"), money(tt.personalExemptionApplied)],
          [translate("Annual taxable income", "الدخل السنوي الخاضع للضريبة"), money(tt.netOfPersonalExemption)],
          [translate("Annual taxable income, rounded down", "الدخل السنوي الخاضع للضريبة بعد التقريب للأسفل"), money(tt.roundedAnnualIncome)],
          [translate("Annual tax", "الضريبة السنوية"), money(tt.annualTax)],
          [translate("Monthly tax", "الضريبة الشهرية"), money(tt.monthlyTax)],
          [translate("Income tax for the period", "ضريبة الدخل عن الفترة"), money(tt.periodTax)],
        ]
      : [];
  return (
    <Drawer title={r.name} sub={`${mLabel(month)} · ${state.payroll.status}`} onClose={close}>
      <div className="sub">
        Present {r.t.present} days · absent {r.t.absent + r.t.uleave} · leave {r.t.leave} · sick {r.t.sick} · overtime {r1(r.otHours)} h · site visits {r.nVisits}
      </div>
      <table className="stmt" data-testid="pay-stmt">
        <tbody>
          {L(`Basic gross salary${partLabel}`, fmt(r.basic))}
          {L("Transportation allowance", fmt(r.transport))}
          {r.incentive ? L("Incentive monthly payout", fmt(r.incentive)) : null}
          {r.other ? L("Other fixed allowances", fmt(r.other)) : null}
          {r.comm ? L(`Performance commission (${r.tgt}% of target)`, fmt(r.comm)) : null}
          {ot(r.otD, c.otDay, "Overtime, day")}
          {ot(r.otN, c.otNight, "Overtime, night")}
          {ot(r.otF, c.otFri, "Friday work")}
          {ot(r.otS, c.otSat, "Saturday work")}
          {ot(r.otH, c.otHol, "Public holiday work")}
          {vs.map((v) => [L(`Site visit ${v.date}, ${v.city} (${v.days || 1} d, ${v.nights || 0} n): allowance${v.pay?.pd ? (pdUntaxed ? " and per diem (per diem not taxed)" : " and per diem") : ""}`, fmt((v.pay?.allow || 0) + (v.pay?.pd || 0))), v.pay?.reimb ? L("  reimbursed", fmt(v.pay.reimb)) : null])}
          {ex.map((x) => L(`Expense claim ${x.date}: ${x.type}${x.desc ? `, ${x.desc}` : ""}`, fmt(x.amount)))}
          {ad.filter((a) => a.type === "add").map((a) => L(`${a.label}${a.taxable ? "" : " (not taxed)"}`, fmt(a.amount)))}
          {L("Total earnings", fmt(r.earn), "tot")}
          {r.absDed ? L(`Absence: ${r.unpaidDays} day${r.unpaidDays > 1 ? "s" : ""} unpaid`, `-${fmt(r.absDed)}`) : null}
          {r.lateDed ? L(`Late arrival: ${r.t.late} min (after the free grace arrivals)`, `-${fmt(r.lateDed)}`) : null}
          {ad.filter((a) => a.type !== "add").map((a) => L(a.label, `-${fmt(a.amount)}`))}
          {insWord(r)
            ? L("Social insurance, employee share", `${insWord(r)![0]}${r.insNote ? `: ${r.insNote}` : ""}`)
            : r.insCategory === "owner"
            ? L(`Owner insurance ${r.ownerInsRate ?? c.ownerInsRate}% on ${fmt(r.insBase)}`, `-${fmt(r.insOwner || 0)}`)
            : L(`Social insurance, employee ${c.insEmp}% on ${fmt(r.insBase)}`, `-${fmt(r.insEmp)}`)}
          {r.martyrsAmt ? L(`Martyrs and Veterans of War Fund, ${c.martyrsFundPct}% on ${fmt(r.martyrsBase ?? 0)}`, `-${fmt(r.martyrsAmt)}`) : null}
          {L("Income tax", `-${fmt(r.tax)}`)}
          {L("Net payout", fmt(r.net), "net")}
        </tbody>
      </table>
      <div className="sub">
        Employer cost this month: {fmt(r.cost)} EGP including employer insurance of {fmt(r.insEr)}.
      </div>
      {/* HR Portal D4: both tax methods, always shown here so the accountant can compare before
          Settings' taxMethod default is changed - never only computed, never hidden. */}
      {tt.method !== "annualizedDays" && Math.abs(r.taxProrated - r.taxFullMonthEquivalent) > 0.5 && (
        <div className="sub">
          Income tax by method: prorated {fmt(r.taxProrated)} EGP · full-month-equivalent {fmt(r.taxFullMonthEquivalent)} EGP. This month is currently charged by the{" "}
          {c.taxMethod === "fullMonthEquivalent" ? "full-month-equivalent" : "prorated"} method (Settings).
        </div>
      )}
      {parts && (
        <table className="stmt" data-testid="pay-taxable">
          <tbody>
            {L("Taxable pay this month", "", "tot")}
            {taxable.map(([label, value]) => (value ? L(label, fmt(value)) : null))}
            {L("Total taxable pay", fmt(r.taxTrace.periodTaxableEarnings), "tot")}
            {r.taxTrace.insuranceDeducted ? L(`Insurance deducted for tax${r.taxTrace.method === "fullMonthEquivalent" ? " (full month)" : ""}`, `-${fmt(r.taxTrace.insuranceDeducted)}`) : null}
          </tbody>
        </table>
      )}
      {steps.length > 0 && (
        <table className="stmt" data-testid="pay-tax-steps">
          <tbody>
            {L(translate("Income tax calculation", "حساب ضريبة الدخل"), "", "tot")}
            {steps.map(([label, value], i) => L(label, value, i === steps.length - 1 ? "tot" : undefined))}
          </tbody>
        </table>
      )}
      {/* HR Income Tax Overhaul (8 Dec 2026): the bracket-by-bracket trace of the tax actually
          charged this month, reusing the one calculation the engine already produced - never a
          separate re-derivation. */}
      <details className="sect">
        <summary>Income tax breakdown ({r.taxTrace.incomeGroup}, annual {fmt(r.taxTrace.annualTax)} EGP)</summary>
        <TaxBreakdownTable
          brackets={r.taxTrace.brackets}
          total={r.taxTrace.annualTax}
          roundedAnnualIncome={r.taxTrace.roundedAnnualIncome}
          incomeGroup={r.taxTrace.incomeGroup}
          annualTaxableIncome={r.taxTrace.annualTaxableIncome}
          personalExemptionApplied={r.taxTrace.personalExemptionApplied}
          netOfPersonalExemption={r.taxTrace.netOfPersonalExemption}
        />
      </details>
      {open && (
        <div className="sect">
          <h4>Performance target for {mLabel(month)}</h4>
          <div className="fg">
            <label>
              Target achieved (%)
              <input type="number" min={0} max={200} value={pct} placeholder="Enter to release commission" onChange={(ev) => setPct(ev.target.value)} data-testid="pay-tgt" />
            </label>
            <label>
              Contract commission (EGP)
              <input value={fmt(e?.commission || 0)} disabled />
            </label>
          </div>
          <div className="row2">
            <button className="btn" data-testid="pay-tgt-save" onClick={() => call("PUT", `targets/${id}/${month}`, { pct: pct === "" ? null : +pct }).then(() => toast("Target saved"))}>
              Save target
            </button>
            <span className="sub">{c.commPro ? `Paid pro rata to the percentage (e.g. 50% pays ${fmt((e?.commission || 0) / 2)} of ${fmt(e?.commission || 0)}), capped at 150%.` : "Paid in full at 100% or more, nothing below - change the rule in Settings to pay pro rata."}</span>
          </div>
        </div>
      )}
      {open && <PayAdjustments empId={id} list={ad} account={account} accountKey={accountKey} />}
      <div className="row2">
        <button className="btn primary" onClick={() => openPdf(`payroll/${month}/payslips/${id}.pdf`)}>
          Print payslip
        </button>
        {state.payroll.status === "closed" && canEdit(state.role) && (
          <button className="btn" disabled={!e?.email} title={e?.email ? "" : "No email on file"} onClick={() => call("POST", `payroll/${month}/email`, { empIds: [id] }).then((res) => toast(emailSummary(res.data)))}>
            Email payslip
          </button>
        )}
      </div>
    </Drawer>
  );
}

/* ===================== ERP link ===================== */
export function Erp() {
  const { state, month, call, toast, download, ready } = useHr();
  const c = state?.cfg;
  const f = useFormVals({ erpName: c?.erpName || "", erpCo: c?.erpCo || "", erpUrl: c?.erpUrl || "", erpAuto: !!c?.erpAuto });
  const gl = useGlMapping();
  // The accounting date of the payroll journal entry - chosen, never today by default; kept apart
  // from the payroll month. Cleared when the month changes.
  const [postDate, setPostDate] = useState("");
  const [posting, setPosting] = useState(false);
  useEffect(() => setPostDate(""), [month]);
  if (!state || !c) return null;
  if (!state.canSeePay)
    return (
      <>
        <Top title="ERP link" />
        <Empty title="Not available to your role" />
      </>
    );
  const rows = state.payroll.rows;
  // Each line names its mapping key; the account shown is the real Chart of Accounts record mapped
  // on "Account mapping" below (mirrors payrollEngine.js#erpJournal line for line).
  const rowOf = (key: string) => gl.data?.mapping.find((m) => m.key === key);
  const isExpenseAccount = (id: string) => ["expense", "cogs"].includes(gl.data?.options.adjustmentAccounts.find((a) => a.id === id)?.type || "");
  const lines: { key: string; accountId?: string; accountKey?: string | null; memo: string; debit: number; credit: number }[] = [];
  const add = (key: string, debit: number, credit: number, memo: string) => (Math.round(debit) || Math.round(credit)) && lines.push({ key, debit, credit, memo });
  add("sal", sum(rows, (r) => r.basic), 0, "Basic salaries");
  // Adjustments with their own account get one line per account and classification, as payrollEngine.js#erpJournal splits them.
  const addWithAdjustments = (key: string, type: "add" | "ded", total: number, memo: string, chosenMemo: string) => {
    const chosen: Record<string, number> = {};
    rows.forEach((r) => (r.adjAccounts || []).filter((x) => x.type === type).forEach((x) => {
      const choice = encodeChoice(x.account, x.accountKey);
      chosen[choice] = r2((chosen[choice] || 0) + x.amount);
    }));
    const rest = r2(total - Object.values(chosen).reduce((a, v) => a + v, 0));
    const line = (v: number, text: string, accountId?: string, accountKey?: string | null) => lines.push({ key, accountId, accountKey, memo: text, debit: type === "add" ? v : 0, credit: type === "ded" ? v : 0 });
    if (Object.keys(chosen).length ? rest : Math.round(rest)) line(rest, memo);
    Object.entries(chosen).forEach(([choice, v]) => {
      const { account, accountKey } = decodeChoice(choice);
      const label = accountKey && rowOf(accountKey)?.label;
      line(v, label ? `${chosenMemo}: ${label}` : chosenMemo, account, accountKey);
    });
  };
  addWithAdjustments("allow", "add", sum(rows, (r) => r.transport + r.incentive + r.other + r.comm + r.addTx + r.addNo), "Allowances, incentives, commission, adjustments", "Manual payroll adjustments (additions), chosen account");
  add("ot", sum(rows, (r) => r.otPay), 0, "Overtime");
  add("site", sum(rows, (r) => r.site), 0, "Site and travel allowances");
  add("reimb", sum(rows, (r) => r.reimb), 0, "Travel reimbursements");
  add("insEr", sum(rows, (r) => r.insEr), 0, "Employer social insurance");
  // HR Portal D9: itemized, mirrors payrollEngine.js#erpJournal exactly.
  add("sal", 0, sum(rows, (r) => r.absDed), "Absence deduction");
  add("sal", 0, sum(rows, (r) => r.lateDed), "Late arrival deduction");
  addWithAdjustments("sal", "ded", sum(rows, (r) => r.ded), "Manual payroll adjustments (deductions)", "Manual payroll adjustments (deductions), chosen account");
  add("insPay", 0, sum(rows, (r) => r.insEmp + r.insEr + (r.insOwner || 0)), "Social insurance payable");
  // HR Portal D6: mirrors payrollEngine.js#erpJournal exactly - without this line the preview
  // below would not balance once a Martyrs Fund rate is set (net is already net of the levy).
  add("martyrsPay", 0, sum(rows, (r) => r.martyrsAmt), "Martyrs Fund payable");
  add("taxPay", 0, sum(rows, (r) => r.tax), "Income tax payable");
  add("net", 0, sum(rows, (r) => r.net), "Net salaries payable");
  const canSet = state.role === "md" || state.role === "hr" || state.role === "finance";
  const save = () => call("POST", "settings", { effectiveMonth: month, values: { erpName: f.v.erpName, erpCo: f.v.erpCo, erpUrl: f.v.erpUrl, erpAuto: !!f.v.erpAuto } }).then(() => toast("ERP link saved"));
  const st = state.payroll.status;
  const erp = state.payroll.erp;
  const posted = !!erp?.ok;
  const post = async () => {
    setPosting(true);
    try {
      const r = await call("POST", `payroll/${month}/erp`, { postDate });
      toast(r.data.ok ? `Posted - journal entry #${r.data.reference}, dated ${r.data.postDate}` : `Could not post: ${r.data.error}`);
      gl.reload();
    } catch {
      /* shown by call() (e.g. "Month already posted to ERP") */
    } finally {
      setPosting(false);
    }
  };
  return (
    <>
      <Top title="ERP link">
        <MonthBar />
      </Top>
      <Panel title="Connection">
        <div className="fg">
          <Inp label="ERP system name (display only)" k="erpName" f={f} placeholder="Odoo, Dynamics 365, SAP B1" />
          <Inp label="Company code (display only)" k="erpCo" f={f} />
          <label className="chk full">
            <input type="checkbox" checked={!!f.v.erpAuto} onChange={(e) => f.set("erpAuto", e.target.checked)} /> Post the journal automatically when a month is closed
          </label>
        </div>
        <div className="sub" style={{ marginTop: 8 }}>
          {/* Go-live F14: posting now happens inside this same platform - straight into the real
              Journal Entries below, mapped through the accounts set under "Account mapping". No
              external endpoint or bearer token is used any more. */}
          Posting creates a real Journal Entry in this platform&apos;s own Chart of Accounts, using the account mapping below - there is no external ERP endpoint to configure.
        </div>
        {canSet && (
          <div className="row2" style={{ marginTop: 8 }}>
            <button className="btn" onClick={save}>
              Save connection
            </button>
          </div>
        )}
      </Panel>
      <GlMappingPanel gl={gl} />
      <Panel title={`Journal for ${mLabel(month)}`} small={`${st}${erp ? (erp.ok ? ` · posted, journal entry #${erp.reference}${erp.postDate ? `, dated ${erp.postDate}` : ""}` : erp.error ? ` · last attempt failed: ${erp.error}` : "") : ""}`}>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Expense category</th>
                <th>Memo</th>
                <th className="num">Debit</th>
                <th className="num">Credit</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  {l.accountId ? (
                    <td className={gl.data && !chosenAccountOk(gl.data, l.accountId) ? "glmap-bad" : undefined}>{gl.data ? chosenAccountText(gl.data, l.accountId) : "..."}</td>
                  ) : (
                    <td className={rowOf(l.key)?.account && !rowOf(l.key)?.accountError ? undefined : "glmap-bad"}>{gl.loading && !gl.data ? "..." : accountText(rowOf(l.key))}</td>
                  )}
                  {/* A chosen account that is not an expense carries no expense category (as the server posts it). */}
                  <td className="sub">{l.accountId && !isExpenseAccount(l.accountId) ? "" : categoryText(rowOf(l.accountKey || l.key))}</td>
                  <td className="sub">{l.memo}</td>
                  <td className="num">{l.debit ? fmt(l.debit) : ""}</td>
                  <td className="num">{l.credit ? fmt(l.credit) : ""}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}>
                  <b>Total</b>
                </td>
                <td className="num">{fmt(sum(lines, (l) => l.debit))}</td>
                <td className="num">{fmt(sum(lines, (l) => l.credit))}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        {posted && (
          <div className="banner" data-testid="erp-posted" style={{ marginTop: 10 }}>
            <b>Month already posted to ERP.</b> Journal entry #{erp?.reference}
            {erp?.postDate ? `, dated ${erp.postDate}` : ""}
            {erp?.byName ? `, posted by ${erp.byName}` : ""}
            {erp?.expenses?.length ? ` · ${erp.expenses.length} liability expense${erp.expenses.length === 1 ? "" : "s"} in ERP Expenses` : ""}.
          </div>
        )}
        <div className="row2" style={{ marginTop: 10 }}>
          {!posted && (
            <label className="chk">
              Post date{" "}
              <input type="date" value={postDate} onChange={(e) => setPostDate(e.target.value)} required data-testid="erp-post-date" disabled={!ready || st === "draft" || st === "review"} />
            </label>
          )}
          <button
            className="btn primary"
            data-testid="erp-post"
            disabled={!ready || posting || posted || !postDate || st === "draft" || st === "review"}
            title={posted ? "Month already posted to ERP." : st === "draft" || st === "review" ? "Approve the month first" : !postDate ? "Choose the post date first" : !ready ? "Loading the month..." : ""}
            onClick={post}
          >
            {posting ? "Posting..." : erp && !erp.ok && erp.error ? "Retry post to ERP" : "POST TO ERP"}
          </button>
          <button className="btn" onClick={() => download(`payroll/${month}/journal.json`)}>
            Download JSON
          </button>
          <button className="btn" onClick={() => download(`payroll/${month}/journal.csv`)}>
            Download CSV
          </button>
        </div>
        <div className="sub" style={{ marginTop: 8 }}>
          Posting is allowed once the MD has approved the month, and only once per payroll month. The journal entry is dated with the post date; each liability line (social insurance, income tax, Martyrs Fund, net salaries) also appears in ERP Expenses as a liability expense to pay from there. Debits and credits balance by construction; every line posts to the Chart of Accounts account mapped above.
        </div>
      </Panel>
    </>
  );
}

/* ===================== Reports ===================== */
export function Reports() {
  const { state, wantHistory } = useHr();
  useEffect(() => {
    wantHistory(true);
    return () => wantHistory(false);
  }, [wantHistory]);
  if (!state) return null;
  if (!state.canSeePay)
    return (
      <>
        <Top title="Reports" />
        <Empty title="Not available to your role" />
      </>
    );
  const series = state.history;
  const mx = Math.max(1, ...series.map((s) => s.cost));
  const E = state.employees.filter((e) => e.status !== "Left");
  const byD: Record<string, { n: number; g: number }> = {};
  E.forEach((e) => {
    const d = e.dept || "Other";
    byD[d] = byD[d] || { n: 0, g: 0 };
    byD[d].n++;
    byD[d].g += (e.basic || 0) + (e.transport || 0) + (e.incentive || 0) + (e.other || 0) + (e.commission || 0);
  });
  const cur: PayRow[] = state.payroll.rows;
  const cost = sum(cur, (r) => r.cost);
  const today = state.today;
  const diff = (a: string) => Math.round((new Date(`${a}T00:00:00`).getTime() - new Date(`${today}T00:00:00`).getTime()) / 864e5);
  return (
    <>
      <Top title="Reports" />
      <Panel title="Employer cost, last 12 months">
        {!series.length ? (
          <div className="sub">Loading...</div>
        ) : (
          <div className="bars">
            {series.map((s) => (
              <div className="bar" key={s.month}>
                <span>
                  {mLabel(s.month).slice(0, 3)} {s.month.slice(2, 4)}
                  {!s.closed && <span className="sub"> draft</span>}
                </span>
                <div className="t">
                  <i style={{ width: `${(s.cost / mx) * 100}%`, background: "var(--primary)" }} title={`Net ${fmt(s.net)}`} />
                </div>
                <span className="v">{fmt(s.cost)}</span>
              </div>
            ))}
          </div>
        )}
        <div className="sub" style={{ marginTop: 6 }}>
          Closed months use the locked register; open months use the live calculation. Hover a bar for the net payout.
        </div>
      </Panel>
      <div className="grid2">
        <Panel title="Fixed pay bill by department">
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Department</th>
                  <th className="num">People</th>
                  <th className="num">Monthly fixed + commission</th>
                  <th className="num">Average</th>
                </tr>
              </thead>
              <tbody>
                {Object.keys(byD)
                  .sort((a, b) => byD[b].g - byD[a].g)
                  .map((k) => (
                    <tr key={k}>
                      <td>{k}</td>
                      <td className="num">{byD[k].n}</td>
                      <td className="num">{fmt(byD[k].g)}</td>
                      <td className="num">{fmt(byD[k].g / byD[k].n)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <Panel title="This month">
          <div className="kpis">
            <Kpi label="Overtime bill" value={fmt(sum(cur, (r) => r.otPay))} sub={mLabel(state.month)} />
            <Kpi label="Travel and site" value={fmt(sum(cur, (r) => r.site + r.reimb))} sub="allowances and reimbursements" />
            <Kpi label="Cost per head" value={cur.length ? fmt(cost / cur.length) : "0"} sub="employer cost" />
            <Kpi label="Turnover" value={state.employees.filter((e) => e.status === "Left" && String(e.end || "").slice(0, 4) === state.month.slice(0, 4)).length} sub="left this year" />
          </div>
        </Panel>
      </div>
      <Panel title="Compliance snapshot">
        <div className="todo2">
          {[
            "Training compliance and document expiries are on the Overview.",
            `Employees without social insurance registration recorded: ${E.filter((e) => e.insured !== false && !(e.docs?.si && e.docs.si.st === "ok")).length}.`,
            `Fixed-term contracts ending within 60 days: ${E.filter((e) => e.cend && diff(e.cend) >= 0 && diff(e.cend) <= 60).length} (renew in writing before expiry or the contract becomes indefinite under Law 14 of 2025).`,
            `Headcount is ${E.length}. At 10 or more, the internal work regulation must be filed with the labour office (Art. 137).`,
          ].map((x) => (
            <div className="sub" key={x}>
              &bull; {x}
            </div>
          ))}
        </div>
      </Panel>
    </>
  );
}
