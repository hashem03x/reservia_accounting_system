import { Loader, Skeleton } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";

// Reservia loading states (UI/UX modernization) - one family of skeletons for the whole platform,
// shaped like the content they stand in for, so a page never flashes empty or jumps when its data
// arrives. Every variant is a live region (role="status") that names what is loading, and always
// gives way to the real content, an empty state or an error (the callers' existing branches).
//
//   <LoadingSection />                    a page: title row, filter bar and a table (the default)
//   <LoadingSection variant="table" />    a table only (rows x columns)
//   <LoadingSection variant="cards" />    a grid of cards (dashboards, launchers)
//   <LoadingSection variant="inline" />   a small inline indicator for a compact area
//   <LoadingSection variant="screen" />   a centered full-screen indicator (route guards, before any layout)
//   <TableSkeleton rows columns />        skeleton rows inside an existing table frame
//   <CardGridSkeleton count />            skeleton cards

type Variant = "page" | "table" | "cards" | "inline" | "screen";

function Caption({ text }: { text: string }) {
  return (
    <div className="flex items-center justify-center gap-2 pt-1 text-xs text-ink-muted">
      <Loader size={12} type="oval" color="gray" />
      <span>{text}</span>
    </div>
  );
}

/** Skeleton rows for a table: a header line and `rows` body lines over `columns` columns. */
export function TableSkeleton({ rows = 8, columns = 6, withHeader = true }: { rows?: number; columns?: number; withHeader?: boolean }) {
  const widths = ["70%", "55%", "80%", "45%", "60%", "75%", "50%", "65%"];
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-surface" aria-hidden>
      {withHeader && (
        <div className="grid gap-4 border-b border-line bg-surface-subtle px-4 py-3" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {Array.from({ length: columns }, (_, c) => (
            <Skeleton key={c} height={10} width={c === 0 ? "60%" : "45%"} />
          ))}
        </div>
      )}
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="grid gap-4 border-b border-line px-4 py-3 last:border-b-0" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {Array.from({ length: columns }, (_, c) => (
            <Skeleton key={c} height={10} width={widths[(r + c) % widths.length]} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Skeleton cards (icon, title, two text lines) in the platform's responsive grid. */
export function CardGridSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-hidden>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-5">
          <Skeleton height={40} width={40} radius="md" />
          <Skeleton height={14} width="45%" />
          <Skeleton height={10} width="90%" />
          <Skeleton height={10} width="70%" />
        </div>
      ))}
    </div>
  );
}

export default function LoadingSection({ message, className = "", variant = "page", rows = 6, columns = 5 }: { message?: string; className?: string; variant?: Variant; rows?: number; columns?: number }) {
  const { translations } = useLanguage();
  const text = message || translations.loading;

  if (variant === "screen") {
    return (
      <div role="status" aria-live="polite" className={`flex h-screen w-full flex-col items-center justify-center gap-3 bg-page ${className}`}>
        <Loader size="sm" type="oval" color="primary" />
        <span className="text-sm text-ink-muted">{text}</span>
      </div>
    );
  }

  if (variant === "inline") {
    return (
      <div role="status" aria-live="polite" className={`flex items-center gap-2 py-3 text-sm text-ink-muted ${className}`}>
        <Loader size="xs" type="oval" color="gray" />
        <span>{text}</span>
      </div>
    );
  }

  return (
    <section role="status" aria-live="polite" aria-busy="true" className={`flex w-full flex-1 flex-col gap-4 ${className}`}>
      <span className="sr-only">{text}</span>
      {variant === "page" && (
        <>
          <div className="flex items-center justify-between gap-4" aria-hidden>
            <div className="flex flex-col gap-2">
              <Skeleton height={18} width={220} />
              <Skeleton height={10} width={320} />
            </div>
            <Skeleton height={34} width={120} radius="md" />
          </div>
          <div className="flex flex-wrap gap-3" aria-hidden>
            <Skeleton height={34} width={260} radius="md" />
            <Skeleton height={34} width={160} radius="md" />
            <Skeleton height={34} width={160} radius="md" />
          </div>
          <TableSkeleton rows={rows} columns={columns} />
        </>
      )}
      {variant === "table" && <TableSkeleton rows={rows} columns={columns} />}
      {variant === "cards" && <CardGridSkeleton count={rows > 6 ? 6 : Math.max(rows, 3)} />}
      <Caption text={text} />
    </section>
  );
}
