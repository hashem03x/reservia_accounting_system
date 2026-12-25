import { useState } from "react";
import { Badge, Button, Menu, Textarea } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import Modal from "@/components/ui/modal";
import { CategoryDetail, CommercialProject, CommercialRevision, CommercialRole, EngineeringStatus, ProjectState } from "@/types/commercial";
import { canEdit, projectTabAccess } from "../../../_shared/dealEnginePermissions";
import { sizeText } from "../../../_shared/categories";
import { ENGINEERING_STATUS as STATUS, engineeringStatusOf } from "../../../_shared/engineeringStatus";

const STAGES: Record<ProjectState["stage"], string> = { Basic: "أساسي", "BOQ in progress": "إعداد جدول الكميات", "Ready for pricing": "جاهز للتسعير", Approval: "الموافقة", Released: "تم الإصدار" };

/** B-04 / B-05: project status, engineering status (with its change action), stage and size. */
export default function ProjectStatusBar({ project, revision, categories, onChanged }: { project: CommercialProject; revision: CommercialRevision | null; categories?: CategoryDetail[]; onChanged: () => void }) {
  const { translate, language } = useLanguage();
  const { systems } = useSystemAccess();
  const role = (systems?.COMMERCIAL?.role || "") as CommercialRole | "";
  const roles = role ? [role as CommercialRole] : [];
  const canChange = !project.archived && canEdit(projectTabAccess(roles, "engineeringInputDesign"));
  // Only an engineer or the MD may say engineering is not needed (the API enforces it).
  const canSkip = role === "md" || role === "technical";
  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });
  const [reasonOpen, setReasonOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const current = engineeringStatusOf(project, revision);
  const stage = project.state?.stage;

  function change(status: EngineeringStatus, why?: string) {
    handleRequest(language, setLoading, setError, async () => {
      await privateRequest({ url: `commercial/projects/${project._id}/engineering-status`, method: "PATCH", data: { status, ...(why ? { reason: why } : {}) }, language });
      setReasonOpen(false);
      onChanged();
    });
  }

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 text-sm" data-testid="project-status-bar">
      <Badge variant="light" color={project.outcome === "Won" ? "teal" : project.outcome === "Lost" ? "red" : "gray"}>
        {project.outcome === "Won" ? translate("Won", "رابح") : project.outcome === "Lost" ? translate("Lost", "خاسر") : translate("Open", "مفتوح")}
      </Badge>
      <Badge variant="light" color={STATUS[current].color} data-testid="engineering-status">
        {translate("Engineering", "الهندسة")}: {translate(STATUS[current].en, STATUS[current].ar)}
      </Badge>
      {canChange && (
        <Menu withinPortal>
          <Menu.Target>
            <Button size="compact-xs" variant="subtle" loading={loading && !reasonOpen} data-testid="engineering-status-change">
              {translate("Change", "تغيير")}
            </Button>
          </Menu.Target>
          <Menu.Dropdown>
            {(Object.keys(STATUS) as EngineeringStatus[])
              .filter((s) => s !== current && (s !== "Not needed" || canSkip))
              .map((s) => (
                <Menu.Item key={s} onClick={() => (s === "Not needed" ? (setReason(""), setMissing(false), setError(""), setReasonOpen(true)) : change(s))} data-testid={`engineering-status-${s}`}>
                  {translate(STATUS[s].en, STATUS[s].ar)}
                </Menu.Item>
              ))}
          </Menu.Dropdown>
        </Menu>
      )}
      {stage && (
        <Badge variant="outline" color="gray" data-testid="project-stage">
          {translate(stage, STAGES[stage] || stage)}
        </Badge>
      )}
      <span className="text-gray-600" data-testid="project-size">{sizeText(project, translate, categories)}</span>
      {current === "Not needed" && project.engineeringStatusReason && <span className="text-xs text-gray-500">{project.engineeringStatusReason}</span>}
      {error && !reasonOpen && <span className="text-xs text-red-600">{error}</span>}
      <Modal opened={reasonOpen} onClose={() => setReasonOpen(false)} title={translate("Engineering not needed", "الهندسة غير مطلوبة")}>
        <div className="flex flex-col gap-3">
          <Textarea label={translate("Reason", "السبب")} value={reason} maxLength={500} required autosize minRows={2} error={missing ? translate("Give the reason.", "اذكر السبب.") : undefined} onChange={(e) => setReason(e.currentTarget.value)} data-testid="engineering-status-reason" />
          {error && <p className="text-sm text-red-600">{error}</p>}
          <Button color="teal" loading={loading} onClick={() => (reason.trim() ? change("Not needed", reason.trim()) : setMissing(true))} data-testid="engineering-status-save">
            {translate("Save", "حفظ")}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
