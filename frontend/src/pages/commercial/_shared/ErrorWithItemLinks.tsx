import { Fragment, type ReactNode } from "react";
import { Link } from "react-router-dom";
import paths from "@/utils/constants/paths";

// Developer Note Rev 01, P9 (17 Dec 2026): a calculation error that names a Price Book item
// ('Price Book item "Brand | Model | ..."') links that item to Materials, so Procurement / the
// engineer can open it and complete the missing technical data. Nothing else in the message changes.
const ITEM_REF = /(Price Book item ")([^"]+)(")/g;

/** Materials search text for a Price Book key "Brand | Model | ..." - the model segment (the search is a regex, so never the raw key with its "|"). */
export function materialsSearchFor(key: string) {
  const parts = key.split("|").map((p) => p.trim()).filter(Boolean);
  return parts[1] || parts[0] || key;
}

export const materialsLinkFor = (key: string) => `/${paths.commercial}/${paths.commercialMaterials}?q=${encodeURIComponent(materialsSearchFor(key))}`;

export default function ErrorWithItemLinks({ error, className = "text-sm text-red-600" }: { error?: string | null; className?: string }) {
  if (!error) return null;
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of error.matchAll(ITEM_REF)) {
    const start = m.index ?? 0;
    parts.push(error.slice(last, start), m[1]);
    parts.push(
      <Link key={start} to={materialsLinkFor(m[2])} className="font-medium underline" target="_blank" rel="noreferrer">
        {m[2]}
      </Link>,
      m[3]
    );
    last = start + m[0].length;
  }
  parts.push(error.slice(last));
  return (
    <p className={className} role="alert">
      {parts.map((p, i) => (
        <Fragment key={i}>{p}</Fragment>
      ))}
    </p>
  );
}
