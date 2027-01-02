import { createContext, ReactNode, useContext, useEffect, useState } from "react";
import { Button, Drawer as MDrawer } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import SharedModal from "@/components/ui/modal";
import { fmt, mAdd, mLabel, TaxBracketLine, useHr } from "./hr-context";

// Reservia HR Portal - small building blocks with the reference prototype's own class names (pill,
// kpi, panel, tablewrap, drawer, modal...), styled by hr.css.

export const Pill = ({ c = "", children }: { c?: string; children: ReactNode }) => <span className={`pill ${c}`}>{children}</span>;

export function Kpi({ label, value, sub, alert }: { label: string; value: ReactNode; sub?: ReactNode; alert?: boolean }) {
  return (
    <div className={`kpi ${alert ? "alert" : ""}`}>
      <label>{label}</label>
      <b>{value}</b>
      <small>{sub || " "}</small>
    </div>
  );
}

export function MonthBar() {
  const { month, setMonth } = useHr();
  const { translate } = useLanguage();
  return (
    <div className="mnav">
      <button className="btn sm" aria-label={translate("Previous month", "الشهر السابق")} onClick={() => setMonth(mAdd(month, -1))}>
        &lsaquo;
      </button>
      <b data-testid="hr-month">{mLabel(month)}</b>
      <button className="btn sm" aria-label={translate("Next month", "الشهر التالي")} onClick={() => setMonth(mAdd(month, 1))}>
        &rsaquo;
      </button>
    </div>
  );
}

export function Top({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="top">
      <h1>{title}</h1>
      {children}
    </div>
  );
}

export function Empty({ title, text, children }: { title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <b>{title}</b>
      {text}
      {children && <div style={{ marginTop: 12 }}>{children}</div>}
    </div>
  );
}

export function Panel({ title, small, children }: { title?: ReactNode; small?: ReactNode; children: ReactNode }) {
  return (
    <div className="panel">
      {title && (
        <h2>
          {title} {small !== undefined && <small>{small}</small>}
        </h2>
      )}
      {children}
    </div>
  );
}

/**
 * HR Income Tax Overhaul (8 Dec 2026): the bracket-by-bracket breakdown of one annual tax
 * calculation (reused from `taxTrace`/`taxProratedDetail`/`taxFullMonthEquivalentDetail`, which
 * the engine always computes - see payrollEngine.js#calcPay), so calculation transparency is a
 * single shared view rather than three separate renderings (pay drawer, Settings preview, and any
 * future consumer).
 */
export function TaxBreakdownTable({
  brackets,
  total,
  roundedAnnualIncome,
  incomeGroup,
  annualTaxableIncome,
  personalExemptionApplied,
  netOfPersonalExemption,
}: {
  brackets: TaxBracketLine[];
  total: number;
  roundedAnnualIncome?: number;
  incomeGroup?: string;
  annualTaxableIncome?: number;
  personalExemptionApplied?: number;
  netOfPersonalExemption?: number;
}) {
  const { translate } = useLanguage();
  return (
    <div className="tablewrap">
      {/* HR follow-up (23 Dec 2026): "the payslip must display the exemption transparently" -
          gross/taxable basis, exemption, and net-after-exemption as their own explicit line, not
          folded silently into the rounded figure below. Only rendered once an exemption is actually
          configured (personalExemptionApplied > 0) so months before this setting existed, or with
          it left off, show exactly what they always showed. */}
      {!!personalExemptionApplied && (
        <table className="mini" style={{ marginBottom: 10 }}>
          <tbody>
            <tr>
              <td>{translate("Annual taxable income (before exemption)", "الدخل السنوي الخاضع للضريبة (قبل الإعفاء)")}</td>
              <td className="mono">{fmt(annualTaxableIncome)}</td>
            </tr>
            <tr>
              <td>{translate("Annual personal exemption", "الإعفاء الشخصي السنوي")}</td>
              <td className="mono">-{fmt(personalExemptionApplied)}</td>
            </tr>
            <tr>
              <td>
                <strong>{translate("Annual taxable income (after exemption)", "الدخل السنوي الخاضع للضريبة (بعد الإعفاء)")}</strong>
              </td>
              <td className="mono">
                <strong>{fmt(netOfPersonalExemption)}</strong>
              </td>
            </tr>
          </tbody>
        </table>
      )}
      {(incomeGroup || roundedAnnualIncome != null) && (
        <div className="sub" style={{ marginBottom: 6 }}>
          {incomeGroup && translate(`Income tax group ${incomeGroup}. `, `فئة ضريبة الدخل ${incomeGroup}. `)}
          {roundedAnnualIncome != null && translate(`Rounded annual income: ${fmt(roundedAnnualIncome)} EGP.`, `الدخل السنوي بعد التقريب: ${fmt(roundedAnnualIncome)} جنيه.`)}
        </div>
      )}
      <table className="mini">
        <thead>
          <tr>
            <th>{translate("From (EGP)", "من (جنيه)")}</th>
            <th>{translate("To (EGP)", "إلى (جنيه)")}</th>
            <th>{translate("Rate %", "النسبة %")}</th>
            <th>{translate("Taxable amount", "المبلغ الخاضع للضريبة")}</th>
            <th>{translate("Tax", "الضريبة")}</th>
          </tr>
        </thead>
        <tbody>
          {brackets.map((b, i) => (
            <tr key={i}>
              <td className="mono">{fmt(b.from)}</td>
              <td className="mono">{b.to == null ? translate("and above", "وما فوق") : fmt(b.to)}</td>
              <td className="mono">{b.rate}%</td>
              <td className="mono">{fmt(b.taxableAmount)}</td>
              <td className="mono">{fmt(b.tax)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={4}>{translate("Total annual tax", "إجمالي الضريبة السنوية")}</td>
            <td className="mono">{fmt(total)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/**
 * Side drawer for records (prototype wrapDrawer) - Mantine's Drawer, like every other dashboard, with
 * the shared modal's header treatment. Content sits in an .hr-app block because Mantine renders
 * overlays outside the page (portal), and the HR layout rules are scoped to .hr-app.
 */
export function Drawer({ title, sub, onClose, children }: { title: string; sub?: ReactNode; onClose: () => void; children: ReactNode }) {
  const { translate } = useLanguage();
  return (
    <MDrawer opened onClose={onClose} position={translate("right", "left") as "right" | "left"} size="lg" withCloseButton={false} padding={0}>
      <div className="hr-app hr-dialog flex flex-col gap-4 p-5">
        <DialogHeader title={title} sub={sub} onClose={onClose} />
        {children}
      </div>
    </MDrawer>
  );
}

/** Centred dialog (prototype wrapModal) - the shared ERP modal (components/ui/modal). */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <SharedModal opened onClose={onClose} size="lg">
      <div className="hr-app hr-dialog flex flex-col gap-4">
        <DialogHeader title={title} onClose={onClose} />
        {children}
      </div>
    </SharedModal>
  );
}

function DialogHeader({ title, sub, onClose }: { title: string; sub?: ReactNode; onClose: () => void }) {
  const { translate } = useLanguage();
  return (
    <div className="flex items-start gap-3 border-b border-line pb-3">
      <div className="min-w-0 flex-1">
        <h3 className="text-lg font-bold text-ink">{title}</h3>
        {sub && <div className="sub">{sub}</div>}
      </div>
      <Button variant="default" size="xs" onClick={onClose}>
        {translate("Close", "إغلاق")}
      </Button>
    </div>
  );
}

/* ---------- form fields: a single object of values, edited in place ---------- */
/** One form's values: a heterogeneous bag of strings, numbers, booleans and lists, validated by the API. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type FormVals = Record<string, any>;
export function useFormVals(init: FormVals) {
  const [v, setV] = useState<FormVals>(init);
  const set = (k: string, x: unknown) => setV((o) => ({ ...o, [k]: x }));
  return { v, set, setV };
}

export function Inp({ label, k, f, type = "text", full, ...rest }: { label: string; k: string; f: ReturnType<typeof useFormVals>; type?: string; full?: boolean; placeholder?: string; min?: number; max?: number; step?: string; disabled?: boolean }) {
  return (
    <label className={full ? "full" : undefined}>
      {label}
      <input
        type={type}
        value={f.v[k] ?? ""}
        onChange={(e) => f.set(k, type === "number" ? (e.target.value === "" ? "" : +e.target.value) : e.target.value)}
        data-testid={`f-${k}`}
        {...rest}
      />
    </label>
  );
}

export function Sel({ label, k, f, opts, full, disabled }: { label: string; k: string; f: ReturnType<typeof useFormVals>; opts: (string | [string, string])[]; full?: boolean; disabled?: boolean }) {
  return (
    <label className={full ? "full" : undefined}>
      {label}
      <select value={f.v[k] ?? ""} onChange={(e) => f.set(k, e.target.value)} disabled={disabled} data-testid={`f-${k}`}>
        {opts.map((o) => {
          const [val, txt] = Array.isArray(o) ? o : [o, o];
          return (
            <option key={val} value={val}>
              {txt}
            </option>
          );
        })}
      </select>
    </label>
  );
}

export function Chk({ label, k, f, full, disabled }: { label: string; k: string; f: ReturnType<typeof useFormVals>; full?: boolean; disabled?: boolean }) {
  return (
    <label className={`chk ${full ? "full" : ""}`}>
      <input type="checkbox" checked={!!f.v[k]} onChange={(e) => f.set(k, e.target.checked)} disabled={disabled} data-testid={`f-${k}`} /> {label}
    </label>
  );
}

export function Txt({ label, k, f, placeholder }: { label: string; k: string; f: ReturnType<typeof useFormVals>; placeholder?: string }) {
  return (
    <label className="full">
      {label}
      <textarea value={f.v[k] ?? ""} placeholder={placeholder} onChange={(e) => f.set(k, e.target.value)} data-testid={`f-${k}`} />
    </label>
  );
}

/** A delete button that asks for a second click (prototype "Click again to delete"). */
export function ArmedButton({ label = "Delete", armed = "Click again to delete", onConfirm, className = "btn danger" }: { label?: string; armed?: string; onConfirm: () => void; className?: string }) {
  const [arm, setArm] = useState(false);
  useEffect(() => {
    if (!arm) return;
    const t = setTimeout(() => setArm(false), 3000);
    return () => clearTimeout(t);
  }, [arm]);
  return (
    <button className={className} onClick={() => (arm ? onConfirm() : setArm(true))}>
      {arm ? armed : label}
    </button>
  );
}

export const SL: Record<string, [string, string]> = { ok: ["Valid", "good"], soon: ["Due soon", "warn"], exp: ["Expired", "bad"], miss: ["Missing", "bad0"], na: ["n/a", ""] };
export const SL_AR: Record<string, string> = { ok: "سارٍ", soon: "قريب الانتهاء", exp: "منتهي", miss: "غير مكتمل", na: "غير متاح" };
export const SL_ICON: Record<string, string> = { ok: "✓", soon: "!", exp: "×", miss: "–", na: "n/a" };
/** Display label for an SL status key, translated when a translate() function is passed; the key itself (SL/SL_ICON lookup) stays English. */
export const slText = (s: string, translate?: (en: string, ar: string) => string) => (translate ? translate(SL[s]?.[0] ?? s, SL_AR[s] ?? s) : SL[s]?.[0] ?? s);
const ST_AR: Record<string, string> = { Pending: "قيد الانتظار", Approved: "مُعتمد", Rejected: "مرفوض" };
export const statusPill = (s: string, translate?: (en: string, ar: string) => string) => <Pill c={s === "Approved" ? "good" : s === "Rejected" ? "bad" : "warn"}>{translate ? translate(s, ST_AR[s] ?? s) : s}</Pill>;
export const monthOf = (d?: string) => String(d || "").slice(0, 7);
export { mLabel };

/* ---------- which drawer or modal is open (prototype `modal`) ---------- */
export type ModalSpec = { type: string; id?: string; empId?: string; k?: string; ft?: string; course?: string; account?: string; accountKey?: string | null } | null;
export const ModalCtx = createContext<{ modal: ModalSpec; open: (m: ModalSpec) => void; close: () => void; go: (view: string, extra?: Record<string, string>) => void }>({ modal: null, open: () => {}, close: () => {}, go: () => {} });
export const useModal = () => useContext(ModalCtx);
