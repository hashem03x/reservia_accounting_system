import { useEffect } from "react";
import { useComputedColorScheme } from "@mantine/core";
import { Bar } from "react-chartjs-2";
import { Chart as ChartJS, CategoryScale, LinearScale, BarElement, Tooltip, type ChartOptions } from "chart.js";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { formatAmount } from "@/utils/helpers/format-amount";
import usePricingAccess from "../_shared/usePricingAccess";
import { useCommercialProjectsChanged } from "../_shared/projectEvents";
import KpiCard from "@/components/ui/kpi-card";
import SectionCard from "@/components/ui/section-card";
import ErrorSection from "@/components/ui/sections/error";
import EmptySection from "@/components/ui/sections/empty";
import { Skeleton, Table } from "@mantine/core";
import { DataTable, DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import { CommercialDashboard } from "@/types/commercial";
import paths from "@/utils/constants/paths";
import { Link } from "react-router-dom";
import dayjs from "dayjs";
import tokens from "@/theme/tokens.json";

// DE-CR-CAT-01 C-06: value, gross profit and PV kWp by category (money only for selling roles).
type Dashboard = CommercialDashboard & {
  categories?: { category: string; nameAr: string | null; projects: number; kwp: number | null; value?: number; grossProfit?: number }[];
  totalPvKwp?: number;
};

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip);

// Reservia Commercial dashboard - every figure below is read straight off GET /commercial/dashboard
// (controller/commercial/dashboardController.js), which computes it from persisted
// CommercialProject/CommercialRevision documents at request time - nothing here is a static
// sample, matching the same "no fabricated statistics" rule CRM's own dashboard follows.
export default function CommercialDashboardPage() {
  // Selling KPIs for selling roles; the material cost for cost roles (the Technical Engineer too) - Part B3.
  const { canSeePricing: showMoney, canSeeCosts: showCosts } = usePricingAccess();
  const { translate, language } = useLanguage();
  const colorScheme = useComputedColorScheme("light");
  const isDark = colorScheme === "dark";

  useDocumentTitle(`${translate("Dashboard", "لوحة التحكم")} | Reservia Deal Engine`);

  const { privateRequest, loading, setLoading, error, setError, data, setData } = useDataHandler<Dashboard | null>({ initialData: null, initialLoading: true });

  useEffect(() => {
    const canceled = { current: false };
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({ url: "commercial/dashboard", language });
      if (!canceled.current) setData(res.data as Dashboard);
    }, canceled);
    return () => {
      canceled.current = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A project archived / restored / deleted (here or in another tab), or the tab coming back into
  // view: quietly re-read the KPIs (no skeleton flash), so the Estimated Project Value is current.
  useCommercialProjectsChanged(() => {
    privateRequest({ url: "commercial/dashboard", language })
      .then((res) => setData(res.data as Dashboard))
      .catch(() => {}); // a failed background refresh keeps the figures already shown
  });

  if (error) {
    return (
      <ErrorSection
        errorTitle={translate("Error loading the dashboard", "خطأ في تحميل لوحة التحكم")}
        errorMessage={error}
        button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: () => window.location.reload() }}
      />
    );
  }

  const gridColor = isDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)";
  const tickColor = isDark ? tokens.surface.dark.textMuted : tokens.surface.light.textMuted;
  const byCategory = data?.projectsByCategory || [];

  const chartData = {
    labels: byCategory.map((c) => c.category),
    datasets: [{ label: translate("Projects", "المشاريع"), data: byCategory.map((c) => c.count), backgroundColor: tokens.chart[0] }],
  };
  const chartOptions: ChartOptions<"bar"> = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    plugins: { legend: { display: false } },
    scales: {
      x: { grid: { display: false }, ticks: { color: tickColor } },
      y: { beginAtZero: true, ticks: { stepSize: 1, color: tickColor }, grid: { color: gridColor } },
    },
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="kpi-grid grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <KpiCard label={translate("Total Projects", "إجمالي المشاريع")} value={data?.totalProjects ?? 0} loading={loading} />
        <KpiCard label={translate("Draft Projects", "مشاريع مبدئية")} value={data?.draftProjects ?? 0} loading={loading} />
        <KpiCard label={translate("Pending Engineering Approval", "في انتظار الموافقة الفنية")} value={data?.pendingEngineeringApproval ?? 0} loading={loading} />
        <KpiCard label={translate("Pending Commercial Approval", "في انتظار الموافقة التجارية")} value={data?.pendingCommercialApproval ?? 0} loading={loading} />
        <KpiCard label={translate("Approved Projects", "مشاريع معتمدة")} value={data?.approvedProjects ?? 0} loading={loading} />
        {/* Pricing confidentiality: the money KPIs exist only for pricing roles (the API omits them otherwise). */}
        {showCosts && <KpiCard label={translate("Total Estimated Material Cost", "إجمالي تكلفة المواد")} value={formatAmount(data?.totalEstimatedMaterialCost, "EGP")} loading={loading} />}
        {showMoney && (
          <>
            <KpiCard label={translate("Total Estimated Project Value", "القيمة التقديرية الإجمالية")} value={formatAmount(data?.totalEstimatedProjectValue, "EGP")} loading={loading} />

            <KpiCard label={translate("Expected Gross Profit", "إجمالي الربح المتوقع")} value={formatAmount(data?.expectedGrossProfit, "EGP")} loading={loading} />
            <KpiCard
              label={translate("Average Margin", "متوسط الهامش")}
              value={data?.averageMarginPct != null ? `${(data.averageMarginPct * 100).toFixed(1)}%` : "-"}
              loading={loading}
            />
          </>
        )}
      </div>

      {/* Developer Note Rev 01, M12: recurring O&M revenue - separate from the EPC figures above (never counted in them). */}
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="om-revenue">
        <KpiCard label={translate("O&M contracts (active / won)", "عقود التشغيل (سارية / فائزة)")} value={`${data?.omRevenue?.activeContracts ?? 0} / ${data?.omRevenue?.wonContracts ?? 0}`} loading={loading} />
        <KpiCard label={translate("O&M pipeline (open)", "عقود تشغيل قيد التفاوض")} value={data?.omRevenue?.openPipeline ?? 0} loading={loading} />
        {showMoney && (
          <>
            <KpiCard label={translate("Recurring O&M revenue a year", "إيراد التشغيل المتكرر سنوياً")} value={formatAmount(data?.omRevenue?.annualRecurringRevenueEgp, "EGP")} loading={loading} />
            <KpiCard label={translate("O&M contract value (won)", "قيمة عقود التشغيل (الفائزة)")} value={formatAmount(data?.omRevenue?.totalContractValueEgp, "EGP")} loading={loading} />
          </>
        )}
      </div>

      {/* DE-CR-CAT-01 C-06: by category (never by code); kWp totals count PV only. */}
      {!!data?.categories?.length && (
        <SectionCard title={translate("Value by Category", "القيمة حسب الفئة")}>
          <DataTableContainer>
            <DataTable>
              <Table.Thead className={dataTableHeadClassName}>
                <Table.Tr>
                  <Table.Th>{translate("Category", "الفئة")}</Table.Th>
                  <Table.Th className="text-right">{translate("Projects", "المشاريع")}</Table.Th>
                  <Table.Th className="text-right">kWp</Table.Th>
                  {showMoney && <Table.Th className="text-right">{translate("Value (incl. VAT)", "القيمة (شاملة الضريبة)")}</Table.Th>}
                  {showMoney && <Table.Th className="text-right">{translate("Gross profit", "إجمالي الربح")}</Table.Th>}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {data.categories.map((c) => (
                  <Table.Tr key={c.category}>
                    <Table.Td>{translate(c.category, c.nameAr || c.category)}</Table.Td>
                    <Table.Td className="text-right tabular-nums">{c.projects}</Table.Td>
                    <Table.Td className="text-right tabular-nums">{c.kwp ?? "-"}</Table.Td>
                    {showMoney && <Table.Td className="text-right tabular-nums">{formatAmount(c.value, "EGP")}</Table.Td>}
                    {showMoney && <Table.Td className="text-right tabular-nums">{formatAmount(c.grossProfit, "EGP")}</Table.Td>}
                  </Table.Tr>
                ))}
                <Table.Tr>
                  <Table.Td className="font-medium">{translate("PV total", "إجمالي الأنظمة الشمسية")}</Table.Td>
                  <Table.Td />
                  <Table.Td className="text-right font-medium tabular-nums">{data.totalPvKwp}</Table.Td>
                  {showMoney && <Table.Td />}
                  {showMoney && <Table.Td />}
                </Table.Tr>
              </Table.Tbody>
            </DataTable>
          </DataTableContainer>
        </SectionCard>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SectionCard title={translate("Projects by Category", "المشاريع حسب الفئة")}>
          {loading ? (
            <Skeleton height={220} />
          ) : !byCategory.length ? (
            <EmptySection useDefaultImg message={translate("No projects yet", "لا توجد مشاريع بعد")} />
          ) : (
            <div style={{ height: 220 }}>
              <Bar data={chartData} options={chartOptions} />
            </div>
          )}
        </SectionCard>

        <SectionCard title={translate("Recently Created Projects", "المشاريع المنشأة حديثاً")} viewAllTo={`/${paths.commercial}/${paths.commercialProjects}`} viewAllLabel={translate("View all", "عرض الكل")}>
          {loading ? (
            <Skeleton height={220} />
          ) : !data?.recentProjects.length ? (
            <EmptySection useDefaultImg message={translate("No projects yet", "لا توجد مشاريع بعد")} />
          ) : (
            <DataTableContainer>
              <DataTable>
                <Table.Thead className={dataTableHeadClassName}>
                  <Table.Tr>
                    <Table.Th>{translate("Code", "الرمز")}</Table.Th>
                    <Table.Th>{translate("Name", "الاسم")}</Table.Th>
                    <Table.Th>{translate("Category", "الفئة")}</Table.Th>
                    <Table.Th>{translate("Created", "تاريخ الإنشاء")}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {data.recentProjects.map((p) => (
                    <Table.Tr key={p._id}>
                      <Table.Td>
                        <Link to={`/${paths.commercial}/${paths.commercialProjects}/${p._id}`} className="font-medium text-primary-600 hover:underline">
                          {p.projectCode}
                        </Link>
                      </Table.Td>
                      <Table.Td>{p.name}</Table.Td>
                      <Table.Td>{p.category}</Table.Td>
                      <Table.Td>{dayjs(p.createdAt).format("DD MMM YYYY")}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </DataTable>
            </DataTableContainer>
          )}
        </SectionCard>
      </div>
    </div>
  );
}
