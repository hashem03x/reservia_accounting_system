import { useState } from "react";
import { Alert, Button, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { formatAmount } from "@/utils/helpers/format-amount";
import SectionCard from "@/components/ui/section-card";
import { BoqLine, CommercialProject, CommercialRevision, CommercialRole, EngineeringWarning } from "@/types/commercial";
import { canEdit, canSeeCosts, projectTabAccess } from "../../../_shared/dealEnginePermissions";
import { ENGINEERING_STATUS, engineeringStatusOf } from "../../../_shared/engineeringStatus";
import { classificationOf, isIncluded, lineStatus } from "../../../_shared/boqLineStatus";
import { findCategory } from "../../../_shared/categories";

const has = (lines: BoqLine[], code: string, words: RegExp) => lines.some((l) => Number(l.qty) > 0 && !l.byClient && (l.templateCode === code || words.test(l.component)));

/** B-14: what the approver must see before signing, plus the reason for each engineering warning. */
export default function ApprovalFacts({ project, revision, onChanged }: { project: CommercialProject; revision: CommercialRevision; onChanged: () => void }) {
  const { translate, language } = useLanguage();
  const { systems } = useSystemAccess();
  const role = (systems?.COMMERCIAL?.role || "") as CommercialRole | "";
  const roles = role ? [role as CommercialRole] : [];
  const costs = canSeeCosts(roles);
  const canExplain = revision.isCurrent && !project.archived && canEdit(projectTabAccess(roles, "engineeringInputDesign"));
  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });
  const [reasons, setReasons] = useState<Record<string, string>>({});

  const status = engineeringStatusOf(project, revision);
  const lines = revision.boqLines || [];
  const manual = lines.filter((l) => l.source === "manual");
  const costOf = (list: BoqLine[]) => list.filter(isIncluded).reduce((t, l) => t + (l.netTotal ?? l.total ?? 0), 0);
  const total = costOf(lines);
  // Only typed prices have a quote: Price Book, client and own-work lines do not.
  // 5.2: only a line above the limit is flagged. Without the line total that can not be said, so no row (and no hint of the amount).
  const limit = project.state?.quoteFileAboveEgp;
  const flagsQuotes = manual.length > 0 && (limit === undefined || costs);
  const noQuote = manual.filter((l) => Number(l.qty) > 0 && !l.materialItemKey && !l.byClient && !l.ownWork && classificationOf(l) !== "excluded" && !l.quoteFile && (limit === undefined || Number(l.total) > limit));
  const statuses = costs ? lines.map((l) => ({ l, s: lineStatus(l) })) : [];
  const outdated = statuses.filter((x) => x.s === "outdated").map((x) => x.l.component);
  const unpriced = statuses.filter((x) => x.s === "price_needed" || x.s === "zero_needs_reason").map((x) => x.l.component);
  const water = [{ key: "main", category: project.category as string }, ...(revision.extraScopes || [])].filter((s) => findCategory(undefined, s.category)?.inputForm === "water_heating");
  const missingValves = water.some((s) => {
    const own = lines.filter((l) => (l.scopeKey || "main") === s.key);
    return own.length > 0 && !(has(own, "WB-08", /relief valve/i) && has(own, "WB-09", /mixing valve/i));
  });
  const warnings = revision.engineeringWarnings || [];
  const keyOf = (w: EngineeringWarning) => `${w.scopeKey || "main"}-${w.code}`;

  function saveReason(w: EngineeringWarning) {
    const reason = (reasons[keyOf(w)] || "").trim();
    if (!reason) return;
    handleRequest(language, setLoading, setError, async () => {
      await privateRequest({ url: `commercial/revisions/${revision._id}/warnings/${encodeURIComponent(w.code)}`, method: "PATCH", data: { reason, scopeKey: w.scopeKey || undefined }, language });
      onChanged();
    });
  }

  const row = (label: string, value: string, id: string) => (
    <div className="flex justify-between gap-3 border-b border-gray-50 py-1 text-sm" data-testid={id}>
      <span className="text-gray-500">{label}</span>
      <span className="text-end font-medium text-gray-800">{value}</span>
    </div>
  );
  const names = (list: string[]) => (list.length ? list.join(", ") : translate("None", "لا يوجد"));

  return (
    <SectionCard title={translate("For the approver", "لمن يعتمد")}>
      <div className="flex flex-col gap-2" data-testid="approval-facts">
        <div>
          {row(translate("Engineering status", "حالة الهندسة"), translate(ENGINEERING_STATUS[status].en, ENGINEERING_STATUS[status].ar), "fact-engineering")}
          {costs && manual.length > 0 && row(translate("Share of cost from manual lines", "حصة التكلفة من البنود اليدوية"), total > 0 ? `${Math.round((costOf(manual) / total) * 1000) / 10}%` : translate("Price needed", "السعر مطلوب"), "fact-manual-share")}
          {flagsQuotes &&
            row(
              limit === undefined
                ? translate("Lines with no quote file", "بنود بدون ملف عرض سعر")
                : translate(`Lines above ${limit.toLocaleString("en-US")} EGP with no quote file`, `بنود تتجاوز ${limit.toLocaleString("en-US")} جنيه بدون ملف عرض سعر`),
              names(noQuote.map((l) => (costs && typeof l.total === "number" ? `${l.component} (${formatAmount(l.total, project.currency)})` : l.component))),
              "fact-no-quote"
            )}
          {costs && row(translate("Outdated prices", "أسعار قديمة"), names(outdated), "fact-outdated")}
        </div>
        {status !== "Complete" && (
          <Alert color="yellow" variant="light" data-testid="fact-budget-offer">
            {translate("Engineering is not complete: a release is a budget offer and the customer copy says so.", "الهندسة غير مكتملة: الإصدار عرض تقديري ونسخة العميل تذكر ذلك.")}
          </Alert>
        )}
        {unpriced.length > 0 && (
          <Alert color="red" variant="light" title={translate("Price needed - approval and release are blocked", "السعر مطلوب - الموافقة والإصدار موقوفان")} data-testid="fact-unpriced">
            {unpriced.join(", ")}
          </Alert>
        )}
        {missingValves && (
          <Alert color="red" variant="light" title={translate("Safety", "السلامة")} data-testid="fact-safety">
            {translate("This water heating BOQ has no relief valve or no mixing valve line.", "جدول تسخين المياه لا يحتوي على صمام تصريف أو صمام خلط.")}
          </Alert>
        )}
        {warnings.map((w) => (
          <Alert key={keyOf(w)} color="orange" variant="light" data-testid={`warning-${w.code}`}>
            <div className="text-sm">{w.message}</div>
            {w.reason ? (
              <div className="text-xs text-gray-700">
                {translate("Reason", "السبب")}: {w.reason}
                {w.reasonByName ? ` - ${w.reasonByName}` : ""}
              </div>
            ) : canExplain ? (
              <div className="mt-1 flex flex-wrap items-end gap-2">
                <TextInput size="xs" className="min-w-0 flex-1" aria-label={translate("Reason", "السبب")} placeholder={translate("Reason", "السبب")} value={reasons[keyOf(w)] || ""} maxLength={500} onChange={(e) => setReasons((r) => ({ ...r, [keyOf(w)]: e.target.value }))} data-testid={`warning-reason-${w.code}`} />
                <Button size="xs" variant="light" loading={loading} onClick={() => saveReason(w)}>
                  {translate("Save reason", "حفظ السبب")}
                </Button>
              </div>
            ) : (
              <div className="text-xs text-gray-500">{translate("No reason given.", "لم يُذكر سبب.")}</div>
            )}
          </Alert>
        ))}
        {error && <p className="text-sm text-red-600">{error}</p>}
      </div>
    </SectionCard>
  );
}
