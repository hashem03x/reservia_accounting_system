import { Alert } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { CommercialPricing, BoqLine } from "@/types/commercial";
import PricingSummary from "./pricing-summary";

/**
 * Part A3: the price summary at the bottom of the BOQ tab (it replaces the project Pricing tab) -
 * read-only, from the stored revision, in the Config v13 order (pricing-summary.tsx). Selling information: the caller renders it for the boqSelling roles only (never for the
 * Technical Engineer - the API does not send these figures to that role either).
 */
export default function BoqPriceSummary({ pricing, lines, currency }: { pricing: CommercialPricing; lines: BoqLine[]; currency: string }) {
  const { translate } = useLanguage();
  const below = lines.filter((l) => l.belowCost);
  return (
    <div className="flex flex-col gap-2" data-testid="boq-price-summary">
      {below.length > 0 && (
        <Alert color="red" variant="light" title={translate("Discount below cost - needs the MD's sign-off", "خصم أقل من التكلفة - يحتاج موافقة العضو المنتدب")} data-testid="boq-below-cost">
          {below.map((l) => l.component).join(", ")}
        </Alert>
      )}
      <PricingSummary pricing={pricing} currency={currency} testId="boq-summary" />
      <p className="text-[11px] text-gray-500">
        {translate(
          "Overhead, contingency, profit, sales bonus and engineering incentive come from Pricing Configuration only. Category addition and discount are set on each BOQ line above and are calculated on the line cost (Final line selling = line cost x (1 + m) + addition - discount).",
          "المصاريف العامة والطوارئ والربح وعمولة المبيعات وحافز الهندسة من إعدادات التسعير فقط. إضافة الفئة والخصم تُحدد لكل بند أعلاه وتُحسب على تكلفة البند."
        )}
      </p>
    </div>
  );
}
