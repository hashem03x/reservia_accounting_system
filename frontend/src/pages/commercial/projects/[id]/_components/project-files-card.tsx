import { useEffect, useState } from "react";
import { FileButton, Button } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import errorMessage from "@/utils/helpers/error-message";
import SectionCard from "@/components/ui/section-card";

type FileRow = { _id: string; originalName: string };

/** B-04: the client's files, kept with the project (quote files of BOQ lines are listed here too). */
export default function ProjectFilesCard({ projectId, readOnly }: { projectId: string; readOnly: boolean }) {
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [files, setFiles] = useState<FileRow[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const url = `commercial/projects/${projectId}/attachments`;

  useEffect(() => {
    Promise.resolve(privateRequest({ url, language }))
      .then((res) => setFiles(Array.isArray(res?.data) ? res.data : []))
      .catch((e) => setError(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  async function upload(chosen: File[]) {
    if (!chosen.length) return;
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      chosen.forEach((f) => form.append("files", f, f.name));
      const res = await privateRequest({ url, method: "POST", data: form, language });
      setFiles(res.data || []);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SectionCard title={translate("Client files", "ملفات العميل")}>
      <div className="flex flex-col items-start gap-2" data-testid="project-files">
        {files === null && !error && <p className="text-sm text-gray-500">{translate("Loading...", "جارٍ التحميل...")}</p>}
        {files?.length === 0 && <p className="text-sm text-gray-500">{translate("No files yet.", "لا توجد ملفات بعد.")}</p>}
        {(files || []).map((f) => (
          <button
            key={f._id}
            type="button"
            className="break-all text-start text-sm text-primary-600 underline"
            onClick={() => privateRequest({ url: `commercial/attachments/${f._id}/download`, download: true, filename: f.originalName, language }).catch((e) => setError(errorMessage(e)))}
          >
            {f.originalName}
          </button>
        ))}
        {!readOnly && (
          <FileButton multiple onChange={upload} accept="application/pdf,image/jpeg,image/png,image/webp">
            {(props) => (
              <Button {...props} size="xs" variant="light" loading={busy}>
                {translate("Add files", "إضافة ملفات")}
              </Button>
            )}
          </FileButton>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
      </div>
    </SectionCard>
  );
}
