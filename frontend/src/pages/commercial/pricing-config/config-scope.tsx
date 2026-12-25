import { createContext, ReactNode, useContext, useState } from "react";
import { Badge, Button } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { toPct } from "../_shared/PctInput";

// Project-level Pricing Config (2 Dec 2026): the global Pricing Configuration page, reused for ONE
// project. On the global page this context is "global" and every mark below renders nothing; on a
// project's Pricing Config tab it carries the project's overrides (backend
// pricingConfigService.getProjectConfigView), so each setting says whether it is the project's own
// value or inherited from the global configuration, with a reset back to the global default.

export type ScopeOverride = { key: string; path: string[]; value: unknown; globalValue: unknown; at?: string; byName?: string | null };
type Ctx = {
  project: boolean;
  overrides: ScopeOverride[];
  canManage: boolean;
  /** Resets settings (a setting key or a group prefix) to the global default. */
  reset: (paths: string[], label: string) => Promise<void>;
};

export const ConfigScopeContext = createContext<Ctx>({ project: false, overrides: [], canManage: false, reset: async () => undefined });
export const useConfigScope = () => useContext(ConfigScopeContext);
export function ConfigScopeProvider({ value, children }: { value: Ctx; children: ReactNode }) {
  return <ConfigScopeContext.Provider value={value}>{children}</ConfigScopeContext.Provider>;
}

const under = (o: ScopeOverride, prefix: string) => o.key === prefix || o.key.startsWith(`${prefix}.`);

/** A configuration value as text: fractions of a "...Pct"/"discountRate"/"first"/"then" setting as %, lists by count. */
export function formatSetting(key: string, v: unknown): string {
  if (v === null || v === undefined || v === "") return "not set";
  if (Array.isArray(v)) return `${v.length} entr${v.length === 1 ? "y" : "ies"}`;
  // In `scopes`, "...Pct" settings are already percentages; only these are fractions.
  const fraction = key.startsWith("scopes.") ? /(contingencyPct|partsReservePct|priceShare(Min|Max))$/ : /Pct$|^vatPctByCountry\.|discountRate$|twoPhaseEscalation\.(first|then)$/;
  if (typeof v === "number") return fraction.test(key) ? `${toPct(v)}%` : v.toLocaleString("en-US");
  if (typeof v === "boolean") return v ? "on" : "off";
  if (typeof v === "object") return "custom";
  const s = String(v);
  return s.length > 40 ? `${s.slice(0, 40)}...` : s;
}

/** Under one setting: "Project value - global X - Reset to global" or "Inherited from global". Nothing on the global page. */
export function ScopeMark({ path, label }: { path: string; label?: string }) {
  const { project, overrides, canManage, reset } = useConfigScope();
  const { translate } = useLanguage();
  const [busy, setBusy] = useState(false);
  if (!project) return null;
  const own = overrides.filter((o) => under(o, path));
  if (!own.length)
    return (
      <span className="text-[11px] text-gray-400" data-testid={`scope-inherited-${path}`}>
        {translate("Inherited from global", "موروث من الإعدادات العامة")}
      </span>
    );
  const g = own.length === 1 ? formatSetting(own[0].key, own[0].globalValue) : null;
  return (
    <span className="flex flex-wrap items-center gap-1 text-[11px]" data-testid={`scope-overridden-${path}`}>
      <Badge size="xs" color="orange" variant="light">
        {translate("Project value", "قيمة المشروع")}
      </Badge>
      {g !== null && <span className="text-gray-500">{translate(`global: ${g}`, `العام: ${g}`)}</span>}
      {canManage && (
        <Button
          size="compact-xs"
          variant="subtle"
          loading={busy}
          data-testid={`scope-reset-${path}`}
          onClick={async () => {
            setBusy(true);
            try {
              await reset([path], label || path);
            } finally {
              setBusy(false);
            }
          }}
        >
          {translate("Reset to global", "إعادة للقيمة العامة")}
        </Button>
      )}
    </span>
  );
}

/** For a card with many settings (engine, proposal, personal limits): which of its settings this project overrides, each with a reset. */
export function ScopeSection({ prefix }: { prefix: string }) {
  const { project, overrides, canManage, reset } = useConfigScope();
  const { translate } = useLanguage();
  if (!project) return null;
  const own = overrides.filter((o) => under(o, prefix));
  if (!own.length)
    return (
      <p className="mb-2 text-xs text-gray-500" data-testid={`scope-section-${prefix}`}>
        {translate("Every setting in this section follows the global configuration.", "كل إعدادات هذا القسم تتبع الإعدادات العامة.")}
      </p>
    );
  return (
    <div className="mb-3 rounded border border-orange-200 bg-orange-50 p-2 text-xs" data-testid={`scope-section-${prefix}`}>
      <div className="mb-1 font-medium text-orange-800">{translate("Project values in this section (the rest follow the global configuration):", "قيم المشروع في هذا القسم (الباقي يتبع الإعدادات العامة):")}</div>
      <ul className="space-y-1">
        {own.map((o) => (
          <li key={o.key} className="flex flex-wrap items-center gap-2">
            <code className="text-[11px]">{o.key.replace(`${prefix}.`, "")}</code>
            <span>
              {formatSetting(o.key, o.value)} <span className="text-gray-500">({translate("global", "العام")}: {formatSetting(o.key, o.globalValue)})</span>
            </span>
            {canManage && (
              <Button size="compact-xs" variant="subtle" onClick={() => reset([o.key], o.key)} data-testid={`scope-reset-${o.key}`}>
                {translate("Reset to global", "إعادة للقيمة العامة")}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
