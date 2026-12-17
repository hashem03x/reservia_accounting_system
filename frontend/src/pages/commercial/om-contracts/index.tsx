import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Badge, Button, Group, Modal, Select, Table, Text, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import errorMessage from "@/utils/helpers/error-message";
import { formatAmount } from "@/utils/helpers/format-amount";
import paths from "@/utils/constants/paths";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import ErrorAlert from "@/components/ui/error-alert";
import CustomerPicker, { CommercialCustomer } from "../_shared/CustomerPicker";
import { CommercialOmContract, CommercialRole, OmPolicyView, OmSite } from "@/types/commercial";
import { OM_STATUS_COLOR, SitesEditor, emptySite } from "./_shared";

// Developer Note Rev 01, Part A (DE-CR-OM-01): every O&M contract - standalone (M6, code OMS-000001),
// added to a Won project (M5, DEAL-xxx-OM1) or opened from an O&M lead (M1) - and "New O&M project"
// for any existing customer, including systems another company built.

const CREATE_ROLES: CommercialRole[] = ["md", "commercial_director", "bdm"];

export default function OmContractsPage() {
  const { language, translate } = useLanguage();
  useDocumentTitle(`${translate("O&M contracts", "عقود التشغيل والصيانة")} | Reservia Deal Engine`);
  const navigate = useNavigate();
  const privateRequest = usePrivateRequest();
  const { systems } = useSystemAccess();
  const role = (systems?.COMMERCIAL?.role || "") as CommercialRole;
  const canCreate = CREATE_ROLES.includes(role);
  const [rows, setRows] = useState<CommercialOmContract[]>([]);
  const [policy, setPolicy] = useState<OmPolicyView | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [customer, setCustomer] = useState<CommercialCustomer | null>(null);
  const [name, setName] = useState("");
  const [segment, setSegment] = useState<string>("commercial");
  const [tier, setTier] = useState<string | null>(null);
  const [termYears, setTermYears] = useState<string | null>(null);
  const [sites, setSites] = useState<OmSite[]>([emptySite()]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  useEffect(() => {
    privateRequest({ url: "commercial/om-contracts", language }).then((r) => setRows(r.data)).catch((e) => setError(errorMessage(e)));
    privateRequest({ url: "commercial/om-contracts/policy", language }).then((r) => setPolicy(r.data)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function create() {
    setFormError("");
    if (!customer) return setFormError(translate("Choose the customer.", "اختر العميل."));
    if (!sites.length || sites.some((s) => !s.name.trim() || !(s.kwp > 0))) return setFormError(translate("Every site needs a name and an installed size (kWp) above 0.", "كل موقع يحتاج اسماً وقدرة مركبة أكبر من صفر."));
    setSaving(true);
    try {
      const res = await privateRequest({ url: "commercial/om-contracts", method: "POST", language, data: { customer: customer._id, name: name.trim() || undefined, segment, tier: tier || undefined, termYears: termYears ? Number(termYears) : undefined, sites } });
      navigate(`/${paths.commercial}/${paths.commercialOmContracts}/${(res.data as CommercialOmContract)._id}`);
    } catch (e) {
      setFormError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <AdminLayoutBox
      header={{
        title: translate("O&M contracts", "عقود التشغيل والصيانة"),
        subTitle: translate("Category O&M Services - reported separately from EPC.", "فئة خدمات التشغيل والصيانة - تُعرض منفصلة عن مشروعات EPC."),
        sideElements: canCreate ? <Button onClick={() => setOpen(true)} data-testid="om-new">{translate("New O&M project", "مشروع تشغيل وصيانة جديد")}</Button> : undefined,
      }}
    >
      {error && <ErrorAlert error={error} />}
      <Table.ScrollContainer minWidth={800}>
        <Table striped fz="sm" data-testid="om-list">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{translate("Code", "الرمز")}</Table.Th>
              <Table.Th>{translate("Deal No.", "رقم الصفقة")}</Table.Th>
              <Table.Th>{translate("Name", "الاسم")}</Table.Th>
              <Table.Th>{translate("Customer", "العميل")}</Table.Th>
              <Table.Th>{translate("Tier / term", "المستوى / المدة")}</Table.Th>
              <Table.Th className="text-right">{translate("Yearly fee", "الرسوم السنوية")}</Table.Th>
              <Table.Th>{translate("Status", "الحالة")}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.length === 0 && (
              <Table.Tr>
                <Table.Td colSpan={7}><Text size="sm" c="dimmed">{translate("No O&M contracts yet.", "لا توجد عقود بعد.")}</Text></Table.Td>
              </Table.Tr>
            )}
            {rows.map((c) => (
              <Table.Tr key={c._id}>
                <Table.Td><Link className="text-blue-600 underline" to={`/${paths.commercial}/${paths.commercialOmContracts}/${c._id}`}>{c.code}</Link></Table.Td>
                <Table.Td>{c.dealNumber}</Table.Td>
                <Table.Td>{c.name}{c.serviceCall && <Badge ms={6} size="xs" variant="light">{translate("Service call", "طلب خدمة")}</Badge>}</Table.Td>
                <Table.Td>{typeof c.customer === "object" ? c.customer?.name : "-"}</Table.Td>
                <Table.Td>{c.tier ? `${c.tier} / ${c.termYears ?? "-"} ${translate("yr", "سنة")}` : "-"}</Table.Td>
                <Table.Td className="text-right">{c.pricing?.yearlyFee != null ? formatAmount(c.pricing.yearlyFee, "EGP") : "-"}</Table.Td>
                <Table.Td><Badge color={OM_STATUS_COLOR[c.status]} variant="light">{c.status}</Badge></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>

      <Modal opened={open} onClose={() => setOpen(false)} title={translate("New O&M project (standalone)", "مشروع تشغيل وصيانة مستقل")} size="xl">
        <div className="flex flex-col gap-3">
          <CustomerPicker value={customer} onChange={setCustomer} required />
          <TextInput label={translate("Name (optional)", "الاسم (اختياري)")} value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
          <Group grow>
            <Select label={translate("Segment", "القطاع")} value={segment} onChange={(v) => setSegment(v || "commercial")} data={(policy?.segments || []).map((s) => ({ value: s.value, label: s.label }))} allowDeselect={false} />
            <Select label={translate("Tier", "المستوى")} value={tier} onChange={setTier} data={(policy?.tiers || []).map((t) => ({ value: t.value, label: t.label }))} clearable />
            <Select label={translate("Term", "المدة")} value={termYears} onChange={setTermYears} data={(policy?.terms || [1, 3, 5]).map((t) => ({ value: String(t), label: `${t} ${translate("years", "سنوات")}` }))} clearable />
          </Group>
          <SitesEditor sites={sites} onChange={setSites} />
          {formError && <ErrorAlert error={formError} />}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setOpen(false)}>{translate("Cancel", "إلغاء")}</Button>
            <Button onClick={create} loading={saving} data-testid="om-create">{translate("Create", "إنشاء")}</Button>
          </Group>
        </div>
      </Modal>
    </AdminLayoutBox>
  );
}
