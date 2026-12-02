import { useCallback, useEffect, useRef, useState } from "react";
import dayjs from "dayjs";
import { Modal as MModal } from "@mantine/core";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import { useLanguage } from "@/context/LanguageContext";
import { useHr } from "./hr-context";
import { MAX_FILE_MB, acceptFor, canPreview, checkFile, kindOf, sizeLabel, stageFile, typeLabel, typesLabel } from "./upload-client";

// HR document management - the ONE reusable document component of the HR dashboard, used inside the
// records themselves (employee documents, personnel file, exit documents, site visits, expense
// receipts, attendance months, requests, training certificates, candidates). Upload (drag and drop or
// browse, several files, progress), preview (PDF and images), download, replace and remove.
//
// Everything goes through the HR API, which checks on every request who may see the record's
// documents and who may change them (services/hr/hrService.js) - files are private, never a public
// link; `canManage` on each file and the upload permission come from the server's own rules. Uploads
// are staged in chunks (upload-client.ts) so the whole 10 MB allowance works on the hosting platform.

type FileRow = { _id: string; originalName: string; contentType: string; size: number; createdAt: string; category?: string | null; canManage?: boolean; uploadedBy?: { name?: string } | null };
type Pending = { key: string; name: string; progress: number; error?: string };
/** A document type. `listOnly`: shown as a group of existing files, never offered for new uploads. */
type Category = { value: string; label: string; listOnly?: boolean };

const ICON_LABEL: Record<string, string> = { pdf: "PDF", img: "IMG", doc: "DOC", xls: "XLS", csv: "CSV", file: "FILE" };

export default function RecordFiles({
  listUrl,
  uploadUrl,
  canUpload,
  title,
  emptyText,
  onUploaded,
  onChanged,
  testId,
  category,
  categories,
  legacyNote,
  hint,
  allowCsv = false,
}: {
  /** e.g. "files/expense/<id>" or "attendance/<empId>/<month>/files" (relative to /hr). */
  listUrl: string;
  uploadUrl?: string;
  canUpload: boolean;
  title?: string;
  emptyText: string;
  /** After a successful upload (e.g. to reload the HR state). */
  onUploaded?: () => void;
  /** After any change - upload, replace or remove. */
  onChanged?: () => void;
  testId?: string;
  /** A fixed document type: the list shows only it, and uploads are filed as it. */
  category?: string;
  /** Document types the uploader chooses from (the list groups by them). */
  categories?: Category[];
  /** A storage location typed before uploads existed - kept and shown, never turned into a fake file. */
  legacyNote?: string;
  hint?: string;
  /** Site visits and expense claims also take CSV (the server allows it for those records only). */
  allowCsv?: boolean;
}) {
  const privateRequest = usePrivateRequest();
  const { translate, language } = useLanguage();
  const { toast } = useHr();
  const [files, setFiles] = useState<FileRow[] | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Pending[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [drag, setDrag] = useState(false);
  const uploadable = categories?.filter((c) => !c.listOnly);
  const [chosenCategory, setChosenCategory] = useState(uploadable?.[0]?.value || "");
  const [preview, setPreview] = useState<{ row: FileRow; url: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busyRow, setBusyRow] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<FileRow | null>(null);
  const uploading = pending.some((p) => !p.error && p.progress < 1.01);

  const url = category !== undefined ? `hr/${listUrl}${listUrl.includes("?") ? "&" : "?"}category=${encodeURIComponent(category)}` : `hr/${listUrl}`;
  const load = useCallback(async () => {
    try {
      const res = await privateRequest({ url, language });
      setFiles((res.data as FileRow[]) || []);
      setError("");
    } catch (e) {
      setError((e as Error).message || translate("Could not load the documents.", "تعذر تحميل المستندات."));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, language]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => () => (preview ? URL.revokeObjectURL(preview.url) : undefined), [preview]);

  const changed = () => {
    onChanged?.();
  };

  /** Validates, stages each file in chunks (with progress), then attaches them in one request. */
  async function upload(list: File[]) {
    if (!list.length || !uploadUrl) return;
    const bad = list.map((f) => checkFile(f, translate, { csv: allowCsv })).filter((x): x is string => !!x);
    setProblems(bad);
    const good = list.filter((f) => !checkFile(f, translate, { csv: allowCsv }));
    if (!good.length) return;
    const keys = good.map((f, i) => `${Date.now()}-${i}-${f.name}`);
    setPending(good.map((f, i) => ({ key: keys[i], name: f.name, progress: 0 })));
    const ids: string[] = [];
    let failed = false;
    for (let i = 0; i < good.length; i += 1) {
      try {
        // eslint-disable-next-line no-await-in-loop
        ids.push(await stageFile(privateRequest, good[i], language, (p) => setPending((ps) => ps.map((x) => (x.key === keys[i] ? { ...x, progress: p * 0.95 } : x)))));
      } catch (e) {
        failed = true;
        const msg = (e as Error).message || translate("The upload failed.", "فشل الرفع.");
        setPending((ps) => ps.map((x) => (x.key === keys[i] ? { ...x, error: msg } : x)));
      }
    }
    if (ids.length) {
      try {
        const cat = category !== undefined ? category : categories ? chosenCategory : undefined;
        const res = await privateRequest({ url: `hr/${uploadUrl}`, method: "POST", data: { uploadIds: ids, ...(cat !== undefined ? { category: cat || null } : {}) }, language });
        // The server does not store a file whose exact content is already on this record - say so
        // instead of reporting it uploaded.
        const dups = ((res.data as { duplicates?: { name: string; existingName: string }[] })?.duplicates || []) as { name: string; existingName: string }[];
        const added = ids.length - dups.length;
        if (dups.length) setProblems((p) => [...p, ...dups.map((d) => translate(`"${d.name}" is already attached here (as "${d.existingName}") - not added again.`, `"${d.name}" مرفق هنا بالفعل (باسم "${d.existingName}") - لم يُضف مرة أخرى.`))]);
        if (added > 0) toast(added > 1 ? translate(`${added} documents uploaded`, `تم رفع ${added} مستندات`) : translate("Document uploaded", "تم رفع المستند"));
        setPending((ps) => ps.filter((x) => x.error));
        await load();
        onUploaded?.();
        changed();
      } catch (e) {
        // Shown on every file of this batch - nothing was attached.
        const msg = (e as Error).message || translate("The upload failed.", "فشل الرفع.");
        setPending((ps) => ps.map((x) => (x.error ? x : { ...x, error: msg })));
        failed = true;
      }
    }
    if (failed) toast(translate("Some files were not uploaded - see the reasons in the list.", "لم يُرفع بعض الملفات - راجع الأسباب في القائمة."));
  }

  async function replace(row: FileRow, file: File) {
    const bad = checkFile(file, translate, { csv: allowCsv });
    if (bad) return setProblems([bad]);
    setProblems([]);
    setBusyRow(row._id);
    try {
      const id = await stageFile(privateRequest, file, language, () => undefined);
      await privateRequest({ url: `hr/files/${row._id}/replace`, method: "POST", data: { uploadIds: [id] }, language });
      toast(translate("Document replaced", "تم استبدال المستند"));
      await load();
      changed();
    } catch (e) {
      setProblems([(e as Error).message || translate("The replacement failed.", "فشل الاستبدال.")]);
    } finally {
      setBusyRow(null);
    }
  }

  async function remove(row: FileRow) {
    setBusyRow(row._id);
    try {
      await privateRequest({ url: `hr/files/${row._id}`, method: "DELETE", language });
      toast(translate("Document removed", "تم حذف المستند"));
      setConfirmDelete(null);
      await load();
      changed();
    } catch (e) {
      setProblems([(e as Error).message || translate("The document could not be removed.", "تعذر حذف المستند.")]);
    } finally {
      setBusyRow(null);
    }
  }

  async function openPreview(row: FileRow) {
    setBusyRow(row._id);
    try {
      const res = (await privateRequest({ url: `hr/files/download/${row._id}`, params: { inline: 1 }, language, responseType: "blob" })) as { blob: Blob };
      setPreview({ row, url: URL.createObjectURL(res.blob) });
    } catch (e) {
      toast((e as Error).message || translate("Could not open the document.", "تعذر فتح المستند."));
    } finally {
      setBusyRow(null);
    }
  }
  const download = (f: FileRow) => privateRequest({ url: `hr/files/download/${f._id}`, language, download: true, filename: f.originalName }).catch((e) => toast((e as Error).message));

  const catLabel = (v?: string | null) => categories?.find((c) => c.value === (v || ""))?.label;
  const groups = categories && files ? categories.map((c) => ({ c, rows: files.filter((f) => (f.category || "") === c.value) })).filter((g) => g.rows.length) : null;

  const row = (f: FileRow) => {
    const k = kindOf(f.originalName, f.contentType);
    return (
      <div className="docrow" key={f._id} data-testid="hr-file-row">
        <span className={`docicon ${k}`} aria-hidden>
          {ICON_LABEL[k]}
        </span>
        <span className="docmeta">
          <b dir="auto" className="docname" title={f.originalName}>
            {f.originalName}
          </b>
          <span className="sub">
            <span data-testid="hr-file-type">{typeLabel(f.originalName, f.contentType)}</span> · {sizeLabel(f.size)} · {dayjs(f.createdAt).format("DD MMM YYYY HH:mm")}
            {f.uploadedBy?.name ? ` · ${f.uploadedBy.name}` : ""}
          </span>
        </span>
        <span className="docacts">
          {canPreview(f.originalName, f.contentType) && (
            <button className="btn sm" disabled={busyRow === f._id} onClick={() => openPreview(f)} data-testid="hr-file-view">
              {translate("Preview", "معاينة")}
            </button>
          )}
          <button className="btn sm" onClick={() => download(f)} data-testid="hr-file-download">
            {translate("Download", "تنزيل")}
          </button>
          {f.canManage && (
            <>
              <button
                className="btn sm"
                disabled={busyRow === f._id}
                onClick={() => {
                  replaceTarget.current = f;
                  replaceInput.current?.click();
                }}
                data-testid="hr-file-replace"
              >
                {busyRow === f._id ? translate("Working...", "جارٍ...") : translate("Replace", "استبدال")}
              </button>
              {confirmDelete === f._id ? (
                <button className="btn sm danger" disabled={busyRow === f._id} onClick={() => remove(f)} data-testid="hr-file-delete-confirm">
                  {translate("Click again to remove", "اضغط مرة أخرى للحذف")}
                </button>
              ) : (
                <button className="btn sm danger" onClick={() => setConfirmDelete(f._id)} data-testid="hr-file-delete">
                  {translate("Remove", "حذف")}
                </button>
              )}
            </>
          )}
        </span>
      </div>
    );
  };

  return (
    <div className="sect docbox" data-testid={testId}>
      {title && <h4>{title}</h4>}
      {hint && <div className="sub">{hint}</div>}
      {legacyNote && (
        <div className="legacy" data-testid="hr-file-legacy">
          <b>{translate("Recorded before uploads:", "مُسجَّل قبل الرفع:")}</b> <span dir="auto">{legacyNote}</span>
        </div>
      )}
      {error && <div className="warnline">{error}</div>}
      {files && !files.length && !error && !pending.length && <div className="sub">{emptyText}</div>}
      {groups
        ? groups.map((g) => (
            <div key={g.c.value} className="docgroup">
              <div className="docgroup-title">{g.c.label}</div>
              {g.rows.map(row)}
            </div>
          ))
        : files?.map(row)}
      {pending.map((p) => (
        <div className="docrow" key={p.key} data-testid="hr-file-pending">
          <span className={`docicon ${kindOf(p.name)}`} aria-hidden>
            {ICON_LABEL[kindOf(p.name)]}
          </span>
          <span className="docmeta">
            <b dir="auto" className="docname">
              {p.name}
            </b>
            {p.error ? (
              <span className="warnline" data-testid="hr-file-error">
                {p.error}
              </span>
            ) : (
              <span className="docprogress" role="progressbar" aria-valuenow={Math.round(p.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${Math.max(4, Math.round(p.progress * 100))}%` }} />
              </span>
            )}
          </span>
          {p.error && (
            <span className="docacts">
              <button className="btn sm" onClick={() => setPending((ps) => ps.filter((x) => x.key !== p.key))}>
                {translate("Dismiss", "إخفاء")}
              </button>
            </span>
          )}
        </div>
      ))}
      {problems.map((m, i) => (
        <div className="warnline" key={i} data-testid="hr-file-problem">
          {m}
        </div>
      ))}
      {canUpload && uploadUrl && (
        <>
          {categories && (
            <label className="lbl doccat">
              {translate("Document type", "نوع المستند")}
              <select value={chosenCategory} onChange={(e) => setChosenCategory(e.target.value)} data-testid="hr-file-category">
                {uploadable?.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div
            className={`dropzone${drag ? " over" : ""}${uploading ? " busy" : ""}`}
            role="button"
            tabIndex={0}
            onClick={() => !uploading && input.current?.click()}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && !uploading && input.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              if (!uploading) upload(Array.from(e.dataTransfer.files || []));
            }}
            data-testid="hr-file-dropzone"
          >
            <b>{uploading ? translate("Uploading...", "جارٍ الرفع...") : translate("Drop files here or click to choose", "اسحب الملفات هنا أو اضغط للاختيار")}</b>
            <span className="sub">
              {translate(
                `${typesLabel(allowCsv)}, up to ${MAX_FILE_MB} MB each. Stored privately.`,
                `${allowCsv ? "PDF أو JPG أو PNG أو WebP أو CSV أو Word (.docx) أو Excel (.xlsx)" : "PDF أو JPG أو PNG أو WebP أو Word (.docx) أو Excel (.xlsx)"}، حتى ${MAX_FILE_MB} ميجابايت لكل ملف. تُحفظ بشكل خاص.`
              )}
              {catLabel(chosenCategory) ? ` ${translate("Filed as:", "تُحفظ كـ:")} ${catLabel(chosenCategory)}` : ""}
            </span>
          </div>
          <input
            ref={input}
            type="file"
            multiple
            accept={acceptFor(allowCsv)}
            hidden
            onChange={(e) => {
              const list = Array.from(e.target.files || []);
              e.target.value = "";
              upload(list);
            }}
            data-testid="hr-file-upload"
          />
        </>
      )}
      <input
        ref={replaceInput}
        type="file"
        accept={acceptFor(allowCsv)}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file && replaceTarget.current) replace(replaceTarget.current, file);
        }}
        data-testid="hr-file-replace-input"
      />
      {/* Escape closes ONLY the preview. Every open Mantine dialog listens for Escape on the window
          and skips events whose target carries data-mantine-stop-propagation - so the preview's
          content is a focused wrapper with that attribute, which closes the preview itself and
          leaves the record dialog underneath open. */}
      <MModal opened={!!preview} onClose={() => setPreview(null)} closeOnEscape={false} size="xl" title={<span dir="auto">{preview?.row.originalName}</span>} centered>
        {preview && (
          <div
            data-mantine-stop-propagation="true"
            data-autofocus
            tabIndex={-1}
            style={{ outline: "none" }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setPreview(null);
              }
            }}
          >
            {kindOf(preview.row.originalName, preview.row.contentType) === "img" ? (
              <img src={preview.url} alt={preview.row.originalName} style={{ maxWidth: "100%", maxHeight: "75vh", display: "block", margin: "0 auto" }} data-testid="hr-file-preview-img" />
            ) : (
              <iframe src={preview.url} title={preview.row.originalName} style={{ width: "100%", height: "75vh", border: 0 }} data-testid="hr-file-preview-pdf" />
            )}
          </div>
        )}
      </MModal>
    </div>
  );
}
