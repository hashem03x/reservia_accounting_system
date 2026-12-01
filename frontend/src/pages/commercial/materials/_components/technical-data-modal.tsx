import { useState } from "react";
import { Alert, Badge, Button, FileInput, Table } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import Modal from "@/components/ui/modal";
import { notifyError, notifySuccess } from "@/utils/helpers/notifiers";
import errorMessage from "@/utils/helpers/error-message";

type Row = { rowNo: number; key: string; category?: string; status: "Update" | "Unchanged" | "Error"; errors: string[]; changes?: Record<string, { from: unknown; to: unknown }>; becomesAvailable?: boolean; missingAfter?: string[] };
type Result = { rows: Row[]; summary: Record<string, number>; applied: boolean };

/**
 * A4 bulk technical-data upload: a CSV / XLSX with a Key column (or Brand, Model, Spec) and one column
 * per technical field (its name or label, e.g. "Rated current (A)", "Poles", "Voc"). Previewed first;
 * Save writes the values (checked like the Edit dialog). An item whose required data becomes complete
 * leaves NEEDS TECHNICAL DATA. Backend: priceBookAdminService.js#importTechnicalData.
 */
export default function TechnicalDataModal({ opened, onClose, onSaved }: { opened: boolean; onClose: () => void; onSaved: () => void }) {
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState<"preview" | "apply" | null>(null);

  async function send(apply: boolean) {
    if (!file) return;
    setBusy(apply ? "apply" : "preview");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await privateRequest({ url: "commercial/materials/technical-data", method: "POST", params: apply ? { apply: "1" } : {}, data: fd, language });
      setResult(res.data as Result);
      if (apply) {
        notifySuccess({ language, message: (res as { message?: string }).message || translate("Saved", "تم الحفظ") });
        onSaved();
      }
    } catch (e) {
      notifyError({ language, message: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  const close = () => {
    setFile(null);
    setResult(null);
    onClose();
  };

  return (
    <Modal opened={opened} onClose={close} title={translate("Technical data upload", "رفع البيانات الفنية")} size="xl">
      <div className="flex flex-col gap-3" data-testid="technical-data-upload">
        <p className="text-sm text-gray-600">
          {translate(
            "A file with a Key column (or Brand, Model, Spec) and one column per technical field - e.g. \"Rated current (A)\", \"Poles\", \"Voc\", \"Capacity (Ah)\". Values are checked like the Edit dialog; existing values are replaced by the file's.",
            "ملف به عمود Key (أو Brand وModel وSpec) وعمود لكل حقل فني - مثل \"Rated current (A)\" و\"Poles\" و\"Voc\". تُفحص القيم كما في نافذة التعديل وتحل قيم الملف محل القيم الحالية."
          )}
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <FileInput label={translate("CSV or XLSX file", "ملف CSV أو XLSX")} value={file} onChange={(f) => (setFile(f), setResult(null))} accept=".csv,.xlsx,.xls" className="min-w-[260px]" />
          <Button onClick={() => send(false)} loading={busy === "preview"} disabled={!file}>
            {translate("Preview", "معاينة")}
          </Button>
          {result && !result.applied && (result.summary.Update || 0) > 0 && (
            <Button color="teal" onClick={() => send(true)} loading={busy === "apply"} data-testid="technical-data-apply">
              {translate(`Save ${result.summary.Update} item(s)`, `حفظ ${result.summary.Update} بند`)}
            </Button>
          )}
        </div>
        {result && (
          <>
            {result.applied && (
              <Alert color="teal" variant="light">
                {translate("Saved.", "تم الحفظ.")}
              </Alert>
            )}
            <div className="flex gap-2 text-xs">
              {Object.entries(result.summary).map(([k, v]) => (
                <Badge key={k} variant="light" color={k === "Error" ? "red" : k === "Update" ? "teal" : "gray"}>
                  {k}: {v}
                </Badge>
              ))}
            </div>
            <div className="max-h-[50vh] overflow-auto">
              <Table fz="xs" data-testid="technical-data-rows">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{translate("Row", "الصف")}</Table.Th>
                    <Table.Th>{translate("Item", "البند")}</Table.Th>
                    <Table.Th>{translate("Status", "الحالة")}</Table.Th>
                    <Table.Th>{translate("Changes", "التغييرات")}</Table.Th>
                    <Table.Th>{translate("After", "بعد")}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {result.rows.map((r) => (
                    <Table.Tr key={r.rowNo}>
                      <Table.Td>{r.rowNo}</Table.Td>
                      <Table.Td>
                        {r.key}
                        {r.category ? <div className="text-[10px] text-gray-400">{r.category}</div> : null}
                      </Table.Td>
                      <Table.Td>
                        <Badge size="xs" variant="light" color={r.status === "Error" ? "red" : r.status === "Update" ? "teal" : "gray"}>
                          {r.status}
                        </Badge>
                        {r.errors.map((e) => (
                          <div key={e} className="text-red-600">
                            {e}
                          </div>
                        ))}
                      </Table.Td>
                      <Table.Td>
                        {Object.entries(r.changes || {}).map(([k, c]) => (
                          <div key={k}>
                            {k}: {String(c.from ?? "-")} → <b>{String(c.to)}</b>
                          </div>
                        ))}
                      </Table.Td>
                      <Table.Td>
                        {r.becomesAvailable ? (
                          <Badge size="xs" color="teal" variant="light">
                            {translate("leaves Needs technical data", "يخرج من نقص البيانات")}
                          </Badge>
                        ) : r.missingAfter && r.missingAfter.length ? (
                          <span className="text-orange-600">
                            {translate("still missing", "ما زال ناقصاً")}: {r.missingAfter.join(", ")}
                          </span>
                        ) : null}
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
