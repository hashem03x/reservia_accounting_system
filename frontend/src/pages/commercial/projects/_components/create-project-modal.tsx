import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, NumberInput, Select, TextInput, Textarea } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import Modal from "@/components/ui/modal";
import {
  COMMERCIAL_CATEGORIES,
  COMMERCIAL_COUNTRIES,
  COMMERCIAL_SCOPES,
  CommercialCategory,
  CommercialProject,
  CommercialScope,
  EGYPT_REGIONS,
  REGION_REQUIRED_COUNTRIES,
  RegionDetail,
} from "@/types/commercial";
import { categoryLabel } from "../../_shared/categoryLabel";
import CustomerPicker, { CommercialCustomer } from "../../_shared/CustomerPicker";
import paths from "@/utils/constants/paths";
import { notifySuccess } from "@/utils/helpers/notifiers";
import { CRM_GOVERNORATES, CRM_SOURCES } from "@/types/crm";
import { CHANNEL_LABELS } from "../../../crm/_shared/lead-display";

// 1 Dec 2026: a project created here also creates its CRM lead (or links the customer's existing
// unlinked lead) - MD and BDM only, enforced by the API. The CRM's manual channels (mirrors backend
// services/commercial/dealEngineLeadService.js#MANUAL_CHANNELS).
const CRM_MANUAL_CHANNELS = ["phone", "walk_in", "dealer", "referral", "event", "outreach", "email", "whatsapp"];
const newRequestId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * New Project AND Edit Project (QA finding B1: "an Edit action ... that opens the same form as New
 * Project, writing to the existing project"). Region is a dropdown of the eight Rates matrix regions
 * and is required for Egypt (QA B2); other countries keep a free-text location. The backend
 * re-validates everything - this form only helps the user get it right first time.
 *
 * Editing region/country/category on a project that already has a calculated revision resets that
 * revision to Draft (the backend does it); the form warns before saving.
 */
export default function CreateProjectModal({
  opened,
  onClose,
  project = null,
  onSaved,
}: {
  opened: boolean;
  onClose: () => void;
  /** When given, the modal edits this project instead of creating one. */
  project?: CommercialProject | null;
  onSaved?: (p: CommercialProject) => void;
}) {
  const { translate, language } = useLanguage();
  const navigate = useNavigate();
  const catLabel = categoryLabel(translate);
  const editing = !!project;

  const [name, setName] = useState("");
  const [customer, setCustomer] = useState<CommercialCustomer | null>(null);
  const [country, setCountry] = useState("Egypt");
  const [region, setRegion] = useState("");
  // Region Management (18 Dec 2026): the area within the region (its distance decides the transport
  // band), the regions' areas from the API, and the optional reason recorded with a region change.
  const [area, setArea] = useState("");
  const [regionDetails, setRegionDetails] = useState<RegionDetail[]>([]);
  const [changeReason, setChangeReason] = useState("");
  const [category, setCategory] = useState<CommercialCategory | "">("");
  const [scope, setScope] = useState<CommercialScope>("Supply & Installation");
  const [subCategory, setSubCategory] = useState("");
  // Deal Engine C8 - the customer's tariff band and voltage level.
  const [tariffBand, setTariffBand] = useState("");
  const [voltageLevel, setVoltageLevel] = useState<string>("");
  // B5 - the same admin-managed Project Manager list the ERP Project uses.
  const [projectManager, setProjectManager] = useState<string>("");
  const [projectManagers, setProjectManagers] = useState<{ _id: string; name: string; isActive?: boolean }[]>([]);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  // The CRM lead (new projects only).
  const [crmChannel, setCrmChannel] = useState<string>("");
  const [crmSource, setCrmSource] = useState<string>("");
  const [crmGovernorate, setCrmGovernorate] = useState<string>("");
  const [partnerName, setPartnerName] = useState("");
  const [estimatedKwp, setEstimatedKwp] = useState<number | "">("");
  const [estimatedValueEgp, setEstimatedValueEgp] = useState<number | "">("");
  // One id per form session: a retried or double-clicked Create returns the same project (never a second one).
  const [requestId, setRequestId] = useState(newRequestId);

  // (Re)load the form whenever it opens - from the project when editing, blank when creating.
  useEffect(() => {
    if (!opened) return;
    setFieldErrors({});
    if (project) {
      setName(project.name);
      setCustomer(project.customer ? { _id: project.customer._id, name: project.customer.name, phone: project.customer.phone, customerNumber: project.customer.customerNumber } : null);
      setCountry(project.country || "Egypt");
      // A legacy free-text region that is not a Rates key is shown blank so the user must pick a valid one.
      const legacy = project.region || "";
      setRegion(REGION_REQUIRED_COUNTRIES.includes(project.country) ? ((EGYPT_REGIONS as readonly string[]).includes(legacy) ? legacy : "") : legacy);
      setArea(project.area || "");
      setChangeReason("");
      setCategory(project.category);
      setScope(project.scope);
      setSubCategory(project.subCategory || "");
      setTariffBand(project.tariffBand || "");
      setVoltageLevel(project.voltageLevel || "");
      setProjectManager(project.projectManager?._id || "");
    } else {
      setName("");
      setCustomer(null);
      setCountry("Egypt");
      setRegion("");
      setArea("");
      setChangeReason("");
      setCategory("");
      setScope("Supply & Installation");
      setSubCategory("");
      setProjectManager("");
      setCrmChannel("");
      setCrmSource("");
      setCrmGovernorate("");
      setPartnerName("");
      setEstimatedKwp("");
      setEstimatedValueEgp("");
      setRequestId(newRequestId());
    }
  }, [opened, project]);

  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });

  useEffect(() => {
    if (!opened) return;
    privateRequest({ url: "commercial/projects/project-managers", language })
      .then((res) => setProjectManagers(res.data || []))
      .catch(() => setProjectManagers([]));
    privateRequest({ url: "commercial/projects/form-options", language })
      .then((res) => setRegionDetails((res.data?.regionDetails as RegionDetail[]) || []))
      .catch(() => setRegionDetails([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);
  const regionRequired = REGION_REQUIRED_COUNTRIES.includes(country);
  const hasRevision = !!project?.currentRevision;
  const regionChanged = !editing || (region || null) !== (project!.region || null);
  const siteChanged = editing && (regionChanged || (area || null) !== (project!.area || null));
  // A region/area change is repriced automatically; a country/category change resets the revision to Draft.
  const repriceWarning = editing && hasRevision && siteChanged && country === project!.country && category === project!.category;
  const recalcWarning = editing && hasRevision && (country !== project!.country || category !== project!.category);
  const areaOptions = regionRequired ? regionDetails.find((d) => d.region === region)?.areas || [] : [];
  const regionDetail = regionDetails.find((d) => d.region === region) || null;
  const pickedArea = areaOptions.find((a) => a.name === area) || null;
  // Required for a new project or a changed region; an existing project without an area may keep it blank.
  const areaRequired = regionRequired && areaOptions.length > 0 && regionChanged;
  const legacyRegionInvalid = editing && regionRequired && !!project?.region && !(EGYPT_REGIONS as readonly string[]).includes(project.region);

  function validate() {
    const errs: Record<string, string> = {};
    if (!name.trim()) errs.name = translate("Project name is required.", "اسم المشروع مطلوب.");
    if (!customer) errs.customer = translate("Select a customer from the list, or create one.", "اختر عميلاً من القائمة أو أنشئ عميلاً.");
    if (!category) errs.category = translate("Choose a category.", "اختر الفئة.");
    if (!editing && !crmChannel) errs.crmChannel = translate("Choose how the customer reached us.", "اختر كيف وصل إلينا العميل.");
    if (!editing && !crmSource && crmChannel !== "whatsapp") errs.crmSource = translate("Choose where the customer came from.", "اختر مصدر العميل.");
    // Developer Note Rev 01, L4: the same size rule as the CRM's New Lead - mandatory, above 0, two decimals.
    if (!editing) {
      const kwpOk = typeof estimatedKwp === "number" && estimatedKwp > 0 && Math.abs(Math.round(estimatedKwp * 100) - estimatedKwp * 100) < 1e-6;
      if (!kwpOk)
        errs.estimatedKwp =
          estimatedKwp === ""
            ? translate("Estimated capacity, kWp is required - a number above 0 with up to two decimals.", "القدرة التقديرية بالكيلووات مطلوبة - رقم أكبر من صفر بحد أقصى منزلتين عشريتين.")
            : translate("Estimated capacity, kWp must be above 0 with at most two decimals.", "القدرة التقديرية يجب أن تكون أكبر من صفر بحد أقصى منزلتين عشريتين.");
    }
    if (regionRequired && !region) errs.region = translate("Region is required for Egypt - it decides the installation and transport rates.", "المنطقة مطلوبة لمصر - تحدد أسعار التركيب والنقل.");
    if (areaRequired && !area) errs.area = translate("Choose the area - its distance from Cairo decides the transport band.", "اختر المنطقة الفرعية - بُعدها عن القاهرة يحدد فئة النقل.");
    setFieldErrors(errs);
    return Object.keys(errs).length === 0;
  }

  function handleSubmit() {
    if (!validate()) return;
    handleRequest(language, setLoading, setError, async () => {
      const data = {
        name: name.trim(), customer: customer!._id, country, region: region || null,
        ...(regionRequired ? { area: area || null } : {}),
        ...(siteChanged && changeReason.trim() ? { changeReason: changeReason.trim() } : {}),
        category, scope, subCategory: subCategory || null, tariffBand: tariffBand.trim() || null, voltageLevel: voltageLevel || null, projectManager: projectManager || null };
      if (editing) {
        const res = await privateRequest({ url: `commercial/projects/${project!._id}`, method: "PATCH", data, language });
        onSaved?.(res.data as CommercialProject);
        onClose();
        return;
      }
      const crmLead = {
        channel: crmChannel,
        source: crmSource || undefined,
        governorate: crmGovernorate || undefined,
        partnerName: partnerName.trim() || undefined,
        estimatedKwp: estimatedKwp === "" ? undefined : estimatedKwp,
        estimatedValueEgp: estimatedValueEgp === "" ? undefined : estimatedValueEgp,
      };
      const res = await privateRequest({ url: "commercial/projects", method: "POST", data: { ...data, crmLead, requestId }, language });
      const created = res.data.project as CommercialProject;
      const message = (res as { message?: string }).message;
      if (message) notifySuccess({ language, message });
      onClose();
      navigate(`/${paths.commercial}/${paths.commercialProjects}/${created._id}`);
    });
  }

  return (
    <Modal opened={opened} onClose={onClose} title={editing ? translate("Edit Project", "تعديل المشروع") : translate("New Deal Engine Project", "مشروع تجاري جديد")} size="lg">
      <div className="flex flex-col gap-3">
        {editing && (
          <p className="text-xs text-gray-500">
            {project!.projectCode}
            {project!.dealNumber ? ` - ${project!.dealNumber}` : ""}
          </p>
        )}
        <TextInput label={translate("Project Name", "اسم المشروع")} value={name} onChange={(e) => setName(e.target.value)} required error={fieldErrors.name} />
        <CustomerPicker value={customer} onChange={setCustomer} required error={fieldErrors.customer} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select
            label={translate("Country", "الدولة")}
            data={COMMERCIAL_COUNTRIES}
            value={country}
            allowDeselect={false}
            onChange={(v) => {
              const next = v || "Egypt";
              if (REGION_REQUIRED_COUNTRIES.includes(next) !== REGION_REQUIRED_COUNTRIES.includes(country)) {
                setRegion("");
                setArea("");
              }
              setCountry(next);
            }}
          />
          {regionRequired ? (
            <Select
              label={translate("Region (Rates matrix)", "المنطقة (جدول الأسعار)")}
              placeholder={translate("Select a region", "اختر المنطقة")}
              data={EGYPT_REGIONS as unknown as string[]}
              value={region || null}
              onChange={(v) => {
                // Region and area stay in step: a new region clears the area of the old one.
                if ((v || "") !== region) setArea("");
                setRegion(v || "");
              }}
              searchable
              required
              withAsterisk
              error={fieldErrors.region}
              data-testid="project-region"
            />
          ) : (
            <TextInput label={translate("Region / Location", "المنطقة / الموقع")} value={region} onChange={(e) => setRegion(e.target.value)} />
          )}
        </div>
        {regionRequired && region && areaOptions.length > 0 && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select
              label={translate("Area", "المنطقة الفرعية")}
              placeholder={translate("Select the area", "اختر المنطقة الفرعية")}
              data={areaOptions.map((a) => ({ value: a.name, label: a.name }))}
              value={area || null}
              onChange={(v) => setArea(v || "")}
              searchable
              required={areaRequired}
              withAsterisk={areaRequired}
              error={fieldErrors.area}
              description={!areaRequired && !area ? translate("Not set on this project - choose it to price transport by distance band.", "غير محددة لهذا المشروع - اخترها لتسعير النقل حسب فئة المسافة.") : undefined}
              data-testid="project-area"
            />
            <div className="flex flex-col justify-end pb-1 text-sm" data-testid="project-distance-band">
              <span className="text-xs text-gray-500">{translate("Transport pricing", "تسعير النقل")}</span>
              <span className="font-medium">
                {regionDetail?.transportBasis === "cairo"
                  ? translate("Cairo rates", "أسعار القاهرة")
                  : pickedArea && pickedArea.band
                    ? `${translate("Distance band", "فئة المسافة")}: ${pickedArea.band}${pickedArea.distanceKm != null ? ` (${pickedArea.distanceKm} ${translate("km from Cairo", "كم من القاهرة")})` : ""}`
                    : regionDetail && regionDetail.bands.length === 1
                      ? `${translate("Distance band", "فئة المسافة")}: ${regionDetail.bands[0]}`
                      : translate("Choose the area to see its band", "اختر المنطقة الفرعية لعرض فئتها")}
              </span>
            </div>
          </div>
        )}
        {legacyRegionInvalid && (
          <Alert color="yellow" variant="light">
            {translate(
              `The saved region "${project!.region}" is not one of the Rates matrix regions, so this project cannot be calculated. Choose the correct region above.`,
              `المنطقة المحفوظة "${project!.region}" ليست من مناطق جدول الأسعار، لذا لا يمكن حساب المشروع. اختر المنطقة الصحيحة.`
            )}
          </Alert>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select
            label={translate("Project Category", "فئة المشروع")}
            placeholder={translate("Select a category", "اختر فئة")}
            data={COMMERCIAL_CATEGORIES.map((c) => ({ value: c, label: catLabel(c) }))}
            value={category || null}
            onChange={(v) => setCategory((v as CommercialCategory) || "")}
            required
            error={fieldErrors.category}
            disabled={editing && hasRevision}
            description={editing && hasRevision ? translate("Fixed once a revision exists - duplicate the project to change it.", "ثابتة بعد إنشاء نسخة - انسخ المشروع لتغييرها.") : undefined}
          />
          <TextInput label={translate("Sub-type (optional)", "النوع الفرعي (اختياري)")} value={subCategory} onChange={(e) => setSubCategory(e.target.value)} />
        </div>
        <Select
          label={translate("Project Scope", "نطاق المشروع")}
          data={COMMERCIAL_SCOPES}
          value={scope}
          allowDeselect={false}
          onChange={(v) => setScope((v as CommercialScope) || "Supply & Installation")}
        />
        <div className="grid grid-cols-2 gap-3">
          <TextInput
            label={translate("Tariff band (optional)", "شريحة التعريفة (اختياري)")}
            placeholder={translate("e.g. Commercial tier 3", "مثال: تجاري الشريحة 3")}
            value={tariffBand}
            maxLength={80}
            onChange={(e) => setTariffBand(e.target.value)}
          />
          <Select
            label={translate("Voltage level (optional)", "مستوى الجهد (اختياري)")}
            data={[
              { value: "LV", label: translate("Low voltage (380 V)", "جهد منخفض (380 فولت)") },
              { value: "MV", label: translate("Medium voltage", "جهد متوسط") },
              { value: "HV", label: translate("High voltage", "جهد عالي") },
            ]}
            value={voltageLevel || null}
            onChange={(v) => setVoltageLevel(v || "")}
            clearable
          />
        </div>
        <Select
          label={translate("Project Manager (optional)", "مدير المشروع (اختياري)")}
          description={translate("Carried over to the ERP project when this deal is Won.", "يُنقل إلى مشروع النظام عند ربح الصفقة.")}
          placeholder={translate("Not yet assigned", "لم يُحدد بعد")}
          data={projectManagers.filter((m) => m.isActive !== false || m._id === projectManager).map((m) => ({ value: m._id, label: m.name }))}
          value={projectManager || null}
          onChange={(v) => setProjectManager(v || "")}
          searchable
          clearable
        />
        {!editing && (
          <div className="flex flex-col gap-3 rounded-md border border-teal-100 bg-teal-50/40 p-3" data-testid="project-crm-lead">
            <div>
              <div className="text-sm font-semibold">{translate("CRM lead", "العميل المحتمل في إدارة العملاء")}</div>
              <div className="text-xs text-gray-600">
                {translate(
                  "Creating the project also creates its lead in the CRM pipeline (stage New), linked to this project. If the customer's phone already has a CRM lead without a project, that lead is linked instead - it is not changed or duplicated.",
                  "إنشاء المشروع ينشئ أيضاً عميلاً محتملاً في مسار إدارة العملاء (مرحلة جديد) مرتبطاً بهذا المشروع. إذا كان لرقم العميل عميل محتمل بدون مشروع، يتم ربطه بدلاً من ذلك دون تعديله أو تكراره."
                )}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Select
                label={translate("How did the customer reach us?", "كيف وصل إلينا العميل؟")}
                placeholder={translate("Select a channel", "اختر القناة")}
                data={CRM_MANUAL_CHANNELS.map((c) => ({ value: c, label: translate(CHANNEL_LABELS[c]?.en || c, CHANNEL_LABELS[c]?.ar || c) }))}
                value={crmChannel || null}
                onChange={(v) => setCrmChannel(v || "")}
                required
                error={fieldErrors.crmChannel}
                data-testid="project-crm-channel"
              />
              <Select
                label={translate("Source", "المصدر")}
                placeholder={crmChannel === "whatsapp" ? translate("WhatsApp Direct", "واتساب مباشر") : translate("Select a source", "اختر المصدر")}
                data={CRM_SOURCES as unknown as string[]}
                value={crmSource || null}
                onChange={(v) => setCrmSource(v || "")}
                required={crmChannel !== "whatsapp"}
                clearable={crmChannel === "whatsapp"}
                error={fieldErrors.crmSource}
                data-testid="project-crm-source"
              />
              {crmChannel === "dealer" && (
                <TextInput label={translate("Dealer / partner name (optional)", "اسم الموزع / الشريك (اختياري)")} value={partnerName} maxLength={150} onChange={(e) => setPartnerName(e.target.value)} />
              )}
              <Select
                label={translate("Governorate (optional)", "المحافظة (اختياري)")}
                data={CRM_GOVERNORATES.map((g) => ({ value: g.en, label: translate(g.en, g.ar) }))}
                value={crmGovernorate || null}
                onChange={(v) => setCrmGovernorate(v || "")}
                searchable
                clearable
              />
              <NumberInput
                label={translate("Estimated capacity, kWp", "القدرة التقديرية بالكيلووات")}
                description={translate("Becomes the CRM lead's size and is compared with the design kWp.", "تصبح حجم العميل في CRM وتُقارن بالقدرة التصميمية.")}
                min={0}
                decimalScale={2}
                required
                error={fieldErrors.estimatedKwp}
                value={estimatedKwp}
                onChange={(v) => setEstimatedKwp(v === "" ? "" : Number(v))}
                data-testid="project-estimated-kwp"
              />
              <NumberInput
                label={translate("Estimated project value, EGP (optional)", "القيمة التقديرية للمشروع بالجنيه (اختياري)")}
                min={0}
                thousandSeparator=","
                value={estimatedValueEgp}
                onChange={(v) => setEstimatedValueEgp(v === "" ? "" : Number(v))}
              />
            </div>
          </div>
        )}
        {repriceWarning && (
          <Alert color="orange" variant="light" title={translate("The current revision will be repriced", "سيُعاد تسعير النسخة الحالية")} data-testid="project-region-change-warning">
            <p className="mb-2">
              {translate(
                "Changing the region or area changes the installation rate, the distance-band transport and the yield. The current revision (every option) is repriced automatically for the new site, every sign-off is reset and it must be approved again. The change and the price before and after are recorded in the project history.",
                "تغيير المنطقة أو المنطقة الفرعية يغيّر سعر التركيب ونقل فئة المسافة والإنتاجية. سيُعاد تسعير النسخة الحالية (كل الخيارات) تلقائياً للموقع الجديد، وتُلغى جميع الموافقات ويجب اعتمادها من جديد. يُسجل التغيير والسعر قبله وبعده في سجل المشروع."
              )}
            </p>
            <Textarea
              label={translate("Reason for the change (kept in the project history)", "سبب التغيير (يُحفظ في سجل المشروع)")}
              value={changeReason}
              onChange={(e) => setChangeReason(e.currentTarget.value)}
              maxLength={500}
              autosize
              minRows={2}
              data-testid="project-change-reason"
            />
          </Alert>
        )}
        {recalcWarning && (
          <Alert color="orange" variant="light" title={translate("The current revision will be reset to Draft", "سيتم إعادة النسخة الحالية إلى مسودة")}>
            {translate(
              "Changing the country or category changes the rates and the engine. Every sign-off on the current revision is reset and it must be recalculated on the Engineering Input tab before it can be approved or issued.",
              "تغيير الدولة أو الفئة يغيّر الأسعار والمحرك. سيتم إلغاء جميع الموافقات على النسخة الحالية ويجب إعادة حسابها من تبويب المدخلات الفنية قبل الموافقة أو الإصدار."
            )}
          </Alert>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button onClick={handleSubmit} loading={loading} color="teal" fullWidth mt="sm">
          {editing ? translate("Save Changes", "حفظ التغييرات") : translate("Create Project", "إنشاء المشروع")}
        </Button>
      </div>
    </Modal>
  );
}
