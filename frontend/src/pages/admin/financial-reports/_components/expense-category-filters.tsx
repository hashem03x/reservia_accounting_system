import { useEffect, useRef, useState } from "react";
import { MultiSelect } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import { ExpenseCategory } from "@/types/accounting-period";
import { ChartOfAccountRef } from "@/types/orders";

type Values = Record<string, string>;
type AccountOption = ChartOfAccountRef & { isActive: boolean };

const split = (value?: string) => (value ? value.split(",").filter(Boolean) : []);

// Expenses by Category: several categories (and "No category"), and optionally the expense accounts
// those categories' expenses actually use (the server decides which). Both are kept as comma
// separated ids in `category` / `account`, so a single value from an old link still works.
export default function ExpenseCategoryFilters({
  values,
  onChange,
  withAccount,
}: {
  values: Values;
  onChange: (values: Values) => void;
  withAccount: boolean;
}) {
  const { language, translate } = useLanguage();
  const { privateRequest } = useDataHandler({ initialData: null });
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [accounts, setAccounts] = useState<AccountOption[]>([]);
  // The options arrive after a request: prune against the values of then, not of when it was sent.
  const latest = useRef({ values, onChange });
  latest.current = { values, onChange };

  useEffect(() => {
    privateRequest({ url: "expense-categories", language })
      .then((res) => setCategories(res.data || []))
      .catch(() => setCategories([]));
  }, []);

  const category = values.category || "";
  useEffect(() => {
    if (!withAccount) return;
    let stale = false;
    privateRequest({ url: "accounting-reports/expense-category-accounts", params: category ? { category } : {}, language })
      .then((res) => {
        if (stale) return;
        const options: AccountOption[] = res.data || [];
        setAccounts(options);
        // Drop account choices the chosen categories no longer use.
        const { values: current, onChange: change } = latest.current;
        const chosen = split(current.account);
        const valid = chosen.filter((id) => options.some((a) => a._id === id));
        if (valid.length !== chosen.length) change({ ...current, account: valid.join(",") });
      })
      .catch(() => !stale && setAccounts([]));
    return () => {
      stale = true;
    };
  }, [category, withAccount]);

  const set = (key: string, selected: string[]) => onChange({ ...values, [key]: selected.join(",") });
  const nameOf = (item: { name: string; nameAr?: string | null }) => (language === "ar-EG" && item.nameAr ? item.nameAr : item.name);
  const inactive = (label: string, isActive: boolean) => (isActive ? label : `${label} (${translate("inactive", "غير نشط")})`);

  return (
    <>
      <MultiSelect
        label={translate("Expense Category", "تصنيف المصروف")}
        placeholder={category ? undefined : translate("All categories", "كل التصنيفات")}
        value={split(category)}
        onChange={(v) => set("category", v)}
        data={[
          { value: "none", label: translate("No category", "بدون تصنيف") },
          ...categories.map((c) => ({ value: c._id, label: inactive(nameOf(c), c.isActive) })),
        ]}
        searchable
        clearable
      />
      {withAccount && (
        <MultiSelect
          label={translate("Connected Expense Account", "حساب المصروف المرتبط")}
          placeholder={values.account ? undefined : translate("All accounts", "كل الحسابات")}
          value={split(values.account)}
          onChange={(v) => set("account", v)}
          data={accounts.map((a) => ({ value: a._id, label: inactive(`${a.code} - ${nameOf(a)}`, a.isActive) }))}
          nothingFoundMessage={translate("No account matches", "لا يوجد حساب مطابق")}
          searchable
          clearable
        />
      )}
    </>
  );
}
