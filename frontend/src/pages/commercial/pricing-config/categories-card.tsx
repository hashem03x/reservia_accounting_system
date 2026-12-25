import { useEffect, useState } from "react";
import dayjs from "dayjs";
import { Alert, Badge, Button, Modal, NumberInput, Select, Switch, Table, TextInput, Textarea } from "@mantine/core";
import errorMessage from "@/utils/helpers/error-message";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import SectionCard from "@/components/ui/section-card";
import { DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import PctInput, { toPct } from "../_shared/PctInput";

// DE-CR-CAT-01 C-02: the category settings table (MD only). No delete - a category is deactivated.

export type CategorySetting = {
  name: string;
  nameAr: string | null;
  codePrefix: string;
  sizeLabelEn: string;
  sizeLabelAr: string;
  sizeUnit: string;
  inputForm: string;
  boqTemplate: string;
  proposalTemplate: string;
  targetGpPct: number;
  gpFloorPct: number;
  minYearlyOmFeeEgp: number | null;
  active: boolean;
  builtIn: boolean;
  inUse: boolean;
};
type View = { categories: CategorySetting[]; history: { _id: string; note: string; changedByName: string | null; createdAt: string; after: { name: string } }[] };

const TEMPLATES = ["generic", "lighting", "water_heating"];
const FORMS = ["none", "lighting", "water_heating"];
type Draft = Omit<CategorySetting, "targetGpPct" | "gpFloorPct" | "minYearlyOmFeeEgp" | "nameAr"> & { nameAr: string; target: number; floor: number; fee: number | "" };

const toDraft = (c: CategorySetting): Draft => ({ ...c, nameAr: c.nameAr || "", target: toPct(c.targetGpPct), floor: toPct(c.gpFloorPct), fee: c.minYearlyOmFeeEgp ?? "" });
const NEW: Draft = { name: "", nameAr: "", codePrefix: "", sizeLabelEn: "Approx. size", sizeLabelAr: "الحجم التقريبي", sizeUnit: "", inputForm: "none", boqTemplate: "generic", proposalTemplate: "generic", target: 38, floor: 35, fee: "", active: true, builtIn: false, inUse: false };

export default function CategoriesCard({ canManage }: { canManage: boolean }) {
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [view, setView] = useState<View | null>(null);
  // `of` = the stored name being edited, null when adding.
  const [editing, setEditing] = useState<{ of: string | null; draft: Draft } | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    privateRequest({ url: "commercial/categories", language })
      .then((res) => setView(res.data as View))
      .catch((e) => setError(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const open = (c: CategorySetting | null) => {
    setEditing({ of: c?.name ?? null, draft: c ? toDraft(c) : NEW });
    setNote("");
    setError(null);
  };
  const set = (patch: Partial<Draft>) => setEditing((e) => e && { ...e, draft: { ...e.draft, ...patch } });

  async function save() {
    if (!editing) return;
    const { target, floor, fee, builtIn, inUse, inputForm, boqTemplate, proposalTemplate, name, ...rest } = editing.draft;
    const data = {
      ...rest,
      ...(editing.of === null || !(builtIn || inUse) ? { name } : {}),
      ...(builtIn ? {} : { inputForm, boqTemplate, proposalTemplate }),
      targetGpPct: target / 100,
      gpFloorPct: floor / 100,
      minYearlyOmFeeEgp: fee === "" ? null : fee,
      note,
    };
    setSaving(true);
    setError(null);
    try {
      const res = await privateRequest({ url: editing.of === null ? "commercial/categories" : `commercial/categories/${encodeURIComponent(editing.of)}`, method: editing.of === null ? "POST" : "PUT", language, data });
      setView(res.data as View);
      setEditing(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  const d = editing?.draft;

  return (
    <SectionCard
      title={translate("Project categories", "فئات المشروعات")}
      action={
        <Button size="compact-xs" variant="light" onClick={() => open(null)} disabled={!canManage} data-testid="category-add">
          {translate("Add category", "إضافة فئة")}
        </Button>
      }
    >
      <div className="flex flex-col gap-3" data-testid="categories">
        {!editing && error && (
          <Alert color="red" variant="light" p="xs">
            {error}
          </Alert>
        )}
        <DataTableContainer>
          <Table className="min-w-[860px] text-sm" verticalSpacing="xs">
            <Table.Thead className={dataTableHeadClassName}>
              <Table.Tr>
                <Table.Th>{translate("Category", "الفئة")}</Table.Th>
                <Table.Th>{translate("Code prefix", "بادئة الكود")}</Table.Th>
                <Table.Th>{translate("Size", "الحجم")}</Table.Th>
                <Table.Th>{translate("Target / floor GP", "الربح المستهدف / الأدنى")}</Table.Th>
                <Table.Th>{translate("Minimum yearly O&M fee, EGP", "أدنى رسوم صيانة سنوية، جنيه")}</Table.Th>
                <Table.Th>{translate("Status", "الحالة")}</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {view?.categories.map((c) => (
                <Table.Tr key={c.name}>
                  <Table.Td>
                    <div className="font-medium">{c.name}</div>
                    <div className="text-xs text-ink-muted">{c.nameAr}</div>
                  </Table.Td>
                  <Table.Td>{c.codePrefix}</Table.Td>
                  <Table.Td>
                    {c.sizeLabelEn} {c.sizeUnit ? `(${c.sizeUnit})` : ""}
                  </Table.Td>
                  <Table.Td>
                    {toPct(c.targetGpPct)}% / {toPct(c.gpFloorPct)}%
                  </Table.Td>
                  <Table.Td>{c.minYearlyOmFeeEgp ?? <span className="text-xs text-ink-muted">{translate("not set", "غير محدد")}</span>}</Table.Td>
                  <Table.Td>
                    <Badge size="sm" variant="light" color={c.active ? "teal" : "gray"}>
                      {c.active ? translate("Active", "مفعلة") : translate("Inactive", "غير مفعلة")}
                    </Badge>
                  </Table.Td>
                  <Table.Td>
                    <Button size="compact-xs" variant="light" onClick={() => open(c)} disabled={!canManage} data-testid={`category-edit-${c.codePrefix}`}>
                      {translate("Edit", "تعديل")}
                    </Button>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </DataTableContainer>
        {!!view?.history.length && (
          <ul className="space-y-1 text-xs text-ink-muted">
            {view.history.slice(0, 5).map((h) => (
              <li key={h._id}>
                {dayjs(h.createdAt).format("DD MMM YYYY HH:mm")} · {h.changedByName || "—"} · {h.after.name}: {h.note}
              </li>
            ))}
          </ul>
        )}
      </div>

      <Modal opened={!!editing} onClose={() => setEditing(null)} title={editing?.of ?? translate("New category", "فئة جديدة")} size="lg">
        {d && (
          <div className="flex flex-col gap-3" data-testid="category-modal">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <TextInput label={translate("Name", "الاسم")} value={d.name} onChange={(e) => set({ name: e.currentTarget.value })} disabled={d.builtIn || d.inUse} description={d.builtIn || d.inUse ? translate("Kept: built in or in use. Change the Arabic name or size label.", "ثابت: فئة أساسية أو مستخدمة. غيّر الاسم العربي أو عنوان الحجم.") : undefined} data-testid="category-name" />
              <TextInput label={translate("Arabic name", "الاسم بالعربية")} value={d.nameAr} onChange={(e) => set({ nameAr: e.currentTarget.value })} />
              <TextInput label={translate("Code prefix", "بادئة الكود")} description={translate("Numbers already issued do not change.", "الأرقام الصادرة لا تتغير.")} value={d.codePrefix} maxLength={4} onChange={(e) => set({ codePrefix: e.currentTarget.value.toUpperCase() })} data-testid="category-prefix" />
              <TextInput label={translate("Size unit", "وحدة الحجم")} value={d.sizeUnit} onChange={(e) => set({ sizeUnit: e.currentTarget.value })} />
              <TextInput label={translate("Size label (English)", "عنوان الحجم (إنجليزي)")} value={d.sizeLabelEn} onChange={(e) => set({ sizeLabelEn: e.currentTarget.value })} />
              <TextInput label={translate("Size label (Arabic)", "عنوان الحجم (عربي)")} value={d.sizeLabelAr} onChange={(e) => set({ sizeLabelAr: e.currentTarget.value })} />
              {!d.builtIn && (
                <>
                  <Select label={translate("Input form", "نموذج الإدخال")} data={FORMS} value={d.inputForm} allowDeselect={false} onChange={(v) => set({ inputForm: v || "none" })} />
                  <Select label={translate("BOQ template", "قالب جدول الكميات")} data={TEMPLATES} value={d.boqTemplate} allowDeselect={false} onChange={(v) => set({ boqTemplate: v || "generic" })} />
                  <Select label={translate("Proposal template", "قالب العرض")} data={TEMPLATES} value={d.proposalTemplate} allowDeselect={false} onChange={(v) => set({ proposalTemplate: v || "generic" })} />
                </>
              )}
              <PctInput label={translate("Target GP", "الربح المستهدف")} value={d.target} max={90} onChange={(target) => set({ target })} />
              <PctInput label={translate("Floor GP", "الحد الأدنى للربح")} value={d.floor} max={90} onChange={(floor) => set({ floor })} />
              <NumberInput label={translate("Minimum yearly O&M fee, EGP", "أدنى رسوم صيانة سنوية، جنيه")} description={translate("Blank until decided (Managing Director and Operations).", "فارغ حتى يتقرر (العضو المنتدب والتشغيل).")} min={0} value={d.fee} onChange={(v) => set({ fee: v === "" ? "" : Number(v) })} />
            </div>
            <Switch label={translate("Active", "مفعلة")} checked={d.active} onChange={(e) => set({ active: e.currentTarget.checked })} />
            <Textarea label={translate("Reason for the change", "سبب التغيير")} value={note} onChange={(e) => setNote(e.currentTarget.value)} autosize minRows={2} data-testid="category-note" />
            {error && (
              <Alert color="red" variant="light" p="xs">
                {error}
              </Alert>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="default" onClick={() => setEditing(null)}>
                {translate("Cancel", "إلغاء")}
              </Button>
              <Button onClick={save} loading={saving} disabled={!note.trim()} data-testid="category-save">
                {translate("Save", "حفظ")}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </SectionCard>
  );
}
