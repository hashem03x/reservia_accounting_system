import { useEffect, useState } from "react";
import { useDisclosure } from "@mantine/hooks";
import { useSearchParams } from "react-router-dom";
import { Badge, Button, Pagination, Select, Table, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { formatDateAndTime } from "@/utils/helpers/date-formaters";
import { getPaymentMethodLabel } from "@/utils/constants/payment-methods";
import { DEFAULT_ITEMS_PER_PAGE } from "@/utils/constants";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorSection from "@/components/ui/sections/error";
import EmptySection from "@/components/ui/sections/empty";
import BalanceModal from "./_components/balance-modal";
import TransferMoneyModal from "./_components/transfer-money-modal";

const PER_PAGE = Number(import.meta.env.VITE_PAYMENTS_PER_PAGE || DEFAULT_ITEMS_PER_PAGE);

/** One cash / bank movement from the ledger (backend services/cash/cashTransactionService.js). */
export type CashTransaction = {
  _id: string;
  journalEntryId: string;
  entryNumber: number | null;
  date: string;
  status: "posted" | "reversed";
  direction: "in" | "out";
  amount: number;
  paymentAccount: { _id: string; code: string; name: string; nameAr: string | null } | null;
  legacyPaymentMethod: string | null;
  source: string;
  category: string;
  reference: string | null;
  warehouse: string | null;
  description: string;
  createdBy: string | null;
};
type CashFeed = {
  rows: CashTransaction[];
  total: number;
  page: number;
  limit: number;
  totals: { inflow: number; outflow: number; net: number };
  accounts: { _id: string; code: string; name: string }[];
};

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// The Cash module (30 Nov 2026): every POSTED cash / bank movement read from the ledger - payments,
// every expense (vendor or not), transfers and manual Journal Entries - with the account the money
// moved through as the payment method. It used to list Payment documents only, so a Journal Entry or
// a non-vendor expense never appeared and newer payments (account-based) showed no method.
export default function Cash() {
  const { language, translate, translations } = useLanguage();
  useDocumentTitle(`${translations.pages.cash} | ${translations.adminPanel}`);

  const [searchParams, setSearchParams] = useSearchParams();
  const [activePage, setActivePage] = useState(parseInt(searchParams.get("page") || "1"));
  const [account, setAccount] = useState<string | null>(searchParams.get("account"));
  const [direction, setDirection] = useState<string | null>(searchParams.get("direction"));
  const [from, setFrom] = useState(searchParams.get("from") || "");
  const [to, setTo] = useState(searchParams.get("to") || "");
  const [reloadKey, setReloadKey] = useState(0);

  const { privateRequest, loading, setLoading, error, setError, data, setData } = useDataHandler<CashFeed | null>({ initialData: null, initialLoading: true });

  const params: Record<string, string> = { page: String(activePage), ...(account ? { account } : {}), ...(direction ? { direction } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) };

  function load() {
    const controller = new AbortController();
    const canceled = { current: false };
    handleRequest(
      language,
      setLoading,
      setError,
      async () => {
        const res = await privateRequest({ url: "payment/cash-transactions", params: { limit: PER_PAGE, ...params }, signal: controller.signal, language });
        setData(res.data as CashFeed);
      },
      canceled
    );
    return () => {
      controller.abort();
      canceled.current = true;
    };
  }

  useEffect(() => {
    setSearchParams(params, { replace: true });
    window.scrollTo({ top: 0, behavior: "instant" });
    return load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePage, account, direction, from, to, reloadKey]);

  const [balanceModalOpened, { open: openBalanceModal, close: closeBalanceModal }] = useDisclosure();
  const [transferModalOpened, { open: openTransferModal, close: closeTransferModal }] = useDisclosure();
  const refresh = () => setReloadKey((k) => k + 1);
  const pages = data ? Math.max(1, Math.ceil(data.total / (data.limit || PER_PAGE))) : 1;

  return (
    <AdminLayoutBox
      header={{
        title: translations.pages.cash,
        sideElements: (
          <>
            <div className="flex items-center gap-2">
              <Button color="cyan" variant="light" onClick={openTransferModal}>
                {translate("Transfer Money", "تحويل الأموال")}
              </Button>
              <Button variant="light" onClick={openBalanceModal}>
                {translate("Warehouse Balances", "أرصدة الفروع")}
              </Button>
            </div>
            {/* The list is read from the ledger, so a completed transfer is picked up by reloading it. */}
            <TransferMoneyModal opened={transferModalOpened} close={closeTransferModal} setPaginatedPayments={(() => refresh()) as never} />
            <BalanceModal opened={balanceModalOpened} close={closeBalanceModal} />
          </>
        ),
      }}
    >
      <div className="mb-3 flex flex-wrap items-end gap-2" data-testid="cash-filters">
        <Select
          label={translate("Account (payment method)", "الحساب (طريقة الدفع)")}
          placeholder={translate("All cash and bank accounts", "كل حسابات النقدية والبنوك")}
          data={(data?.accounts || []).map((a) => ({ value: a._id, label: `${a.code} - ${a.name}` }))}
          value={account}
          onChange={(v) => {
            setActivePage(1);
            setAccount(v);
          }}
          clearable
          searchable
          w={260}
        />
        <Select
          label={translate("Direction", "الاتجاه")}
          placeholder={translate("In and out", "وارد وصادر")}
          data={[
            { value: "in", label: translate("Money in", "وارد") },
            { value: "out", label: translate("Money out", "صادر") },
          ]}
          value={direction}
          onChange={(v) => {
            setActivePage(1);
            setDirection(v);
          }}
          clearable
          w={160}
        />
        <TextInput type="date" label={translate("From", "من")} value={from} onChange={(e) => { setActivePage(1); setFrom(e.currentTarget.value); }} w={160} />
        <TextInput type="date" label={translate("To", "إلى")} value={to} onChange={(e) => { setActivePage(1); setTo(e.currentTarget.value); }} w={160} />
      </div>

      {loading ? (
        <LoadingSection message={translate("Loading cash transactions...", "جاري تحميل الحركات النقدية...")} />
      ) : error ? (
        <ErrorSection errorTitle={translate("Error loading cash transactions", "خطأ في تحميل الحركات النقدية")} errorMessage={error} button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: refresh }} />
      ) : (
        data &&
        (data.rows.length === 0 ? (
          <EmptySection useDefaultImg message={translate("No cash transactions found", "لا توجد حركات نقدية")} />
        ) : (
          <>
            <div className="mb-2 flex flex-wrap gap-4 text-sm" data-testid="cash-totals">
              <span>
                {translate("Money in", "وارد")}: <strong className="text-green-600">{money(data.totals.inflow)}</strong>
              </span>
              <span>
                {translate("Money out", "صادر")}: <strong className="text-red-600">{money(data.totals.outflow)}</strong>
              </span>
              <span>
                {translate("Net", "الصافي")}: <strong>{money(data.totals.net)}</strong>
              </span>
            </div>
            <div className="overflow-x-auto">
              <Table className="text-nowrap" verticalSpacing="xs" highlightOnHover data-testid="cash-table">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{translate("Date & Time", "التاريخ والوقت")}</Table.Th>
                    <Table.Th>{translate("Type", "النوع")}</Table.Th>
                    <Table.Th>{translate("Payment Method", "طريقة الدفع")}</Table.Th>
                    <Table.Th className="text-right">{translate("Amount", "المبلغ")}</Table.Th>
                    <Table.Th>{translate("Journal Entry", "القيد")}</Table.Th>
                    <Table.Th>{translate("Order ID", "رقم الطلب")}</Table.Th>
                    <Table.Th>{translate("Warehouse", "الفرع")}</Table.Th>
                    <Table.Th>{translate("Description", "الوصف")}</Table.Th>
                    <Table.Th>{translate("By", "بواسطة")}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {data.rows.map((t) => (
                    <Table.Tr key={t._id} className="text-gray-600">
                      <Table.Td>{formatDateAndTime(t.date, language)}</Table.Td>
                      <Table.Td>
                        <div>{t.category}</div>
                        <div className="text-[11px] text-gray-400">{t.source}</div>
                      </Table.Td>
                      <Table.Td data-testid="cash-method">
                        {t.paymentAccount ? `${t.paymentAccount.code} - ${language === "ar-EG" && t.paymentAccount.nameAr ? t.paymentAccount.nameAr : t.paymentAccount.name}` : "-"}
                        {t.legacyPaymentMethod && <div className="text-[11px] text-gray-400">{getPaymentMethodLabel(t.legacyPaymentMethod as never, language)}</div>}
                      </Table.Td>
                      <Table.Td className={`text-right font-medium ${t.direction === "in" ? "text-green-600" : "text-red-600"}`}>
                        {t.direction === "in" ? "+" : "-"}
                        {money(t.amount)}
                      </Table.Td>
                      <Table.Td>
                        {t.entryNumber != null ? `#${t.entryNumber}` : "-"}
                        {t.status === "reversed" && (
                          <Badge size="xs" color="gray" variant="light" ms={4}>
                            {translate("reversed", "معكوس")}
                          </Badge>
                        )}
                      </Table.Td>
                      <Table.Td>{t.reference || "-"}</Table.Td>
                      <Table.Td>{t.warehouse || "-"}</Table.Td>
                      <Table.Td className="max-w-[280px] truncate" title={t.description}>
                        {t.description}
                      </Table.Td>
                      <Table.Td>{t.createdBy || ""}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </div>
            {pages > 1 && (
              <div className="mt-4 flex justify-center">
                <Pagination total={pages} value={activePage} onChange={setActivePage} />
              </div>
            )}
          </>
        ))
      )}
    </AdminLayoutBox>
  );
}
