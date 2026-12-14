import { useState } from "react";
import { Badge, Button, Group, Menu, Modal, Table, Text, TextInput } from "@mantine/core";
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
// Scope note (see the implementation report): editing an individual option's own engineering
// input/BOQ/pricing in place, inside the existing Engineering/BOQ/Pricing/Feasibility tabs, is a
// fast-follow - those tabs still read the revision's legacy top-level fields today, which this
// feature keeps mirrored to Option A. This panel is the full option-SET management surface
// (creation, naming, Recommended, Won selection); per-option in-tab editing is not yet wired here.

const pct = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? `${Math.round(v * 1000) / 10}%` : "-");

function OptionRow({ option, currency, canManage, onRename, onRecommend, onRemove, removable }: {
  option: CommercialRevisionOption; currency: string; canManage: boolean;
  onRename: (key: string, name: string) => void; onRecommend: (key: string) => void; onRemove: (key: string) => void; removable: boolean;
}) {
  const { translate } = useLanguage();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(option.name);
  const money = (v: number | null | undefined) => formatAmount(typeof v === "number" ? v : null, currency);
  return (
    <Table.Tr data-testid={`option-row-${option.key}`}>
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
              autoFocus
            />
          ) : (
            <Text fw={500} size="sm" onClick={() => canManage && setRenaming(true)} className={canManage ? "cursor-pointer" : ""}>
              {option.name}
            </Text>
          )}
          {option.isRecommended && <Badge color="teal" variant="light">{translate("Recommended", "موصى به")}</Badge>}
        </Group>
      </Table.Td>
      <Table.Td className="text-right">{option.pricing?.designKwp ? `${option.pricing.designKwp} kWp` : "-"}</Table.Td>
      <Table.Td className="text-right">{money(option.pricing?.netExclVat)}</Table.Td>
      <Table.Td className="text-right">{money(option.pricing?.grossInclVat)}</Table.Td>
      <Table.Td className="text-right">{pct(option.pricing?.grossProfitPct)}</Table.Td>
      {canManage && (
        <Table.Td onClick={(e) => e.stopPropagation()}>
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <Button variant="subtle" size="xs" rightSection={<navIcons.Chevron size={12} />}>
                {translate("Actions", "إجراءات")}
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              {!option.isRecommended && <Menu.Item onClick={() => onRecommend(option.key)}>{translate("Mark Recommended", "تعيين كموصى به")}</Menu.Item>}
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

export default function OptionSwitcher({ project, revision, canManage, onChanged }: { project: CommercialProject; revision: CommercialRevision; canManage: boolean; onChanged: () => void }) {
  const { translate, language } = useLanguage();
  const { privateRequest } = useDataHandler({ initialData: null });
  const [addOpen, setAddOpen] = useState(false);
  const [fromKey, setFromKey] = useState<string>("A");
  const [newName, setNewName] = useState("");
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [acceptKey, setAcceptKey] = useState<string>("");
  const [busy, setBusy] = useState(false);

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
    await call(`commercial/revisions/${revision._id}/options`, "POST", { fromKey, name: newName || undefined });
    notifySuccess({ language, message: translate("Option added", "تمت إضافة الخيار") });
    setAddOpen(false);
    setNewName("");
  };
  const renameOption = (key: string, name: string) => call(`commercial/revisions/${revision._id}/options/${key}`, "PATCH", { name });
  const recommendOption = (key: string) => call(`commercial/revisions/${revision._id}/options/${key}/recommend`, "PATCH");
  const removeOption = (key: string) => call(`commercial/revisions/${revision._id}/options/${key}`, "DELETE");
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
                {canManage && <Table.Th />}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {options.map((o) => (
                <OptionRow key={o.key} option={o} currency={currency} canManage={canManage} onRename={renameOption} onRecommend={recommendOption} onRemove={removeOption} removable={options.length > 1} />
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}

      <Modal opened={addOpen} onClose={() => setAddOpen(false)} title={translate("Add an option", "إضافة خيار")} centered>
        <Text size="sm" mb="sm">
          {translate("A new option starts as an exact copy of the one you duplicate from - edit it independently afterwards.", "يبدأ الخيار الجديد كنسخة طبق الأصل من الخيار الذي تنسخ منه - يمكنك تعديله بشكل مستقل لاحقاً.")}
        </Text>
        <TextInput label={translate("Name", "الاسم")} placeholder={translate("e.g. Recommended, Plus", "مثال: موصى به، بلس")} value={newName} onChange={(e) => setNewName(e.currentTarget.value)} mb="sm" />
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setAddOpen(false)}>{translate("Cancel", "إلغاء")}</Button>
          <Button onClick={addOption} loading={busy}>{translate("Add", "إضافة")}</Button>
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
