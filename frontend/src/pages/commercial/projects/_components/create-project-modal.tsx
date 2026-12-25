import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, NumberInput, Select, TextInput, Textarea } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import Modal from "@/components/ui/modal";
import {
  CategoryDetail,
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
import { useUser } from "@/context/UserContext";
import { canonicalCategory, categoryNames, findCategory } from "../../_shared/categories";

// 1 Dec 2026: a project created here also creates its CRM lead (or links the customer's existing
// unlinked lead) - MD and BDM only, enforced by the API. The CRM's manual channels (mirrors backend
// services/commercial/dealEngineLeadService.js#MANUAL_CHANNELS).
const CRM_MANUAL_CHANNELS = ["phone", "walk_in", "dealer", "referral", "event", "outreach", "email", "whatsapp"];
const newRequestId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * New Project (category first, then "Start with engineering" or "Start with basics" - DE-CR-CAT-01
 * 5.1) AND Edit Project (QA finding B1: "an Edit action ... that opens the same form as New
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
  const editing = !!project;
  const { user } = useUser();
  const [categoryDetails, setCategoryDetails] = useState<CategoryDetail[]>([]);
  const catLabel = categoryLabel(translate, categoryDetails);
  // B-01: how a new project starts (null until one of the two buttons is chosen).
  const [startMode, setStartMode] = useState<"engineering" | "basic" | null>(null);
  const [oneLineScope, setOneLineScope] = useState("");
  const [owner, setOwner] = useState("");
  const [team, setTeam] = useState<{ _id: string; name: string }[]>([]);
  const [nextStep, setNextStep] = useState("");
  const [nextStepDate, setNextStepDate] = useState("");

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
  // The size in the category's own unit (kWp, number of lights, litres per day).
  const [estimatedSize, setEstimatedSize] = useState<number | "">("");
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
      setOneLineScope(project.oneLineScope || "");
      setNextStep(project.nextStep || "");
      setNextStepDate(project.nextStepDate ? project.nextStepDate.slice(0, 10) : "");
      setEstimatedSize(project.estimatedSize?.value ?? "");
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
      setEstimatedSize("");
      setEstimatedValueEgp("");
      setStartMode(null);
      setOneLineScope("");
      setOwner(user?._id || "");
      setNextStep("");
      setNextStepDate("");
      setRequestId(newRequestId());
    }
    // The signed-in user is only the starting owner: a later user refresh must not clear the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, project]);

  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });

  useEffect(() => {
    if (!opened) return;
    privateRequest({ url: "commercial/projects/project-managers", language })
      .then((res) => setProjectManagers(res.data || []))
      .catch(() => setProjectManagers([]));
    privateRequest({ url: "commercial/projects/form-options", language })
      .then((res) => {
        setRegionDetails((res.data?.regionDetails as RegionDetail[]) || []);
        setCategoryDetails((res.data?.categoryDetails as CategoryDetail[]) || []);
      })
      .catch(() => setRegionDetails([]));
    // Owner of a project opened with basics: the CRM team (a user without CRM access keeps themselves).
    if (!project)
      privateRequest({ url: "crm/team", language })
        .then((res) => setTeam(Array.isArray(res.data) ? res.data : []))
        .catch(() => setTeam([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);
  const regionRequired = REGION_REQUIRED_COUNTRIES.includes(country);
  const hasRevision = !!project?.currentRevision;
  // C-03: fixed once the first BOQ line exists (the API says so on the project page).
  const categoryLocked = editing && (project!.state?.categoryLocked ?? hasRevision);
  const storedCategory = editing ? canonicalCategory(project!.category, categoryDetails) : "";
  const categoryChanged = editing && canonicalCategory(category, categoryDetails) !== storedCategory;
  const cat = findCategory(categoryDetails, category);
  const isPv = cat ? cat.isPv : true;
  // Tariff band and voltage level are PV questions; a stored value stays visible on any category.
  const showTariff = isPv || !!project?.tariffBand;
  const showVoltage = isPv || !!project?.voltageLevel;
  const basic = !editing && startMode === "basic";
  // Basic-mode header fields are also editable later on a project that was opened with basics.
  const showBasics = basic || (editing && !!project!.startedBasic);
  const showForm = editing || !!startMode;
  const regionChanged = !editing || (region || null) !== (project!.region || null);
  const siteChanged = editing && (regionChanged || (area || null) !== (project!.area || null));
  // A region/area change is repriced automatically; a country/category change resets the revision to Draft.
  const repriceWarning = editing && hasRevision && siteChanged && country === project!.country && !categoryChanged;
  const recalcWarning = editing && hasRevision && (country !== project!.country || categoryChanged);
  const areaOptions = regionRequired ? regionDetails.find((d) => d.region === region)?.areas || [] : [];
  const regionDetail = regionDetails.find((d) => d.region === region) || null;
  const pickedArea = areaOptions.find((a) => a.name === area) || null;
  // Required for a new project or a changed region; an existing project without an area may keep it blank.
  const areaRequired = !basic && regionRequired && areaOptions.length > 0 && regionChanged;
  const legacyRegionInvalid = editing && regionRequired && !!project?.region && !(EGYPT_REGIONS as readonly string[]).includes(project.region);

  const sizeLabel =
    !cat || cat.isPv ? translate("Estimated capacity, kWp", "القدرة التقديرية بالكيلووات") : translate(cat.sizeLabelEn, cat.sizeLabelAr);

  function sizeError() {
    if (estimatedSize === "") {
      if (basic || editing) return null;
      return isPv
        ? translate("Estimated capacity, kWp is required - a number above 0 with up to two decimals.", "القدرة التقديرية بالكيلووات مطلوبة - رقم أكبر من صفر بحد أقصى منزلتين عشريتين.")
        : translate(`${cat!.sizeLabelEn} is required - a number above 0.`, `${cat!.sizeLabelAr} مطلوب - رقم أكبر من صفر.`);
    }
    if (!(estimatedSize > 0) || Math.abs(Math.round(estimatedSize * 100) - estimatedSize * 100) >= 1e-6)
      return isPv
        ? translate("Estimated capacity, kWp must be above 0 with at most two decimals.", "القدرة التقديرية يجب أن تكون أكبر من صفر بحد أقصى منزلتين عشريتين.")
        : translate(`${cat!.sizeLabelEn} must be above 0.`, `${cat!.sizeLabelAr} يجب أن يكون أكبر من صفر.`);
    if (cat?.sizeKind === "lights" && !Number.isInteger(estimatedSize)) return translate("The number of lights is a whole number.", "عدد وحدات الإنارة رقم صحيح.");
    return null;
  }

  function validate() {
    const errs: Record<string, string> = {};
    if (!name.trim()) errs.name = translate("Project name is required.", "اسم المشروع مطلوب.");
    if (!customer) errs.customer = translate("Select a customer from the list, or create one.", "اختر عميلاً من القائمة أو أنشئ عميلاً.");
    if (!category) errs.category = translate("Choose a category.", "اختر الفئة.");
    if (!editing && !basic && !crmChannel) errs.crmChannel = translate("Choose how the customer reached us.", "اختر كيف وصل إلينا العميل.");
    if (!editing && !basic && !crmSource && crmChannel !== "whatsapp") errs.crmSource = translate("Choose where the customer came from.", "اختر مصدر العميل.");
    // Developer Note Rev 01, L4: an engineering start needs the size (now in the category's unit); B-04: optional with basics.
    const size = sizeError();
    if (size) errs.estimatedSize = size;
    if (basic) {
      if (!oneLineScope.trim()) errs.oneLineScope = translate("Say in one line what the client wants.", "اكتب في سطر واحد ما يطلبه العميل.");
      if (!owner) errs.owner = translate("Choose the owner.", "اختر المسؤول.");
      if (!region.trim()) errs.region = translate("Region is required.", "المنطقة مطلوبة.");
    }
    if (regionRequired && !region) errs.region = translate("Region is required for Egypt - it decides the installation and transport rates.", "المنطقة مطلوبة لمصر - تحدد أسعار التركيب والنقل.");
    if (areaRequired && !area) errs.area = translate("Choose the area - its distance from Cairo decides the transport band.", "اختر المنطقة الفرعية - بُعدها عن القاهرة يحدد فئة النقل.");
    setFieldErrors(errs);
    return Object.keys(errs).length === 0;
  }

  function handleSubmit() {
    if (!validate()) return;
    handleRequest(language, setLoading, setError, async () => {
      // An unchanged category keeps its stored spelling (a legacy "Street Lighting" is not rewritten).
      const sentCategory = editing && !categoryChanged ? project!.category : category;
      const basics = { oneLineScope: oneLineScope.trim() || null, nextStep: nextStep.trim() || null, nextStepDate: nextStepDate || null };
      const data = {
        name: name.trim(), customer: customer!._id, country, region: region || null,
        ...(regionRequired ? { area: area || null } : {}),
        ...(siteChanged && changeReason.trim() ? { changeReason: changeReason.trim() } : {}),
        category: sentCategory, scope, subCategory: subCategory || null, tariffBand: (showTariff && tariffBand.trim()) || null, voltageLevel: (showVoltage && voltageLevel) || null, projectManager: projectManager || null };
      if (editing) {
        const edit = showBasics ? { ...data, ...basics, estimatedSize: estimatedSize === "" ? null : estimatedSize } : data;
        const res = await privateRequest({ url: `commercial/projects/${project!._id}`, method: "PATCH", data: edit, language });
        onSaved?.(res.data as CommercialProject);
        onClose();
        return;
      }
      const size = estimatedSize === "" ? undefined : estimatedSize;
      const value = estimatedValueEgp === "" ? undefined : estimatedValueEgp;
      const crmLead = {
        channel: crmChannel || undefined,
        source: crmSource || undefined,
        governorate: crmGovernorate || undefined,
        partnerName: partnerName.trim() || undefined,
        // kWp is a PV figure only - never sent for lighting or water heating.
        estimatedKwp: isPv ? size : undefined,
        estimatedSize: size,
        estimatedValueEgp: value,
      };
      const res = await privateRequest({
        url: "commercial/projects",
        method: "POST",
        data: {
          ...data,
          startMode,
          estimatedSize: size ?? null,
          estimatedValueEgp: value,
          ...(basic ? { ...basics, owner } : {}),
          crmLead,
          requestId,
        },
        language,
      });
      const created = res.data.project as CommercialProject;
      const message = (res as { message?: string }).message;
      if (message) notifySuccess({ language, message });
      onClose();
      navigate(`/${paths.commercial}/${paths.commercialProjects}/${created._id}`);
    });
  }

  // A basic start needs channel and source only for a customer new to the CRM - the server decides.
  const crmHint = basic ? translate("Needed for a customer who is not in the CRM yet", "مطلوب للعميل غير المسجل بعد في إدارة العملاء") : undefined;
  const crmServerError = error && /\(the (CRM )?(channel|source)\)/.test(error) ? error : null;

  const ownerOptions = [...team, ...(user?._id && !team.some((u) => u._id === user._id) ? [{ _id: user._id, name: user.name || translate("Me", "أنا") }] : [])].map((u) => ({ value: u._id, label: u.name }));
  const categoryOptions = [...categoryNames(categoryDetails), ...(storedCategory && !categoryNames(categoryDetails).includes(storedCategory) ? [storedCategory] : [])].map((c) => ({ value: c, label: catLabel(c) }));

  const categorySelect = (
    <Select
      label={translate("Project Category", "فئة المشروع")}
      placeholder={translate("Select a category", "اختر فئة")}
      data={categoryOptions}
      value={category ? canonicalCategory(category, categoryDetails) : null}
      onChange={(v) => {
        // A size is in the old category's unit - never carried to another unit.
        if (findCategory(categoryDetails, v)?.sizeUnit !== cat?.sizeUnit) setEstimatedSize("");
        setCategory((v as CommercialCategory) || "");
      }}
      required
      error={fieldErrors.category}
      disabled={categoryLocked}
      description={categoryLocked ? translate("Fixed once a BOQ line exists - archive the project or open a new one to change it.", "ثابتة بعد إضافة أول بند - أرشف المشروع أو افتح مشروعاً جديداً لتغييرها.") : undefined}
      data-testid="project-category"
    />
  );
  const sizeInput = (
    <NumberInput
      label={sizeLabel}
      description={
        basic || editing
          ? translate("Optional - shown as \"Size to be confirmed\" until entered.", "اختياري - يظهر \"الحجم قيد التأكيد\" حتى إدخاله.")
          : isPv
            ? translate("Becomes the CRM lead's size and is compared with the design kWp.", "تصبح حجم العميل في CRM وتُقارن بالقدرة التصميمية.")
            : undefined
      }
      min={0}
      decimalScale={isPv || cat?.sizeKind !== "lights" ? 2 : 0}
      thousandSeparator={isPv ? undefined : ","}
      required={!basic && !editing}
      error={fieldErrors.estimatedSize}
      value={estimatedSize}
      onChange={(v) => setEstimatedSize(v === "" ? "" : Number(v))}
      data-testid={isPv ? "project-estimated-kwp" : "project-estimated-size"}
    />
  );

  return (
    <Modal opened={opened} onClose={onClose} title={editing ? translate("Edit Project", "تعديل المشروع") : translate("New Deal Engine Project", "مشروع تجاري جديد")} size="lg">
      <div className="flex flex-col gap-3">
        {editing && (
          <p className="text-xs text-gray-500">
            {project!.projectCode}
            {project!.dealNumber ? ` - ${project!.dealNumber}` : ""}
          </p>
        )}
        {!editing && (
          <>
            {categorySelect}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="project-start-mode">
              {(["engineering", "basic"] as const).map((m) => (
                <Button
                  key={m}
                  color="teal"
                  variant={startMode === m ? "filled" : "default"}
                  aria-pressed={startMode === m}
                  onClick={() => {
                    if (!category) return setFieldErrors({ category: translate("Choose a category.", "اختر الفئة.") });
                    setFieldErrors({});
                    setStartMode(m);
                  }}
                  data-testid={`start-${m === "basic" ? "basics" : "engineering"}`}
                >
                  {m === "engineering" ? translate("Start with engineering", "ابدأ بالهندسة") : translate("Start with basics", "ابدأ بالبيانات الأساسية")}
                </Button>
              ))}
            </div>
          </>
        )}
        {showForm && (
          <>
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
            <TextInput label={translate("Region / Location", "المنطقة / الموقع")} value={region} onChange={(e) => setRegion(e.target.value)} required={basic} error={fieldErrors.region} />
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
          {editing && categorySelect}
          <TextInput label={translate("Sub-type (optional)", "النوع الفرعي (اختياري)")} value={subCategory} onChange={(e) => setSubCategory(e.target.value)} />
        </div>
        {showBasics && (
          <>
            <TextInput label={translate("One-line scope", "النطاق في سطر واحد")} value={oneLineScope} maxLength={300} onChange={(e) => setOneLineScope(e.target.value)} required={basic} error={fieldErrors.oneLineScope} data-testid="project-one-line-scope" />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {!editing && (
                <Select label={translate("Owner", "المسؤول")} data={ownerOptions} value={owner || null} onChange={(v) => setOwner(v || "")} searchable required error={fieldErrors.owner} data-testid="project-owner" />
              )}
              {sizeInput}
              <TextInput label={translate("Next step (optional)", "الخطوة التالية (اختياري)")} value={nextStep} maxLength={300} onChange={(e) => setNextStep(e.target.value)} data-testid="project-next-step" />
              <TextInput type="date" label={translate("Next step date (optional)", "تاريخ الخطوة التالية (اختياري)")} value={nextStepDate} onChange={(e) => setNextStepDate(e.target.value)} data-testid="project-next-step-date" />
            </div>
          </>
        )}
        {!editing && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {!basic && sizeInput}
            <NumberInput
              label={translate("Expected value ex-VAT, EGP (optional)", "القيمة المتوقعة بدون ضريبة بالجنيه (اختياري)")}
              min={0}
              thousandSeparator=","
              value={estimatedValueEgp}
              onChange={(v) => setEstimatedValueEgp(v === "" ? "" : Number(v))}
              data-testid="project-expected-value"
            />
          </div>
        )}
        <Select
          label={translate("Project Scope", "نطاق المشروع")}
          data={COMMERCIAL_SCOPES}
          value={scope}
          allowDeselect={false}
          onChange={(v) => setScope((v as CommercialScope) || "Supply & Installation")}
        />
        <div className="grid grid-cols-2 gap-3">
          {showTariff && (
            <TextInput
              label={translate("Tariff band (optional)", "شريحة التعريفة (اختياري)")}
              placeholder={translate("e.g. Commercial tier 3", "مثال: تجاري الشريحة 3")}
              value={tariffBand}
              maxLength={80}
              onChange={(e) => setTariffBand(e.target.value)}
            />
          )}
          {showVoltage && (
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
          )}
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
                required={!basic}
                description={crmHint}
                error={fieldErrors.crmChannel}
                data-testid="project-crm-channel"
              />
              <Select
                label={translate("Source", "المصدر")}
                placeholder={crmChannel === "whatsapp" ? translate("WhatsApp Direct", "واتساب مباشر") : translate("Select a source", "اختر المصدر")}
                data={CRM_SOURCES as unknown as string[]}
                value={crmSource || null}
                onChange={(v) => setCrmSource(v || "")}
                required={!basic && crmChannel !== "whatsapp"}
                clearable={crmChannel === "whatsapp"}
                description={crmHint}
                error={fieldErrors.crmSource}
                data-testid="project-crm-source"
              />
              {crmServerError && (
                <p className="text-sm text-red-600 sm:col-span-2" data-testid="project-crm-error">{crmServerError}</p>
              )}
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
        {error && !crmServerError && <p className="text-sm text-red-600">{error}</p>}
        <Button onClick={handleSubmit} loading={loading} color="teal" fullWidth mt="sm">
          {editing ? translate("Save Changes", "حفظ التغييرات") : translate("Create Project", "إنشاء المشروع")}
        </Button>
          </>
        )}
      </div>
    </Modal>
  );
}
