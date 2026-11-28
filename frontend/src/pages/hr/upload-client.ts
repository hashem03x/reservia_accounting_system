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

export type FileKindIcon = "pdf" | "img" | "doc" | "xls" | "file";

export function kindOf(name: string, contentType?: string): FileKindIcon {
  const ext = name.split(".").pop()?.toLowerCase() || "";
  if (contentType === "application/pdf" || ext === "pdf") return "pdf";
  if ((contentType || "").startsWith("image/") || ["jpg", "jpeg", "png", "webp"].includes(ext)) return "img";
  if (ext === "docx" || (contentType || "").includes("wordprocessingml")) return "doc";
  if (ext === "xlsx" || (contentType || "").includes("spreadsheetml")) return "xls";
  return "file";
}

export const canPreview = (name: string, contentType?: string) => ["pdf", "img"].includes(kindOf(name, contentType));

export const sizeLabel = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** A reason the file cannot be uploaded (checked again, by content, on the server) - or null. */
export function checkFile(file: File, translate: (en: string, ar: string) => string): string | null {
  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  if (!file.size) return translate(`"${file.name}" is empty.`, `"${file.name}" فارغ.`);
  if (!EXTENSIONS.includes(ext)) return translate(`"${file.name}": only PDF, JPG, PNG, WebP, Word (.docx) or Excel (.xlsx) files can be uploaded.`, `"${file.name}": يمكن رفع ملفات PDF أو JPG أو PNG أو WebP أو Word (.docx) أو Excel (.xlsx) فقط.`);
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
