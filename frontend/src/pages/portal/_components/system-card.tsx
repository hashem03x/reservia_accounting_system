import { Link } from "react-router-dom";
import { Badge } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { outlineIcons, solidIcons } from "@/components/icons";
import { SystemId } from "@/types/systems";

type Props = {
  id: SystemId;
  icon: keyof typeof outlineIcons;
  name: { en: string; ar: string };
  description: { en: string; ar: string };
  entryRoute: string;
  /** The user's role in this system, from GET /me/systems (null for a platform-wide grant). */
  role: string | null;
};

// One restrained accent per application (a tinted icon tile only - the card itself stays neutral),
// so the launcher is scannable without turning into a rainbow. Mantine's `-light` / `-light-color`
// variables follow light and dark mode.
const ACCENT: Record<SystemId, string> = {
  ERP: "primary",
  HR: "secondary",
  CRM: "accent",
  COMMERCIAL: "indigo",
  WEBSITE: "cyan",
};

// The system roles (backend/server/utils/systemsRegistry.js), as people read them. An unknown role
// (added on the server later) is shown humanized, never as a crash.
const ROLE_LABELS: Record<string, { en: string; ar: string }> = {
  md: { en: "Managing Director", ar: "المدير العام" },
  admin: { en: "Admin", ar: "مسؤول" },
  moderator: { en: "Moderator", ar: "مشرف" },
  operator: { en: "Representative", ar: "مندوب" },
  viewer: { en: "Viewer", ar: "مشاهد" },
  bdm: { en: "BDM", ar: "مدير تطوير الأعمال" },
  hr: { en: "HR", ar: "الموارد البشرية" },
  manager: { en: "Manager", ar: "مدير" },
  line_manager: { en: "Line Manager", ar: "المدير المباشر" },
  finance: { en: "Finance", ar: "المالية" },
  employee: { en: "Employee", ar: "موظف" },
  sales: { en: "Sales", ar: "المبيعات" },
  sales_viewer: { en: "Sales Viewer", ar: "مشاهد المبيعات" },
  technical: { en: "Technical", ar: "فني" },
  commercial_director: { en: "Commercial Director", ar: "المدير التجاري" },
  procurement: { en: "Procurement", ar: "المشتريات" },
  marketing: { en: "Marketing", ar: "التسويق" },
  member: { en: "Member", ar: "عضو" },
  editor: { en: "Editor", ar: "محرر" },
};
const humanize = (role: string) => role.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

// Central Business Portal - one application the user can open. The portal renders this card ONLY
// for a system the backend reports as active for the user (GET /me/systems); systems the user
// cannot open are not shown at all. The whole card is one link (keyboard: Tab + Enter).
export default function SystemCard({ id, icon, name, description, entryRoute, role }: Props) {
  const { translate } = useLanguage();
  const Icon = outlineIcons[icon];
  const accent = ACCENT[id];
  const appName = translate(name.en, name.ar);
  const roleLabel = role ? (ROLE_LABELS[role] ? translate(ROLE_LABELS[role].en, ROLE_LABELS[role].ar) : humanize(role)) : null;

  return (
    <Link
      to={entryRoute}
      aria-label={translate(`Open ${name.en}`, `فتح ${name.ar}`)}
      className="group flex flex-col rounded-lg border border-line bg-surface p-5 text-start shadow-card outline-none transition-[border-color,box-shadow,transform] duration-150 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-raised focus-visible:ring-2 focus-visible:ring-primary-400 motion-reduce:transition-none motion-reduce:hover:translate-y-0"
    >
      <div className="flex items-start justify-between gap-3">
        <span
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg"
          style={{ background: `var(--mantine-color-${accent}-light)`, color: `var(--mantine-color-${accent}-light-color)` }}
        >
          <Icon size={22} aria-hidden />
        </span>
        {roleLabel && (
          <Badge variant="default" size="sm" radius="sm" className="font-medium text-ink-secondary">
            {roleLabel}
          </Badge>
        )}
      </div>

      <h3 className="mt-4 text-[15px] font-semibold leading-snug text-ink">{appName}</h3>
      <p className="mt-1 line-clamp-2 flex-1 text-[13px] leading-relaxed text-ink-muted">{translate(description.en, description.ar)}</p>

      <div className="mt-5 flex items-center justify-between border-t border-line pt-3 text-[13px] font-semibold text-[var(--mantine-color-primary-light-color)]">
        <span>{translate("Open", "فتح")}</span>
        <solidIcons.ArrowRight
          size={16}
          aria-hidden
          className="transition-transform duration-150 group-hover:translate-x-0.5 rtl:-scale-x-100 rtl:group-hover:-translate-x-0.5 motion-reduce:transition-none"
        />
      </div>
    </Link>
  );
}
