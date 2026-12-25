import { CommercialProject, CommercialRevision, EngineeringStatus } from "@/types/commercial";

/** The API's `state` first; a project saved before B-04 is judged from its current revision. */
export const engineeringStatusOf = (project: CommercialProject, revision: CommercialRevision | null): EngineeringStatus =>
  project.state?.engineeringStatus || project.engineeringStatus || (revision && revision.engineeringMode !== "basic" ? "Complete" : "Not started");

/** No engineering calculation behind the figures yet (no revision, or one built from typed lines). */
export const hasNoEngineering = (revision: CommercialRevision | null) => !revision || revision.engineeringMode === "basic";

export const ENGINEERING_STATUS: Record<EngineeringStatus, { color: string; en: string; ar: string }> = {
  "Not started": { color: "gray", en: "Not started", ar: "لم تبدأ" },
  "In progress": { color: "blue", en: "In progress", ar: "قيد التنفيذ" },
  Complete: { color: "teal", en: "Complete", ar: "مكتملة" },
  "Not needed": { color: "grape", en: "Not needed", ar: "غير مطلوبة" },
};
