import { useEffect, useState } from "react";
import { Alert, Button, FileInput, Table, Textarea } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import Modal from "@/components/ui/modal";
import { notifySuccess } from "@/utils/helpers/notifiers";
import { BulkResult, addedCount, pastedToCsv } from "./boq-bulk-result";

type ParsedRow = { row: number; line: Record<string, unknown>; errors: string[] };

/** Paste or import BOQ lines (B-09): a preview lists every bad row with its reason; the good rows load. */
export default function BoqImportModal({ opened, onClose, projectId, onSaved }: { opened: boolean; onClose: () => void; projectId: string; onSaved: () => void }) {
  const { translate, language } = useLanguage();
  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });
  const [file, setFile] = useState<File | null>(null);
  const [pasted, setPasted] = useState("");
  const [rows, setRows] = useState<ParsedRow[] | null>(null);
  const [rejected, setRejected] = useState<{ row: number; reason: string }[] | null>(null);

  useEffect(() => {
    if (!opened) return;
    setFile(null);
    setPasted("");
    setRows(null);
    setRejected(null);
    setError("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);

  const good = (rows || []).filter((r) => !r.errors.length);

  function preview() {
    const upload = file || (pasted.trim() ? new File([pastedToCsv(pasted)], "pasted.csv", { type: "text/csv" }) : null);
    if (!upload) return setError(translate("Choose a file or paste the rows.", "اختر ملفاً أو الصق الصفوف."));
    handleRequest(language, setLoading, setError, async () => {
      const form = new FormData();
      form.append("file", upload, upload.name);
      const res = await privateRequest({ url: `commercial/projects/${projectId}/manual-lines/parse`, method: "POST", data: form, language });
      setRows((res.data?.rows as ParsedRow[]) || []);
      setRejected(null);
    });
  }

  function load() {
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({ url: `commercial/projects/${projectId}/manual-lines/bulk`, method: "POST", data: { lines: good.map((r) => r.line) }, language });
      const data = res.data as BulkResult;
      const added = addedCount(data);
      if (added) {
        notifySuccess({ language, message: translate(`${added} line(s) added.`, `تمت إضافة ${added} بند.`) });
        onSaved();
      }
      const bad = [
        ...(rows || []).filter((r) => r.errors.length).map((r) => ({ row: r.row, reason: r.errors.join("; ") })),
        ...(data.rejected || []).map((r) => ({ row: good[r.row - 1]?.row ?? r.row, reason: r.reason })),
      ];
      if (!bad.length) return onClose();
      setRows(null);
      setRejected(bad);
    });
  }

  return (
    <Modal opened={opened} onClose={onClose} title={translate("Paste or import BOQ lines", "لصق أو استيراد بنود")} size="xl">
      <div className="flex flex-col gap-3" data-testid="boq-import-modal">
        {rejected ? (
          <Alert color="orange" variant="light" title={translate("Rows not loaded", "صفوف لم تُحمّل")} data-testid="import-rejected">
            {rejected.map((r) => (
              <div key={`${r.row}-${r.reason}`}>{translate("Row", "الصف")} {r.row}: {r.reason}</div>
            ))}
          </Alert>
        ) : (
          <>
            <p className="text-xs text-gray-600">
              {translate(
                "Columns: section, item name, customer description, brand and model, unit, quantity, unit cost, VAT basis, supplier, quote date, valid until, show to customer, internal note. The first row holds the column names.",
                "الأعمدة: القسم، اسم البند، وصف العميل، الماركة والموديل، الوحدة، الكمية، تكلفة الوحدة، أساس الضريبة، المورد، تاريخ العرض، صالح حتى، يظهر للعميل، ملاحظة داخلية. الصف الأول أسماء الأعمدة."
              )}
            </p>
            <FileInput label={translate("CSV or Excel file", "ملف CSV أو Excel")} accept=".csv,.xlsx" value={file} onChange={(f) => { setFile(f); setRows(null); }} clearable />
            <Textarea label={translate("Or paste the rows here", "أو الصق الصفوف هنا")} value={pasted} autosize minRows={3} maxRows={8} disabled={!!file} onChange={(e) => { setPasted(e.currentTarget.value); setRows(null); }} data-testid="import-paste" />
            <Button variant="light" color="teal" onClick={preview} loading={loading && !rows} data-testid="import-preview">
              {translate("Preview", "معاينة")}
            </Button>
          </>
        )}
        {rows && (
          <>
            <div className="max-h-[45vh] overflow-auto">
              <Table className="text-sm" verticalSpacing={4} data-testid="import-rows">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{translate("Row", "الصف")}</Table.Th>
                    <Table.Th>{translate("Line", "البند")}</Table.Th>
                    <Table.Th>{translate("Qty", "الكمية")}</Table.Th>
                    <Table.Th>{translate("Result", "النتيجة")}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {rows.map((r) => (
                    <Table.Tr key={r.row} data-testid={`import-row-${r.row}`}>
                      <Table.Td>{r.row}</Table.Td>
                      <Table.Td>{String(r.line?.component || r.line?.customerDescription || "")}</Table.Td>
                      <Table.Td className="whitespace-nowrap">{[r.line?.qty, r.line?.unit].filter((v) => v !== undefined && v !== null && v !== "").join(" ")}</Table.Td>
                      <Table.Td>{r.errors.length ? <span className="text-red-600">{r.errors.join("; ")}</span> : <span className="text-teal-700">{translate("Ready", "جاهز")}</span>}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </div>
            <Button color="teal" onClick={load} loading={loading} disabled={!good.length} data-testid="import-load">
              {translate(`Load ${good.length} good row(s)`, `تحميل ${good.length} صف سليم`)}
            </Button>
          </>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
      </div>
    </Modal>
  );
}
