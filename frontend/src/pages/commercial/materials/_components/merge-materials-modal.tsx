import { useEffect, useState } from "react";
import { Alert, Button, Radio } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import Modal from "@/components/ui/modal";
import { MaterialItem } from "@/types/commercial";
import { notifyError, notifySuccess } from "@/utils/helpers/notifiers";
import errorMessage from "@/utils/helpers/error-message";

/**
 * A4 merge tool (MD only): the selected Price Book items describe one product - keep one; every
 * supplier price and the open revisions' BOQ references move onto it, the others are archived and
 * point at it (historical revisions still resolve), and the merge is recorded in the audit log.
 * Backend: services/commercial/priceBookAdminService.js#mergeItems.
 */
export default function MergeMaterialsModal({ opened, onClose, items, onMerged }: { opened: boolean; onClose: () => void; items: MaterialItem[]; onMerged: () => void }) {
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [keepId, setKeepId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (opened) setKeepId(items[0]?._id || "");
  }, [opened, items]);
  const categories = [...new Set(items.map((i) => i.category))];

  async function merge() {
    setBusy(true);
    try {
      const res = await privateRequest({ url: "commercial/materials/merge", method: "POST", data: { keepId, mergeIds: items.filter((i) => i._id !== keepId).map((i) => i._id) }, language });
      notifySuccess({ language, message: (res as { message?: string }).message || translate("Merged", "تم الدمج") });
      onMerged();
      onClose();
    } catch (e) {
      notifyError({ language, message: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal opened={opened} onClose={onClose} title={translate("Merge Price Book items", "دمج بنود قائمة الأسعار")} size="lg">
      <div className="flex flex-col gap-3" data-testid="merge-materials">
        {categories.length > 1 ? (
          <Alert color="red" variant="light">
            {translate("Only items of one category can be merged.", "يمكن دمج بنود من فئة واحدة فقط.")}
          </Alert>
        ) : (
          <p className="text-sm text-gray-600">
            {translate(
              "Choose the item to keep. Every supplier price and the open revisions' BOQ references move to it; the others are archived and point to it. Won and earlier revisions are not changed. This is recorded in the audit log.",
              "اختر البند الذي سيبقى. تنتقل إليه كل أسعار الموردين ومراجع جداول الكميات في النسخ المفتوحة؛ وتُؤرشف البنود الأخرى وتشير إليه. لا تتغير النسخ الرابحة أو السابقة. يُسجَّل ذلك في سجل التدقيق."
            )}
          </p>
        )}
        <Radio.Group value={keepId} onChange={setKeepId}>
          <div className="flex flex-col gap-2">
            {items.map((i) => (
              <Radio key={i._id} value={i._id} label={`${i.brand} ${i.model}${i.spec ? ` - ${i.spec}` : ""} (${(i.supplierPrices || []).length} ${translate("supplier price(s)", "سعر مورد")})`} />
            ))}
          </div>
        </Radio.Group>
        <Button color="teal" onClick={merge} loading={busy} disabled={items.length < 2 || categories.length > 1 || !keepId} data-testid="merge-materials-go">
          {translate(`Merge ${items.length - 1} item(s) into the kept one`, `دمج ${items.length - 1} بند في البند المختار`)}
        </Button>
      </div>
    </Modal>
  );
}
