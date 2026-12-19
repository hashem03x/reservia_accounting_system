import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useDebounce } from "use-debounce";
import { Button, Select, Table, TextInput } from "@mantine/core";
import { DatePickerInput } from "@mantine/dates";
import { useMediaQuery } from "@mantine/hooks";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import { ClickableRow } from "@/components/ui/clickable-row";
import { DataTable, DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import PaginationHandler from "@/components/ui/pagination-handler";
import EmptySection from "@/components/ui/sections/empty";
import ErrorSection from "@/components/ui/sections/error";
import LoadingSection from "@/components/ui/sections/loading";
import { solidIcons } from "@/components/icons";
import WorkflowStatusBadge from "@/components/global/workflow/workflow-status";
import { failureMessage, PERMISSION_LABELS, responsibleNames, SECTION_LABELS, stageName, STATUS_LABELS, timeSince, tr, workflowDocumentPath } from "@/components/global/workflow/workflow-labels";
import { formatDate, formatDateAndTime } from "@/utils/helpers/date-formaters";
import { formatAmount } from "@/utils/helpers/format-amount";
import { fromDateOnly, toDateOnly } from "@/utils/helpers/format-date";
import { WorkflowDashboardSummary, WorkflowRow, WorkflowSection } from "@/types/workflow";

const SECTIONS: WorkflowSection[] = ["pending", "role", "parked", "approval", "returned", "completed", "posted"];
const MAIN_ACTIONS = ["post", "approve", "complete"] as const;
const FILTERS = ["module", "status", "stage", "search", "from", "to", "sort"] as const;

/**
 * The role-based workflow dashboard: what is waiting for the signed-in user, their role, and the state
 * of every document they may see, across all modules. The URL carries the section and the filters.
 */
export default function WorkflowDashboard() {
  const { language, translate } = useLanguage();
  useDocumentTitle(translate("Workflow", "سير العمل"));
  const navigate = useNavigate();
  const privateRequest = usePrivateRequest();
  const isMobile = useMediaQuery("(max-width: 768px)");
  const [params, setParams] = useSearchParams();

  const wanted = params.get("section") as WorkflowSection | null;
  const section: WorkflowSection = wanted && wanted in SECTION_LABELS ? wanted : "pending";
  const value = (key: (typeof FILTERS)[number]) => params.get(key) || "";
  const page = Math.max(1, Number(params.get("page")) || 1);
  const [search, setSearch] = useState(value("search"));
  const [debouncedSearch] = useDebounce(search, 350);

  const [summary, setSummary] = useState<WorkflowDashboardSummary | null>(null);
  const [result, setResult] = useState<{ rows: WorkflowRow[]; pages: number; total: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  function set(changes: Record<string, string>, keepPage = false) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        Object.entries(changes).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
        if (!keepPage) next.delete("page");
        return next;
      },
      { replace: true },
    );
  }

  const firstSearch = useRef(true);
  useEffect(() => {
    if (firstSearch.current) firstSearch.current = false;
    else set({ search: debouncedSearch.trim() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  const query = params.toString();
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setError("");
    const request: Record<string, string | number> = { section, page, limit: 20 };
    FILTERS.forEach((k) => value(k) && (request[k] = value(k)));
    Promise.all([
      privateRequest({ url: "workflow/instances", params: request, signal: controller.signal, language }),
      privateRequest({ url: "workflow/summary", signal: controller.signal, language }),
    ])
      .then(([list, counts]) => {
        if (cancelled) return;
        setResult({ rows: list.data || [], pages: list.pagination?.numberOfPages || 1, total: list.pagination?.total || 0 });
        setSummary(counts.data);
      })
      .catch((err) => !cancelled && setError(failureMessage(err, language)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, language, reloadKey]);

  const filtered = FILTERS.some((k) => k !== "sort" && value(k));
  const label = (s: WorkflowSection) => tr(language, SECTION_LABELS[s].label);
  const moduleName = (key: string) => tr(language, summary?.modules.find((m) => m.key === key)?.singular);

  /** The word on a row's button: what the user can do there, or just "Open". */
  const actionOf = (row: WorkflowRow) => {
    const main = row.actions.includes("resume") ? null : MAIN_ACTIONS.find((a) => row.actions.includes(a));
    if (row.actions.includes("resume")) return translate("Resume", "استئناف");
    return main ? tr(language, PERMISSION_LABELS[main]) : translate("Open", "فتح");
  };
  const openRow = (row: WorkflowRow) => navigate(workflowDocumentPath(row._id));
  const openButton = (row: WorkflowRow) => (
    <Button component={Link} to={workflowDocumentPath(row._id)} size="compact-sm" variant={row.actions.some((a) => (MAIN_ACTIONS as readonly string[]).includes(a) || a === "resume") ? "light" : "subtle"} color={row.actions.length ? "teal" : "dark"} data-testid={`workflow-open-${row.number}`}>
      {actionOf(row)}
    </Button>
  );
  const who = (row: WorkflowRow) => responsibleNames(language, row.responsible).join(translate(", ", "، ")) || "-";

  return (
    <AdminLayoutBox
      header={{
        title: translate("Workflow", "سير العمل"),
        subTitle: tr(language, SECTION_LABELS[section].hint),
        sideElements: (
          <Button variant={section === "all" ? "light" : "subtle"} color="dark" size="sm" onClick={() => set({ section: "all" })} data-testid="workflow-section-all">
            {label("all")}
          </Button>
        ),
      }}
    >
      <nav aria-label={translate("Workflow sections", "أقسام سير العمل")} className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
        {SECTIONS.map((s) => {
          const active = s === section;
          const count = summary?.counts[s as Exclude<WorkflowSection, "all">];
          return (
            <button
              key={s}
              type="button"
              onClick={() => set({ section: s })}
              aria-current={active ? "page" : undefined}
              data-testid={`workflow-section-${s}`}
              className={`flex min-w-0 flex-col gap-0.5 rounded-lg border px-3 py-2.5 text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary-400 ${active ? "border-primary-500 bg-surface-subtle" : "border-line bg-surface hover:bg-surface-hover"}`}
            >
              <span className="text-lg font-semibold tabular-nums text-ink">{count ?? "–"}</span>
              <span className={`text-xs ${active ? "font-medium text-ink" : "text-ink-muted"}`}>{label(s)}</span>
            </button>
          );
        })}
      </nav>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-[minmax(180px,2fr)_repeat(4,minmax(120px,1fr))_minmax(185px,1fr)_auto]">
        <TextInput
          aria-label={translate("Search", "بحث")}
          placeholder={translate("Number, customer, supplier, project...", "الرقم أو العميل أو المورد أو المشروع...")}
          leftSection={<solidIcons.Search size={16} />}
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
          data-testid="workflow-search"
        />
        <Select aria-label={translate("Module", "الوحدة")} placeholder={translate("All modules", "كل الوحدات")} clearable value={value("module") || null} onChange={(v) => set({ module: v || "" })} data={(summary?.modules || []).map((m) => ({ value: m.key, label: tr(language, m.label) }))} />
        <Select aria-label={translate("Stage", "المرحلة")} placeholder={translate("All stages", "كل المراحل")} clearable searchable value={value("stage") || null} onChange={(v) => set({ stage: v || "" })} data={summary?.stages || []} />
        <Select
          aria-label={translate("Status", "الحالة")}
          placeholder={translate("All statuses", "كل الحالات")}
          clearable
          value={value("status") || null}
          onChange={(v) => set({ status: v || "" })}
          data={Object.entries(STATUS_LABELS).map(([k, s]) => ({ value: k, label: tr(language, s.label) }))}
        />
        <DatePickerInput
          type="range"
          aria-label={translate("Started between", "بدأ بين")}
          placeholder={translate("Started between", "بدأ بين")}
          clearable
          value={[fromDateOnly(value("from")), fromDateOnly(value("to"))]}
          onChange={([from, to]) => set({ from: from ? toDateOnly(from) : "", to: to ? toDateOnly(to) : "" })}
        />
        <Select
          aria-label={translate("Sort order", "ترتيب العرض")}
          allowDeselect={false}
          value={value("sort") || "newest"}
          onChange={(v) => set({ sort: v === "newest" ? "" : v || "" })}
          data={[
            { value: "newest", label: translate("Last updated first", "الأحدث تحديثًا") },
            { value: "oldest", label: translate("Longest in stage first", "الأطول بقاءً في المرحلة") },
            { value: "amount", label: translate("Largest amount first", "الأكبر مبلغًا") },
          ]}
        />
        {filtered && (
          <Button
            variant="light"
            color="red"
            onClick={() => {
              setSearch("");
              set(Object.fromEntries(FILTERS.map((k) => [k, ""])));
            }}
          >
            {translate("Clear", "مسح")}
          </Button>
        )}
      </div>

      {error ? (
        <ErrorSection errorTitle={translate("The documents could not be loaded", "تعذر تحميل المستندات")} errorMessage={error} button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: () => setReloadKey((k) => k + 1) }} />
      ) : loading && !result ? (
        <LoadingSection variant="table" />
      ) : !result?.rows.length ? (
        <EmptySection message={filtered ? translate("No documents match these filters.", "لا توجد مستندات مطابقة لهذه الفلاتر.") : tr(language, SECTION_LABELS[section].empty)} />
      ) : (
        <div className={`flex flex-col gap-4 ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
          {isMobile ? (
            <ul className="flex flex-col gap-2" data-testid="workflow-cards">
              {result.rows.map((row) => (
                <li key={row._id} className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Link to={workflowDocumentPath(row._id)} className="text-sm font-semibold text-ink hover:underline">
                      {row.documentNumber || row.number}
                    </Link>
                    <WorkflowStatusBadge status={row.status} stage={row.stage} />
                  </div>
                  <p className="text-xs text-ink-muted">
                    {moduleName(row.module)} · {formatDate(row.summary.date || row.startedAt, language)}
                  </p>
                  <p className="break-words text-sm text-ink-secondary">
                    <bdi>{row.summary.partyName || "-"}</bdi>
                  </p>
                  <p className="text-sm font-semibold tabular-nums text-ink">{formatAmount(row.summary.amount, row.summary.currency || "EGP")}</p>
                  <p className="text-xs text-ink-muted">
                    {stageName(language, row.stage)} · {row.assignee?.name || who(row)}
                    {row.status !== "posted" && row.status !== "cancelled" ? ` · ${timeSince(row.stageEnteredAt, language)}` : ""}
                  </p>
                  <div>{openButton(row)}</div>
                </li>
              ))}
            </ul>
          ) : (
            <DataTableContainer>
              <DataTable className="min-w-[960px]" horizontalSpacing={9} data-testid="workflow-table">
                <Table.Thead className={dataTableHeadClassName}>
                  <Table.Tr>
                    <Table.Th>{translate("Document", "المستند")}</Table.Th>
                    <Table.Th>{translate("Customer / Supplier", "العميل / المورد")}</Table.Th>
                    <Table.Th>{translate("Date", "التاريخ")}</Table.Th>
                    <Table.Th className="text-end">{translate("Amount", "المبلغ")}</Table.Th>
                    <Table.Th>{translate("Current stage", "المرحلة الحالية")}</Table.Th>
                    <Table.Th>{translate("Responsible", "المسؤول")}</Table.Th>
                    <Table.Th>{translate("Time in stage", "المدة في المرحلة")}</Table.Th>
                    <Table.Th>{translate("Last updated", "آخر تحديث")}</Table.Th>
                    <Table.Th>{translate("Action", "الإجراء")}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {result.rows.map((row) => {
                    const closed = row.status === "posted" || row.status === "cancelled";
                    return (
                      <ClickableRow key={row._id} onClick={() => openRow(row)} data-testid={`workflow-row-${row.number}`}>
                        <Table.Td>
                          <span className="block whitespace-nowrap font-medium text-ink">{row.documentNumber || row.number}</span>
                          <span className="block text-xs text-ink-muted">
                            {moduleName(row.module)}
                            {row.documentNumber ? ` · ${row.number}` : ""}
                          </span>
                        </Table.Td>
                        <Table.Td className="max-w-[200px]">
                          <span className="block truncate" title={row.summary.partyName || ""}>
                            <bdi>{row.summary.partyName || "-"}</bdi>
                          </span>
                          {row.summary.projectLabel && (
                            <span className="block truncate text-xs text-ink-muted" title={row.summary.projectLabel}>
                              {row.summary.projectLabel}
                            </span>
                          )}
                        </Table.Td>
                        <Table.Td className="whitespace-nowrap">{formatDate(row.summary.date || row.startedAt, language)}</Table.Td>
                        <Table.Td className="whitespace-nowrap text-end tabular-nums">{formatAmount(row.summary.amount, row.summary.currency || "EGP")}</Table.Td>
                        <Table.Td>
                          <span className="mb-1 block">{stageName(language, row.stage)}</span>
                          <WorkflowStatusBadge status={row.status} stage={row.stage} size="xs" />
                        </Table.Td>
                        <Table.Td className="max-w-[170px]">
                          <span className="block truncate" title={who(row)}>
                            {who(row)}
                          </span>
                          {row.assignee?.name && <span className="block truncate text-xs text-ink-muted">{translate(`Assigned: ${row.assignee.name}`, `مُسند: ${row.assignee.name}`)}</span>}
                        </Table.Td>
                        <Table.Td className="whitespace-nowrap">{closed ? "-" : timeSince(row.stageEnteredAt, language)}</Table.Td>
                        <Table.Td className="min-w-[95px] text-xs">{formatDateAndTime(row.lastActivityAt, language)}</Table.Td>
                        <Table.Td>{openButton(row)}</Table.Td>
                      </ClickableRow>
                    );
                  })}
                </Table.Tbody>
              </DataTable>
            </DataTableContainer>
          )}
          <PaginationHandler
            paginatedData={{ data: result.rows, results: result.rows.length, paginationResult: { numberOfPages: result.pages, currentPage: String(page), limit: "20" } }}
            activePage={page}
            setActivePage={(next) => set({ page: String(typeof next === "function" ? next(page) : next) }, true)}
          />
        </div>
      )}
    </AdminLayoutBox>
  );
}
