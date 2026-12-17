import { useEffect, useState } from "react";
import { Alert, Badge, Group, NumberInput, Select, Switch, Text, TextInput } from "@mantine/core";
import { useDebounce } from "use-debounce";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";

// Developer Note Rev 01, M2 + M3 (17 Dec 2026): an O&M contract / service call lead describes the
// INSTALLED system (inverter brand, commissioning year, whether Reservia built it - a third-party
// system needs a condition survey before pricing) and links to an EXISTING customer and, optionally,
// one of that customer's projects - searched by name, phone or customer number, never duplicated.

export type LeadOmValue = {
  omInverterBrand: string;
  omCommissioningYear: number | "";
  omBuiltByReservia: boolean;
  customer: string;
  omProject: string;
};

export const EMPTY_LEAD_OM: LeadOmValue = { omInverterBrand: "", omCommissioningYear: "", omBuiltByReservia: false, customer: "", omProject: "" };

type CustomerHit = { _id: string; name: string; phone?: string; customerNumber?: number; projects: { _id: string; projectCode: string; name: string; dealNumber?: string; outcome?: string }[] };

/** The request fields for an O&M lead (empty values are sent as null so an edit can clear them). */
export function leadOmPayload(v: LeadOmValue) {
  return {
    omInverterBrand: v.omInverterBrand.trim() || null,
    omCommissioningYear: v.omCommissioningYear === "" ? null : v.omCommissioningYear,
    omBuiltByReservia: v.omBuiltByReservia,
    customer: v.customer || null,
    omProject: v.omProject || null,
  };
}

export default function LeadOmFields({ value, onChange }: { value: LeadOmValue; onChange: (v: LeadOmValue) => void }) {
  const { language, translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [keyword, setKeyword] = useState("");
  const [debounced] = useDebounce(keyword, 300);
  const [hits, setHits] = useState<CustomerHit[]>([]);
  const set = (patch: Partial<LeadOmValue>) => onChange({ ...value, ...patch });

  useEffect(() => {
    if (!debounced.trim()) return;
    privateRequest({ url: "crm/leads/customer-search", params: { keyword: debounced.trim() }, language })
      .then((res) => setHits(res.data as CustomerHit[]))
      .catch(() => setHits([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const chosen = hits.find((h) => h._id === value.customer);

  return (
    <div className="flex flex-col gap-2 rounded-md border border-gray-100 p-2" data-testid="lead-om-fields">
      <Text size="sm" fw={500}>{translate("Installed system", "النظام المركّب")}</Text>
      <Group grow gap="xs">
        <TextInput label={translate("Inverter brand", "ماركة الإنفرتر")} value={value.omInverterBrand} onChange={(e) => set({ omInverterBrand: e.target.value })} maxLength={100} />
        <NumberInput label={translate("Commissioning year", "سنة التشغيل")} value={value.omCommissioningYear} onChange={(v) => set({ omCommissioningYear: v === "" ? "" : Number(v) })} min={1990} max={2100} allowDecimal={false} />
      </Group>
      <Switch label={translate("Built by Reservia", "نفذته ريزيرفيا")} checked={value.omBuiltByReservia} onChange={(e) => set({ omBuiltByReservia: e.currentTarget.checked })} data-testid="lead-om-built" />
      {!value.omBuiltByReservia && (
        <Alert color="orange" variant="light" py={4}>
          {translate("A system built by another company needs a condition survey before pricing.", "النظام الذي نفذته شركة أخرى يحتاج إلى فحص حالة قبل التسعير.")}
        </Alert>
      )}
      <TextInput
        label={translate("Existing customer (search name, phone or customer number)", "عميل حالي (ابحث بالاسم أو الهاتف أو رقم العميل)")}
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
        data-testid="lead-om-customer-search"
      />
      {hits.length > 0 && (
        <Select
          label={translate("Customer", "العميل")}
          value={value.customer || null}
          onChange={(v) => set({ customer: v || "", omProject: "" })}
          data={hits.map((h) => ({ value: h._id, label: `${h.name}${h.phone ? ` - ${h.phone}` : ""}${h.customerNumber ? ` (#${h.customerNumber})` : ""}` }))}
          clearable
          data-testid="lead-om-customer"
        />
      )}
      {value.customer && !chosen && <Badge variant="light" color="teal">{translate("Customer linked", "تم ربط العميل")}</Badge>}
      {chosen && chosen.projects.length > 0 && (
        <Select
          label={translate("Their installed project (optional)", "مشروعهم المركّب (اختياري)")}
          value={value.omProject || null}
          onChange={(v) => set({ omProject: v || "" })}
          data={chosen.projects.map((p) => ({ value: p._id, label: `${p.projectCode} - ${p.name}${p.dealNumber ? ` (${p.dealNumber})` : ""}${p.outcome ? ` - ${p.outcome}` : ""}` }))}
          clearable
        />
      )}
      {chosen && chosen.projects.length === 0 && <Text size="xs" c="dimmed">{translate("No Reservia projects for this customer - a third-party system.", "لا توجد مشروعات لريزيرفيا لهذا العميل - نظام طرف ثالث.")}</Text>}
    </div>
  );
}
