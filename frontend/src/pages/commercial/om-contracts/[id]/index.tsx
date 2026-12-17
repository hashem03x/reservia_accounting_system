import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ActionIcon, Alert, Badge, Button, Group, Modal, NumberInput, Select, Switch, Table, Text, TextInput, Textarea } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import errorMessage from "@/utils/helpers/error-message";
import { formatAmount } from "@/utils/helpers/format-amount";
import { notifySuccess } from "@/utils/helpers/notifiers";
import paths from "@/utils/constants/paths";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorAlert from "@/components/ui/error-alert";
import SectionCard from "@/components/ui/section-card";
import { navIcons } from "@/components/icons";
import { CommercialOmContract, CommercialRole, OmCostLine, OmPolicyView, OmSite } from "@/types/commercial";
import { canSeePricing } from "../../_shared/dealEnginePermissions";
import { OM_STATUS_COLOR, SitesEditor } from "../_shared";

// Developer Note Rev 01, Part A (DE-CR-OM-01) - one O&M contract. M7 cost build (line types of section
// A4), M8 price (cost x O&M markup, at least the minimum fee) with the tier rate, the minimum fee and red
// flags, M9 approval (the MD with a reason when the contract value is above EGP 1.5M, GP below 15% or a
// red flag - M-T6), M10 proposal PDF, M11 Won -> service contract schedule. All figures come from the
// server; selling figures only reach the selling roles (the API strips them for everyone else).

const EDIT_ROLES: CommercialRole[] = ["md", "commercial_director", "bdm"];
const money = (v: number | null | undefined) => formatAmount(typeof v === "number" ? v : null, "EGP");
const pct = (v: number | null | undefined) => (typeof v === "number" ? `${(v * 100).toFixed(1)}%` : "-");

export default function OmContractPage() {
  const { id } = useParams<{ id: string }>();
  const { language, translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const { systems } = useSystemAccess();
  const role = (systems?.COMMERCIAL?.role || "") as CommercialRole;
  const roles = role ? [role] : [];
  const canEditContract = EDIT_ROLES.includes(role);
  const selling = canSeePricing(roles);
  const [c, setC] = useState<CommercialOmContract | null>(null);
  const [policy, setPolicy] = useState<OmPolicyView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sites, setSites] = useState<OmSite[]>([]);
  const [lines, setLines] = useState<OmCostLine[]>([]);
  const [approveOpen, setApproveOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [wonOpen, setWonOpen] = useState(false);
  const [startDate, setStartDate] = useState("");
  const [lostOpen, setLostOpen] = useState(false);
  const [lostReason, setLostReason] = useState("");
  useDocumentTitle(`${c?.dealNumber || translate("O&M contract", "عقد تشغيل وصيانة")} | Reservia Deal Engine`);

  function apply(data: CommercialOmContract) {
    setC(data);
    setSites(data.sites || []);
    setLines(data.costLines || []);
  }

  useEffect(() => {
    privateRequest({ url: `commercial/om-contracts/${id}`, language }).then((r) => apply(r.data)).catch((e) => setError(errorMessage(e)));
    privateRequest({ url: "commercial/om-contracts/policy", language }).then((r) => setPolicy(r.data)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function call(url: string, method: string, data?: unknown, done?: string) {
    setBusy(true);
    setError("");
    try {
      const res = await privateRequest({ url: `commercial/om-contracts/${id}${url}`, method, data, language });
      apply(res.data);
      if (done) notifySuccess({ language, message: done });
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function openPdf() {
    try {
      const res = (await privateRequest({ url: `commercial/om-contracts/${id}/pdf`, language, responseType: "blob" })) as { blob: Blob; filename: string };
      const url = URL.createObjectURL(res.blob);
      window.open(url, "_blank");
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  if (!c) return error ? <ErrorAlert error={error} /> : <LoadingSection className="h-screen" />;
  const locked = ["Won", "Lost"].includes(c.status) || !canEditContract;
  const p = c.pricing || {};
  const customerName = typeof c.customer === "object" ? c.customer?.name : "";
  const parent = typeof c.parentProject === "object" ? c.parentProject : null;
  const setLine = (i: number, patch: Partial<OmCostLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  return (
    <AdminLayoutBox
      header={{
        title: `${c.dealNumber} - ${c.name}`,
        subTitle: `${c.code} - O&M Services - ${customerName}${parent ? ` - ${translate("under", "ضمن")} ${parent.projectCode} (${parent.dealNumber || ""})` : ""}`,
        backLink: true,
        sideElements: (
          <Group gap="xs">
            <Badge size="lg" color={OM_STATUS_COLOR[c.status]} variant="light" data-testid="om-status">{c.status}</Badge>
            {selling && <Button variant="default" onClick={openPdf}>{translate("Proposal PDF", "ملف العرض")}</Button>}
          </Group>
        ),
      }}
    >
      {error && <ErrorAlert error={error} />}
      {(c.readiness || []).length > 0 && c.status === "Draft" && (
        <Alert color="orange" variant="light" mb="sm" data-testid="om-readiness">{(c.readiness || []).join(" ")}</Alert>
      )}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SectionCard title={translate("Contract", "العقد")}>
          <div className="flex flex-col gap-2">
            <Group grow>
              <Select label={translate("Tier", "المستوى")} value={c.tier} disabled={locked} data={(policy?.tiers || []).map((t) => ({ value: t.value, label: t.label }))} onChange={(v) => call("", "PATCH", { tier: v || null })} data-testid="om-tier" />
              <Select label={translate("Term", "المدة")} value={c.termYears ? String(c.termYears) : null} disabled={locked} data={(policy?.terms || [1, 3, 5]).map((t) => ({ value: String(t), label: `${t} ${translate("years", "سنوات")}` }))} onChange={(v) => call("", "PATCH", { termYears: v ? Number(v) : null })} />
              <Select label={translate("Segment", "القطاع")} value={c.segment} disabled={locked} data={(policy?.segments || []).map((s) => ({ value: s.value, label: s.label }))} onChange={(v) => v && call("", "PATCH", { segment: v })} allowDeselect={false} />
            </Group>
            {c.tier && policy && <Text size="xs" c="dimmed">{policy.tiers.find((t) => t.value === c.tier)?.scope.text}</Text>}
            {c.conditionSurvey?.required && (
              <Switch
                label={translate("Condition survey done (required for a third-party system before pricing)", "تم فحص الحالة (مطلوب للأنظمة التي نفذها طرف ثالث قبل التسعير)")}
                checked={!!c.conditionSurvey.done}
                disabled={locked}
                onChange={(e) => call("", "PATCH", { conditionSurvey: { done: e.currentTarget.checked } })}
                data-testid="om-survey"
              />
            )}
          </div>
        </SectionCard>

        {selling && (
          <SectionCard title={translate("Price (yearly)", "السعر (سنوياً)")}>
            {p.incomplete ? (
              <Text size="sm" c="dimmed">{translate("Set the", "حدد")} {(p.missing || []).join(", ")}.</Text>
            ) : (
              <div className="flex flex-col gap-1 text-sm" data-testid="om-pricing">
                <Row label={translate("Cost build a year", "التكلفة السنوية")} value={money(p.yearlyCost)} />
                <Row label={`${translate("Price from cost x O&M markup", "السعر من التكلفة × هامش التشغيل")} (${p.leversSource === "om" ? translate("O&M policy", "سياسة التشغيل") : translate("EPC levers - O&M policy not set yet", "معاملات EPC - لم تُحدد سياسة التشغيل بعد")})`} value={money(p.markupPrice)} />
                <Row label={translate("Tier price (kWp x rate, at least the minimum fee)", "سعر المستوى (القدرة × السعر، بحد أدنى للرسوم)")} value={p.tierPrice ? `${money(p.tierPrice.yearlyFee)} (${p.tierPrice.kwp} kWp x ${money(p.tierPrice.ratePerKwpYear)})` : "-"} />
                <Row label={translate("Minimum annual fee", "الحد الأدنى للرسوم السنوية")} value={money(p.minimumFee)} />
                <Row label={translate("Yearly fee", "الرسوم السنوية")} value={<strong>{money(p.yearlyFee)}</strong>} />
                <Row label={translate("Price per kWp a year", "السعر لكل ك.و ذروة سنوياً")} value={money(p.pricePerKwpYear)} />
                <Row label={translate("Contract value (yearly fee x term)", "قيمة العقد (الرسوم × المدة)")} value={money(p.contractValue)} />
                <Row label={translate("GP % (yearly)", "نسبة الربح (سنوياً)")} value={pct(p.gpPct)} />
                {(p.flags || []).filter((f) => f.code !== "NO_COST_BUILD").map((f) => (
                  <Alert key={f.code} color="red" variant="light" py={4} data-testid={`om-flag-${f.code}`}>{f.message}</Alert>
                ))}
                {p.mdRequired && <Text size="xs" c="red">{translate("MD sign-off required", "يلزم اعتماد المدير العام")}: {(p.mdReasons || []).join("; ")}</Text>}
              </div>
            )}
          </SectionCard>
        )}
      </div>

      <SectionCard title={translate("Installed systems covered", "الأنظمة المشمولة")}>
        <SitesEditor sites={sites} onChange={setSites} disabled={locked} />
        {!locked && <Button size="xs" mt="xs" loading={busy} onClick={() => call("", "PATCH", { sites })}>{translate("Save sites", "حفظ المواقع")}</Button>}
      </SectionCard>

      {selling && (
        <SectionCard title={translate("O&M cost build (a year)", "تكلفة التشغيل والصيانة (سنوياً)")}>
          <Table.ScrollContainer minWidth={820}>
            <Table fz="sm" verticalSpacing={4} data-testid="om-cost-lines">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{translate("Line type", "نوع البند")}</Table.Th>
                  <Table.Th>{translate("Qty", "الكمية")}</Table.Th>
                  <Table.Th>{translate("Unit", "الوحدة")}</Table.Th>
                  <Table.Th>{translate("Rate (EGP)", "السعر")}</Table.Th>
                  <Table.Th>{translate("Region", "المنطقة")}</Table.Th>
                  <Table.Th>{translate("Reason", "السبب")}</Table.Th>
                  <Table.Th className="text-right">{translate("Total", "الإجمالي")}</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {lines.map((l, i) => (
                  <Table.Tr key={i}>
                    <Table.Td>
                      <Select size="xs" value={l.type} disabled={locked} data={(policy?.costLineTypes || []).map((t) => ({ value: t.value, label: t.label }))} onChange={(v) => setLine(i, { type: v || "other" })} w={170} />
                    </Table.Td>
                    <Table.Td><NumberInput size="xs" value={l.qty} min={0} disabled={locked} onChange={(v) => setLine(i, { qty: Number(v) || 0 })} w={80} /></Table.Td>
                    <Table.Td><TextInput size="xs" value={l.unit || ""} disabled={locked} onChange={(e) => setLine(i, { unit: e.target.value })} w={70} /></Table.Td>
                    <Table.Td><NumberInput size="xs" value={l.rate} min={0} disabled={locked} onChange={(v) => setLine(i, { rate: Number(v) || 0 })} w={100} /></Table.Td>
                    <Table.Td><TextInput size="xs" value={l.region || ""} disabled={locked} onChange={(e) => setLine(i, { region: e.target.value })} w={140} /></Table.Td>
                    <Table.Td><TextInput size="xs" value={l.reason || ""} disabled={locked} onChange={(e) => setLine(i, { reason: e.target.value })} placeholder={l.type === "other" ? translate("required", "مطلوب") : ""} /></Table.Td>
                    <Table.Td className="text-right">{money((l.qty || 0) * (l.rate || 0))}</Table.Td>
                    <Table.Td>
                      {!locked && (
                        <ActionIcon variant="subtle" color="red" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label={translate("Remove line", "حذف البند")}>
                          <navIcons.Close size={14} />
                        </ActionIcon>
                      )}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {lines.length > 0 && policy && (
            <Text size="xs" c="dimmed">{lines.map((l) => policy.costLineTypes.find((t) => t.value === l.type)).filter(Boolean).filter((t, i, a) => a.indexOf(t) === i).map((t) => `${t!.label}: ${t!.basis} (${t!.source})`).join(" | ")}</Text>
          )}
          {!locked && (
            <Group mt="xs">
              <Button size="xs" variant="light" onClick={() => setLines([...lines, { type: "personnel", qty: 0, unit: "", rate: 0 }])}>{translate("Add a cost line", "إضافة بند تكلفة")}</Button>
              <Button size="xs" loading={busy} onClick={() => call("", "PATCH", { costLines: lines }, translate("Cost build saved - price recalculated", "تم حفظ التكلفة وإعادة حساب السعر"))} data-testid="om-save-costs">
                {translate("Save cost build", "حفظ التكلفة")}
              </Button>
            </Group>
          )}
        </SectionCard>
      )}

      {canEditContract && !["Won", "Lost"].includes(c.status) && (
        <Group mt="md">
          {c.status === "Draft" && <Button color="teal" onClick={() => setApproveOpen(true)} data-testid="om-approve">{translate("Approve", "اعتماد")}</Button>}
          {c.status === "Approved" && <Button onClick={() => call("/issue", "POST", {}, translate("O&M proposal issued", "تم إصدار العرض"))} loading={busy} data-testid="om-issue">{translate("Issue proposal", "إصدار العرض")}</Button>}
          {c.status === "Issued" && <Button color="green" onClick={() => setWonOpen(true)} data-testid="om-won">{translate("Mark Won", "تحديد كفائز")}</Button>}
          <Button variant="light" color="red" onClick={() => setLostOpen(true)}>{translate("Mark Lost", "تحديد كخاسر")}</Button>
        </Group>
      )}
      {c.approval?.approvedAt && (
        <Text size="xs" c="dimmed" mt="xs">
          {translate("Approved by", "اعتمده")} {c.approval.approvedByName} ({c.approval.approvedRole}){c.approval.reason ? ` - ${c.approval.reason}` : ""}
        </Text>
      )}

      {c.serviceContract?.number && (
        <SectionCard title={`${translate("Service contract", "عقد الخدمة")} ${c.serviceContract.number}: ${c.serviceContract.startDate} - ${c.serviceContract.endDate}`}>
          <Text size="sm" mb="xs">{translate("Renewal reminder", "تذكير التجديد")}: <strong>{c.serviceContract.renewalReminderAt}</strong></Text>
          <Table fz="sm" verticalSpacing={2} data-testid="om-schedule">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{translate("Due", "الاستحقاق")}</Table.Th>
                <Table.Th>{translate("Item", "البند")}</Table.Th>
                <Table.Th className="text-right">{translate("Amount", "المبلغ")}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {c.serviceContract.schedule.map((s, i) => (
                <Table.Tr key={s._id || i}>
                  <Table.Td>{s.dueDate}</Table.Td>
                  <Table.Td>{s.label}</Table.Td>
                  <Table.Td className="text-right">{s.amountEgp != null ? money(s.amountEgp) : ""}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <Text size="xs" c="dimmed" mt="xs">{translate("Invoices are scheduled here (quarterly in advance); they are raised in the ERP on their due dates - nothing is posted to accounting automatically.", "الفواتير مجدولة هنا (ربع سنوية مقدماً) وتُصدر في ERP في مواعيدها - لا يُرحّل شيء محاسبياً تلقائياً.")}</Text>
        </SectionCard>
      )}

      {(c.history || []).length > 0 && (
        <SectionCard title={translate("History", "السجل")}>
          <div className="flex flex-col gap-1 text-xs">
            {(c.history || []).slice().reverse().map((h, i) => (
              <span key={i}>{new Date(h.at).toLocaleString()} - {h.action}{h.byName ? ` - ${h.byName}` : ""}{h.note ? `: ${h.note}` : ""}</span>
            ))}
          </div>
        </SectionCard>
      )}
      {parent && (
        <Text size="sm" mt="sm">
          {translate("EPC project (unchanged)", "مشروع EPC (دون تغيير)")}: <Link className="text-blue-600 underline" to={`/${paths.commercial}/${paths.commercialProjects}/${parent._id}`}>{parent.projectCode}</Link>
        </Text>
      )}

      <Modal opened={approveOpen} onClose={() => setApproveOpen(false)} title={translate("Approve the O&M contract", "اعتماد عقد التشغيل والصيانة")} centered>
        {p.mdRequired && <Alert color="red" variant="light" mb="sm">{translate("MD sign-off required", "يلزم اعتماد المدير العام")}: {(p.mdReasons || []).join("; ")}</Alert>}
        <Textarea label={p.mdRequired ? translate("Reason (required)", "السبب (مطلوب)") : translate("Note (optional)", "ملاحظة (اختياري)")} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} data-testid="om-approve-reason" />
        <Group justify="flex-end" mt="sm">
          <Button variant="default" onClick={() => setApproveOpen(false)}>{translate("Cancel", "إلغاء")}</Button>
          <Button color="teal" loading={busy} onClick={async () => { if (await call("/approve", "POST", { reason }, translate("Approved", "تم الاعتماد"))) setApproveOpen(false); }} data-testid="om-approve-confirm">{translate("Approve", "اعتماد")}</Button>
        </Group>
      </Modal>
      <Modal opened={wonOpen} onClose={() => setWonOpen(false)} title={translate("Mark Won - create the service contract", "تحديد كفائز - إنشاء عقد الخدمة")} centered>
        <TextInput type="date" label={translate("Start date", "تاريخ البدء")} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        <Group justify="flex-end" mt="sm">
          <Button variant="default" onClick={() => setWonOpen(false)}>{translate("Cancel", "إلغاء")}</Button>
          <Button color="green" loading={busy} onClick={async () => { if (await call("/won", "POST", { startDate: startDate || undefined }, translate("Service contract created", "تم إنشاء عقد الخدمة"))) setWonOpen(false); }}>{translate("Mark Won", "تحديد كفائز")}</Button>
        </Group>
      </Modal>
      <Modal opened={lostOpen} onClose={() => setLostOpen(false)} title={translate("Mark Lost", "تحديد كخاسر")} centered>
        <Textarea label={translate("Reason", "السبب")} value={lostReason} onChange={(e) => setLostReason(e.target.value)} maxLength={300} />
        <Group justify="flex-end" mt="sm">
          <Button variant="default" onClick={() => setLostOpen(false)}>{translate("Cancel", "إلغاء")}</Button>
          <Button color="red" loading={busy} disabled={!lostReason.trim()} onClick={async () => { if (await call("/lost", "POST", { reason: lostReason })) setLostOpen(false); }}>{translate("Mark Lost", "تحديد كخاسر")}</Button>
        </Group>
      </Modal>
    </AdminLayoutBox>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3 border-b border-gray-50 py-1">
      <span className="text-gray-500">{label}</span>
      <span className="text-end">{value}</span>
    </div>
  );
}
