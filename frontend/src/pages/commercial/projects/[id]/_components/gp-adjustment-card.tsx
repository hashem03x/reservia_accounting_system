import { useEffect, useRef, useState } from "react";
import dayjs from "dayjs";
import { Alert, Badge, Button, Group, Modal, NumberInput, Textarea } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import errorMessage from "@/utils/helpers/error-message";
import { formatAmount } from "@/utils/helpers/format-amount";
import { notifySuccess } from "@/utils/helpers/notifiers";
import SectionCard from "@/components/ui/section-card";
import { CommercialProject, CommercialRevision, GpAdjustmentView, GpPreview } from "@/types/commercial";
import { useOptionView } from "../../../_shared/optionView";
import { notifyRecalculated } from "../../../_shared/recalcNotice";
import { GP_STATUS, gpPct } from "../../../_shared/gpRequestLabels";

const PREVIEW_DELAY_MS = 350;
type Props = { project: CommercialProject; revision: CommercialRevision; onChanged: () => void };

/** Overall GP adjustment, under the BOQ price summary - the S&C Director and the MD only. */
export default function GpAdjustmentCard(props: Props) {
  const { systems } = useSystemAccess();
  const role = systems?.COMMERCIAL?.role;
  if (role !== "commercial_director" && role !== "md") return null;
  return <GpAdjustment {...props} />;
}

function Figure({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="break-words text-sm font-semibold tabular-nums" data-testid={testId}>
        {value}
      </p>
    </div>
  );
}

function GpAdjustment({ project, revision, onChanged }: Props) {
  const { translate, language } = useLanguage();
  const optionKey = useOptionView();
  const { privateRequest, loading, setLoading, error, setError, data: view, setData: setView } = useDataHandler<GpAdjustmentView | null>({ initialData: null });
  const [target, setTarget] = useState<number | "">("");
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<{ target: number; figures?: GpPreview; error?: string } | null>(null);
  const [confirming, setConfirming] = useState<"apply" | "reset" | null>(null);
  const latestLoad = useRef(0);
  const latestPreview = useRef(0);

  const base = `commercial/gp-adjustments`;
  const params: Record<string, string> = optionKey ? { option: optionKey } : {};
  const currency = project.currency;
  const money = (v: number | null | undefined) => formatAmount(v, currency);

  async function load() {
    const call = ++latestLoad.current;
    try {
      const res = await privateRequest({ url: `${base}/revisions/${revision._id}`, params, language });
      const next = res.data as GpAdjustmentView | undefined;
      if (call === latestLoad.current && Array.isArray(next?.requests)) setView(next);
    } catch (e) {
      if (call === latestLoad.current) setError(errorMessage(e));
    }
  }

  useEffect(() => {
    setView(null);
    setTarget("");
    setNote("");
    setError("");
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision._id, revision.updatedAt, optionKey]);

  const wanted = typeof target === "number" && target > 0 && target < 100 ? target : null;

  useEffect(() => {
    const call = ++latestPreview.current;
    setPreview(null);
    if (wanted === null) return;
    const timer = window.setTimeout(async () => {
      try {
        const res = await privateRequest({ url: `${base}/revisions/${revision._id}/preview`, method: "POST", params, data: { gpPct: wanted / 100 }, language });
        if (call === latestPreview.current) setPreview({ target: wanted, figures: (res.data as { figures: GpPreview }).figures });
      } catch (e) {
        if (call === latestPreview.current) setPreview({ target: wanted, error: errorMessage(e) });
      }
    }, PREVIEW_DELAY_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, revision._id, revision.updatedAt, optionKey]);

  function run(callback: () => Promise<void>) {
    setConfirming(null);
    handleRequest(language, setLoading, setError, callback);
  }

  const figures = preview && preview.target === wanted ? preview.figures : undefined;

  function submit() {
    run(async () => {
      const res = await privateRequest({ url: `${base}/revisions/${revision._id}`, method: "POST", params, data: { gpPct: (wanted as number) / 100, note, expectedCalculatedAt: revision.lastCalculatedAt || undefined }, language });
      const result = res.data as { applied: boolean; revision?: unknown };
      setTarget("");
      setNote("");
      if (result.applied) {
        notifyRecalculated({ language, translate, response: { message: res.message, data: result.revision }, currency });
        onChanged();
      } else {
        notifySuccess({ language, message: translate("Sent to the Managing Director for approval. The price has not changed.", "أُرسل الطلب إلى العضو المنتدب للموافقة. لم يتغير السعر.") });
        await load();
      }
    });
  }

  function withdraw(requestId: string) {
    run(async () => {
      await privateRequest({ url: `${base}/requests/${requestId}/withdraw`, method: "PATCH", language });
      notifySuccess({ language, message: translate("The request was withdrawn.", "تم سحب الطلب.") });
      await load();
    });
  }

  function reset() {
    run(async () => {
      const res = await privateRequest({ url: `commercial/revisions/${revision._id}/target-price`, method: "PUT", data: { reset: true }, language });
      notifyRecalculated({ language, translate, response: res, currency });
      onChanged();
    });
  }

  const request = view?.openRequest || null;
  const last = view?.requests[0];
  const blocking = !!request && !request.outdated;
  const status = request
    ? GP_STATUS.pending
    : view?.adjustment?.active
      ? { en: "Adjustment applied", ar: "تم تطبيق التعديل", color: "teal" }
      : { en: "Standard price", ar: "السعر القياسي", color: "gray" };

  return (
    <SectionCard title={translate("Overall GP adjustment", "تعديل هامش الربح الإجمالي")}>
      <div className="flex flex-col gap-3" data-testid="gp-adjustment">
        {error && <Alert color="red" variant="light" data-testid="gp-error">{error}</Alert>}
        {!view ? (
          !error && <p className="text-sm text-gray-500">{translate("Loading...", "جارٍ التحميل...")}</p>
        ) : (
          <>
            <Group gap="xs">
              <Badge color={status.color} variant="light" data-testid="gp-status">
                {translate(status.en, status.ar)}
              </Badge>
              {view.adjustment?.approval && (
                <span className="text-xs text-gray-500">
                  {translate("Approved by", "وافق")} {view.adjustment.approval.byName} ({gpPct(view.adjustment.approval.gpPct)})
                </span>
              )}
            </Group>
            {view.figures && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <Figure testId="gp-cost" label={translate("Original total cost", "إجمالي التكلفة الأصلية")} value={money(view.figures.totalCost)} />
                <Figure testId="gp-price" label={translate("Current selling price (excl. VAT)", "سعر البيع الحالي (بدون ضريبة)")} value={money(view.figures.currentPrice)} />
                <Figure testId="gp-current" label={translate("Current GP", "هامش الربح الحالي")} value={gpPct(view.figures.currentGpPct)} />
              </div>
            )}
            {view.adjustment?.problem && <Alert color="orange" variant="light">{view.adjustment.problem}</Alert>}

            {request && (
              <Alert color={request.outdated ? "orange" : "yellow"} variant="light" data-testid="gp-pending">
                <p className="text-sm">
                  {translate("Requested", "المطلوب")}: {gpPct(request.requestedGpPct)} - {money(request.requestedPrice)} ({request.requestedByName}, {dayjs(request.submittedAt).format("DD MMM YYYY HH:mm")})
                </p>
                {request.note && <p className="text-xs text-gray-600">{request.note}</p>}
                {request.outdated ? (
                  <p className="text-xs">
                    {request.outdated} {translate("It can no longer be approved - send a new request.", "لا يمكن اعتماده بعد الآن - أرسل طلباً جديداً.")}
                  </p>
                ) : (
                  <p className="text-xs">
                    {view.canDecide
                      ? translate("Decide it on the Approvals tab.", "اتخذ القرار من تبويب الموافقات.")
                      : translate("The price stays as it is until the Managing Director approves.", "يبقى السعر كما هو حتى يوافق العضو المنتدب.")}
                  </p>
                )}
                {request.canWithdraw && (
                  <Button mt="xs" size="xs" variant="default" loading={loading} onClick={() => withdraw(request._id)} data-testid="gp-withdraw">
                    {translate("Withdraw request", "سحب الطلب")}
                  </Button>
                )}
              </Alert>
            )}

            {!request && last && (last.status === "rejected" || last.status === "stale") && (
              <Alert color={GP_STATUS[last.status].color} variant="light" data-testid="gp-last">
                <p className="text-sm">
                  {translate(`Last request (${gpPct(last.requestedGpPct)})`, `آخر طلب (${gpPct(last.requestedGpPct)})`)}: {translate(GP_STATUS[last.status].en, GP_STATUS[last.status].ar)}
                  {last.decidedByName ? ` - ${last.decidedByName}` : ""}
                </p>
                {last.comment && <p className="text-xs">{last.comment}</p>}
              </Alert>
            )}

            {view.blockedReason && <p className="text-sm text-gray-500">{view.blockedReason}</p>}

            {view.canAdjust && !blocking && (
              <div className="flex flex-col gap-2">
                <NumberInput
                  className="w-full sm:w-52"
                  size="xs"
                  min={0}
                  max={99}
                  decimalScale={2}
                  suffix="%"
                  label={translate("Target GP %", "هامش الربح المستهدف %")}
                  value={target}
                  onChange={(v) => setTarget(v === "" ? "" : Number(v))}
                  data-testid="gp-target"
                />
                {wanted !== null && !preview && <p className="text-xs text-gray-500">{translate("Calculating...", "جارٍ الحساب...")}</p>}
                {preview?.error && <p className="text-sm text-red-600">{preview.error}</p>}
                {figures && (
                  <>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <Figure testId="gp-adjusted" label={translate("Adjusted selling price (excl. VAT)", "سعر البيع المعدل (بدون ضريبة)")} value={money(figures.adjustedPrice)} />
                      <Figure testId="gp-difference" label={translate("Difference", "الفرق")} value={money(figures.priceDifference)} />
                      <Figure testId="gp-adjusted-gp" label={translate("Adjusted GP", "هامش الربح المعدل")} value={gpPct(figures.adjustedGpPct)} />
                    </div>
                    <p className={`text-sm font-medium ${figures.belowMinimum ? "text-amber-700 dark:text-amber-400" : "text-teal-700 dark:text-teal-400"}`} data-testid="gp-rule">
                      {figures.needsApproval
                        ? translate("Needs the Managing Director's approval", "يحتاج إلى موافقة العضو المنتدب")
                        : translate("Applies directly", "يطبق مباشرة")}
                    </p>
                  </>
                )}
                <Textarea size="xs" label={translate("Note (optional)", "ملاحظة (اختيارية)")} value={note} onChange={(e) => setNote(e.target.value)} />
                <div>
                  <Button size="xs" color="teal" loading={loading} disabled={!figures} onClick={() => setConfirming("apply")} data-testid="gp-submit">
                    {figures?.needsApproval ? translate("Send for approval", "إرسال للموافقة") : translate("Apply", "تطبيق")}
                  </Button>
                </div>
              </div>
            )}

            {view.canAdjust && !request && view.adjustment?.active && (
              <div>
                <Button size="xs" variant="default" disabled={loading} onClick={() => setConfirming("reset")} data-testid="gp-reset">
                  {translate("Reset to standard", "العودة للقياسي")}
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      <Modal opened={!!confirming} onClose={() => setConfirming(null)} title={translate("Confirm", "تأكيد")} centered>
        <div className="flex flex-col gap-3" data-testid="gp-confirm">
          {confirming === "apply" && figures && (
            <>
              <p className="text-sm">
                {translate("Old price", "السعر القديم")}: <strong>{money(figures.currentPrice)}</strong>
              </p>
              <p className="text-sm">
                {translate("New price", "السعر الجديد")}: <strong>{money(figures.adjustedPrice)}</strong> ({gpPct(figures.adjustedGpPct)})
              </p>
              <p className="text-sm text-gray-600 dark:text-gray-300">
                {figures.needsApproval
                  ? translate("Nothing changes until the Managing Director approves. Sign-offs reset when it is applied.", "لن يتغير شيء حتى يوافق العضو المنتدب. تُعاد التوقيعات عند التطبيق.")
                  : translate("Sign-offs on this revision are reset and must be given again.", "تُعاد توقيعات هذه النسخة ويجب توقيعها من جديد.")}
              </p>
            </>
          )}
          {confirming === "reset" && (
            <p className="text-sm">
              {translate("The adjustment is removed and the price returns to standard. Sign-offs are reset if the price changes.", "يُلغى التعديل ويعود السعر القياسي. تُعاد التوقيعات إذا تغير السعر.")}
            </p>
          )}
          <Group justify="flex-end">
            <Button variant="default" size="xs" onClick={() => setConfirming(null)}>
              {translate("Cancel", "إلغاء")}
            </Button>
            <Button size="xs" color="teal" onClick={confirming === "reset" ? reset : submit} data-testid="gp-confirm-yes">
              {translate("Confirm", "تأكيد")}
            </Button>
          </Group>
        </div>
      </Modal>
    </SectionCard>
  );
}
