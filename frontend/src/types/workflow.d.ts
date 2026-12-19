import { Role } from "@/types/user";
import { Attachment } from "@/types/attachment";

// Workflow Management - the shapes served by /api/v1/workflow and /api/v1/notifications.

export type WorkflowModuleKey = "expense" | "salesOrder" | "purchaseOrder" | "purchaseInvoice" | "journalEntry";
export type Bilingual = { en: string; ar: string };

/** The per-stage permission matrix. */
export type WorkflowPermission = "view" | "edit" | "park" | "complete" | "approve" | "reject" | "return" | "post" | "reassign";
/** What a user can do to a document now. */
export type WorkflowAction = Exclude<WorkflowPermission, "view"> | "resume" | "cancel";
export type WorkflowStatus = "active" | "parked" | "returned" | "rejected" | "posted" | "cancelled";
export type WorkflowStageState = "pending" | "current" | "completed" | "returned" | "rejected";

export type WorkflowPerson = { _id: string; name: string | null } | null;
export type WorkflowStageLabel = { code: string; name: string; nameAr?: string };
export type WorkflowResponsible = { kind: "role"; role: Role } | { kind: "user"; user: string; name: string | null };

export type WorkflowRequiredField = { key: string; label: Bilingual };

export type WorkflowSummary = {
  partyName: string | null;
  projectLabel: string | null;
  amount: number | null;
  currency: string | null;
  date: string | null;
  reference: string | null;
};

// ---- Administration -------------------------------------------------------------------------------

export type WorkflowAccess = {
  kind: "role" | "user";
  role?: Role | null;
  user?: { _id: string; name: string; email: string; role: Role } | string | null;
  actions: WorkflowPermission[];
};

export type WorkflowStage = {
  code: string;
  name: string;
  nameAr: string;
  description: string;
  access: WorkflowAccess[];
  requiredFields: string[];
  approvalRequired: boolean;
  allowEditing: boolean;
  allowParking: boolean;
  allowRejecting: boolean;
  allowReturning: boolean;
  blockCreator: boolean;
  isPosting: boolean;
  nextStage: string | null;
  rejectTo: string | null;
};

export type WorkflowVersionStatus = "draft" | "active" | "inactive";

export type WorkflowDefinition = {
  _id: string;
  module: WorkflowModuleKey;
  name: string;
  description: string;
  version: number;
  status: WorkflowVersionStatus;
  stages: WorkflowStage[];
  activatedAt: string | null;
  updatedAt: string;
};

export type WorkflowIssue = { stage: string | null; message: string };

export type WorkflowDefinitionDetail = {
  definition: WorkflowDefinition;
  openDocuments: number;
  openOnOtherVersions: number;
  check: { errors: WorkflowIssue[]; warnings: WorkflowIssue[] };
};

export type WorkflowVersionRow = {
  _id: string;
  name: string;
  version: number;
  status: WorkflowVersionStatus;
  stageCount: number;
  updatedAt: string;
  updatedBy: string | null;
  activatedAt: string | null;
  openDocuments: number;
  closedDocuments: number;
};

export type WorkflowModuleConfig = {
  key: WorkflowModuleKey;
  label: Bilingual;
  singular: Bilingual;
  postsToLedger: boolean;
  fields: { key: string; label: Bilingual }[];
  active: WorkflowVersionRow | null;
  versions: WorkflowVersionRow[];
};

export type WorkflowModulesPayload = { modules: WorkflowModuleConfig[]; roles: Role[]; actions: WorkflowPermission[] };
export type WorkflowUser = { _id: string; name: string; email: string; role: Role };

export type WorkflowMigrationRow = {
  _id: string;
  number: string;
  fromVersion: number;
  fromStage: string;
  toStage: string | null;
  moved?: boolean;
  error?: string;
};

// ---- Documents ------------------------------------------------------------------------------------

export type WorkflowEntryPoint = {
  active: boolean;
  version?: number;
  activatedAt?: string;
  stage?: WorkflowStageLabel & { requiredFields: WorkflowRequiredField[] };
  canStart?: boolean;
  canPark?: boolean;
  canComplete?: boolean;
};
export type WorkflowEntryPoints = Record<WorkflowModuleKey, WorkflowEntryPoint>;

export type WorkflowSection = "pending" | "role" | "parked" | "approval" | "completed" | "returned" | "posted" | "all";

export type WorkflowDashboardSummary = {
  counts: Record<Exclude<WorkflowSection, "all">, number>;
  stages: string[];
  modules: { key: WorkflowModuleKey; label: Bilingual; singular: Bilingual }[];
};

export type WorkflowRow = {
  _id: string;
  number: string;
  module: WorkflowModuleKey;
  documentId: string | null;
  documentNumber: string | null;
  summary: WorkflowSummary;
  status: WorkflowStatus;
  revision: number;
  stage: WorkflowStageLabel & { approvalRequired: boolean; isPosting: boolean };
  responsible: WorkflowResponsible[];
  assignee: WorkflowPerson;
  createdBy: WorkflowPerson;
  stageEnteredAt: string;
  startedAt: string;
  lastActivityAt: string;
  postedAt: string | null;
  actions: WorkflowAction[];
};

export type WorkflowTimelineStage = WorkflowStageLabel & {
  description: string;
  approvalRequired: boolean;
  isPosting: boolean;
  requiredFields: WorkflowRequiredField[];
  responsible: WorkflowResponsible[];
  state: WorkflowStageState;
  enteredAt: string | null;
  finishedAt: string | null;
  by: WorkflowPerson;
  action: string | null;
  comment: string | null;
  canViewHistory: boolean;
};

export type WorkflowCellType = "text" | "number" | "money" | "amount" | "date" | "i18n";
export type WorkflowField = { key: string; label: Bilingual; value: unknown; type: WorkflowCellType };

export type WorkflowDocument = {
  _id: string;
  number: string;
  module: WorkflowModuleKey;
  moduleInfo: { key: WorkflowModuleKey; label: Bilingual; singular: Bilingual; postsToLedger: boolean };
  definition: { _id: string; name: string; version: number };
  status: WorkflowStatus;
  revision: number;
  summary: WorkflowSummary;
  documentType: string;
  documentId: string | null;
  documentNumber: string | null;
  journalEntries: string[];
  currentStage: string;
  stageEnteredAt: string;
  startedAt: string;
  lastActivityAt: string;
  createdBy: WorkflowPerson;
  assignee: WorkflowPerson;
  parkedBy: WorkflowPerson;
  parkedAt: string | null;
  postedBy: WorkflowPerson;
  postedAt: string | null;
  lastPostError: { message: string; at?: string } | null;
  stages: WorkflowTimelineStage[];
  fields: WorkflowField[];
  lines: { columns: { key: string; label: Bilingual; type: WorkflowCellType }[]; rows: Record<string, unknown>[] } | null;
  // The module's own payload (what its create endpoint takes) and the records it refers to; each
  // form knows its own shape.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: Record<string, any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  refs: Record<string, any>;
  actions: WorkflowAction[];
  blocked: string[];
  returnTargets: WorkflowStageLabel[];
  rejectTarget: WorkflowStageLabel | null;
  assignable: { _id: string; name: string }[];
  attachments: Attachment[];
};

export type WorkflowHistoryRow = {
  _id: string;
  action: string;
  fromStage: string | null;
  fromStageName?: string | null;
  toStage: string | null;
  toStageName?: string | null;
  performedByName?: string | null;
  performedByRole?: string | null;
  comment?: string | null;
  metadata?: Record<string, unknown> | null;
  at: string;
};

export type AppNotification = {
  _id: string;
  type: string;
  titleEn: string;
  titleAr: string;
  bodyEn: string;
  bodyAr: string;
  entity: string;
  entityId: string;
  readAt: string | null;
  createdAt: string;
};
