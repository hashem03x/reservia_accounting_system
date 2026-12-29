import { useMemo } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import paths from "@/utils/constants/paths";
import { outlineIcons } from "@/components/icons";
import AppShell, { NavSection } from "@/components/global/app-shell";
import { systemRoleLabel } from "@/utils/constants/system-roles";
import { CommercialRole } from "@/types/commercial";
import { canView, enginePageAccess, widestLevel, PROJECT_TAB_MATRIX } from "../commercial/_shared/dealEnginePermissions";

// Reservia Deal Engine (system id COMMERCIAL) - the shared app shell with the Deal Engine's own
// navigation (same items and order as before). Exit in the footer returns to the portal.
// Materials/Suppliers carry their own ENGINE_PAGE_MATRIX row (Marketing is 'hidden' on both,
// everyone else at least 'view') - `page` ties a nav item to that row; items with no `page` (the
// Dashboard, Projects list, and the pricing-config page, which uses its own separate "any active
// membership" read gate) are open to every Commercial role, unfiltered, as before.
// 30 Nov 2026 (Part B3): the dashboard and Pricing Configuration have their own matrix rows too
// (dashboard hidden from Sales and Marketing; Pricing Configuration the MD's only).
const NAV_ITEMS: { key: string; to: string; label: { en: string; ar: string }; Icon: (typeof outlineIcons)[keyof typeof outlineIcons]; page?: "materials" | "suppliers" | "dashboard" | "pricingPolicy" | "approvalTasks" | "sandbox" }[] = [
  { key: "de-dashboard", to: `/${paths.commercial}/${paths.dashboard}`, label: { en: "Dashboard", ar: "لوحة التحكم" }, Icon: outlineIcons.Squares, page: "dashboard" },
  { key: "de-projects", to: `/${paths.commercial}/${paths.commercialProjects}`, label: { en: "Projects", ar: "المشاريع" }, Icon: outlineIcons.ChartBar },
  // Developer Note Rev 01, Part A: O&M contracts (category O&M Services).
  { key: "de-om", to: `/${paths.commercial}/${paths.commercialOmContracts}`, label: { en: "O&M Contracts", ar: "عقود التشغيل والصيانة" }, Icon: outlineIcons.CheckCircle },
  // 1 Dec 2026: the approval stages waiting for the signed-in user (roles that can see Approvals).
  { key: "de-approval-tasks", to: `/${paths.commercial}/${paths.commercialApprovalTasks}`, label: { en: "Approval Tasks", ar: "مهام الموافقة" }, Icon: outlineIcons.CheckCircle, page: "approvalTasks" },
  { key: "de-materials", to: `/${paths.commercial}/${paths.commercialMaterials}`, label: { en: "Materials", ar: "قائمة الأسعار" }, Icon: outlineIcons.Users, page: "materials" },
  { key: "de-suppliers", to: `/${paths.commercial}/${paths.commercialSuppliers}`, label: { en: "Suppliers", ar: "الموردون" }, Icon: outlineIcons.Users, page: "suppliers" },
  { key: "de-pricing", to: `/${paths.commercial}/${paths.commercialPricingConfig}`, label: { en: "Pricing Config", ar: "إعدادات التسعير" }, Icon: outlineIcons.Squares, page: "pricingPolicy" },
  // MD Project Sandbox (8 Dec 2026): private BOQ/pricing simulations, MD only.
  { key: "de-sandbox", to: `/${paths.commercial}/${paths.commercialSandbox}`, label: { en: "Project Sandbox", ar: "بيئة تجارب المشاريع" }, Icon: outlineIcons.ChartBar, page: "sandbox" },
];

export default function CommercialLayout() {
  const { translate } = useLanguage();
  const { systems } = useSystemAccess();
  const role = (systems?.COMMERCIAL?.role || "") as CommercialRole | "";
  const roles = role ? [role as CommercialRole] : [];
  // Pricing Config holds the pricing levers and the commission % - pricing roles only (the API refuses
  // everyone else; this keeps the link out of their navigation).
  const canSeeApprovals = canView(widestLevel(PROJECT_TAB_MATRIX.approvalsStage1, roles)) || canView(widestLevel(PROJECT_TAB_MATRIX.approvalsStage2, roles));
  const visible = NAV_ITEMS.filter((i) => !i.page || (i.page === "approvalTasks" ? canSeeApprovals : canView(enginePageAccess(roles, i.page))));
  const sections: NavSection[] = useMemo(
    () => [{ key: "deal-engine", title: translate("Deal Engine", "محرك الصفقات"), items: visible.map((i) => ({ key: i.key, to: i.to, label: translate(i.label.en, i.label.ar), Icon: i.Icon })) }],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [translate, role]
  );
  return <AppShell sections={sections} subtitle={translate("Deal Engine", "محرك الصفقات")} scope="deal-engine" roleLabel={systemRoleLabel("COMMERCIAL", role, translate)} navTestId="deal-engine-nav" showNotifications />;
}
