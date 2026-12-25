import { useEffect, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import { CategoryDetail } from "@/types/commercial";

// Units of 5.2 / 3.5 / 4.6, used until form-options answers.
export const BOQ_UNITS = ["pc", "set", "m", "m²", "m³", "L", "kg", "kWp", "day", "person-day", "person-night", "trip", "visit", "lot", "year"];

/** The category settings and BOQ units of GET commercial/projects/form-options. */
export default function useFormOptions() {
  const { language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [options, setOptions] = useState<{ categories: CategoryDetail[]; boqUnits: string[] }>({ categories: [], boqUnits: BOQ_UNITS });

  useEffect(() => {
    let canceled = false;
    Promise.resolve(privateRequest({ url: "commercial/projects/form-options", language }))
      .then((res) => {
        if (canceled) return;
        const data = res?.data;
        setOptions({ categories: data?.categoryDetails || [], boqUnits: data?.boqUnits?.length ? data.boqUnits : BOQ_UNITS });
      })
      .catch(() => {});
    return () => {
      canceled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return options;
}
