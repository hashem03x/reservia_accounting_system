import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Badge, Button, Select, Table, TextInput } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorSection from "@/components/ui/sections/error";
import EmptySection from "@/components/ui/sections/empty";
import Modal from "@/components/ui/modal";
import ErrorAlert from "@/components/ui/error-alert";
import paths from "@/utils/constants/paths";
import { CATEGORIES_WITH_ENGINE, COMMERCIAL_COUNTRIES, CommercialCategory, EGYPT_REGIONS, REGION_REQUIRED_COUNTRIES, SandboxSimulation } from "@/types/commercial";
import { formatDate } from "@/utils/helpers/date-formaters";
import { categoryLabel } from "../_shared/categoryLabel";

// MD Project Sandbox (8 Dec 2026) - private BOQ/pricing simulations. Deliberately NOT a real Deal
// Engine project: no projectCode/dealNumber, no customer, no approval workflow - see
// services/commercial/sandboxService.js's header comment. Every route behind this page is
// MD-only, enforced server-side; this page is only reachable at all because the nav/route gate
// already hid it from everyone else.
export default function SandboxDashboard() {
  const { translate, language } = useLanguage();
  const navigate = useNavigate();
  const catLabel = categoryLabel(translate);
  useDocumentTitle(`${translate("Project Sandbox", "بيئة تجارب المشاريع")} | Reservia Deal Engine`);

  const { privateRequest, loading, setLoading, error, setError, data, setData } = useDataHandler<SandboxSimulation[]>({ initialData: [], initialLoading: true });
  const [opened, { open, close }] = useDisclosure();
  const [form, setForm] = useState<{ name: string; category: CommercialCategory | ""; country: string; region: string }>({ name: "", category: "", country: "Egypt", region: "" });
  const create = useDataHandler<null>({ initialData: null });
  const [deleteTarget, setDeleteTarget] = useState<SandboxSimulation | null>(null);
  const del = useDataHandler<null>({ initialData: null });

  function load() {
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({ url: "commercial/sandbox", language });
      setData(res.data as SandboxSimulation[]);
    });
  }
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps

  function submit() {
    handleRequest(language, create.setLoading, create.setError, async () => {
      const res = await create.privateRequest({
        url: "commercial/sandbox",
        method: "POST",
        data: { name: form.name, category: form.category, country: form.country || undefined, region: form.region || undefined },
        language,
      });
      close();
      setForm({ name: "", category: "", country: "Egypt", region: "" });
      navigate(`/${paths.commercial}/${paths.commercialSandbox}/${(res.data as SandboxSimulation)._id}`);
    });
  }

  function duplicate(sim: SandboxSimulation) {
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({ url: `commercial/sandbox/${sim._id}/duplicate`, method: "POST", data: { name: `${sim.name} (copy)` }, language });
      navigate(`/${paths.commercial}/${paths.commercialSandbox}/${(res.data as SandboxSimulation)._id}`);
    });
  }

  function confirmDelete() {
    if (!deleteTarget) return;
    handleRequest(language, del.setLoading, del.setError, async () => {
      await del.privateRequest({ url: `commercial/sandbox/${deleteTarget._id}`, method: "DELETE", language });
      setDeleteTarget(null);
      load();
    });
  }

  const regionRequired = REGION_REQUIRED_COUNTRIES.includes(form.country);
  const egp = (n: number | null | undefined) => (n == null ? "-" : Math.round(n).toLocaleString("en-US"));

  return (
    <AdminLayoutBox
      header={{
        title: translate("Project Sandbox", "بيئة تجارب المشاريع"),
        subTitle: translate(
          "Experiment with technical configurations, BOQs and pricing - nothing here creates a real project, consumes a project number, or affects approvals, ERP or CRM.",
          "جرّب الإعدادات الفنية وجداول الكميات والتسعير - لا شيء هنا يُنشئ مشروعًا حقيقيًا أو يستهلك رقم مشروع أو يؤثر على الموافقات أو ERP أو CRM."
        ),
        sideElements: (
          <Button color="teal" onClick={open} data-testid="sandbox-new">
            {translate("New simulation", "محاكاة جديدة")}
          </Button>
        ),
      }}
    >
      {loading ? (
        <LoadingSection />
      ) : error ? (
        <ErrorSection errorTitle={translate("Could not load simulations", "تعذر تحميل المحاكاة")} errorMessage={error} button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: load }} />
      ) : !data.length ? (
        <EmptySection useDefaultImg message={translate("No simulations yet. Start one to experiment with a BOQ and pricing without creating a real project.", "لا توجد محاكاة بعد. ابدأ واحدة لتجربة جدول الكميات والتسعير دون إنشاء مشروع حقيقي.")} />
      ) : (
        <div className="overflow-x-auto">
          <Table striped highlightOnHover miw={1150} data-testid="sandbox-table">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{translate("Code", "الكود")}</Table.Th>
                <Table.Th>{translate("Simulation", "المحاكاة")}</Table.Th>
                <Table.Th>{translate("Category", "الفئة")}</Table.Th>
                <Table.Th>{translate("Capacity", "القدرة")}</Table.Th>
                <Table.Th>{translate("Est. COGS", "التكلفة التقديرية")}</Table.Th>
                <Table.Th>{translate("Est. price", "السعر التقديري")}</Table.Th>
                <Table.Th>{translate("Est. GP", "الربح التقديري")}</Table.Th>
                <Table.Th>{translate("Status", "الحالة")}</Table.Th>
                <Table.Th>{translate("Last modified", "آخر تعديل")}</Table.Th>
                <Table.Th></Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.map((s) => (
                <Table.Tr key={s._id} data-testid={`sandbox-row-${s.simCode}`}>
                  <Table.Td className="font-mono cursor-pointer" onClick={() => navigate(`/${paths.commercial}/${paths.commercialSandbox}/${s._id}`)}>
                    {s.simCode}
                  </Table.Td>
                  <Table.Td className="cursor-pointer font-medium" onClick={() => navigate(`/${paths.commercial}/${paths.commercialSandbox}/${s._id}`)}>
                    {s.name}
                  </Table.Td>
                  <Table.Td>{catLabel(s.category)}</Table.Td>
                  <Table.Td>{s.lastResult?.pricing?.designKwp != null ? `${s.lastResult.pricing.designKwp} kWp` : "-"}</Table.Td>
                  <Table.Td>{egp(s.lastResult?.pricing?.cogs)}</Table.Td>
                  <Table.Td>{egp(s.lastResult?.pricing?.netExclVat)}</Table.Td>
                  <Table.Td>{egp(s.lastResult?.pricing?.grossProfit)}</Table.Td>
                  <Table.Td>
                    <Badge color={s.status === "calculated" ? "teal" : "gray"} variant="light">
                      {s.status === "calculated" ? translate("Calculated", "محسوبة") : translate("Draft", "مسودة")}
                    </Badge>
                  </Table.Td>
                  <Table.Td className="text-xs text-gray-500">{formatDate(s.updatedAt, language)}</Table.Td>
                  <Table.Td>
                    <div className="flex gap-2">
                      <Button size="xs" variant="light" onClick={() => duplicate(s)} data-testid={`sandbox-duplicate-${s.simCode}`}>
                        {translate("Duplicate", "نسخ")}
                      </Button>
                      <Button size="xs" variant="light" color="red" onClick={() => setDeleteTarget(s)} data-testid={`sandbox-delete-${s.simCode}`}>
                        {translate("Delete", "حذف")}
                      </Button>
                    </div>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </div>
      )}

      <Modal opened={opened} onClose={close} title={translate("New simulation", "محاكاة جديدة")} size="md">
        <div className="flex flex-col gap-3">
          <TextInput label={translate("Name", "الاسم")} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} data-testid="sandbox-name" />
          <Select
            label={translate("Category", "الفئة")}
            placeholder={translate("Select a category", "اختر فئة")}
            data={CATEGORIES_WITH_ENGINE.map((c) => ({ value: c, label: catLabel(c) }))}
            value={form.category || null}
            onChange={(v) => setForm({ ...form, category: (v as CommercialCategory) || "" })}
            required
            data-testid="sandbox-category"
          />
          <div className="grid grid-cols-2 gap-3">
            <Select
              label={translate("Country", "الدولة")}
              data={COMMERCIAL_COUNTRIES}
              value={form.country}
              allowDeselect={false}
              onChange={(v) => setForm({ ...form, country: v || "Egypt", region: "" })}
            />
            {regionRequired ? (
              <Select
                label={translate("Region", "المنطقة")}
                placeholder={translate("Select a region", "اختر المنطقة")}
                data={EGYPT_REGIONS as unknown as string[]}
                value={form.region || null}
                onChange={(v) => setForm({ ...form, region: v || "" })}
              />
            ) : (
              <TextInput label={translate("Region / Location", "المنطقة / الموقع")} value={form.region} onChange={(e) => setForm({ ...form, region: e.target.value })} />
            )}
          </div>
          <Button color="teal" onClick={submit} loading={create.loading} disabled={!form.name.trim() || !form.category} data-testid="sandbox-create">
            {translate("Start simulation", "بدء المحاكاة")}
          </Button>
          {create.error && <ErrorAlert error={create.error} />}
        </div>
      </Modal>

      <Modal opened={!!deleteTarget} onClose={() => setDeleteTarget(null)} title={translate("Delete simulation", "حذف المحاكاة")} size="sm">
        <div className="flex flex-col gap-3">
          <p>{translate(`Delete "${deleteTarget?.name}" (${deleteTarget?.simCode})? This cannot be undone.`, `حذف "${deleteTarget?.name}" (${deleteTarget?.simCode})؟ لا يمكن التراجع عن هذا.`)}</p>
          <div className="flex justify-end gap-2">
            <Button variant="default" onClick={() => setDeleteTarget(null)}>
              {translate("Cancel", "إلغاء")}
            </Button>
            <Button color="red" onClick={confirmDelete} loading={del.loading} data-testid="sandbox-confirm-delete">
              {translate("Delete", "حذف")}
            </Button>
          </div>
          {del.error && <ErrorAlert error={del.error} />}
        </div>
      </Modal>
    </AdminLayoutBox>
  );
}
