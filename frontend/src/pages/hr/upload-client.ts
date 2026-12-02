import type { ApiRequestOptions } from "@/types/api";
import type { Language } from "@/types/language";

// Client side of the HR document uploads. Files go to the server as staged uploads - chunks under the
// hosting request-size limit (the backend runs on Vercel, ~4.5 MB per request) - so the whole 10 MB
// allowance works in production, with real progress. Backend: services/files/stagedUploadService.js
// (POST /hr/uploads, PUT /hr/uploads/:id/chunks/:n). Nothing is attached to a record here: the caller
// names the returned upload ids when attaching (POST /hr/files/:kind/:id { uploadIds, category }).

export const MAX_FILE_MB = 10;
export const ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.docx,.xlsx,application/pdf,image/jpeg,image/png,image/webp";
const EXTENSIONS = ["pdf", "jpg", "jpeg", "png", "webp", "docx", "xlsx"];
// CSV (2 Dec 2026): site visits and expense claims only - the server allows it for those two record
// types alone (attachmentService.js OWNERS allowCsv), so every other HR record keeps its earlier types.
const CSV_ACCEPT = ".csv,text/csv";
export const acceptFor = (csv?: boolean) => (csv ? `${ACCEPT},${CSV_ACCEPT}` : ACCEPT);
export const typesLabel = (csv?: boolean) => (csv ? "PDF, JPG, PNG, WebP, CSV, Word (.docx) or Excel (.xlsx)" : "PDF, JPG, PNG, WebP, Word (.docx) or Excel (.xlsx)");
const typesLabelAr = (csv?: boolean) => (csv ? "PDF أو JPG أو PNG أو WebP أو CSV أو Word (.docx) أو Excel (.xlsx)" : "PDF أو JPG أو PNG أو WebP أو Word (.docx) أو Excel (.xlsx)");

export type FileKindIcon = "pdf" | "img" | "doc" | "xls" | "csv" | "file";

export function kindOf(name: string, contentType?: string): FileKindIcon {
  const ext = name.split(".").pop()?.toLowerCase() || "";
  if (contentType === "application/pdf" || ext === "pdf") return "pdf";
  if ((contentType || "").startsWith("image/") || ["jpg", "jpeg", "png", "webp"].includes(ext)) return "img";
  if (ext === "docx" || (contentType || "").includes("wordprocessingml")) return "doc";
  if (ext === "xlsx" || (contentType || "").includes("spreadsheetml")) return "xls";
  if (ext === "csv" || contentType === "text/csv") return "csv";
  return "file";
}

/** The file's type as shown to people: "PDF", "JPG", "PNG", "WEBP", "CSV", "DOCX", "XLSX". */
export function typeLabel(name: string, contentType?: string): string {
  const ext = name.includes(".") ? name.split(".").pop()?.toUpperCase() || "" : "";
  if (ext && ext.length <= 5) return ext === "JPEG" ? "JPG" : ext;
  const byType: Record<string, string> = { "application/pdf": "PDF", "image/jpeg": "JPG", "image/png": "PNG", "image/webp": "WEBP", "text/csv": "CSV" };
  return byType[contentType || ""] || "FILE";
}

export const canPreview = (name: string, contentType?: string) => ["pdf", "img"].includes(kindOf(name, contentType));

export const sizeLabel = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** A reason the file cannot be uploaded (checked again, by content, on the server) - or null. */
export function checkFile(file: File, translate: (en: string, ar: string) => string, { csv = false }: { csv?: boolean } = {}): string | null {
  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  if (!file.size) return translate(`"${file.name}" is empty.`, `"${file.name}" فارغ.`);
  if (!EXTENSIONS.includes(ext) && !(csv && ext === "csv")) return translate(`"${file.name}": only ${typesLabel(csv)} files can be uploaded.`, `"${file.name}": يمكن رفع ملفات ${typesLabelAr(csv)} فقط.`);
  if (file.size > MAX_FILE_MB * 1048576) return translate(`"${file.name}" is ${sizeLabel(file.size)} - the limit is ${MAX_FILE_MB} MB.`, `"${file.name}" حجمه ${sizeLabel(file.size)} - الحد الأقصى ${MAX_FILE_MB} ميجابايت.`);
  return null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Request = (o: ApiRequestOptions) => Promise<any>;

/** Uploads one file in chunks; resolves its staged upload id. `onProgress` gets 0..1. */
export async function stageFile(request: Request, file: File, language: Language, onProgress: (p: number) => void): Promise<string> {
  const start = (await request({ url: "hr/uploads", method: "POST", data: { name: file.name, size: file.size, type: file.type }, language })).data as { uploadId: string; chunkBytes: number; chunks: number };
  try {
    for (let i = 0; i < start.chunks; i += 1) {
      const blob = file.slice(i * start.chunkBytes, Math.min(file.size, (i + 1) * start.chunkBytes));
      // eslint-disable-next-line no-await-in-loop
      await request({ url: `hr/uploads/${start.uploadId}/chunks/${i}`, method: "PUT", data: blob, language });
      onProgress((i + 1) / start.chunks);
    }
  } catch (e) {
    await request({ url: `hr/uploads/${start.uploadId}`, method: "DELETE", language }).catch(() => undefined);
    throw e;
  }
  return start.uploadId;
}

/**
 * Stages the files and attaches them to a record that was just created (POST /hr/<attachUrl>).
 * `onProgress(done, total)` reports whole files. Resolves the reasons of any file that could not be
 * attached (an empty list when all were).
 */
export async function attachFiles(
  request: Request,
  attachUrl: string,
  files: File[],
  language: Language,
  { category, onProgress }: { category?: string | null; onProgress?: (done: number, total: number) => void } = {}
): Promise<string[]> {
  const ids: string[] = [];
  const problems: string[] = [];
  for (let i = 0; i < files.length; i += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      ids.push(await stageFile(request, files[i], language, (p) => onProgress?.(i + p, files.length)));
    } catch (e) {
      problems.push(`"${files[i].name}": ${(e as Error).message || "upload failed"}`);
    }
  }
  if (ids.length) {
    try {
      await request({ url: `hr/${attachUrl}`, method: "POST", data: { uploadIds: ids, ...(category !== undefined ? { category } : {}) }, language });
    } catch (e) {
      problems.push((e as Error).message || "The files could not be attached.");
    }
  }
  onProgress?.(files.length, files.length);
  return problems;
}
