import { useRef, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { MAX_FILE_MB, acceptFor, checkFile, kindOf, sizeLabel, typeLabel, typesLabel } from "./upload-client";

// Documents chosen while a NEW site visit or expense claim is being filled in (2 Dec 2026): the record
// does not exist yet, so the files are held here (validated now: type and the 10 MB limit) and
// attached right after the record is saved (upload-client.ts#attachFiles) - the same staged upload,
// server-side content checks and private storage as RecordFiles, which takes over once it exists.

type Category = { value: string; label: string };
const ICON_LABEL: Record<string, string> = { pdf: "PDF", img: "IMG", doc: "DOC", xls: "XLS", csv: "CSV", file: "FILE" };

export default function PendingFiles({
  files,
  onChange,
  category,
  onCategory,
  categories,
  allowCsv = false,
  title,
  hint,
  progress,
  testId,
}: {
  files: File[];
  onChange: (files: File[]) => void;
  category?: string;
  onCategory?: (value: string) => void;
  categories?: Category[];
  allowCsv?: boolean;
  title: string;
  hint?: string;
  /** While attaching after save: files done / total. */
  progress?: { done: number; total: number } | null;
  testId?: string;
}) {
  const { translate } = useLanguage();
  const input = useRef<HTMLInputElement>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const busy = !!progress;

  const add = (list: File[]) => {
    const bad = list.map((f) => checkFile(f, translate, { csv: allowCsv })).filter((x): x is string => !!x);
    const good = list.filter((f) => !checkFile(f, translate, { csv: allowCsv }) && !files.some((g) => g.name === f.name && g.size === f.size));
    setProblems(bad);
    if (good.length) onChange([...files, ...good]);
  };

  return (
    <div className="sect docbox" data-testid={testId}>
      <h4>{title}</h4>
      {hint && <div className="sub">{hint}</div>}
      {categories && onCategory && (
        <label className="lbl doccat">
          {translate("Document type", "نوع المستند")}
          <select value={category} onChange={(e) => onCategory(e.target.value)} disabled={busy} data-testid="hr-pending-category">
            {categories.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {files.map((f, i) => {
        const k = kindOf(f.name, f.type);
        return (
          <div className="docrow" key={`${f.name}-${f.size}-${i}`} data-testid="hr-pending-file">
            <span className={`docicon ${k}`} aria-hidden>
              {ICON_LABEL[k]}
            </span>
            <span className="docmeta">
              <b dir="auto" className="docname" title={f.name}>
                {f.name}
              </b>
              <span className="sub">
                {typeLabel(f.name, f.type)} · {sizeLabel(f.size)} · {translate("attached when you save", "يُرفق عند الحفظ")}
              </span>
            </span>
            {!busy && (
              <span className="docacts">
                <button className="btn sm danger" onClick={() => onChange(files.filter((_, j) => j !== i))} data-testid="hr-pending-remove">
                  {translate("Remove", "حذف")}
                </button>
              </span>
            )}
          </div>
        );
      })}
      {progress && (
        <span className="docprogress" role="progressbar" aria-valuenow={Math.round((progress.done / Math.max(1, progress.total)) * 100)} aria-valuemin={0} aria-valuemax={100} data-testid="hr-pending-progress">
          <span style={{ width: `${Math.max(4, Math.round((progress.done / Math.max(1, progress.total)) * 100))}%` }} />
        </span>
      )}
      {problems.map((m, i) => (
        <div className="warnline" key={i} data-testid="hr-file-problem">
          {m}
        </div>
      ))}
      {!busy && (
        <div
          className="dropzone"
          role="button"
          tabIndex={0}
          onClick={() => input.current?.click()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            add(Array.from(e.dataTransfer.files || []));
          }}
          data-testid="hr-pending-dropzone"
        >
          <b>{translate("Drop files here or click to choose", "اسحب الملفات هنا أو اضغط للاختيار")}</b>
          <span className="sub">{translate(`${typesLabel(allowCsv)}, up to ${MAX_FILE_MB} MB each. Uploaded when you save.`, `حتى ${MAX_FILE_MB} ميجابايت لكل ملف. تُرفع عند الحفظ.`)}</span>
        </div>
      )}
      <input
        ref={input}
        type="file"
        multiple
        accept={acceptFor(allowCsv)}
        hidden
        onChange={(e) => {
          const list = Array.from(e.target.files || []);
          e.target.value = "";
          add(list);
        }}
        data-testid="hr-pending-input"
      />
    </div>
  );
}
