import { useState } from "react";
import { Button, NumberInput, Switch, TextInput, Textarea } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import Modal from "@/components/ui/modal";
import { BoqLine } from "@/types/commercial";
import { notifyRecalculated } from "../../../_shared/recalcNotice";

/** Remove or edit one generated BOQ line (F-02, LI-42 / WI-42). A locked line needs a reason (WB-40). */
export default function BoqGeneratedLineModal({
  line,
  action,
  revisionId,
  currency,
  canTypeCost,
  onClose,
  onSaved,
}: {
  line: BoqLine;
  action: "remove" | "edit";
  revisionId: string;
  currency: string;
  canTypeCost: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { translate, language } = useLanguage();
  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });
  const [reason, setReason] = useState("");
  const [byClient, setByClient] = useState(line.byClient === true);
  const [showToCustomer, setShowToCustomer] = useState(line.showToCustomer !== false);
  const [customerDescription, setCustomerDescription] = useState(line.customerDescription || "");
  const [internalNote, setInternalNote] = useState(line.internalNote || "");
  const [zeroCostReason, setZeroCostReason] = useState(line.zeroCostReason || "");
  const [unitPrice, setUnitPrice] = useState<number | "">(line.unitPrice ?? "");
  const [missing, setMissing] = useState<Record<string, string>>({});

  function save() {
    const errs: Record<string, string> = {};
    if (line.locked && !reason.trim()) errs.reason = translate("This line is locked - give the engineer's reason.", "هذا البند مقفل - اذكر سبب المهندس.");
    if (action === "edit" && !byClient && unitPrice === 0 && !zeroCostReason.trim()) errs.zero = translate("A cost of 0 needs a reason.", "التكلفة صفر تحتاج سبباً.");
    setMissing(errs);
    if (Object.keys(errs).length) return;
    handleRequest(language, setLoading, setError, async () => {
      const data =
        action === "remove"
          ? { action, reason: reason.trim() }
          : {
              action,
              reason: reason.trim(),
              byClient,
              showToCustomer,
              customerDescription: customerDescription.trim(),
              internalNote: internalNote.trim(),
              zeroCostReason: zeroCostReason.trim(),
              // Sent only when changed: an unchanged cost stays priced by its source.
              ...(canTypeCost && !byClient && unitPrice !== "" && unitPrice !== line.unitPrice ? { unitPrice } : {}),
            };
      const res = await privateRequest({ url: `commercial/revisions/${revisionId}/generated-lines/${encodeURIComponent(line.component)}`, method: "PATCH", data, language });
      notifyRecalculated({ language, translate, response: res, currency });
      onClose();
      onSaved();
    });
  }

  return (
    <Modal opened onClose={onClose} title={action === "remove" ? translate(`Remove "${line.component}"`, `حذف "${line.component}"`) : translate(`Edit "${line.component}"`, `تعديل "${line.component}"`)}>
      <div className="flex flex-col gap-3" data-testid="generated-line-modal">
        {action === "remove" ? (
          <p className="text-sm">{translate("The line leaves the BOQ and recalculating does not bring it back. It can be restored from \"Removed lines\".", "يُحذف البند ولا يعود عند إعادة الحساب. يمكن استعادته من \"البنود المحذوفة\".")}</p>
        ) : (
          <>
            <TextInput label={translate("Customer description", "الوصف للعميل")} value={customerDescription} maxLength={300} onChange={(e) => setCustomerDescription(e.target.value)} />
            <Switch label={translate("Done by the client", "ينفذه العميل")} checked={byClient} onChange={(e) => setByClient(e.currentTarget.checked)} data-testid="generated-line-by-client" />
            <Switch label={translate("Show to customer", "يظهر للعميل")} checked={showToCustomer} onChange={(e) => setShowToCustomer(e.currentTarget.checked)} />
            {canTypeCost && !byClient && (
              <NumberInput label={translate(`Unit cost (${currency})`, `تكلفة الوحدة (${currency})`)} min={0} decimalScale={2} thousandSeparator="," value={unitPrice} onChange={(v) => setUnitPrice(v === "" ? "" : Number(v))} />
            )}
            {!byClient && (
              <TextInput label={translate("Reason for a 0 cost (included, shared...)", "سبب التكلفة صفر (مشمول، مشترك...)")} value={zeroCostReason} maxLength={300} onChange={(e) => setZeroCostReason(e.target.value)} error={missing.zero} />
            )}
            <Textarea label={translate("Internal note", "ملاحظة داخلية")} value={internalNote} maxLength={1000} autosize minRows={2} onChange={(e) => setInternalNote(e.currentTarget.value)} />
          </>
        )}
        <TextInput label={line.locked ? translate("Reason", "السبب") : translate("Reason (optional)", "السبب (اختياري)")} value={reason} maxLength={300} required={line.locked} error={missing.reason} onChange={(e) => setReason(e.target.value)} data-testid="generated-line-reason" />
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button color={action === "remove" ? "red" : "teal"} onClick={save} loading={loading} data-testid="generated-line-save">
          {action === "remove" ? translate("Remove line", "حذف البند") : translate("Save line", "حفظ البند")}
        </Button>
      </div>
    </Modal>
  );
}
