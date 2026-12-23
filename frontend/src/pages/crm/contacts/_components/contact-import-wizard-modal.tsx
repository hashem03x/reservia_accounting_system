import { useRef, useState } from "react";
import { Alert, Badge, Button, Select, Stepper, Table } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import { notifyError, notifySuccess } from "@/utils/helpers/notifiers";
import { outlineIcons, solidIcons } from "@/components/icons";
import Modal from "@/components/ui/modal";
import { DataTable, DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import DownloadSampleButton from "@/components/global/csv-import/download-sample-button";
import ImportFormatGuide from "@/components/global/csv-import/format-guide";
import { exportRowsToCsv } from "@/utils/helpers/csv-export";
import { CrmContactImportCommitResult, CrmContactImportDuplicateResolution, CrmContactImportParseResult, CrmContactImportPreviewResult } from "@/types/crm";

const MAX_FILE_BYTES = 5 * 1024 * 1024;

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026, section 3: "Upload from Excel"). A
// DEDICATED wizard, parallel to (not a modification of) components/global/csv-import/import-wizard-modal.tsx -
// that shared component has no column-mapping or duplicate-resolution step, which this import needs
// (see backend/server/services/crm/contactImportService.js's own header comment for the matching
// backend-side reasoning). Built on the SAME primitives (Modal, Stepper, DataTable/DataTableContainer)
// so it still reads as the same CRM, not a new design.

// Mirrors backend/server/services/crm/contactImportService.js's CANONICAL_FIELDS exactly (label text
// only differs for display) - keep the two in sync if a field is ever added/removed there.
const CANONICAL_FIELDS: { key: string; label: { en: string; ar: string } }[] = [
  { key: "nameEn", label: { en: "Name (English)", ar: "الاسم (إنجليزي)" } },
  { key: "nameAr", label: { en: "Name (Arabic)", ar: "الاسم (عربي)" } },
  { key: "jobTitle", label: { en: "Job Title", ar: "المسمى الوظيفي" } },
  { key: "company", label: { en: "Company", ar: "الشركة" } },
  { key: "category", label: { en: "Category", ar: "الفئة" } },
  { key: "mobile", label: { en: "Mobile / WhatsApp", ar: "الجوال / واتساب" } },
  { key: "officePhone", label: { en: "Office Phone", ar: "هاتف المكتب" } },
  { key: "email", label: { en: "Email", ar: "البريد الإلكتروني" } },
  { key: "website", label: { en: "Website", ar: "الموقع الإلكتروني" } },
  { key: "linkedin", label: { en: "LinkedIn", ar: "لينكدإن" } },
  { key: "city", label: { en: "City", ar: "المدينة" } },
  { key: "governorate", label: { en: "Governorate", ar: "المحافظة" } },
  { key: "leadSource", label: { en: "Lead Source", ar: "مصدر العميل" } },
  { key: "owner", label: { en: "Owner", ar: "المسؤول" } },
  { key: "tags", label: { en: "Tags", ar: "الوسوم" } },
  { key: "notes", label: { en: "Notes", ar: "ملاحظات" } },
];

export default function ContactImportWizardModal({ opened, close, onImported }: { opened: boolean; close: () => void; onImported?: () => void }) {
  const { language, translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState("");
  const [parsed, setParsed] = useState<CrmContactImportParseResult | null>(null);
  const [mapping, setMapping] = useState<Record<string, string | null>>({});

  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [preview, setPreview] = useState<CrmContactImportPreviewResult | null>(null);
  const [duplicateResolution, setDuplicateResolution] = useState<CrmContactImportDuplicateResolution>("skip");
  // Gap-fill (23 Dec 2026): per-row duplicate-resolution override. The global choice above stays the
  // primary UX (most imports never touch this) - a row number present here overrides it for THAT row
  // only, computed/displayed entirely client-side (no extra round trip - see backend/server/services/
  // crm/contactImportService.js#resolutionForRow for the identical "override, else global default"
  // logic the commit endpoint applies for real). Keyed by row number.
  const [overrides, setOverrides] = useState<Record<number, CrmContactImportDuplicateResolution>>({});

  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState("");
  const [result, setResult] = useState<CrmContactImportCommitResult | null>(null);

  function resetAll() {
    setStep(0);
    setFile(null);
    setParsing(false);
    setParseError("");
    setParsed(null);
    setMapping({});
    setPreviewing(false);
    setPreviewError("");
    setPreview(null);
    setDuplicateResolution("skip");
    setOverrides({});
    setCommitting(false);
    setCommitError("");
    setResult(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function handleClose() {
    close();
    setTimeout(resetAll, 250);
  }

  async function handleFile(selected: File | null) {
    if (!selected) return;
    const name = selected.name.toLowerCase();
    if (!name.endsWith(".csv") && !name.endsWith(".xlsx") && !name.endsWith(".xls")) {
      notifyError({ language, message: translate("Please select a .csv or .xlsx file.", "يرجى اختيار ملف .csv أو .xlsx.") });
      return;
    }
    if (selected.size > MAX_FILE_BYTES) {
      notifyError({ language, message: translate(`File is too large. Maximum size is ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB.`, `الملف كبير جداً. الحد الأقصى ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} ميجابايت.`) });
      return;
    }
    setFile(selected);
    // A NEW file means new row numbers, so any per-row duplicate-resolution override picked against
    // the PREVIOUS file is now meaningless and actively dangerous: `overrides` is keyed by row
    // number only, and commitContactImport re-parses whatever file is uploaded at commit time, so a
    // stale {7: 'update'} would overwrite whichever existing contact row 7 of the NEW file happens
    // to match (contactImportService.js#writeExistingContact replaces name/mobile/email/owner/... on
    // 'update'). Dropped here, with the now-stale preview, for the same reason.
    setOverrides({});
    setPreview(null);
    setPreviewError("");
    setParsing(true);
    setParseError("");
    try {
      const formData = new FormData();
      formData.append("file", selected);
      const res = await privateRequest({ url: "import/crm-contacts/parse", method: "POST", data: formData, language });
      const data = res.data as CrmContactImportParseResult;
      setParsed(data);
      setMapping(data.suggestedMapping);
      setStep(1);
    } catch (err) {
      setParseError((err as { message?: string })?.message || translate("Could not read this file.", "تعذر قراءة هذا الملف."));
    } finally {
      setParsing(false);
    }
  }

  async function runPreview() {
    if (!file) return;
    setPreviewing(true);
    setPreviewError("");
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("mapping", JSON.stringify(mapping));
      const res = await privateRequest({ url: "import/crm-contacts/preview", method: "POST", data: formData, language });
      setPreview(res.data as CrmContactImportPreviewResult);
      setStep(2);
    } catch (err) {
      setPreviewError((err as { message?: string })?.message || translate("Could not validate this file.", "تعذر التحقق من هذا الملف."));
    } finally {
      setPreviewing(false);
    }
  }

  async function handleConfirm() {
    if (!file) return;
    setCommitting(true);
    setCommitError("");
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("mapping", JSON.stringify(mapping));
      formData.append("duplicateResolution", duplicateResolution);
      if (Object.keys(overrides).length) formData.append("overrides", JSON.stringify(overrides));
      const res = await privateRequest({ url: "import/crm-contacts/commit", method: "POST", data: formData, language });
      setResult(res.data as CrmContactImportCommitResult);
      setStep(3);
      notifySuccess({ language, message: translate(`Imported: ${res.data.created.length} added, ${res.data.updated.length} updated.`, `تم الاستيراد: ${res.data.created.length} إضافة، ${res.data.updated.length} تحديث.`) });
      onImported?.();
    } catch (err) {
      const payload = err as { message?: string; validationErrors?: CrmContactImportCommitResult["failed"] };
      if (payload?.validationErrors) {
        setResult({ created: [], updated: [], skipped: [], failed: payload.validationErrors, totalRows: payload.validationErrors.length });
        setStep(3);
      } else {
        setCommitError(payload?.message || translate("Import failed.", "فشل الاستيراد."));
      }
    } finally {
      setCommitting(false);
    }
  }

  function downloadErrorReport(rows: { row: number; errors: { column?: string | null; message: string }[] }[]) {
    const lines = rows.flatMap((r) => r.errors.map((e) => [r.row, e.column || "", e.message]));
    exportRowsToCsv(`contact-import-errors-${Date.now()}.csv`, ["Row", "Column", "Problem"], lines);
  }

  const mappedNameOk = mapping.nameEn || mapping.nameAr;

  return (
    <Modal opened={opened} onClose={handleClose} title={translate("Import Contacts", "استيراد جهات الاتصال")} size="xl">
      <Stepper active={step} onStepClick={undefined} allowNextStepsSelect={false}>
        <Stepper.Step label={translate("Upload", "رفع الملف")} description={translate("Select a .csv or .xlsx file", "اختر ملف .csv أو .xlsx")}>
          <div className="mt-3 flex flex-wrap gap-2">
            {/* .xlsx is the preferred option (gap-fill, 23 Dec 2026) - real Excel dropdowns on
                Category/Governorate/LeadSource, built from the LIVE lists, so a typo can never even
                be typed in those columns. The .csv template stays available for a plain-text workflow. */}
            <DownloadSampleButton
              url="import/crm-contacts/sample.xlsx"
              filename="reservia-crm-contacts-template.xlsx"
              label={{ en: "Download Template (.xlsx, with dropdowns)", ar: "تحميل النموذج (.xlsx، بقوائم منسدلة)" }}
              errorMessage={{ en: "Could not download the sample .xlsx.", ar: "تعذر تحميل نموذج .xlsx." }}
            />
            <DownloadSampleButton
              url="import/crm-contacts/sample"
              filename="reservia-crm-contacts-template.csv"
              label={{ en: "Download Template (.csv)", ar: "تحميل النموذج (.csv)" }}
            />
          </div>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              handleFile(e.dataTransfer.files?.[0] || null);
            }}
            className={`mt-4 flex flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed p-10 text-center ${dragOver ? "border-cyan-500 bg-cyan-50" : "border-gray-300"}`}
          >
            <outlineIcons.ArrowUpOnSquare size={32} className="text-gray-400" />
            <p className="text-sm text-gray-600">{translate("Drag and drop a .csv or .xlsx file here, or", "اسحب ملف .csv أو .xlsx هنا، أو")}</p>
            <input type="file" accept=".csv,.xlsx,.xls" ref={fileInputRef} onChange={(e) => handleFile(e.target.files?.[0] || null)} style={{ display: "none" }} />
            <Button variant="light" loading={parsing} onClick={() => fileInputRef.current?.click()}>
              {translate("Choose File", "اختر ملفاً")}
            </Button>
            {parseError && <Alert color="red" variant="light">{parseError}</Alert>}
          </div>
          <ImportFormatGuide guideUrl="import/crm-contacts/format-guide" filename="reservia-crm-contacts-format-guide.csv" />
        </Stepper.Step>

        <Stepper.Step label={translate("Map Columns", "مطابقة الأعمدة")} description={translate("Match your sheet's headings to our fields", "طابق عناوين ملفك مع حقولنا")}>
          {parsed && (
            <div className="mt-4 flex flex-col gap-4">
              <p className="text-sm text-gray-600">
                {translate(`Detected ${parsed.headers.length} column(s) and ${parsed.totalRows} row(s). Choose which column maps to each field below (leave "Not mapped" for a field your sheet doesn't have).`, `تم اكتشاف ${parsed.headers.length} عمود و ${parsed.totalRows} صف. اختر العمود المطابق لكل حقل أدناه (اترك "غير مطابق" للحقول غير الموجودة في ملفك).`)}
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {CANONICAL_FIELDS.map((f) => (
                  <Select
                    key={f.key}
                    label={translate(f.label.en, f.label.ar)}
                    value={mapping[f.key] || null}
                    onChange={(v) => setMapping((m) => ({ ...m, [f.key]: v || null }))}
                    data={parsed.headers.map((h) => ({ value: h, label: h }))}
                    clearable
                    placeholder={translate("Not mapped", "غير مطابق")}
                    size="sm"
                  />
                ))}
              </div>
              {!mappedNameOk && (
                <Alert color="yellow" variant="light">
                  {translate("Map at least one Name column (English or Arabic) before continuing.", "طابق عمود اسم واحد على الأقل (إنجليزي أو عربي) قبل المتابعة.")}
                </Alert>
              )}
              {previewError && <Alert color="red" variant="light">{previewError}</Alert>}
              <div className="flex justify-between">
                <Button variant="light" color="gray" onClick={() => setStep(0)}>
                  {translate("Back", "رجوع")}
                </Button>
                <Button loading={previewing} disabled={!mappedNameOk} onClick={runPreview}>
                  {translate("Validate Rows", "تحقق من الصفوف")}
                </Button>
              </div>
            </div>
          )}
        </Stepper.Step>

        <Stepper.Step label={translate("Preview & Validate", "معاينة وتحقق")} description={translate("Review before confirming", "راجع قبل التأكيد")}>
          {preview && (
            <div className="mt-4 flex flex-col gap-4">
              <div className="flex flex-wrap gap-4 text-sm">
                <span>{translate("Total rows", "إجمالي الصفوف")}: <b>{preview.totalRows}</b></span>
                <span className="text-green-700">{translate("Valid", "صحيح")}: <b>{preview.validCount}</b></span>
                <span className="text-red-600">{translate("Invalid", "غير صحيح")}: <b>{preview.invalidCount}</b></span>
                <span className="text-amber-600">{translate("Duplicates", "مكرر")}: <b>{preview.duplicateCount}</b></span>
              </div>

              {preview.duplicateCount > 0 && (
                <Select
                  label={translate("For duplicate rows (matched by mobile or email), ", "للصفوف المكررة (مطابقة بالجوال أو البريد)، ")}
                  value={duplicateResolution}
                  onChange={(v) => setDuplicateResolution((v as CrmContactImportDuplicateResolution) || "skip")}
                  data={[
                    { value: "skip", label: translate("Skip - leave the existing contact unchanged", "تخطي - اترك جهة الاتصال الحالية كما هي") },
                    { value: "merge", label: translate("Merge - only fill in currently empty fields", "دمج - املأ الحقول الفارغة فقط") },
                    { value: "update", label: translate("Update - overwrite with the file's values", "تحديث - استبدل بقيم الملف") },
                  ]}
                  allowDeselect={false}
                  className="max-w-md"
                />
              )}

              {preview.invalidCount > 0 && (
                <Alert color="yellow" variant="light" title={translate("Some rows have errors", "بعض الصفوف بها أخطاء")}>
                  <div className="flex flex-col gap-2">
                    <p>{translate("Valid rows can still be imported independently - invalid rows are skipped and reported.", "يمكن استيراد الصفوف الصحيحة بشكل مستقل - سيتم تخطي الصفوف غير الصحيحة والإشارة إليها.")}</p>
                    <Button size="xs" variant="light" color="yellow" onClick={() => downloadErrorReport(preview.errors)} className="self-start">
                      {translate("Download Error Report", "تحميل تقرير الأخطاء")}
                    </Button>
                  </div>
                </Alert>
              )}

              <DataTableContainer>
                <DataTable className="min-w-[700px]">
                  <Table.Thead className={dataTableHeadClassName}>
                    <Table.Tr>
                      <Table.Th>{translate("Row", "الصف")}</Table.Th>
                      {parsed?.headers.slice(0, 4).map((c) => (
                        <Table.Th key={c}>{c}</Table.Th>
                      ))}
                      <Table.Th>{translate("Status", "الحالة")}</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {preview.previewRows.map((r) => (
                      <Table.Tr key={r.row}>
                        <Table.Td>{r.row}</Table.Td>
                        {parsed?.headers.slice(0, 4).map((c) => (
                          <Table.Td key={c} className="whitespace-nowrap">{r.data[c] || "-"}</Table.Td>
                        ))}
                        <Table.Td>
                          {r.errors.length > 0 ? (
                            <Badge color="red" variant="light" title={r.errors.map((e) => e.message).join("; ")}>
                              {r.errors.length} {translate("error(s)", "خطأ")}
                            </Badge>
                          ) : r.duplicate ? (
                            <div className="flex items-center gap-1">
                              <Badge color="yellow" variant="light" title={r.duplicate.name}>
                                {translate("Duplicate", "مكرر")}
                              </Badge>
                              {/* Per-row override (gap-fill, 23 Dec 2026) - secondary/discoverable: the
                                  global choice above is the primary UX, this just lets ONE flagged row
                                  disagree with it. Defaults to whatever the global choice currently is. */}
                              <Select
                                size="xs"
                                w={100}
                                value={overrides[r.row] || duplicateResolution}
                                onChange={(v) =>
                                  setOverrides((prev) => {
                                    const next = { ...prev };
                                    if (!v || v === duplicateResolution) delete next[r.row];
                                    else next[r.row] = v as CrmContactImportDuplicateResolution;
                                    return next;
                                  })
                                }
                                data={[
                                  { value: "skip", label: translate("Skip", "تخطي") },
                                  { value: "merge", label: translate("Merge", "دمج") },
                                  { value: "update", label: translate("Update", "تحديث") },
                                ]}
                                allowDeselect={false}
                                title={translate("Override the resolution for THIS row only", "تجاوز الإجراء لهذا الصف فقط")}
                              />
                              {overrides[r.row] !== undefined && (
                                <Badge size="xs" color="grape" variant="outline" title={translate("Different from the global choice above", "مختلف عن الإعداد العام أعلاه")}>
                                  {translate("Custom", "مخصص")}
                                </Badge>
                              )}
                            </div>
                          ) : (
                            <Badge color="green" variant="light">{translate("Valid", "صحيح")}</Badge>
                          )}
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </DataTable>
              </DataTableContainer>

              {commitError && <Alert color="red" variant="light">{commitError}</Alert>}

              <div className="flex justify-between">
                <Button variant="light" color="gray" onClick={() => setStep(1)}>
                  {translate("Back", "رجوع")}
                </Button>
                <Button loading={committing} disabled={preview.validCount === 0} onClick={handleConfirm}>
                  {translate(`Confirm Import (${preview.validCount} row(s))`, `تأكيد الاستيراد (${preview.validCount} صف)`)}
                </Button>
              </div>
            </div>
          )}
        </Stepper.Step>

        <Stepper.Step label={translate("Result", "النتيجة")} description={translate("Import complete", "اكتمل الاستيراد")}>
          {result && (
            <div className="mt-4 flex flex-col gap-4">
              <div className="flex flex-wrap gap-4 text-sm">
                <span className="text-green-700">{translate("Added", "تمت الإضافة")}: <b>{result.created.length}</b></span>
                <span className="text-blue-700">{translate("Updated", "تم التحديث")}: <b>{result.updated.length}</b></span>
                <span className="text-gray-600">{translate("Skipped", "تم التخطي")}: <b>{result.skipped.length}</b></span>
                <span className="text-red-600">{translate("Rejected", "مرفوض")}: <b>{result.failed.length}</b></span>
              </div>

              {result.failed.length > 0 && (
                <Alert color={result.created.length + result.updated.length === 0 ? "red" : "yellow"} variant="light" title={translate("Some rows were rejected", "تم رفض بعض الصفوف")}>
                  <div className="flex flex-col gap-2">
                    <Table striped>
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th>{translate("Row", "الصف")}</Table.Th>
                          <Table.Th>{translate("Reason", "السبب")}</Table.Th>
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {result.failed.map((f) => (
                          <Table.Tr key={f.row}>
                            <Table.Td>{f.row}</Table.Td>
                            <Table.Td>{f.errors.map((e) => e.message).join("; ")}</Table.Td>
                          </Table.Tr>
                        ))}
                      </Table.Tbody>
                    </Table>
                    <Button size="xs" variant="light" color="red" onClick={() => downloadErrorReport(result.failed)} className="self-start">
                      {translate("Download Error Report", "تحميل تقرير الأخطاء")}
                    </Button>
                  </div>
                </Alert>
              )}

              <div className="flex justify-end gap-2">
                <Button variant="light" onClick={resetAll} leftSection={<solidIcons.ArrowPath />}>
                  {translate("Import Another File", "استيراد ملف آخر")}
                </Button>
                <Button onClick={handleClose}>{translate("Done", "تم")}</Button>
              </div>
            </div>
          )}
        </Stepper.Step>
      </Stepper>
    </Modal>
  );
}
