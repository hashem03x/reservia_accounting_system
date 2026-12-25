import { useEffect, useState } from "react";
import { Alert, Button, Loader, NumberInput, Table } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import errorMessage from "@/utils/helpers/error-message";
import Modal from "@/components/ui/modal";
import { notifySuccess } from "@/utils/helpers/notifiers";
import { CategorySection } from "@/types/commercial";
import { BulkResult, addedCount } from "./boq-bulk-result";

type TemplateLine = { templateCode: string; section: string; component: string; customerDescription?: string; unit: string; rateKey?: string | null; unitCost?: number | null; note?: string | null };
type Row = { qty: number | ""; cost: number | "" };

/**
 * "Load the BOQ template": every line of the category's BOQ as an editable grid. Only the rows given a
 * quantity are added; a cost stays blank when no rate is entered (never invented).
 */
export default function BoqTemplateModal({ opened, onClose, projectId, canTypeCost, onSaved }: { opened: boolean; onClose: () => void; projectId: string; canTypeCost: boolean; onSaved: () => void }) {
  const { translate, language } = useLanguage();
  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });
  const [template, setTemplate] = useState<{ sections: CategorySection[]; lines: TemplateLine[] } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [rejected, setRejected] = useState<{ component: string; reason: string }[]>([]);

  useEffect(() => {
    if (!opened) return;
    setTemplate(null);
    setLoadError("");
    setError("");
    setRows({});
    setRejected([]);
    privateRequest({ url: `commercial/projects/${projectId}/boq-template`, language })
      .then((res) => setTemplate({ sections: res.data?.sections || [], lines: res.data?.lines || [] }))
      .catch((e) => setLoadError(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, projectId]);

  const rowOf = (l: TemplateLine): Row => rows[l.templateCode] || { qty: "", cost: l.unitCost ?? "" };
  const setRow = (l: TemplateLine, patch: Partial<Row>) => setRows((r) => ({ ...r, [l.templateCode]: { ...rowOf(l), ...patch } }));
  const filled = (template?.lines || []).filter((l) => Number(rowOf(l).qty) > 0);

  function save() {
    if (!filled.length) return setError(translate("Give at least one line a quantity.", "أدخل كمية لبند واحد على الأقل."));
    handleRequest(language, setLoading, setError, async () => {
      const lines = filled.map((l) => {
        const { qty, cost } = rowOf(l);
        return {
          templateCode: l.templateCode,
          section: l.section,
          component: l.component,
          customerDescription: l.customerDescription || l.component,
          unit: l.unit,
          qty,
          ...(l.rateKey ? { rateKey: l.rateKey } : {}),
          ...(canTypeCost && cost !== "" ? { unitPrice: cost } : {}),
        };
      });
      const res = await privateRequest({ url: `commercial/projects/${projectId}/manual-lines/bulk`, method: "POST", data: { lines }, language });
      const data = res.data as BulkResult;
      const bad = (data.rejected || []).map((r) => ({ component: lines[r.row - 1]?.component || String(r.row), reason: r.reason }));
      const added = addedCount(data);
      if (added) {
        notifySuccess({ language, message: translate(`${added} line(s) added.`, `تمت إضافة ${added} بند.`) });
        onSaved();
      }
      if (!bad.length) return onClose();
      // The good rows are in: keep only the refused ones filled, so saving again cannot add twice.
      setRows((r) => Object.fromEntries(Object.entries(r).filter(([code]) => bad.some((b) => filled.find((l) => l.templateCode === code)?.component === b.component))));
      setRejected(bad);
    });
  }

  const sections = template?.sections || [];
  const groups = [...sections.map((s) => ({ key: s.key, label: translate(s.en, s.ar) })), { key: "", label: translate("Other", "أخرى") }]
    .map((g) => ({ ...g, lines: (template?.lines || []).filter((l) => (g.key ? l.section === g.key : !sections.some((s) => s.key === l.section))) }))
    .filter((g) => g.lines.length);

  return (
    <Modal opened={opened} onClose={onClose} title={translate("BOQ template", "قالب جدول الكميات")} size="xl">
      <div className="flex flex-col gap-3" data-testid="boq-template-modal">
        {loadError ? (
          <Alert color="red" variant="light">{loadError}</Alert>
        ) : !template ? (
          <Loader size="sm" />
        ) : !template.lines.length ? (
          <p className="text-sm text-gray-500">{translate("This category has no BOQ template - add lines one by one.", "لا يوجد قالب لهذه الفئة - أضف البنود واحداً واحداً.")}</p>
        ) : (
          <>
            <p className="text-xs text-gray-600">{translate("Only the rows given a quantity are added. A blank cost shows \"Price needed\".", "تُضاف الصفوف التي لها كمية فقط. التكلفة الفارغة تظهر \"السعر مطلوب\".")}</p>
            <div className="max-h-[55vh] overflow-auto">
              <Table className="text-sm" verticalSpacing={4}>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{translate("Line", "البند")}</Table.Th>
                    <Table.Th>{translate("Unit", "الوحدة")}</Table.Th>
                    <Table.Th>{translate("Qty", "الكمية")}</Table.Th>
                    {canTypeCost && <Table.Th>{translate("Unit cost", "تكلفة الوحدة")}</Table.Th>}
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {groups.map((g) => [
                    <Table.Tr key={`h-${g.key}`}>
                      <Table.Td colSpan={canTypeCost ? 4 : 3} className="bg-gray-50 text-xs font-semibold">{g.label}</Table.Td>
                    </Table.Tr>,
                    ...g.lines.map((l) => (
                      <Table.Tr key={l.templateCode} data-testid={`template-row-${l.templateCode}`}>
                        <Table.Td>
                          <div>{l.component}</div>
                          {l.note && <div className="text-[11px] text-gray-500">{l.note}</div>}
                        </Table.Td>
                        <Table.Td className="text-xs">{l.unit}</Table.Td>
                        <Table.Td>
                          <NumberInput size="xs" w={80} hideControls min={0} decimalScale={2} aria-label={`${l.component} ${translate("quantity", "الكمية")}`} value={rowOf(l).qty} onChange={(v) => setRow(l, { qty: v === "" ? "" : Number(v) })} data-testid={`template-qty-${l.templateCode}`} />
                        </Table.Td>
                        {canTypeCost && (
                          <Table.Td>
                            <NumberInput size="xs" w={100} hideControls min={0} decimalScale={2} thousandSeparator="," placeholder={translate("Price needed", "السعر مطلوب")} aria-label={`${l.component} ${translate("unit cost", "تكلفة الوحدة")}`} value={rowOf(l).cost} onChange={(v) => setRow(l, { cost: v === "" ? "" : Number(v) })} data-testid={`template-cost-${l.templateCode}`} />
                          </Table.Td>
                        )}
                      </Table.Tr>
                    )),
                  ])}
                </Table.Tbody>
              </Table>
            </div>
          </>
        )}
        {rejected.length > 0 && (
          <Alert color="red" variant="light" title={translate("These rows were not added", "لم تتم إضافة هذه الصفوف")} data-testid="template-rejected">
            {rejected.map((r) => (
              <div key={r.component}>{r.component}: {r.reason}</div>
            ))}
          </Alert>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button color="teal" onClick={save} loading={loading} disabled={!template?.lines.length} data-testid="template-save">
          {translate(`Add ${filled.length} line(s)`, `إضافة ${filled.length} بند`)}
        </Button>
      </div>
    </Modal>
  );
}
