import { useState } from "react";
import { Anchor, Button, Collapse, Group, NumberInput, Select, Text, Textarea } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import errorMessage from "@/utils/helpers/error-message";
import { COMMENT_MAX_LENGTH, CrmCategory, CrmDealType, SizeSuggestion, findCategory, isOmDealType, sizeLabel, usesKwp } from "./lead-size";

/**
 * Developer Note Rev 01, L2 + L3 (17 Dec 2026): the mandatory size field with its optional helper.
 * The helper sends the monthly bill (or kWh) and the segment - or the pump horsepower for a farm - to
 * the server, which applies the configurator rules (1,951 kWh/kWp a year; household slabs; factories
 * at EGP 2.55/kWh; farm 1.4 kWp per kW of pump) and returns a suggestion the user can accept or
 * overwrite. Nothing is filled in without the user pressing "Use".
 */
export function LeadSizeField({
  value,
  onChange,
  dealType,
  segment,
  error,
  required = true,
  category,
}: {
  value: number | "";
  onChange: (v: number | "") => void;
  dealType: CrmDealType | null | undefined;
  segment: string | null | undefined;
  error?: string | null;
  required?: boolean;
  category?: CrmCategory | null;
}) {
  const { language, translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [helperOpen, setHelperOpen] = useState(false);
  const [bill, setBill] = useState<number | "">("");
  const [kwh, setKwh] = useState<number | "">("");
  const [hp, setHp] = useState<number | "">("");
  const [suggestion, setSuggestion] = useState<SizeSuggestion | null>(null);
  const [helperError, setHelperError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isFarm = segment === "farm";
  // The helper estimates a PV size from the bill - never offered for lights or water heating.
  const helper = !isOmDealType(dealType) && usesKwp(category, dealType);

  async function suggest() {
    setBusy(true);
    setHelperError(null);
    setSuggestion(null);
    try {
      const res = await privateRequest({
        url: "crm/leads/size-suggestion",
        method: "POST",
        language,
        data: { segment: segment || "unknown", ...(isFarm ? { pumpHp: hp === "" ? undefined : hp } : { monthlyBillEgp: bill === "" ? undefined : bill, monthlyKwh: kwh === "" ? undefined : kwh }) },
      });
      setSuggestion(res.data as SizeSuggestion);
    } catch (e) {
      setHelperError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <NumberInput
        label={sizeLabel(translate, dealType, category)}
        value={value}
        onChange={(v) => onChange(v === "" ? "" : Number(v))}
        min={0}
        decimalScale={2}
        required={required}
        error={error || undefined}
        data-testid="lead-size-input"
      />
      {helper && (
        <Anchor component="button" type="button" size="xs" onClick={() => setHelperOpen((o) => !o)} className="self-start" data-testid="lead-size-helper-toggle">
          {helperOpen ? translate("Hide size helper", "إخفاء مساعد الحجم") : translate("Not sure? Estimate it from the bill", "غير متأكد؟ قدّره من الفاتورة")}
        </Anchor>
      )}
      <Collapse in={helperOpen && helper}>
        <div className="flex flex-col gap-2 rounded-md bg-gray-50 p-2" data-testid="lead-size-helper">
          {isFarm ? (
            <NumberInput size="xs" label={translate("Pump power (HP)", "قدرة المضخة (حصان)")} value={hp} onChange={(v) => setHp(v === "" ? "" : Number(v))} min={0} data-testid="lead-size-helper-hp" />
          ) : (
            <Group grow gap="xs">
              <NumberInput size="xs" label={translate("Monthly bill (EGP)", "الفاتورة الشهرية (جنيه)")} value={bill} onChange={(v) => setBill(v === "" ? "" : Number(v))} min={0} data-testid="lead-size-helper-bill" />
              <NumberInput size="xs" label={translate("or monthly kWh", "أو كيلووات ساعة شهرياً")} value={kwh} onChange={(v) => setKwh(v === "" ? "" : Number(v))} min={0} />
            </Group>
          )}
          <Text size="xs" c="dimmed">
            {isFarm
              ? translate("Farm: 1.4 kWp per kW of pump (HP x 0.746).", "مزرعة: 1.4 كيلووات ذروة لكل كيلووات من المضخة (حصان × 0.746).")
              : translate(
                  "Uses the segment chosen above: homes on the household tariff, other sites at EGP 2.55/kWh; the yield set in Pricing Config (the same as the website calculator).",
                  "يعتمد على القطاع المختار أعلاه: المنازل بتعريفة الاستهلاك المنزلي والمواقع الأخرى بسعر 2.55 جنيه/ك.و.س؛ والإنتاجية المحددة في إعدادات التسعير (نفس حاسبة الموقع)."
                )}
          </Text>
          <Button size="xs" variant="light" onClick={suggest} loading={busy} disabled={isFarm ? hp === "" : bill === "" && kwh === ""} className="self-start" data-testid="lead-size-helper-suggest">
            {translate("Suggest a size", "اقترح الحجم")}
          </Button>
          {helperError && <Text size="xs" c="red">{helperError}</Text>}
          {suggestion && (
            <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="lead-size-suggestion">
              {suggestion.kwp != null ? (
                <>
                  <span>
                    {translate("Suggested", "المقترح")}: <strong>{suggestion.kwp} kWp</strong>
                  </span>
                  <Button size="compact-xs" onClick={() => onChange(suggestion.kwp as number)} data-testid="lead-size-use-suggestion">
                    {translate("Use", "استخدم")}
                  </Button>
                  <Text size="xs" c="dimmed" w="100%">{suggestion.basis}</Text>
                </>
              ) : (
                <Text size="xs" c="dimmed">{suggestion.basis}</Text>
              )}
            </div>
          )}
        </div>
      </Collapse>
    </div>
  );
}

/** C-03: the Deal Engine category chosen on the lead; an inactive one is offered only while it is the stored value. */
export function LeadCategorySelect({ categories, value, onChange }: { categories: CrmCategory[]; value: string; onChange: (v: string) => void }) {
  const { translate } = useLanguage();
  const current = findCategory(categories, value)?.name || value;
  return (
    <Select
      value={current || null}
      onChange={(v) => onChange(v || "")}
      data={categories.filter((c) => c.active || c.name === current).map((c) => ({ value: c.name, label: translate(c.name, c.nameAr || c.name) }))}
      label={translate("Category (optional)", "الفئة (اختياري)")}
      description={translate("Carried to the Deal Engine project.", "تنتقل إلى مشروع محرك الصفقات.")}
      clearable
      data-testid="lead-category"
    />
  );
}

/** L1: the Comments box (internal, up to 1,000 characters; saved with the author and date on the timeline). */
export function LeadCommentsField({ value, onChange, label }: { value: string; onChange: (v: string) => void; label?: string }) {
  const { translate } = useLanguage();
  return (
    <Textarea
      label={label || translate("Comments (internal)", "ملاحظات (داخلية)")}
      description={translate(
        "What the customer said, site access, urgency... Saved on the lead timeline with your name and the date. Never printed on a proposal.",
        "ما قاله العميل، الوصول للموقع، مدى الاستعجال... تُحفظ في سجل العميل باسمك والتاريخ. لا تُطبع أبداً في العرض."
      )}
      value={value}
      onChange={(e) => onChange(e.currentTarget.value.slice(0, COMMENT_MAX_LENGTH))}
      maxLength={COMMENT_MAX_LENGTH}
      autosize
      minRows={2}
      rightSection={<span className="text-[10px] text-gray-400">{value.length}/{COMMENT_MAX_LENGTH}</span>}
      rightSectionWidth={60}
      data-testid="lead-comments"
    />
  );
}
