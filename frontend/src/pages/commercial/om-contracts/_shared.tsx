import { ActionIcon, Button, NumberInput, Switch, Table, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { navIcons } from "@/components/icons";
import { OmSite } from "@/types/commercial";

// Developer Note Rev 01, Part A - pieces shared by the O&M contract list (new standalone project) and
// the contract page: the installed-systems (sites) editor and the status colours.

export const OM_STATUS_COLOR: Record<string, string> = { Draft: "gray", Approved: "teal", Issued: "blue", Won: "green", Lost: "red" };

export const emptySite = (): OmSite => ({ name: "", kwp: 0, inverterBrand: "", commissioningYear: null, builtByReservia: false });

/** M2 / M6: the installed systems an O&M contract covers - ours or third-party (then a condition survey is needed). */
export function SitesEditor({ sites, onChange, disabled = false }: { sites: OmSite[]; onChange: (s: OmSite[]) => void; disabled?: boolean }) {
  const { translate } = useLanguage();
  const set = (i: number, patch: Partial<OmSite>) => onChange(sites.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div className="flex flex-col gap-2" data-testid="om-sites">
      <Table.ScrollContainer minWidth={640}>
        <Table fz="sm" verticalSpacing={4}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{translate("Site / system", "الموقع / النظام")}</Table.Th>
              <Table.Th>{translate("Installed kWp", "القدرة المركبة")}</Table.Th>
              <Table.Th>{translate("Inverter brand", "ماركة الإنفرتر")}</Table.Th>
              <Table.Th>{translate("Commissioned", "سنة التشغيل")}</Table.Th>
              <Table.Th>{translate("Built by Reservia", "نفذته ريزيرفيا")}</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {sites.map((s, i) => (
              <Table.Tr key={s._id || i}>
                <Table.Td><TextInput size="xs" value={s.name} onChange={(e) => set(i, { name: e.target.value })} disabled={disabled} /></Table.Td>
                <Table.Td><NumberInput size="xs" value={s.kwp || ""} onChange={(v) => set(i, { kwp: Number(v) || 0 })} min={0} decimalScale={2} disabled={disabled} w={100} /></Table.Td>
                <Table.Td><TextInput size="xs" value={s.inverterBrand || ""} onChange={(e) => set(i, { inverterBrand: e.target.value })} disabled={disabled} /></Table.Td>
                <Table.Td><NumberInput size="xs" value={s.commissioningYear ?? ""} onChange={(v) => set(i, { commissioningYear: v === "" ? null : Number(v) })} allowDecimal={false} disabled={disabled} w={90} /></Table.Td>
                <Table.Td><Switch size="xs" checked={s.builtByReservia} onChange={(e) => set(i, { builtByReservia: e.currentTarget.checked })} disabled={disabled} /></Table.Td>
                <Table.Td>
                  {!disabled && sites.length > 1 && (
                    <ActionIcon variant="subtle" color="red" onClick={() => onChange(sites.filter((_, j) => j !== i))} aria-label={translate("Remove site", "إزالة الموقع")}>
                      <navIcons.Close size={14} />
                    </ActionIcon>
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {!disabled && (
        <Button size="xs" variant="light" className="self-start" onClick={() => onChange([...sites, emptySite()])}>
          {translate("Add a site", "إضافة موقع")}
        </Button>
      )}
    </div>
  );
}
