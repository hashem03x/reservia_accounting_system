import { useState } from "react";
import { Button, NumberInput, SegmentedControl, Table } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { formatAmount } from "@/utils/helpers/format-amount";
import SectionCard from "@/components/ui/section-card";
import { CategoryDetail, CommercialProject, CommercialRevision } from "@/types/commercial";
import { categorySections } from "../../../_shared/categories";
import { categoryLabel } from "../../../_shared/categoryLabel";
import { notifyRecalculated } from "../../../_shared/recalcNotice";

/** B-11: the profit lever is solved by the server so the price lands on the target GP or net price. */
export function TargetPriceControl({ revision, currency, onChanged, disabled }: { revision: CommercialRevision; currency: string; onChanged: () => void; disabled?: boolean }) {
  const { translate, language } = useLanguage();
  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });
  // The GP target is offered only when the server sends this role the GP.
  const showGp = typeof revision.pricing?.grossProfitPct === "number";
  const [chosen, setBy] = useState<"gp" | "net">("gp");
  const by = showGp ? chosen : "net";
  const [value, setValue] = useState<number | "">("");
  const isMd = useSystemAccess().systems?.COMMERCIAL?.role === "md";

  function send(data: Record<string, unknown>) {
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({ url: `commercial/revisions/${revision._id}/target-price`, method: "PUT", data, language });
      setValue("");
      notifyRecalculated({ language, translate, response: res, currency });
      onChanged();
    });
  }
  const valid = typeof value === "number" && value > 0 && (by === "net" || value < 100);

  return (
    <SectionCard title={translate("Target price", "السعر المستهدف")}>
      <div className="flex flex-col gap-2" data-testid="target-price">
        <div className="flex flex-wrap items-end gap-2">
          <SegmentedControl
            size="xs"
            value={by}
            onChange={(v) => {
              setBy(v as "gp" | "net");
              setValue("");
            }}
            data={[
              ...(showGp ? [{ value: "gp", label: translate("Target GP %", "هامش الربح المستهدف %") }] : []),
              { value: "net", label: translate("Target net price", "السعر الصافي المستهدف") },
            ]}
          />
          <NumberInput size="xs" w={170} min={0} max={by === "gp" ? 99 : undefined} decimalScale={2} thousandSeparator="," suffix={by === "gp" ? "%" : undefined} aria-label={by === "gp" ? translate("Target GP %", "هامش الربح المستهدف %") : translate("Target net price excl. VAT", "السعر الصافي المستهدف بدون ضريبة")} value={value} onChange={(v) => setValue(v === "" ? "" : Number(v))} data-testid="target-price-value" />
          <Button size="xs" color="teal" loading={loading} disabled={!valid || disabled} onClick={() => send(by === "gp" ? { gpPct: (value as number) / 100 } : { netExclVat: value })} data-testid="target-price-apply">
            {translate("Apply", "تطبيق")}
          </Button>
          <Button size="xs" variant="default" disabled={loading || disabled} onClick={() => send({ reset: true })} data-testid="target-price-reset">
            {translate("Reset to standard", "العودة للقياسي")}
          </Button>
        </div>
        {showGp && !isMd && (
          <p className="text-xs text-gray-500" data-testid="target-price-rule">
            {translate(
              "A price below 35% GP is not applied here: the Managing Director approves it first. The Sales and Commercial Director requests it under Overall GP adjustment.",
              "لا يُطبق هنا سعر بهامش ربح أقل من 35%: يلزم موافقة العضو المنتدب أولاً، ويطلبها المدير التجاري من تعديل هامش الربح الإجمالي."
            )}
          </p>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
      </div>
    </SectionCard>
  );
}

/** PR-05: each section's share of the total cost. */
export function SectionShares({ project, revision, categories }: { project: CommercialProject; revision: CommercialRevision; categories?: CategoryDetail[] }) {
  const { translate } = useLanguage();
  const extras = revision.extraScopes || [];
  const costOf = (l: CommercialRevision["boqLines"][number]) => l.netTotal ?? l.total ?? 0;
  const included = revision.boqLines.filter((l) => !l.classification || l.classification === "included");
  const total = included.reduce((t, l) => t + costOf(l), 0);
  if (!(total > 0)) return null;
  const scopes = [{ key: "main", category: project.category as string }, ...extras];
  const rows = scopes.flatMap((scope) => {
    const sections = categorySections(scope.category, categories);
    const known = new Set(sections.map((s) => s.key));
    const lines = included.filter((l) => (l.scopeKey || "main") === scope.key);
    return sections
      .map((s) => ({
        key: `${scope.key}-${s.key}`,
        label: `${extras.length ? `${categoryLabel(translate, categories)(scope.category)}: ` : ""}${translate(s.en, s.ar)}`,
        cost: lines.filter((l) => (l.section && known.has(l.section) ? l.section : "other") === s.key).reduce((t, l) => t + costOf(l), 0),
      }))
      .filter((r) => r.cost > 0);
  });
  return (
    <SectionCard title={translate("Share of each section in total cost", "حصة كل قسم من إجمالي التكلفة")}>
      <Table className="text-sm" verticalSpacing={4} data-testid="section-shares">
        <Table.Tbody>
          {rows.map((r) => (
            <Table.Tr key={r.key}>
              <Table.Td>{r.label}</Table.Td>
              <Table.Td className="text-end tabular-nums">{Math.round((r.cost / total) * 1000) / 10}%</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </SectionCard>
  );
}

/** One subtotal per scope of a combined project; the grand total is the project's price. */
export function ScopeSubtotals({ revision, currency, categories }: { revision: CommercialRevision; currency: string; categories?: CategoryDetail[] }) {
  const { translate } = useLanguage();
  const totals = revision.scopeTotals || [];
  if (totals.length < 2) return null;
  const money = (v: number | null | undefined) => (typeof v === "number" && v > 0 ? formatAmount(Math.round(v * 100) / 100, currency) : translate("Price needed", "السعر مطلوب"));
  return (
    <SectionCard title={translate("Subtotal per scope", "الإجمالي لكل نطاق")}>
      <div className="overflow-x-auto">
        <Table className="text-sm" verticalSpacing={4} data-testid="scope-subtotals">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{translate("Scope", "النطاق")}</Table.Th>
              <Table.Th className="text-end">{translate("COGS", "التكلفة")}</Table.Th>
              <Table.Th className="text-end">{translate("Net excl. VAT", "الصافي بدون ضريبة")}</Table.Th>
              <Table.Th className="text-end">{translate("Incl. VAT", "شامل الضريبة")}</Table.Th>
              <Table.Th className="text-end">{translate("GP %", "نسبة الربح")}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {totals.map((t) => (
              <Table.Tr key={t.key}>
                <Table.Td>{categoryLabel(translate, categories)(t.category)}</Table.Td>
                <Table.Td className="text-end tabular-nums">{money(t.cogs)}</Table.Td>
                <Table.Td className="text-end tabular-nums">{money(t.netExclVat)}</Table.Td>
                <Table.Td className="text-end tabular-nums">{money(t.grossInclVat)}</Table.Td>
                <Table.Td className="text-end tabular-nums">{typeof t.grossProfitPct === "number" ? `${Math.round(t.grossProfitPct * 1000) / 10}%` : "-"}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </div>
    </SectionCard>
  );
}
