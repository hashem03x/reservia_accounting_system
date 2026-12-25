import { useEffect, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import { CrmCategory } from "./lead-size";

/** The Deal Engine category list (the same registry the New Project form uses). */
export default function useCrmCategories(enabled = true): CrmCategory[] {
  const { language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [categories, setCategories] = useState<CrmCategory[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let canceled = false;
    (async () => {
      try {
        const res = await privateRequest({ url: "crm/leads/categories", language });
        if (!canceled && Array.isArray(res?.data)) setCategories(res.data as CrmCategory[]);
      } catch {
        // The form still works for a PV lead without the list; the server checks the category.
      }
    })();
    return () => {
      canceled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
  return categories;
}
