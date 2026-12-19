import { useEffect, useState } from "react";
import { Button, Checkbox } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import Modal from "@/components/ui/modal";
import ErrorAlert from "@/components/ui/error-alert";
import LoadingSection from "@/components/ui/sections/loading";
import { failureMessage } from "@/components/global/workflow/workflow-labels";
import { WorkflowMigrationRow } from "@/types/workflow";

/**
 * Moves chosen open documents from earlier versions to this one. The server first says, without
 * changing anything, where each document would continue; nothing is moved unless it is selected here.
 */
export default function MigrateDialog({ definitionId, version, opened, onClose, onDone }: { definitionId: string; version: number; opened: boolean; onClose: () => void; onDone: () => void }) {
  const { language, translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [rows, setRows] = useState<WorkflowMigrationRow[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [moved, setMoved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const request = (data: { instanceIds?: string[]; dryRun: boolean }) => privateRequest({ url: `workflow/definitions/${definitionId}/migrate`, method: "POST", data, language });

  useEffect(() => {
    if (!opened) return;
    setRows(null);
    setChosen([]);
    setMoved(false);
    setError("");
    request({ dryRun: true })
      .then((res) => setRows(res.data || []))
      .catch((err) => setError(failureMessage(err, language)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, definitionId]);

  async function move() {
    setBusy(true);
    setError("");
    try {
      const res = await request({ instanceIds: chosen, dryRun: false });
      setRows(res.data || []);
      setMoved(true);
    } catch (err) {
      setError(failureMessage(err, language));
    } finally {
      setBusy(false);
    }
  }

  const movable = (rows || []).filter((r) => r.toStage && !r.error);

  return (
    <Modal opened={opened} onClose={() => (moved ? onDone() : !busy && onClose())} title={translate(`Move documents to version ${version}`, `نقل مستندات إلى الإصدار ${version}`)} size="lg">
      <div className="flex flex-col gap-4" data-testid="workflow-migrate-dialog">
        <p className="text-sm text-ink-secondary">
          {translate("A document continues at the stage with the same identity in the new version. Its data and its history are kept.", "يستكمل المستند من المرحلة المقابلة في الإصدار الجديد مع الاحتفاظ ببياناته وسجله.")}
        </p>
        {error && <ErrorAlert error={error} radius="sm" />}
        {!rows && !error && <LoadingSection variant="inline" />}
        {rows && !rows.length && <p className="text-sm text-ink-muted">{translate("No open documents on earlier versions.", "لا توجد مستندات جارية على إصدارات سابقة.")}</p>}
        {rows && rows.length > 0 && (
          <>
            {!moved && movable.length > 1 && (
              <Checkbox label={translate("Select all", "تحديد الكل")} checked={chosen.length === movable.length} indeterminate={chosen.length > 0 && chosen.length < movable.length} onChange={(e) => setChosen(e.currentTarget.checked ? movable.map((r) => r._id) : [])} />
            )}
            <ul className="flex max-h-80 flex-col divide-y divide-line overflow-y-auto rounded-md border border-line">
              {rows.map((r) => (
                <li key={r._id} className="flex items-start gap-3 px-3 py-2 text-sm">
                  {!moved && <Checkbox mt={2} aria-label={r.number} checked={chosen.includes(r._id)} disabled={!r.toStage || !!r.error} onChange={(e) => setChosen((list) => (e.currentTarget.checked ? [...list, r._id] : list.filter((x) => x !== r._id)))} />}
                  <span className="min-w-0">
                    <span className="block font-medium text-ink">
                      {r.number} <span className="text-xs font-normal text-ink-muted">v{r.fromVersion}</span>
                    </span>
                    <span className="block text-xs text-ink-muted">
                      {r.fromStage} {translate("to", "إلى")} {r.toStage || "-"}
                      {moved && r.moved ? ` · ${translate("moved", "تم النقل")}` : ""}
                    </span>
                    {r.error && <span className="block text-xs text-[var(--mantine-color-red-light-color)]">{r.error}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="default" onClick={moved ? onDone : onClose} disabled={busy}>
            {translate("Close", "إغلاق")}
          </Button>
          {!moved && rows && rows.length > 0 && (
            <Button color="teal" onClick={move} loading={busy} disabled={!chosen.length} data-testid="workflow-migrate-confirm">
              {translate(`Move ${chosen.length} document(s)`, `نقل ${chosen.length} مستند`)}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
