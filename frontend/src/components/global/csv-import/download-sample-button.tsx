import { useState } from "react";
import { Button } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import { notifyError } from "@/utils/helpers/notifiers";
import { solidIcons } from "@/components/icons";

// "Download Sample CSV" (docs section "Download Sample CSV behavior") - reuses the exact same
// client-side file-download mechanism every report-export button already uses
// (apiRequest's `download`/`filename` handling), pointed at a module's own `GET .../sample`
// endpoint (built server-side with utils/exportToCsv.js, which already BOM-prefixes the file and
// sets the correct Content-Type/Content-Disposition).
// `label`/`errorMessage` (gap-fill, 23 Dec 2026): optional, default to the original CSV-only text so
// every existing caller is completely unaffected - lets the Contacts import wizard reuse this same
// button/download mechanism for its ADDITIONAL .xlsx template without this component lying about
// the file format it just downloaded.
export default function DownloadSampleButton({ url, filename, label, errorMessage }: { url: string; filename: string; label?: { en: string; ar: string }; errorMessage?: { en: string; ar: string } }) {
  const { language, translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [loading, setLoading] = useState(false);

  async function handleClick() {
    setLoading(true);
    try {
      await privateRequest({ url, download: true, filename, language });
    } catch {
      notifyError({ language, message: translate(errorMessage?.en || "Could not download the sample CSV.", errorMessage?.ar || "تعذر تحميل نموذج CSV.") });
    } finally {
      setLoading(false);
    }
  }

  return (
    <Button variant="light" color="gray" leftSection={<solidIcons.Download />} onClick={handleClick} loading={loading}>
      {translate(label?.en || "Download Sample CSV", label?.ar || "تحميل نموذج CSV")}
    </Button>
  );
}
