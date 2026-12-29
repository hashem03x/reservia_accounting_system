import { useState } from "react";
import dayjs from "dayjs";
import { Alert, Badge, Button, Textarea } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import errorMessage from "@/utils/helpers/error-message";
import { formatAmount } from "@/utils/helpers/format-amount";
import { notifySuccess } from "@/utils/helpers/notifiers";
import SectionCard from "@/components/ui/section-card";
import { GpRequest } from "@/types/commercial";
import { GP_STATUS, gpPct } from "../../../_shared/gpRequestLabels";

/** Overall GP requests of this revision on the Approvals tab; the MD approves or rejects them here. */
export default function GpRequestPanel({ requests, currency, onDecided, onRefused }: { requests?: GpRequest[]; currency: string; onDecided: () => void; onRefused: () => void }) {
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [comments, setComments] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!requests?.length) return null;
  const money = (v: number | null | undefined) => formatAmount(v, currency);

  async function decide(r: GpRequest, status: "approved" | "rejected") {
    const comment = (comments[r._id] || "").trim();
    if (status === "rejected" && !comment) {
      setError(translate("Give the reason for rejecting the request.", "اذكر سبب رفض الطلب."));
      return;
    }
    setBusy(`${r._id}-${status}`);
    setError(null);
    try {
      await privateRequest({ url: `commercial/gp-adjustments/requests/${r._id}`, method: "PATCH", data: { status, comment }, language });
      notifySuccess({ language, message: status === "approved" ? translate("The GP request was approved and applied.", "تمت الموافقة على الطلب وتطبيقه.") : translate("The GP request was rejected.", "تم رفض الطلب.") });
      onDecided();
    } catch (e) {
      setError(errorMessage(e));
      onRefused();
    } finally {
      setBusy(null);
    }
  }

  return (
    <SectionCard title={translate("Overall GP requests", "طلبات هامش الربح الإجمالي")}>
      <div className="flex flex-col gap-3" data-testid="gp-requests">
        {error && <Alert color="red" variant="light" data-testid="gp-request-error">{error}</Alert>}
        {requests.map((r) => (
          <div key={r._id} className="flex flex-col gap-1 rounded-lg border border-line p-3" data-testid={`gp-request-${r.status}`}>
            <div className="flex flex-wrap items-center gap-2">
              <Badge color={GP_STATUS[r.status].color} variant="light">
                {translate(GP_STATUS[r.status].en, GP_STATUS[r.status].ar)}
              </Badge>
              <span className="text-xs text-gray-500">
                {translate("Option", "الخيار")} {r.optionKey} - {r.requestedByName} - {dayjs(r.submittedAt).format("DD MMM YYYY HH:mm")}
              </span>
            </div>
            {r.requestedGpPct !== undefined && (
              <dl className="grid grid-cols-1 gap-x-4 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-xs text-gray-500">{translate("GP: current to requested", "هامش الربح: الحالي ثم المطلوب")}</dt>
                  <dd className="tabular-nums">{gpPct(r.currentGpPct)} → {gpPct(r.requestedGpPct)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-gray-500">{translate("Price excl. VAT: current to requested", "السعر بدون ضريبة: الحالي ثم المطلوب")}</dt>
                  <dd className="tabular-nums">{money(r.currentPrice)} → {money(r.requestedPrice)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-gray-500">{translate("Total cost", "إجمالي التكلفة")}</dt>
                  <dd className="tabular-nums">{money(r.totalCost)}</dd>
                </div>
              </dl>
            )}
            {r.note && <p className="text-xs text-gray-600">{r.note}</p>}
            {r.status !== "pending" && (r.decidedByName || r.comment) && (
              <p className="text-xs text-gray-600">{[r.decidedByName, r.comment].filter(Boolean).join(": ")}</p>
            )}
            {r.outdated && <p className="text-xs text-amber-700 dark:text-amber-400">{r.outdated} {translate("It can only be rejected.", "يمكن رفضه فقط.")}</p>}
            {r.canDecide && (
              <div className="flex flex-col gap-2">
                <Textarea
                  size="xs"
                  aria-label={translate("Comment", "تعليق")}
                  placeholder={translate("Comment (required to reject)", "تعليق (مطلوب للرفض)")}
                  value={comments[r._id] || ""}
                  onChange={(e) => setComments((p) => ({ ...p, [r._id]: e.target.value }))}
                />
                <div className="flex flex-wrap gap-2">
                  <Button size="xs" color="teal" loading={busy === `${r._id}-approved`} disabled={!!busy || !!r.outdated} onClick={() => decide(r, "approved")} data-testid="gp-approve">
                    {translate("Approve", "موافقة")}
                  </Button>
                  <Button size="xs" color="red" variant="light" loading={busy === `${r._id}-rejected`} disabled={!!busy} onClick={() => decide(r, "rejected")} data-testid="gp-reject">
                    {translate("Reject", "رفض")}
                  </Button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </SectionCard>
  );
}
