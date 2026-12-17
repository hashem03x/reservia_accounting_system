import { useEffect, useState } from "react";
import { Badge, Button, Checkbox, Group, Menu, Modal, Select, Switch, Table, Text, TextInput, Tooltip } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import { formatAmount } from "@/utils/helpers/format-amount";
import { notifyError, notifySuccess } from "@/utils/helpers/notifiers";
import errorMessage from "@/utils/helpers/error-message";
import { navIcons } from "@/components/icons";
import { CommercialProject, CommercialRevision, CommercialRevisionOption } from "@/types/commercial";

// Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026), Part 1 - up to 3 priced alternatives
// (A/B/C) inside one revision. This panel manages the OPTION SET itself (add/duplicate, rename,
// mark Recommended, remove, and - once a proposal is approved for issue - record which option the
// customer accepted, which commercialHandoffService.js#wonReadiness then requires before Won).
//
// Developer Note Rev 01 (17 Dec 2026): click a row (or the A | B | C pills above the tabs) to edit
// that option in the Engineering Input / BOQ / Pricing / Feasibility tabs (P2); remove asks for
// confirmation and is not offered for the Recommended, the accepted or the last option (P3 - the API
// refuses them too); Capacity = design kWp (+ battery kWh for hybrid) (P4); "Set as Recommended" (P5);
// "Include in proposal" per option - at least one, the Recommended one always (P1).

const pct = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? `${Math.round(v * 1000) / 10}%` : "-");
const num = (v: number) => (Math.round(v * 100) / 100).toLocaleString("en-US");

/** P4: "120 kWp" or "120 kWp + 200 kWh" (hybrid) - from the option's own stored result, "-" when absent (never estimated). */
export function capacityLabel(option: CommercialRevisionOption) {
  const kwp = option.capacity?.designKwp ?? option.pricing?.designKwp ?? null;
  const kwh = option.capacity?.batteryKwh ?? null;
  if (!(typeof kwp === "number" && kwp > 0) && !(typeof kwh === "number" && kwh > 0)) return "-";
  const parts = [];
  if (typeof kwp === "number" && kwp > 0) parts.push(`${num(kwp)} kWp`);
  if (typeof kwh === "number" && kwh > 0) parts.push(`${num(kwh)} kWh`);
  return parts.join(" + ");
}

function OptionRow({ option, currency, canManage, onRename, onRecommend, onRemove, removable, viewing, onSelect, onInclude, includeLocked }: {
  option: CommercialRevisionOption; currency: string; canManage: boolean;
  onRename: (key: string, name: string) => void; onRecommend: (key: string) => void; onRemove: (key: string) => void; removable: boolean;
  viewing: boolean; onSelect?: (key: string) => void; onInclude: (key: string, include: boolean) => void; includeLocked: string | null;
}) {
  const { translate } = useLanguage();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(option.name);
  const money = (v: number | null | undefined) => formatAmount(typeof v === "number" ? v : null, currency);
  return (
    <Table.Tr data-testid={`option-row-${option.key}`} bg={viewing ? "var(--mantine-color-blue-light)" : undefined} onClick={() => onSelect?.(option.key)} className={onSelect ? "cursor-pointer" : ""}>
      <Table.Td>
        <Group gap={6} wrap="nowrap">
          <Badge variant="light" color="gray">{option.key}</Badge>
          {renaming ? (
            <TextInput
              size="xs"
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
              onBlur={() => { setRenaming(false); if (name.trim() && name !== option.name) onRename(option.key, name.trim()); }}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              onClick={(e) => e.stopPropagation()}
              autoFocus
            />
          ) : (
            <Text fw={500} size="sm">
              {option.name}
            </Text>
          )}
          {option.isRecommended && <Badge color="teal" variant="light">{translate("Recommended", "موصى به")}</Badge>}
          {viewing && <Badge variant="outline" size="xs">{translate("Editing", "قيد التعديل")}</Badge>}
        </Group>
      </Table.Td>
      <Table.Td className="text-right" data-testid={`option-capacity-${option.key}`}>{capacityLabel(option)}</Table.Td>
      <Table.Td className="text-right">{money(option.pricing?.netExclVat)}</Table.Td>
      <Table.Td className="text-right">{money(option.pricing?.grossInclVat)}</Table.Td>
      <Table.Td className="text-right">{pct(option.pricing?.grossProfitPct)}</Table.Td>
      <Table.Td onClick={(e) => e.stopPropagation()}>
        <Tooltip label={includeLocked || ""} disabled={!includeLocked} withinPortal>
          <span>
            <Checkbox
              size="xs"
              aria-label={translate(`Include option ${option.key} in proposal`, `تضمين الخيار ${option.key} في العرض`)}
              data-testid={`option-include-${option.key}`}
              checked={option.includeInProposal !== false}
              disabled={!canManage || !!includeLocked}
              onChange={(e) => onInclude(option.key, e.currentTarget.checked)}
            />
          </span>
        </Tooltip>
      </Table.Td>
      {canManage && (
        <Table.Td onClick={(e) => e.stopPropagation()}>
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <Button variant="subtle" size="xs" rightSection={<navIcons.Chevron size={12} />}>
                {translate("Actions", "إجراءات")}
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              {!option.isRecommended && <Menu.Item onClick={() => onRecommend(option.key)}>{translate("Set as Recommended", "تعيين كموصى به")}</Menu.Item>}
              <Menu.Item onClick={() => setRenaming(true)}>{translate("Rename", "إعادة التسمية")}</Menu.Item>
              {removable && (
                <Menu.Item color="red" onClick={() => onRemove(option.key)}>
                  {translate("Remove option", "إزالة الخيار")}
                </Menu.Item>
              )}
            </Menu.Dropdown>
          </Menu>
        </Table.Td>
      )}
    </Table.Tr>
  );
}

export default function OptionSwitcher({ project, revision, canManage, onChanged, viewKey = null, onSelect }: {
  project: CommercialProject; revision: CommercialRevision; canManage: boolean; onChanged: () => void;
  viewKey?: string | null; onSelect?: (key: string) => void;
}) {
  const { translate, language } = useLanguage();
  const { privateRequest } = useDataHandler({ initialData: null });
  const [addOpen, setAddOpen] = useState(false);
  const [fromKey, setFromKey] = useState<string>("A");
  const [newName, setNewName] = useState("");
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [acceptKey, setAcceptKey] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [removeKey, setRemoveKey] = useState<string | null>(null);
  // P7 Scope template C = "with O&M" (Part A M4): the new option starts with the O&M section on.
  const [withOm, setWithOm] = useState(false);
  const [omTier, setOmTier] = useState("standard");
  const [omTerm, setOmTerm] = useState("3");
  // P7 (client retest 18 Dec 2026): Size and Equipment-tier templates from Pricing Config.
  const [templates, setTemplates] = useState<{ applicable: boolean; sizePctOfConsumption: number[]; equipmentTiers: { index: number; name: string; module: string; inverter: string | null }[] } | null>(null);
  const [templatePick, setTemplatePick] = useState<string>("copy");
  useEffect(() => {
    if (!addOpen) return;
    privateRequest({ url: `commercial/revisions/${revision._id}/options/templates`, language })
      .then((r: { data?: typeof templates }) => setTemplates(r?.data || null))
      .catch(() => setTemplates(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addOpen, revision._id]);

  const options = revision.options && revision.options.length > 1 ? revision.options : null;
  if (!options && !canManage) return null; // single-option deal, nothing to manage, nothing to show

  async function call(url: string, method: string, data?: unknown) {
    setBusy(true);
    try {
      await privateRequest({ url, method, data, language });
      onChanged();
    } catch (e) {
      notifyError({ language, message: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  const addOption = async () => {
    if (templatePick !== "copy") {
      const [kind, value] = templatePick.split(":");
      await call(`commercial/revisions/${revision._id}/options/template`, "POST", { template: kind, fromKey, name: newName || undefined, ...(kind === "size" ? { sizePct: Number(value) } : { tierIndex: Number(value) }) });
      setTemplatePick("copy");
      setAddOpen(false);
      setNewName("");
      return;
    }
    await call(`commercial/revisions/${revision._id}/options`, "POST", { fromKey, name: newName || undefined, ...(withOm ? { omSection: { enabled: true, tier: omTier, termYears: Number(omTerm) } } : {}) });
    setWithOm(false);
    notifySuccess({ language, message: translate("Option added", "تمت إضافة الخيار") });
    setAddOpen(false);
    setNewName("");
  };
  const renameOption = (key: string, name: string) => call(`commercial/revisions/${revision._id}/options/${key}`, "PATCH", { name });
  const recommendOption = (key: string) => call(`commercial/revisions/${revision._id}/options/${key}/recommend`, "PATCH");
  const removeOption = async () => {
    if (!removeKey) return;
    await call(`commercial/revisions/${revision._id}/options/${removeKey}`, "DELETE");
    setRemoveKey(null);
  };
  const includeOption = (key: string, include: boolean) => call(`commercial/revisions/${revision._id}/options/${key}/include`, "PATCH", { include });
  const acceptedKey = project.selectedOptionKey || revision.selectedOptionKey || null;
  const included = (options || []).filter((o) => o.includeInProposal !== false);
  /** P3: why an option can not be removed (null = it can). Mirrors the API (revisionOptions.removeOption). */
  const removeBlock = (o: CommercialRevisionOption) =>
    !options || options.length <= 1
      ? translate("The last option can not be removed.", "لا يمكن إزالة الخيار الأخير.")
      : o.isRecommended
        ? translate("The Recommended option can not be removed - set another option as Recommended first.", "لا يمكن إزالة الخيار الموصى به - عيّن خياراً آخر كموصى به أولاً.")
        : acceptedKey === o.key
          ? translate("The accepted option can not be removed.", "لا يمكن إزالة الخيار المقبول.")
          : null;
  /** P1: why the include box is locked (null = it can change). */
  const includeLocked = (o: CommercialRevisionOption) =>
    o.isRecommended
      ? translate("The Recommended option is always in the proposal.", "الخيار الموصى به مضمّن دائماً في العرض.")
      : o.includeInProposal !== false && included.length <= 1
        ? translate("At least one option must be in the proposal.", "يجب تضمين خيار واحد على الأقل في العرض.")
        : null;
  const toRemove = (options || []).find((o) => o.key === removeKey) || null;
  const acceptOption = async () => {
    await call(`commercial/projects/${project._id}/select-option`, "PATCH", { optionKey: acceptKey });
    notifySuccess({ language, message: translate(`Option ${acceptKey} recorded as accepted`, `تم تسجيل الخيار ${acceptKey} كمقبول`) });
    setAcceptOpen(false);
  };

  const currency = project.currency || "EGP";
  const canAccept = canManage && project.outcome === "Open" && revision.releaseStatus === "APPROVED FOR ISSUE" && !!options;

  return (
    <div className="mb-4 rounded-md border border-gray-100 p-3" data-testid="option-switcher">
      <Group justify="space-between" mb={options ? "xs" : 0}>
        <Text fw={600} size="sm">
          {translate("Proposal options", "خيارات العرض")}
        </Text>
        <Group gap={8}>
          {project.selectedOptionKey && (
            <Badge color="teal" variant="light">
              {translate(`Accepted: Option ${project.selectedOptionKey}`, `المقبول: الخيار ${project.selectedOptionKey}`)}
            </Badge>
          )}
          {canAccept && (
            <Button size="xs" variant="light" color="teal" onClick={() => { setAcceptKey(project.selectedOptionKey || options![0].key); setAcceptOpen(true); }}>
              {translate("Record accepted option", "تسجيل الخيار المقبول")}
            </Button>
          )}
          {canManage && (!revision.options || revision.options.length < 3) && (
            <Button size="xs" variant="default" loading={busy} onClick={() => { setFromKey(revision.options?.[0]?.key || "A"); setAddOpen(true); }}>
              {translate("Add option", "إضافة خيار")}
            </Button>
          )}
        </Group>
      </Group>

      {options && (
        <Table.ScrollContainer minWidth={600}>
          <Table verticalSpacing={4} fz="sm">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{translate("Option", "الخيار")}</Table.Th>
                <Table.Th className="text-right">{translate("Capacity", "السعة")}</Table.Th>
                <Table.Th className="text-right">{translate("Net Price", "السعر الصافي")}</Table.Th>
                <Table.Th className="text-right">{translate("Final Price", "السعر النهائي")}</Table.Th>
                <Table.Th className="text-right">{translate("GP %", "نسبة الربح")}</Table.Th>
                <Table.Th>{translate("Include in proposal", "ضمن العرض")}</Table.Th>
                {canManage && <Table.Th />}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {options.map((o) => (
                <OptionRow
                  key={o.key}
                  option={o}
                  currency={currency}
                  canManage={canManage}
                  onRename={renameOption}
                  onRecommend={recommendOption}
                  onRemove={setRemoveKey}
                  removable={!removeBlock(o)}
                  viewing={viewKey === o.key}
                  onSelect={onSelect}
                  onInclude={includeOption}
                  includeLocked={includeLocked(o)}
                />
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}

      <Modal opened={addOpen} onClose={() => setAddOpen(false)} title={translate("Add an option", "إضافة خيار")} centered>
        <Text size="sm" mb="sm">
          {translate("A new option starts as an exact copy of the one you duplicate from - edit it independently afterwards.", "يبدأ الخيار الجديد كنسخة طبق الأصل من الخيار الذي تنسخ منه - يمكنك تعديله بشكل مستقل لاحقاً.")}
        </Text>
        {templates?.applicable && (templates.sizePctOfConsumption.length > 0 || templates.equipmentTiers.length > 0) && (
          <Select
            label={translate("Template", "القالب")}
            description={translate("Size: sized to a share of the yearly consumption (the roof is not checked). Equipment tier: the module / inverter set on Pricing Config. The new option is calculated at once.", "الحجم: حسب نسبة من الاستهلاك السنوي (لا يتم التحقق من السطح). فئة المعدات: اللوح / العاكس المحدد في إعدادات التسعير. يتم حساب الخيار الجديد فوراً.")}
            value={templatePick}
            onChange={(v) => { setTemplatePick(v || "copy"); if (v && v !== "copy") setWithOm(false); }}
            data={[
              { value: "copy", label: translate("Plain copy", "نسخة كما هي") },
              ...templates.sizePctOfConsumption.map((p) => ({ value: `size:${p}`, label: `${translate("Size", "الحجم")}: ${p}% ${translate("of consumption", "من الاستهلاك")}` })),
              ...templates.equipmentTiers.map((t) => ({ value: `equipment:${t.index}`, label: `${translate("Equipment tier", "فئة المعدات")}: ${t.name}` })),
            ]}
            allowDeselect={false}
            mb="sm"
            data-testid="add-option-template"
          />
        )}
        <TextInput label={translate("Name", "الاسم")} placeholder={translate("e.g. Recommended, Plus", "مثال: موصى به، بلس")} value={newName} onChange={(e) => setNewName(e.currentTarget.value)} mb="sm" />
        <Switch
          label={translate('Scope template: "with O&M" (adds the O&M annual service section to this option)', 'قالب النطاق: "مع التشغيل والصيانة" (يضيف قسم الخدمة السنوية لهذا الخيار)')}
          checked={withOm}
          disabled={templatePick !== "copy"}
          onChange={(e) => setWithOm(e.currentTarget.checked)}
          mb="xs"
          data-testid="add-option-with-om"
        />
        {withOm && (
          <Group grow mb="sm">
            <Select label={translate("O&M tier", "مستوى الخدمة")} value={omTier} onChange={(v) => setOmTier(v || "standard")} data={[{ value: "essential", label: "Essential" }, { value: "standard", label: "Standard" }, { value: "premium", label: "Premium" }]} allowDeselect={false} />
            <Select label={translate("Term", "المدة")} value={omTerm} onChange={(v) => setOmTerm(v || "3")} data={["1", "3", "5"].map((t) => ({ value: t, label: `${t} ${translate("years", "سنوات")}` }))} allowDeselect={false} />
          </Group>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setAddOpen(false)}>{translate("Cancel", "إلغاء")}</Button>
          <Button onClick={addOption} loading={busy}>{translate("Add", "إضافة")}</Button>
        </Group>
      </Modal>

      <Modal opened={!!toRemove} onClose={() => setRemoveKey(null)} title={translate("Remove option", "إزالة الخيار")} centered>
        {toRemove && (
          <Text size="sm" mb="sm" data-testid="remove-option-confirm">
            {translate(
              `Remove Option ${toRemove.key} (${toRemove.name})? Its engineering input, BOQ, pricing and feasibility are deleted. This cannot be undone, and the option set must be approved again.`,
              `إزالة الخيار ${toRemove.key} (${toRemove.name})؟ سيتم حذف مدخلاته الفنية وجدول الكميات والتسعير والجدوى. لا يمكن التراجع عن ذلك، ويجب اعتماد مجموعة الخيارات من جديد.`
            )}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setRemoveKey(null)}>{translate("Cancel", "إلغاء")}</Button>
          <Button color="red" onClick={removeOption} loading={busy}>{translate("Remove", "إزالة")}</Button>
        </Group>
      </Modal>

      <Modal opened={acceptOpen} onClose={() => setAcceptOpen(false)} title={translate("Record the accepted option", "تسجيل الخيار المقبول")} centered>
        <Text size="sm" mb="sm">
          {translate("Select the option the customer accepted. Only this option will feed the ERP project budget, the won value and sales KPIs once this deal is marked Won.", "اختر الخيار الذي قبله العميل. سيغذي هذا الخيار فقط ميزانية مشروع ERP والقيمة الفائزة ومؤشرات المبيعات بمجرد تحديد هذه الصفقة كفائزة.")}
        </Text>
        <Group gap={8} mb="sm">
          {(options || []).map((o) => (
            <Button key={o.key} size="xs" variant={acceptKey === o.key ? "filled" : "default"} onClick={() => setAcceptKey(o.key)}>
              {o.key} - {o.name}
            </Button>
          ))}
        </Group>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setAcceptOpen(false)}>{translate("Cancel", "إلغاء")}</Button>
          <Button color="teal" onClick={acceptOption} loading={busy} disabled={!acceptKey}>{translate("Confirm", "تأكيد")}</Button>
        </Group>
      </Modal>
    </div>
  );
}
