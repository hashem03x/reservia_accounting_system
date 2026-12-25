// Reservia CRM - mirrors backend/server/utils/crm/constants.js and
// backend/server/utils/crm/stageRules.js exactly, so the frontend's own copies of these
// vocabularies can never drift from what the API actually accepts/returns.

// bdm/commercial_director/sales_viewer/marketing added for the go-live Developer Pack's roles
// matrix (section 5.2/5.5) - md/admin/sales/technical are the original Developer Brief roles.
export type CrmRole = "md" | "admin" | "sales" | "technical" | "bdm" | "commercial_director" | "sales_viewer" | "marketing";

export type CrmStage = "new" | "contacted" | "qualified" | "site_survey" | "proposal_sent" | "negotiation" | "won" | "lost";

export const CRM_STAGES: CrmStage[] = ["new", "contacted", "qualified", "site_survey", "proposal_sent", "negotiation", "won", "lost"];

export type CrmSegment = "villa" | "compound" | "farm" | "oil_gas" | "factory" | "services" | "other" | "unknown";

export const CRM_SEGMENTS: CrmSegment[] = ["villa", "compound", "farm", "oil_gas", "factory", "services", "other", "unknown"];

// The seven segments offered on the lead FORM (acceptance report finding 4) - 'unknown' stays a
// valid, displayable value on a lead nobody has classified yet, but is never something a person
// actively picks from a dropdown.
export const CRM_FORM_SEGMENTS: CrmSegment[] = ["villa", "compound", "farm", "oil_gas", "factory", "services", "other"];

// 30 Nov 2026 (A2): the solar system type (backend utils/crm/constants.js SYSTEM_TYPES) - decides the
// Deal Engine category (Hybrid -> HYB) and carries to the Won deal and the ERP project. null = not set.
export type CrmSystemType = "on_grid" | "off_grid" | "hybrid";
export const CRM_SYSTEM_TYPES: CrmSystemType[] = ["on_grid", "off_grid", "hybrid"];

// Fixed marketing-source list (acceptance report finding 4; extended by Change Request 1, Feature
// 4: adds TikTok and splits Direct out of Organic) - mirrors backend/server/utils/crm/constants.js's
// SOURCES exactly. The Lead.source field itself stays free text server-side (so historical values
// never break), but every NEW/edited lead from the CRM's own "New Lead" form is constrained to
// this list.
export const CRM_SOURCES = ["Google Ads", "Meta Ads", "TikTok", "Organic", "Direct", "Referral", "WhatsApp Direct", "Other"] as const;
export type CrmSource = (typeof CRM_SOURCES)[number];

// The 27 official Egyptian governorates (acceptance report finding 4), English + Arabic - mirrors
// backend/server/utils/crm/constants.js's GOVERNORATES exactly.
export const CRM_GOVERNORATES: { en: string; ar: string }[] = [
  { en: "Cairo", ar: "القاهرة" },
  { en: "Giza", ar: "الجيزة" },
  { en: "Alexandria", ar: "الإسكندرية" },
  { en: "Dakahlia", ar: "الدقهلية" },
  { en: "Red Sea", ar: "البحر الأحمر" },
  { en: "Beheira", ar: "البحيرة" },
  { en: "Fayoum", ar: "الفيوم" },
  { en: "Gharbia", ar: "الغربية" },
  { en: "Ismailia", ar: "الإسماعيلية" },
  { en: "Menoufia", ar: "المنوفية" },
  { en: "Minya", ar: "المنيا" },
  { en: "Qalyubia", ar: "القليوبية" },
  { en: "New Valley", ar: "الوادي الجديد" },
  { en: "Suez", ar: "السويس" },
  { en: "Aswan", ar: "أسوان" },
  { en: "Assiut", ar: "أسيوط" },
  { en: "Beni Suef", ar: "بني سويف" },
  { en: "Port Said", ar: "بورسعيد" },
  { en: "Damietta", ar: "دمياط" },
  { en: "Sharqia", ar: "الشرقية" },
  { en: "South Sinai", ar: "جنوب سيناء" },
  { en: "Kafr El Sheikh", ar: "كفر الشيخ" },
  { en: "Matrouh", ar: "مطروح" },
  { en: "Luxor", ar: "الأقصر" },
  { en: "Qena", ar: "قنا" },
  { en: "North Sinai", ar: "شمال سيناء" },
  { en: "Sohag", ar: "سوهاج" },
];

export type CrmChannel =
  | "phone"
  | "walk_in"
  | "dealer"
  | "referral"
  | "event"
  | "outreach"
  | "email"
  | "whatsapp"
  | "web_form"
  | "landing_page"
  // Change Request 2: an ad platform's own lead form (Meta / TikTok / Google Ads).
  | "ad_lead_form";

export const CRM_CHANNELS: CrmChannel[] = ["phone", "walk_in", "dealer", "referral", "event", "outreach", "email", "whatsapp", "web_form", "landing_page", "ad_lead_form"];

export const CRM_LOST_REASONS = [
  "Price",
  "Chose a competitor",
  "Payback too long",
  "No roof or land space",
  "Financing not available",
  "Not the decision maker",
  "No response",
  "Not a fit (too small)",
  "Project postponed",
  "Other",
];

// Developer Note Rev 01, L1: "comment" - the lead form's internal Comments (author and date kept).
export type CrmActivityType = "note" | "call" | "email" | "survey" | "proposal" | "whatsapp_in" | "whatsapp_out" | "system" | "comment";

/** One attributable arrival (backend utils/crm/attribution.js) - first touch, last touch and history entries. */
export type CrmTouch = {
  channel: string | null;
  source: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmTerm: string | null;
  utmContent: string | null;
  gclid: string | null;
  gbraid: string | null;
  wbraid: string | null;
  fbclid: string | null;
  ttclid: string | null;
  campaign: string | null;
  adSetName: string | null;
  adName: string | null;
  landingPage: string | null;
  landingUrl: string | null;
  referrer: string | null;
  at: string | null;
};

/** CRM -> Commercial handoff state on a lead (backend services/crm/commercialHandoffService.js). */
export type CrmCommercialLink = {
  project: string | null;
  projectCode: string | null;
  dealNumber: string | null;
  proposalNumber: string | null;
  proposedErpProjectNumber: string | null;
  erpProjectNumber: string | null;
  syncStatus: "pending" | "synced" | "failed" | null;
  lastEvent: "proposal" | "won" | "lost" | null;
  lastSyncAt: string | null;
  lastError: string | null;
  attempts: number;
};

export type CrmLead = {
  firstTouch?: CrmTouch | null;
  lastTouch?: CrmTouch | null;
  attributionHistory?: CrmTouch[];
  commercial?: CrmCommercialLink | null;
  gclid?: string | null;
  gbraid?: string | null;
  wbraid?: string | null;
  fbclid?: string | null;
  ttclid?: string | null;
  referrer?: string | null;
  _id: string;
  refCode: string;
  name: string | null;
  phoneE164: string;
  segment: CrmSegment;
  systemType?: CrmSystemType | null;
  // DE-CR-CAT-01: the Deal Engine category (null = read from systemType) and the size of a non-PV one.
  category?: string | null;
  sizeValue?: number | null;
  governorate: string | null;
  source: string;
  channel: CrmChannel;
  partnerName: string | null;
  monthlyBillEgp: number | null;
  systemSizeKwp: number | null;
  // Developer Note Rev 01 (Part A M1 / L6): what the enquiry is for; absent on older responses = "new_system".
  dealType?: "new_system" | "om_contract" | "expansion" | "service_call";
  // M2 / M3: the installed system of an O&M / service-call lead, and the existing customer it links to.
  om?: { inverterBrand: string | null; commissioningYear: number | null; builtByReservia: boolean | null; project: string | null } | null;
  customer?: string | { _id: string; name: string } | null;
  valueEgp: number | null;
  owner: { _id: string; name: string; email?: string } | null;
  // 30 Nov 2026 (Part A1 / B2): the Technical Engineer with the lead's technical task (null = none).
  technicalAssignee?: { _id: string; name: string } | null;
  email?: string | null;
  // Change Request 2, item 2: a CALENDAR DATE "YYYY-MM-DD" - never parse it with new Date();
  // always format it with pages/crm/_shared/business-date.ts#formatFollowUpDate.
  followUpAt: string | null;
  stage: CrmStage;
  stageChangedAt: string;
  lostReason: string | null;
  mdApproved: boolean;
  replyDueAt: string;
  firstReplyAt: string | null;
  // Change Request 2, item 3: which qualifying event set firstReplyAt.
  firstReplyVia?: "stage_change" | "call" | "whatsapp_out" | "email" | null;
  // Change Request 2, item 12: when the customer originally submitted the enquiry.
  submittedAt?: string | null;
  createdBy: { _id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
  // Soft-delete (acceptance report finding 7) - MD only, see leads/[id]/index.tsx's archive action.
  archived: boolean;
  archivedAt: string | null;
  archivedBy: { _id: string; name: string } | null;
  archiveReason: string | null;
  // First-touch attribution (Change Request 1, Feature 1) - displayed on the lead detail page.
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm?: string | null;
  campaign?: string | null;
  adSetName?: string | null;
  adName?: string | null;
  adFormId?: string | null;
  adPlatform?: string | null;
  externalLeadId?: string | null;
  landingPage: string | null;
};

// GET /crm/leads/:id - the lead's own first-reply figures (services/crm/firstReplyService.js).
export type CrmLeadFirstReply = {
  originAt: string;
  at: string | null;
  via: CrmLead["firstReplyVia"];
  workingHours: number | null;
  withinSla: boolean | null;
  slaWorkingHours: number;
};

export type CrmActivity = {
  _id: string;
  lead: string;
  type: CrmActivityType;
  body: string;
  whatsappMessageId?: string;
  author: { _id: string; name: string } | null;
  createdAt: string;
};

export type CrmStageHistory = {
  _id: string;
  lead: string;
  from: CrmStage | null;
  to: CrmStage;
  changedBy: { _id: string; name: string } | null;
  lostReason: string | null;
  valueEgpAtChange: number | null;
  mdApproved: boolean;
  // Change Request 2, item 1: an MD override of a stage rule.
  override?: boolean;
  overrideReason?: string | null;
  overriddenRules?: string[];
  createdAt: string;
};

// probability: the configured stage probability (0-1) the weighted value was computed with;
// null for won/lost (not a forecast). Single source of truth: the API, never a frontend copy.
export type CrmPipelineRow = { stage: CrmStage; count: number; valueEgp: number; weightedValueEgp: number | null; probability?: number | null };

// ===================== Dashboard (acceptance report section 4) =====================
// Mirrors backend/server/services/crm/reportService.js's getDashboard() payload exactly.

export type CrmTargetMetric = { actual: number; target: number | null };
export type CrmDashboardTargets = {
  enquiries: CrmTargetMetric;
  qualified: CrmTargetMetric;
  surveys: CrmTargetMetric;
  proposals: CrmTargetMetric;
  signed: CrmTargetMetric;
  valueEgp: { target: number | null };
  targetSet: boolean;
};
export type CrmDashboardPipeline = {
  stages: CrmPipelineRow[];
  // Change Request 2, item 4: BOTH figures - the full open value and the probability-weighted one.
  totalValueEgp: number;
  totalWeightedValueEgp: number;
  openLeadCount: number;
  probabilities: { stage: CrmStage; probability: number | null }[];
  unconfiguredStages: CrmStage[];
};
export type CrmFirstReplyMetrics = {
  avgHours: number | null;
  medianHours: number | null;
  pctWithinSla: number | null;
  repliedCount: number;
  withinSlaCount: number;
  overdueUnrepliedCount: number;
  pendingCount: number;
  sampleSize: number;
  slaSampleSize: number;
  slaWorkingHours: number;
};
export type CrmDashboardSpeed = {
  leadsPastSlaLimit: number;
  leadsWithNoFollowUpDate: number;
  avgHoursToFirstReply: number | null;
  pctWithinSla: number | null;
  firstReply: CrmFirstReplyMetrics;
};
// Change Request 1, Feature 5C: regrouped from marketing SOURCE to SEGMENT, since ad spend is now
// entered per free-text channel with an optional segment tag (not per ad-platform source) - see
// backend/server/services/crm/reportService.js#getSegmentQualityBlock.
export type CrmSegmentQualityRow = {
  segment: CrmSegment;
  leads: number;
  qualified: number;
  signed: number;
  monthlySpendEgp: number | null;
  plannedSpendEgp: number | null;
  actualSpendEgp: number | null;
  spendBasis: CrmSpendBasis | null;
  costPerQualifiedLead: number | null;
  costPerEnquiry: number | null;
  overCostLimit: boolean;
};
// Which spend figure cost-per-lead was computed from: the actual amount when entered, else the plan.
export type CrmSpendBasis = "planned" | "actual" | "mixed";
export type CrmSpendTotals = {
  plannedSpendEgp: number | null;
  actualSpendEgp: number | null;
  effectiveSpendEgp: number | null;
  basis: CrmSpendBasis | null;
  lineCount: number;
  enquiries: number;
  qualified: number;
  costPerEnquiry: number | null;
  costPerQualifiedLead: number | null;
};
export type CrmDashboardSegmentQuality = { segments: CrmSegmentQualityRow[]; totals: CrmSpendTotals; costPerQualifiedLeadLimitEgp: number };
export type CrmSegmentRateRow = { segment: CrmSegment; won: number; lost: number; winRatePct: number | null };
export type CrmLostReasonRow = { reason: string; count: number };
export type CrmDashboardWonLost = {
  winRateBySegment: CrmSegmentRateRow[];
  medianDaysToClose: number | null;
  lostReasonsRanked: CrmLostReasonRow[];
  wonCount: number;
  lostCount: number;
};
export type CrmUnansweredLead = { _id: string; refCode: string; name: string | null; phoneE164: string; stage: CrmStage; createdAt: string };
export type CrmDashboardThisWeek = { newLeads: number; moves: number; oldestUnanswered: CrmUnansweredLead[] };
// Change Request 1, Feature 3: present only when the Dashboard is showing a single-owner view
// (a sales user's own scope, or an MD drilling into one person) - the SAME org-wide totals the
// Pipeline board shows, so the two screens reconcile instead of silently disagreeing. Deliberately
// aggregate-only (no individual leads listed) - see reportService.js#getTeamTotals.
export type CrmTeamTotals = {
  enquiries: number;
  qualified: number;
  surveys: number;
  proposals: number;
  signed: number;
  unassignedEnquiries: number;
  totalValueEgp: number;
  totalWeightedValueEgp: number;
  wonCount: number;
  lostCount: number;
};
export type CrmDashboard = {
  year: number;
  month: number;
  owner: string | null;
  targets: CrmDashboardTargets;
  pipeline: CrmDashboardPipeline;
  speed: CrmDashboardSpeed;
  segmentQuality: CrmDashboardSegmentQuality;
  wonLost: CrmDashboardWonLost;
  thisWeek: CrmDashboardThisWeek;
  team: CrmTeamTotals | null;
  // A2: by system type (always on_grid, off_grid, hybrid, none). Absent from an older backend.
  categories?: { category: string; nameAr: string | null; open: number; openValueEgp: number; won: number; wonValueEgp: number; lost: number; grossProfitEgp?: number }[];
  systemTypes?: { systemType: CrmSystemType | "none"; open: number; openValueEgp: number; won: number; wonValueEgp: number; lost: number }[];
};

// ===================== Performance tab (acceptance report section 5) =====================
// Mirrors backend/server/services/crm/performanceReportService.js's getPerformance() payload.

export type CrmSegmentSample = { segment: CrmSegment; avgDays: number | null; sampleSize: number };
export type CrmDaysInStageRow = { stage: CrmStage; avgDays: number | null; medianDays: number | null; sampleSize: number; bySegment: CrmSegmentSample[] };
export type CrmHoursToFirstReply = {
  avgHours: number | null;
  medianHours: number | null;
  pctWithin8h: number | null;
  sampleSize: number;
  slaSampleSize?: number;
  withinSlaCount?: number;
  overdueUnrepliedCount?: number;
  pendingCount?: number;
};
export type CrmDaysMetric = { avgDays: number | null; medianDays: number | null; sampleSize: number; bySegment: CrmSegmentSample[] };
export type CrmStuckLead = { leadId: string; stage: CrmStage; days: number; medianDaysForStage: number };
export type CrmPerfSpeed = {
  daysInStage: CrmDaysInStageRow[];
  hoursToFirstReply: CrmHoursToFirstReply;
  daysToQuote: CrmDaysMetric;
  daysToClose: CrmDaysMetric;
  stuckLeads: CrmStuckLead[];
};

export type CrmFunnelStageRow = { stage: CrmStage; count: number; pctFromPreviousStage: number | null };
export type CrmUnavailable = { available: false; reason?: string };
export type CrmPerfConversion = {
  funnel: CrmFunnelStageRow[];
  winRateBySegment: (CrmSegmentRateRow & { sampleSize: number })[];
  winRateBySource: { source: string; won: number; lost: number; sampleSize: number; winRatePct: number | null }[];
  winRateByOwner: { owner: string; won: number; lost: number; sampleSize: number; winRatePct: number | null }[];
  // Pending Fixes item 2: "Handled by" - who worked the won/lost stage change, not the lead's
  // current owner. `handledBy` is a user id ("unassigned" when no one is recorded) - map it to a
  // name via the same CRM team list the owner filter already fetches.
  winRateByHandler: { handledBy: string; won: number; lost: number; sampleSize: number; winRatePct: number | null }[];
  lossRatePct: number | null;
  lostReasonsRanked: CrmLostReasonRow[];
  lostByStageChart: { stage: string; count: number }[];
  quoteToWin: CrmUnavailable;
  leadToSigned: { signed: number; enquiries: number; pct: number | null };
};
export type CrmDealSizeRow = { segment: CrmSegment; avgDealSizeEgp: number | null; sampleSize: number };
export type CrmPipelineCoverage = { weightedPipelineEgp: number; remainingTargetEgp: number | null; ratio: number | null; belowOne: boolean };
export type CrmPerfValueCost = {
  averageDealSizeBySegment: CrmDealSizeRow[];
  averageDiscount: CrmUnavailable;
  pipelineCoverage: CrmPipelineCoverage;
  costPerQualifiedLeadEgp: number | null;
  costPerSignedDealEgp: number | null;
};
export type CrmPerformance = {
  year: number;
  month: number;
  owner: string | null;
  segment: string | null;
  speed: CrmPerfSpeed;
  conversion: CrmPerfConversion;
  valueCost: CrmPerfValueCost;
  // CRM Changes Required (12 Nov 2026), item 4 - official Source (first touch) with the last touch.
  sources?: CrmPerfSources;
};

export type CrmPerfSourceRow = {
  source: string;
  campaign: string | null;
  lastTouchSource: string | null;
  lastTouchCampaign: string | null;
  leads: number;
  qualified: number;
  won: number;
  lost: number;
};
export type CrmPerfSources = { rows: CrmPerfSourceRow[]; total: number; lastTouchDiffers: number };

// Change Request 1, Feature 5A: keyed by (segment, month), not (owner, month) - 'all' is itself a
// selectable segment value, the single company-wide target entered when a month isn't broken
// down per segment (matches the client's own "All segments: Enquiries 24..." seed data).
export type CrmTargetSegment = CrmSegment | "all";
export const CRM_TARGET_SEGMENTS: CrmTargetSegment[] = ["all", ...CRM_FORM_SEGMENTS];

export type CrmTarget = {
  _id: string;
  segment: CrmTargetSegment;
  year: number;
  month: number;
  targetValueEgp: number | null;
  targetDealCount: number | null;
  targetEnquiries: number | null;
  targetQualified: number | null;
  targetSurveys: number | null;
  targetProposals: number | null;
  targetSigned: number | null;
};

// Change Request 1, Feature 5B: `channel` is a free-text, MD-authored budget-line name (e.g.
// "Farm test", "Farms", "Villas", "Compounds", "SEO") - no longer constrained to CRM_SOURCES,
// since real ad-platform sources don't match the client's own segment-shaped budget line items.
// `segment` is an optional tag used only to roll spend up into a segment's cost-per-lead figures;
// a channel with no segment (SEO, agency fees, ...) still counts toward total spend but is
// excluded from any one segment's math.
// amountEgp = PLANNED budget; actualAmountEgp = actual spend once known (Change Request 2, item 5).
export type CrmAdSpendRow = { _id: string; channel: string; segment: CrmSegment | null; year: number; month: number; amountEgp: number; actualAmountEgp?: number | null };

// ===================== Integrations (Change Request 2, section 4) =====================

export type CrmIntegrationChannel = "website" | "whatsapp" | "meta" | "tiktok" | "google_ads";
// CRM C6: what has actually been VERIFIED - credentials alone are never "connected".
export type CrmIntegrationState = "not_configured" | "awaiting_verification" | "ready" | "connected" | "error" | "disabled";
export type CrmIntegrationSetting = {
  key: string;
  label: string;
  env: string;
  secret: boolean;
  required: boolean;
  set: boolean;
  source: "page" | "env" | null;
  /** A 4-character hint for secrets, the value for plain identifiers - never a secret itself. */
  display: string | null;
};
export type CrmIntegrationStatusRow = {
  channel: CrmIntegrationChannel | "csv";
  label: string;
  source: string | null;
  activeKeys: number;
  settings: CrmIntegrationSetting[];
  lastProcessedAt: string | null;
  last7Days: { processed: number; failed: number; ignored: number };
  state: CrmIntegrationState;
  enabled: boolean;
  setup: string[];
  webhookVerifiedAt?: string | null;
  lastTest?: { at: string; ok: boolean | null; message: string | null } | null;
  lastError?: { at: string; message: string | null } | null;
  lastSuccessAt?: string | null;
  secretsStorageAvailable?: boolean;
};
export type CrmIntegrationStatus = {
  channels: CrmIntegrationStatusRow[];
  assignmentPoolSize: number;
  secretsStorageAvailable: boolean;
  endpoints: Record<string, string>;
};
export type CrmIntegrationKey = {
  _id: string;
  channel: CrmIntegrationChannel;
  label: string;
  keyId: string;
  hint: string;
  active: boolean;
  createdBy: { _id: string; name: string } | null;
  revokedAt: string | null;
  revokedBy: { _id: string; name: string } | null;
  lastUsedAt: string | null;
  createdAt: string;
};
export type CrmIntakeEvent = {
  _id: string;
  channel: string;
  externalId: string;
  status: "processing" | "processed" | "failed" | "ignored";
  lead: { _id: string; refCode: string } | null;
  leadCreated: boolean;
  attempts: number;
  lastError: string | null;
  ignoredReason: string | null;
  createdAt: string;
  processedAt: string | null;
};

// ===================== Contacts tab (Developer Request, 22 Dec 2026) =====================
// Mirrors backend/server/models/crm/contactModel.js / companyModel.js / contactCategoryModel.js
// exactly. A Contact is a distinct entity from CrmLead (a Lead is one sales enquiry keyed by phone
// number; a Contact is a person - client, supplier, dealer/well driller, partner, consultant,
// government contact, media, ...). "Linked leads and deals" are derived server-side at READ time by
// phone match - see CrmContactDetail below - never stored on the Contact itself.

export type CrmCompany = { _id: string; name: string; website?: string | null };

// backend utils/crm/contactConstants.js CONTACT_LEAD_SOURCES - deliberately its OWN list, not
// CRM_SOURCES (see that file's header comment for why).
export const CRM_CONTACT_LEAD_SOURCES = ["Website", "WhatsApp", "Meta", "TikTok", "LinkedIn", "Referral", "Event", "Other"] as const;
export type CrmContactLeadSource = (typeof CRM_CONTACT_LEAD_SOURCES)[number];

// The category list is a small, ADMIN-EDITABLE database collection (CrmContactCategory), not a
// hard-coded union - fetched from GET /crm/contacts/categories, never hardcoded here beyond the
// request's own 9 seeded defaults' shape.
export type CrmContactCategory = {
  _id: string;
  key: string;
  labelEn: string;
  labelAr: string | null;
  order: number;
  active: boolean;
  system: boolean;
};

export type CrmContact = {
  _id: string;
  nameEn: string | null;
  nameAr: string | null;
  jobTitle: string | null;
  company: CrmCompany | null;
  companyName: string | null;
  category: string | null;
  mobileE164: string | null;
  officePhone: string | null;
  email: string | null;
  website: string | null;
  linkedin: string | null;
  city: string | null;
  governorate: string | null;
  region: string | null;
  leadSource: CrmContactLeadSource | null;
  owner: { _id: string; name: string; email?: string } | null;
  tags: string[];
  notes: string | null;
  sourceLead: string | null;
  autoCreated: boolean;
  createdBy: { _id: string; name: string } | null;
  updatedBy: { _id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  archivedAt: string | null;
  archivedBy: { _id: string; name: string } | null;
  archiveReason: string | null;
};

export type CrmContactLinkedLead = { _id: string; refCode: string; name: string | null; phoneE164: string; stage: CrmStage; valueEgp: number | null; archived: boolean; createdAt: string };
export type CrmContactLinkedDeal = { _id: string; projectCode: string; name: string; dealNumber: string | null; category: string; outcome: string | null; estimatedKwp: number | null };
export type CrmContactDetail = { contact: CrmContact; linkedLeads: CrmContactLinkedLead[]; linkedDeals: CrmContactLinkedDeal[] };

// ---------------------------------- Import (Developer Request section 3) ----------------------------------

export type CrmContactImportDuplicateResolution = "skip" | "merge" | "update";

export type CrmContactImportParseResult = {
  headers: string[];
  totalRows: number;
  sampleRows: Record<string, string>[];
  suggestedMapping: Record<string, string | null>;
};

// Independent review (23 Dec 2026): `duplicate.resolution` removed from the preview response - the
// wizard never sent duplicateResolution/overrides on the initial preview call (nothing to override
// before a preview exists), so the field was always computed against hardcoded defaults regardless
// of what the admin later picked. The wizard computes and displays the real per-row action entirely
// client-side instead (`overrides[row] || duplicateResolution` - no round trip needed, since nothing
// server-side can change which rows ARE duplicates, only what to do about them).
export type CrmContactImportPreviewRow = { row: number; data: Record<string, string>; errors: { column?: string | null; value?: unknown; message: string }[]; duplicate: { name: string; source: "existing" | "row" } | null };
export type CrmContactImportPreviewResult = {
  headers: string[];
  totalRows: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  previewRows: CrmContactImportPreviewRow[];
  errors: { row: number; errors: { column?: string | null; message: string }[] }[];
};

export type CrmContactImportCommitResult = {
  created: { row: number; id: string }[];
  updated: { row: number; id: string }[];
  skipped: { row: number; message: string }[];
  failed: { row: number; errors: { column?: string | null; message: string }[] }[];
  totalRows: number;
};

export type CrmContactImportLog = {
  _id: string;
  fileName: string | null;
  totalRows: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
  duplicateResolution: CrmContactImportDuplicateResolution;
  importedBy: { _id: string; name: string } | null;
  createdAt: string;
};
