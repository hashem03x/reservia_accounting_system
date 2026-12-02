import { useEffect, useState } from "react";
import { ActionIcon, Button, NumberInput, Select, Table, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import SectionCard from "@/components/ui/section-card";
import { outlineIcons, solidIcons } from "@/components/icons";
import { notifyError, notifySuccess } from "@/utils/helpers/notifiers";
import errorMessage from "@/utils/helpers/error-message";

export type PersonalLimit = { user: string; userName?: string | null; discountMaxPct: number | null; netApprovalLimitEgp: number | null };
type Row = { user: string | null; discountMax: number | ""; netLimit: number | "" };

/**
 * D10 (30 Nov 2026) "Sales approval limits per person are blank for now; build the enforcement so the
 * MD can set them later". Per person: a maximum BOQ-line discount (refused above it) and a net
 * approval limit (a Stage 1 / Stage 2 signature on a deal whose net is above it needs the MD's
 * sign-off). Blank = no personal limit. Saved as a versioned Pricing Configuration change (reason
 * required), like every other field on this page.
 */
export default function PersonalLimits({ limits, canManage, onSaved, endpoint = "commercial/pricing-config" }: { limits: PersonalLimit[]; canManage: boolean; onSaved: () => void; endpoint?: string }) {
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [people, setPeople] = useState<{ value: string; label: string }[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setRows(limits.map((l) => ({ user: l.user, discountMax: l.discountMaxPct == null ? "" : Math.round(l.discountMaxPct * 10000) / 100, netLimit: l.netApprovalLimitEgp ?? "" })));
  }, [limits]);
  useEffect(() => {
    if (!canManage) return;
    privateRequest({ url: "commercial/pricing-config/people", language })
      .then((res) => setPeople(((res.data || []) as { _id: string; name: string; role: string | null }[]).map((p) => ({ value: p._id, label: `${p.name}${p.role ? ` (${p.role.replace("_", " ")})` : ""}` }))))
      .catch(() => setPeople([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canManage]);

  const nameOf = (id: string | null) => people.find((p) => p.value === id)?.label || limits.find((l) => l.user === id)?.userName || id || "";
  const update = (i: number, patch: Partial<Row>) => setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  async function save() {
    setSaving(true);
    try {
      await privateRequest({
        url: endpoint,
        method: "PUT",
        data: {
          personalLimits: rows.filter((r) => r.user).map((r) => ({ user: r.user, discountMaxPct: r.discountMax === "" ? null : Number(r.discountMax) / 100, netApprovalLimitEgp: r.netLimit === "" ? null : Number(r.netLimit) })),
          note,
        },
        language,
      });
      setNote("");
      notifySuccess({ language, message: translate("Personal limits saved", "تم حفظ الحدود الشخصية") });
      onSaved();
    } catch (e) {
      notifyError({ language, message: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionCard
      title={translate("Personal limits (per person)", "الحدود الشخصية (لكل شخص)")}
      action={
        canManage ? (
          <Button size="xs" variant="light" leftSection={<solidIcons.Plus />} onClick={() => setRows((prev) => [...prev, { user: null, discountMax: "", netLimit: "" }])}>
            {translate("Add person", "إضافة شخص")}
          </Button>
        ) : null
      }
    >
      <p className="mb-3 text-xs text-gray-500">
        {translate(
          "Blank for now (MD decision D10). Maximum discount: a BOQ-line discount above it is refused for that person. Net approval limit: a Stage 1 or Stage 2 signature on a deal whose net price is above it needs the MD's sign-off.",
          "فارغة حالياً (قرار العضو المنتدب D10). الحد الأقصى للخصم: يُرفض أي خصم على بند أعلى منه لهذا الشخص. حد الموافقة: توقيع المرحلة الأولى أو الثانية على صفقة يتجاوز صافي سعرها هذا الحد يحتاج موافقة العضو المنتدب."
        )}
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-gray-500" data-testid="personal-limits-empty">
          {translate("No personal limits set.", "لا توجد حدود شخصية.")}
        </p>
      ) : (
        <Table data-testid="personal-limits">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{translate("Person", "الشخص")}</Table.Th>
              <Table.Th>{translate("Maximum discount", "الحد الأقصى للخصم")}</Table.Th>
              <Table.Th>{translate("Net approval limit (EGP)", "حد الموافقة (جنيه)")}</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((r, i) => (
              <Table.Tr key={i}>
                <Table.Td>
                  {canManage ? (
                    <Select size="xs" w={240} searchable data={people.filter((p) => p.value === r.user || !rows.some((x) => x.user === p.value))} value={r.user} onChange={(v) => update(i, { user: v })} placeholder={translate("Choose a person", "اختر شخصاً")} />
                  ) : (
                    nameOf(r.user)
                  )}
                </Table.Td>
                <Table.Td>
                  <NumberInput size="xs" w={110} suffix="%" min={0} max={50} decimalScale={2} placeholder={translate("No limit", "بلا حد")} value={r.discountMax} onChange={(v) => update(i, { discountMax: typeof v === "number" ? v : "" })} disabled={!canManage} />
                </Table.Td>
                <Table.Td>
                  <NumberInput size="xs" w={160} min={0} thousandSeparator="," placeholder={translate("No limit", "بلا حد")} value={r.netLimit} onChange={(v) => update(i, { netLimit: typeof v === "number" ? v : "" })} disabled={!canManage} />
                </Table.Td>
                <Table.Td>
                  {canManage && (
                    <ActionIcon color="red" variant="subtle" onClick={() => setRows((prev) => prev.filter((_, idx) => idx !== i))}>
                      <outlineIcons.Trash />
                    </ActionIcon>
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      {canManage && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <TextInput size="xs" w={320} label={translate("Reason for the change", "سبب التغيير")} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
          <Button size="xs" color="teal" loading={saving} disabled={!note.trim() || rows.some((r) => !r.user)} onClick={save} data-testid="personal-limits-save">
            {translate("Save personal limits", "حفظ الحدود الشخصية")}
          </Button>
        </div>
      )}
    </SectionCard>
  );
}
