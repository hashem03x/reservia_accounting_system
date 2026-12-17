import { useState } from "react";
import { Button, NumberInput, Switch, Table, Text, Textarea } from "@mantine/core";
import errorMessage from "@/utils/helpers/error-message";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import SectionCard from "@/components/ui/section-card";

// Developer Note Rev 01, Part A (A2 / M8): the O&M price policy as configuration - tier rates (EGP per
// kWp a year), minimum annual fees and the yearly escalation. Saved through the same versioned, audited
// pricing configuration (engine.om). The defaults are the note's "proposed starting rates (MD to
// approve)"; the escalation stays empty ("to be agreed") until the MD decides it (A7). The O&M markup
// levers are not set here yet - until the MD sets an O&M policy, the EPC levers price O&M contracts,
// and every O&M contract screen says so.

type Tier = "essential" | "standard" | "premium";
type Seg = "home" | "commercial" | "farm";
type LeverKey = "overheadPct" | "contingencyPct" | "profitPct" | "salesBonusPct" | "engineeringIncentivePct";
type OmLevers = Record<LeverKey, number>;
export type OmPolicySettings = { ratesEgpPerKwpYear: Record<Tier, Record<Seg, number>>; minimumFeeEgp: Record<Seg, number>; escalationPct: number | null; levers: OmLevers | null };

// M8 (client retest 18 Dec 2026): the O&M markup levers - the MD sets them independently of EPC pricing.
const LEVERS: [LeverKey, string, string][] = [
  ["overheadPct", "Overhead", "المصروفات العامة"],
  ["contingencyPct", "Contingency", "الطوارئ"],
  ["profitPct", "Profit", "الربح"],
  ["salesBonusPct", "Sales bonus", "مكافأة المبيعات"],
  ["engineeringIncentivePct", "Engineering incentive", "حافز الهندسة"],
];
const toPct = (v: number | null | undefined) => (v == null ? 0 : Math.round(v * 10000) / 100);

const TIERS: [Tier, string, string][] = [["essential", "Essential", "أساسي"], ["standard", "Standard", "قياسي"], ["premium", "Premium", "متميز"]];
const SEGS: [Seg, string, string][] = [["home", "Home on-grid", "منزلي"], ["commercial", "Factory and commercial", "مصانع وتجاري"], ["farm", "Farm pumping", "ري زراعي"]];

export default function OmPolicyCard({ om, canManage, onSaved, endpoint = "commercial/pricing-config", epcLevers = null }: { om: OmPolicySettings; canManage: boolean; onSaved: () => void; endpoint?: string; epcLevers?: Partial<OmLevers> | null }) {
  const { language, translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [rates, setRates] = useState(om.ratesEgpPerKwpYear);
  const [minFee, setMinFee] = useState(om.minimumFeeEgp);
  const [escalation, setEscalation] = useState<number | "">(om.escalationPct == null ? "" : Math.round(om.escalationPct * 1000) / 10);
  const [note, setNote] = useState("");
  // M8: own O&M levers (percent in the form, fractions on the server); off = the EPC levers apply.
  const [ownLevers, setOwnLevers] = useState(!!om.levers);
  const [levers, setLevers] = useState<Record<LeverKey, number>>(() => Object.fromEntries(LEVERS.map(([k]) => [k, toPct((om.levers || epcLevers || {})[k])])) as Record<LeverKey, number>);
  const leverSum = levers.salesBonusPct + levers.engineeringIncentivePct;
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const dis = !canManage;

  async function save() {
    setSaving(true);
    setMessage(null);
    try {
      await privateRequest({
        url: endpoint,
        method: "PUT",
        language,
        data: {
          note: note || "O&M price policy",
          engine: {
            om: {
              ratesEgpPerKwpYear: rates,
              minimumFeeEgp: minFee,
              escalationPct: escalation === "" ? null : Number(escalation) / 100,
              levers: ownLevers ? Object.fromEntries(LEVERS.map(([k]) => [k, (levers[k] || 0) / 100])) : null,
            },
          },
        },
      });
      setNote("");
      setMessage({ ok: true, text: translate("O&M policy saved.", "تم حفظ سياسة التشغيل والصيانة.") });
      onSaved();
    } catch (e) {
      setMessage({ ok: false, text: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionCard title={translate("O&M price policy (DE-CR-OM-01)", "سياسة تسعير التشغيل والصيانة")}>
      <div className="flex flex-col gap-3" data-testid="om-policy-card">
        <Table fz="sm" verticalSpacing={4}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{translate("Tier (EGP per kWp a year)", "المستوى (جنيه لكل ك.و ذروة سنوياً)")}</Table.Th>
              {SEGS.map(([k, en, ar]) => <Table.Th key={k}>{translate(en, ar)}</Table.Th>)}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {TIERS.map(([t, en, ar]) => (
              <Table.Tr key={t}>
                <Table.Td>{translate(en, ar)}</Table.Td>
                {SEGS.map(([s]) => (
                  <Table.Td key={s}>
                    <NumberInput size="xs" min={0} disabled={dis} value={rates[t][s]} onChange={(v) => setRates({ ...rates, [t]: { ...rates[t], [s]: Number(v) || 0 } })} w={110} />
                  </Table.Td>
                ))}
              </Table.Tr>
            ))}
            <Table.Tr>
              <Table.Td fw={500}>{translate("Minimum annual fee per site (EGP)", "الحد الأدنى للرسوم السنوية لكل موقع")}</Table.Td>
              {SEGS.map(([s]) => (
                <Table.Td key={s}>
                  <NumberInput size="xs" min={0} disabled={dis} thousandSeparator="," value={minFee[s]} onChange={(v) => setMinFee({ ...minFee, [s]: Number(v) || 0 })} w={110} />
                </Table.Td>
              ))}
            </Table.Tr>
          </Table.Tbody>
        </Table>
        <NumberInput
          label={translate("Yearly escalation (%) - empty = to be agreed", "الزيادة السنوية (%) - فارغ = يُتفق عليها")}
          value={escalation}
          onChange={(v) => setEscalation(v === "" ? "" : Number(v))}
          min={0}
          max={100}
          decimalScale={1}
          disabled={dis}
          w={260}
        />
        <div className="rounded-md border border-gray-100 p-3" data-testid="om-levers">
          <Switch
            label={translate("O&M markup policy (M8): own levers for O&M contracts", "سياسة هامش التشغيل والصيانة: معاملات خاصة بعقود التشغيل")}
            description={
              ownLevers
                ? translate("O&M contracts are priced as cost build x these levers (GP method), never below the minimum fee.", "تُسعّر عقود التشغيل بالتكلفة × هذه المعاملات، بما لا يقل عن الحد الأدنى.")
                : translate("Off: the active EPC levers price O&M contracts until the MD sets an O&M policy.", "معطل: تُطبق معاملات EPC الحالية حتى يحدد المدير العام سياسة التشغيل.")
            }
            checked={ownLevers}
            onChange={(e) => setOwnLevers(e.currentTarget.checked)}
            disabled={dis}
            data-testid="om-levers-toggle"
          />
          {ownLevers && (
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
              {LEVERS.map(([k, en, ar]) => (
                <NumberInput key={k} size="xs" label={`${translate(en, ar)} (%)`} value={levers[k]} min={0} max={95} decimalScale={2} disabled={dis} onChange={(v) => setLevers({ ...levers, [k]: Number(v) || 0 })} data-testid={`om-lever-${k}`} />
              ))}
            </div>
          )}
          {ownLevers && !(leverSum < 100) && (
            <Text size="xs" c="red" mt={4}>{translate("Sales bonus + engineering incentive must be below 100%.", "يجب أن يكون مجموع مكافأة المبيعات وحافز الهندسة أقل من 100%.")}</Text>
          )}
        </div>
        {canManage && (
          <>
            <Textarea label={translate("Reason for the change (kept in the audit log)", "سبب التغيير (يُحفظ في السجل)")} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
            <Button className="self-start" onClick={save} loading={saving} disabled={ownLevers && !(leverSum < 100)} data-testid="om-policy-save">{translate("Save O&M policy", "حفظ سياسة التشغيل")}</Button>
          </>
        )}
        {message && <Text size="sm" c={message.ok ? "teal" : "red"}>{message.text}</Text>}
      </div>
    </SectionCard>
  );
}
