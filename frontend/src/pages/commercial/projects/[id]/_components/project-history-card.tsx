import dayjs from "dayjs";
import { Badge } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import SectionCard from "@/components/ui/section-card";
import { ProjectEditHistoryEntry, RepricingFigures } from "@/types/commercial";
import { formatAmount } from "@/utils/helpers/format-amount";

const FIELD_LABELS: Record<string, [string, string]> = {
  region: ["Region", "المنطقة"],
  area: ["Area", "المنطقة الفرعية"],
  country: ["Country", "الدولة"],
  name: ["Name", "الاسم"],
  customer: ["Customer", "العميل"],
  category: ["Category", "الفئة"],
  subCategory: ["Sub-category", "الفئة الفرعية"],
  scope: ["Scope", "النطاق"],
  currency: ["Currency", "العملة"],
  fxRate: ["FX rate", "سعر الصرف"],
  projectManager: ["Project Manager", "مدير المشروع"],
};
// Values that are record ids (customer, manager) are shown as "changed", never as a raw id.
const ID_FIELDS = new Set(["customer", "projectManager"]);
const STAGE_LABELS: Record<string, string> = { stage1: "Stage 1", stage2: "Stage 2", stage3: "Stage 3", engineering: "Engineering", commercial: "Commercial", md: "MD" };

/**
 * Region Management (18 Dec 2026) - the project's history, newest first, from the saved
 * `editHistory` (written by the server before anything is overwritten, so it survives a refresh and
 * a failed update records nothing). A region / area change is a pricing-impacting event: it shows the
 * old -> new values, the reason, the sign-offs it reset and the repricing result per option (the
 * figures each role may see - the API strips the rest).
 */
export default function ProjectHistoryCard({ history, showMoney, showCosts }: { history: ProjectEditHistoryEntry[]; showMoney: boolean; showCosts: boolean }) {
  const { translate } = useLanguage();
  const entries = [...history].reverse();
  const label = (field: string) => (FIELD_LABELS[field] ? translate(FIELD_LABELS[field][0], FIELD_LABELS[field][1]) : field);
  const value = (field: string, v: unknown) => (v === null || v === undefined || v === "" ? "—" : ID_FIELDS.has(field) ? null : String(v));

  return (
    <SectionCard title={translate("Project History", "سجل المشروع")}>
      {!entries.length ? (
        <p className="text-sm text-gray-500">{translate("No changes since the project was created.", "لا توجد تغييرات منذ إنشاء المشروع.")}</p>
      ) : (
        <ol className="flex flex-col gap-3" data-testid="project-history">
          {entries.map((e, i) => {
            const pricing = e.kind === "region";
            return (
              <li key={`${e.at}-${i}`} className={`rounded-md border p-3 text-sm ${pricing ? "border-amber-300 bg-amber-50/60" : "border-gray-100"}`} data-testid={pricing ? "history-region" : "history-edit"}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-gray-800">
                    {pricing ? translate("Region updated", "تم تحديث المنطقة") : translate("Project details edited", "تم تعديل تفاصيل المشروع")}
                    {pricing && (
                      <Badge ms="xs" size="sm" color="orange" variant="light">
                        {translate("Pricing impact", "يؤثر على التسعير")}
                      </Badge>
                    )}
                  </span>
                  <span className="text-xs text-gray-500">
                    {e.byName || translate("Unknown user", "مستخدم غير معروف")} · {dayjs(e.at).format("DD MMM YYYY HH:mm")}
                  </span>
                </div>
                <ul className="mt-1.5 flex flex-col gap-0.5">
                  {e.changes.map((c, n) => {
                    const from = value(c.field, c.from);
                    const to = value(c.field, c.to);
                    return (
                      <li key={n} className="text-gray-700">
                        <span className="text-gray-500">{label(c.field)}:</span>{" "}
                        {from === null || to === null ? (
                          translate("changed", "تم التغيير")
                        ) : (
                          <>
                            <span className="line-through decoration-gray-400">{from}</span> → <span className="font-medium">{to}</span>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {e.reason && (
                  <p className="mt-1 text-xs text-gray-600">
                    {translate("Reason", "السبب")}: {e.reason}
                  </p>
                )}
                {pricing && <RepricingSummary entry={e} showMoney={showMoney} showCosts={showCosts} />}
                {!pricing && e.revisionReset && <p className="mt-1 text-xs text-amber-700">{translate("The current revision was reset to Draft.", "أُعيدت النسخة الحالية إلى مسودة.")}</p>}
              </li>
            );
          })}
        </ol>
      )}
    </SectionCard>
  );
}

function RepricingSummary({ entry, showMoney, showCosts }: { entry: ProjectEditHistoryEntry; showMoney: boolean; showCosts: boolean }) {
  const { translate } = useLanguage();
  const r = entry.repricing;
  const reset = entry.approvalsReset || [];
  return (
    <div className="mt-2 flex flex-col gap-1 text-xs">
      {reset.length > 0 && (
        <p className="text-amber-800" data-testid="history-approvals-reset">
          {translate("Approvals reset - must be signed again:", "أُعيدت الموافقات - يجب التوقيع مجدداً:")} {reset.map((s) => STAGE_LABELS[s] || s).join(", ")}
        </p>
      )}
      {!r ? (
        <p className="text-gray-500">{translate("No revision yet - nothing to reprice.", "لا توجد نسخة بعد - لا شيء لإعادة تسعيره.")}</p>
      ) : r.status === "repriced" ? (
        <>
          <p className="text-teal-700" data-testid="history-repriced">
            {translate(`Revision ${r.revisionNumber ?? ""} repriced for the new site.`, `أُعيد تسعير النسخة ${r.revisionNumber ?? ""} للموقع الجديد.`)}
          </p>
          {(r.options || []).map((o, n) => (
            <OptionFigures key={n} name={o.name || (o.key ? `Option ${o.key}` : null)} before={o.before} after={o.after} showMoney={showMoney} showCosts={showCosts} />
          ))}
        </>
      ) : r.status === "failed" ? (
        <p className="text-red-700" data-testid="history-reprice-failed">
          {translate("Repricing failed - the revision stays in Draft until recalculated:", "فشلت إعادة التسعير - تبقى النسخة مسودة حتى إعادة الحساب:")} {r.error}
        </p>
      ) : r.status === "skipped" ? (
        <p className="text-gray-600">{r.reason || translate("Not repriced.", "لم يُعاد التسعير.")}</p>
      ) : (
        <p className="text-gray-500">{translate("Repricing in progress.", "إعادة التسعير جارية.")}</p>
      )}
    </div>
  );
}

function OptionFigures({ name, before, after, showMoney, showCosts }: { name: string | null; before: RepricingFigures | null; after: RepricingFigures | null; showMoney: boolean; showCosts: boolean }) {
  const { translate } = useLanguage();
  const money = (v: number | null | undefined) => (v == null ? "—" : formatAmount(v, "EGP"));
  const pct = (v: number | null | undefined) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);
  const rows: [string, string, string][] = [];
  rows.push([translate("Transport band", "فئة النقل"), before?.band || before?.transportSource || "—", after?.band || (after?.transportSource === "cairo" ? "Cairo" : after?.transportSource) || "—"]);
  rows.push([translate("Yield (kWh/kWp/yr)", "الإنتاجية"), before?.yieldKwhPerKwp != null ? String(before.yieldKwhPerKwp) : "—", after?.yieldKwhPerKwp != null ? String(after.yieldKwhPerKwp) : "—"]);
  if (showCosts) {
    rows.push([translate("Installation", "التركيب"), money(before?.installation), money(after?.installation)]);
    rows.push([translate("Transport", "النقل"), money(before?.transport), money(after?.transport)]);
    rows.push([translate("Travel", "السفر"), money(before?.travel), money(after?.travel)]);
    rows.push([translate("Project cost", "تكلفة المشروع"), money(before?.cogs), money(after?.cogs)]);
  }
  if (showMoney) {
    rows.push([translate("Net selling price (excl. VAT)", "صافي سعر البيع (بدون ضريبة)"), money(before?.netExclVat), money(after?.netExclVat)]);
    rows.push([translate("Gross margin", "هامش الربح الإجمالي"), pct(before?.grossProfitPct), pct(after?.grossProfitPct)]);
  }
  return (
    <div className="overflow-x-auto">
      {name && <p className="mt-1 font-medium text-gray-700">{name}</p>}
      <table className="min-w-[360px] text-xs">
        <tbody>
          {rows.map(([l, b, a]) => (
            <tr key={l}>
              <td className="pe-3 text-gray-500">{l}</td>
              <td className="pe-2 text-gray-600">{b}</td>
              <td className="pe-2">→</td>
              <td className="font-medium text-gray-800">{a}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
