import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useDisclosure } from "@mantine/hooks";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import useHasPermission from "@/hooks/useHasPermission";
import { Vendor as VendorType } from "@/types/vendor";
import { PurchaseOrder } from "@/types/orders";
import { Payment } from "@/types/payment";
import handleRequest from "@/utils/helpers/handle-request";
import resources from "@/utils/constants/resources";
import actions from "@/utils/constants/actions";
import { getVendorTypeLabel } from "@/utils/constants/vendor-types";
import { outlineIcons } from "@/components/icons";
import { Button } from "@mantine/core";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorSection from "@/components/ui/sections/error";
import VendorModal from "@/components/global/vendor-modal";
import BusinessDocumentsSection from "@/components/global/business-documents-section";
import { PaymentAccountsView } from "@/components/global/vendor-modal/payment-accounts-section";
import DeleteVendorModal from "./_components/delete-vendor-modal";
import UpdateBalanceModal from "./_components/update-balance-modal";
import VendorOrdersHistory from "./_components/vendor-orders-history";
import VendorPaymentsHistory from "./_components/vendor-payments-history";
import VendorFixedAssets from "./_components/vendor-fixed-assets";
import VendorExpenses from "./_components/vendor-expenses";
import VendorWithholdingTax from "./_components/vendor-withholding-tax";
import { VendorFixedAssetAcquisition } from "@/types/fixed-asset";
import paths from "@/utils/constants/paths";
import AdminGaurd from "@/components/ui/admin-gaurd";

export default function Vendor() {
  const { language, translate, translations } = useLanguage();

  const { id } = useParams<{ id: string }>();

  const {
    privateRequest,
    loading,
    setLoading,
    error,
    setError,
    data: vendor,
    setData: setVendor,
  } = useDataHandler<VendorType | null>({ initialData: null, initialLoading: true });

  const [vendorPurchaseOrders, setVendorPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [vendorPayments, setVendorPayments] = useState<Payment[]>([]);
  const [fixedAssetAcquisitions, setFixedAssetAcquisitions] = useState<VendorFixedAssetAcquisition[]>([]);

  useDocumentTitle(`${vendor?.name ?? translate("Vendor Data", "بيانات البائع")} | ${translations.pages.vendors}`);

  function handleLoadVendor() {
    const controller = new AbortController();
    const canceled = { current: false };

    const executeFetch = async () => {
      const [vendorResponse, ordersResponse, paymentsResponse, acquisitionsResponse] = await Promise.all([
        privateRequest({ url: `vendors/${id}`, signal: controller.signal, language }),
        canIReadPurchaseOrders &&
          privateRequest({
            url: `purchaseOrder`,
            params: { vendorId: id || "", limit: Infinity },
            signal: controller.signal,
            language,
          }),
        canIReadPayments &&
          privateRequest({
            url: `payment`,
            params: { vendorId: id || "", limit: Infinity },
            signal: controller.signal,
            language,
          }),
        privateRequest({ url: `vendors/${id}/fixed-asset-acquisitions`, signal: controller.signal, language }),
      ]);
      if (!vendorResponse?.data) setError(translate("This vendor does not exist.", "هذا البائع غير موجود."));
      else if (vendorResponse.data.isDeleted) setError(translate("This vendor does not exist.", "هذا البائع غير موجود."));
      else {
        setVendor(vendorResponse.data);
        // A list the user may not read is not requested at all (`false`) - keep it empty, never undefined.
        setVendorPurchaseOrders(ordersResponse ? ordersResponse.data || [] : []);
        setVendorPayments(paymentsResponse ? paymentsResponse.data || [] : []);
        setFixedAssetAcquisitions(acquisitionsResponse?.data || []);
      }
    };

    handleRequest(language, setLoading, setError, executeFetch, canceled);

    // Return a function to cancel this request
    return () => {
      controller.abort();
      canceled.current = true;
    };
  }

  useEffect(() => {
    const cancelRequest = handleLoadVendor(); // This will send the request and return the function to cancel it.
    return cancelRequest; // This will be called when the component unmounts.
  }, []);

  const canIUpdateVendors = useHasPermission(resources.vendors, actions.update);
  const canIDeleteVendors = useHasPermission(resources.vendors, actions.delete);

  const canIReadPurchaseOrders = useHasPermission(resources.purchaseOrders, actions.read);
  const canIReadPayments = useHasPermission(resources.cash, actions.read);
  const canIReadReports = useHasPermission(resources.reports, actions.read);
  const canIReadExpenses = useHasPermission(resources.expenses, actions.read);

  // ========== Handle Modals ==========

  const [updateModalOpened, { open: openUpdateModal, close: closeUpdateModal }] = useDisclosure(false);
  const [deleteModalOpened, { open: openDeleteModal, close: closeDeleteModal }] = useDisclosure(false);
  const [balanceModalOpened, { open: openBalanceModal, close: closeBalanceModal }] = useDisclosure(false);

  return (
    <AdminLayoutBox
      header={{
        title: translate("Vendor Data", "بيانات البائع"),
        backLink: true,
        sideElements: vendor && (
          <div className="flex gap-2">
            {canIUpdateVendors && (
              <Button onClick={openUpdateModal} variant="light" radius="md" title={translate("Update", "تحديث")}>
                <outlineIcons.Edit size={18} />
              </Button>
            )}
            {/* Remove `false` to enable deleting */}
            {false && canIDeleteVendors && (
              <Button onClick={openDeleteModal} variant="light" color="red" radius="md" title={translate("Delete", "حذف")}>
                <outlineIcons.Trash size={18} />
              </Button>
            )}
          </div>
        ),
      }}
    >
      {loading ? (
        <LoadingSection message={translate("Loading vendor data", "جاري تحميل بيانات البائع")} />
      ) : error ? (
        <ErrorSection
          errorTitle={translate("An error occurred while loading vendor data", "حدث خطأ أثناء تحميل بيانات البائع")}
          errorMessage={error}
          button={{ text: translate("Retry", "إعادة المحاولة"), onClick: handleLoadVendor }}
        />
      ) : (
        vendor && (
          <section className="flex flex-1 flex-col gap-4 rounded-xl">
            {/* Vendor Header */}
            <header className="flex flex-col gap-3 rounded-md bg-gray-100 p-4">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <p className="text-xs sm:text-sm">
                  {translate("Vendor ID", "معرف البائع")}: {vendor._id}
                </p>
                <span className="rounded-lg bg-indigo-500 px-2.5 py-1 text-xs font-medium text-indigo-50">
                  {getVendorTypeLabel(vendor.type, language)}
                </span>
              </div>

              <h2 className="text-3xl font-bold tracking-tight sm:text-5xl">{vendor.name}</h2>
              <p className="text-sm font-medium text-gray-600">
                {translate("Vendor No. (Sub Account)", "رقم البائع (الحساب الفرعي)")}:{" "}
                <span className="tabular-nums text-gray-800">{vendor.vendorNumber ?? "-"}</span>
              </p>
              {vendor.cashFlowActivity && (
                <p className="text-sm text-gray-600">
                  {translate("Cash flow classification", "التصنيف في التدفقات النقدية")}:{" "}
                  <span className="font-medium text-gray-800">
                    {
                      {
                        operating: translate("Operating", "تشغيلية"),
                        investing: translate("Investing", "استثمارية"),
                        financing: translate("Financing", "تمويلية"),
                      }[vendor.cashFlowActivity]
                    }
                  </span>
                </p>
              )}
              {canIReadReports && (
                <Link
                  className="w-fit text-sm text-blue-600 hover:underline"
                  to={`/${paths.admin}/${paths.financialReports}/supplier-balances?vendor=${vendor._id}&from=${new Date().getUTCFullYear()}-01-01&to=${new Date().toISOString().slice(0, 10)}`}
                >
                  {translate("Account statement (ledger)", "كشف الحساب (دفتر الأستاذ)")}
                </Link>
              )}

              <AdminGaurd>
                <div className="flex flex-wrap items-center gap-1 font-medium">
                  <p>{translate("Balance Due", "الرصيد المستحق")}:</p>
                  <p className="text-gray-800">
                    {(vendor.balance || 0).toFixed(2)} {translations.currency}
                  </p>

                  {/* Temporary: Hide the update balance button */}
                  {false && (
                    <>
                      <span></span>
                      <Button
                        onClick={openBalanceModal}
                        variant="light"
                        color="dark"
                        size="xs"
                        radius="md"
                        leftSection={<outlineIcons.Lock />}
                        title={translate("Only admins can update this field.", "يمكن للمسؤولين فقط تحديث هذا الحقل.")}
                      >
                        {translate("Update", "تحديث")}
                      </Button>
                    </>
                  )}
                </div>
              </AdminGaurd>
            </header>

            {/* Contact Info */}
            <section className="flex flex-col gap-[6px] rounded-md bg-gray-100 p-4">
              <h4>{translate("Contact Information", "معلومات الاتصال")}</h4>
              <p>
                {translate("Phone", "الهاتف")}: {vendor.contact?.phone || "-"}
              </p>
              {vendor.contact?.email && (
                <p>
                  {translate("Email", "البريد الإلكتروني")}: {vendor.contact?.email}
                </p>
              )}
              {/* Payment Terms (docs section "Payment Terms for Customers and Vendors") -
                  governs the due date calculated for this vendor's future Purchase Invoices. */}
              <p>
                {translate("Payment Terms", "شروط الدفع")}: {vendor.paymentTerms || "Net 30"}
                {vendor.paymentTerms === "Custom" && vendor.customPaymentDays != null
                  ? ` (${vendor.customPaymentDays} ${translate("days", "يوم")})`
                  : ""}
              </p>
            </section>

            {/* Address */}
            {vendor.address && (
              <section className="flex flex-col gap-[6px] rounded-md bg-gray-100 p-4">
                <h4>{translate("Address", "العنوان")}</h4>
                {vendor.address.street && <p>{vendor.address.street}</p>}
                {vendor.address.city && <p>{vendor.address.city}</p>}
                {vendor.address.country && <p>{vendor.address.country}</p>}
              </section>
            )}

            {/* Tax Info */}
            {(vendor.taxInfo?.taxRegistrationNumber || vendor.taxInfo?.commercialRegistrationNumber) && (
              <section className="flex flex-col gap-[6px] rounded-md bg-gray-100 p-4">
                <h4>{translate("Tax Info", "البيانات الضريبية")}</h4>
                {vendor.taxInfo?.taxRegistrationNumber && (
                  <p>
                    {translate("Tax Registration Number", "الرقم الضريبي")}: {vendor.taxInfo.taxRegistrationNumber}
                  </p>
                )}
                {vendor.taxInfo?.commercialRegistrationNumber && (
                  <p>
                    {translate("Commercial Registration Number", "رقم السجل التجاري")}:{" "}
                    {vendor.taxInfo.commercialRegistrationNumber}
                  </p>
                )}
              </section>
            )}

            {/* Payment Information (docs section "Vendor Payment Information") - shows the
                current, structured paymentInfo once set. Falls back to the legacy bankInfo
                display only for a vendor that predates this field and hasn't been migrated/edited
                yet (scripts/migrateVendorPaymentInfo.js) - never shown alongside paymentInfo. */}
            {vendor.paymentAccounts && vendor.paymentAccounts.length > 0 ? (
              <PaymentAccountsView accounts={vendor.paymentAccounts} />
            ) : vendor.paymentInfo?.mode ? (
              <section className="flex flex-col gap-[6px] rounded-md bg-gray-100 p-4">
                <h4>{translate("Payment Information", "معلومات الدفع")}</h4>
                {vendor.paymentInfo.mode === "instapay" && (
                  <>
                    <p>{translate("Mode", "الطريقة")}: {translate("Instapay", "إنستاباي")}</p>
                    {vendor.paymentInfo.instapay?.identifier && (
                      <p>
                        {translate("Instapay Identifier", "معرف إنستاباي")}: {vendor.paymentInfo.instapay.identifier}
                      </p>
                    )}
                  </>
                )}
                {vendor.paymentInfo.mode === "wallet" && (
                  <>
                    <p>{translate("Mode", "الطريقة")}: {translate("Wallet", "محفظة إلكترونية")}</p>
                    {vendor.paymentInfo.wallet?.provider && (
                      <p>
                        {translate("Wallet Provider", "مزود المحفظة")}: {vendor.paymentInfo.wallet.provider}
                      </p>
                    )}
                    {vendor.paymentInfo.wallet?.identifier && (
                      <p>
                        {translate("Wallet Number", "رقم المحفظة")}: {vendor.paymentInfo.wallet.identifier}
                      </p>
                    )}
                  </>
                )}
                {vendor.paymentInfo.mode === "bank" && (
                  <>
                    <p>{translate("Mode", "الطريقة")}: {translate("Bank Details", "بيانات بنكية")}</p>
                    {vendor.paymentInfo.bank?.bankName && (
                      <p>
                        {translate("Bank Name", "إسم البنك")}: {vendor.paymentInfo.bank.bankName}
                      </p>
                    )}
                    {vendor.paymentInfo.bank?.accountHolderName && (
                      <p>
                        {translate("Account Holder Name", "اسم صاحب الحساب")}: {vendor.paymentInfo.bank.accountHolderName}
                      </p>
                    )}
                    {vendor.paymentInfo.bank?.accountNumber && (
                      <p>
                        {translate("Account Number", "رقم الحساب")}: {vendor.paymentInfo.bank.accountNumber}
                      </p>
                    )}
                    {vendor.paymentInfo.bank?.iban && (
                      <p>
                        {translate("IBAN", "رقم الآيبان (IBAN)")}: {vendor.paymentInfo.bank.iban}
                      </p>
                    )}
                    {vendor.paymentInfo.bank?.swiftCode && (
                      <p>
                        {translate("SWIFT Code", "رمز السويفت (SWIFT)")}: {vendor.paymentInfo.bank.swiftCode}
                      </p>
                    )}
                  </>
                )}
              </section>
            ) : (
              (vendor.bankInfo?.bankName ||
                vendor.bankInfo?.branch ||
                vendor.bankInfo?.accountNumber ||
                vendor.bankInfo?.iban ||
                vendor.bankInfo?.swiftCode) && (
                <section className="flex flex-col gap-[6px] rounded-md bg-gray-100 p-4">
                  <h4>{translate("Bank Info", "البيانات البنكية")}</h4>
                  {vendor.bankInfo?.bankName && (
                    <p>
                      {translate("Bank Name", "إسم البنك")}: {vendor.bankInfo.bankName}
                    </p>
                  )}
                  {vendor.bankInfo?.branch && (
                    <p>
                      {translate("Branch", "الفرع")}: {vendor.bankInfo.branch}
                    </p>
                  )}
                  {vendor.bankInfo?.accountNumber && (
                    <p>
                      {translate("Account Number", "رقم الحساب")}: {vendor.bankInfo.accountNumber}
                    </p>
                  )}
                  {vendor.bankInfo?.iban && (
                    <p>
                      {translate("IBAN", "رقم الآيبان (IBAN)")}: {vendor.bankInfo.iban}
                    </p>
                  )}
                  {vendor.bankInfo?.swiftCode && (
                    <p>
                      {translate("SWIFT Code", "رمز السويفت (SWIFT)")}: {vendor.bankInfo.swiftCode}
                    </p>
                  )}
                </section>
              )
            )}

            {/* Documents - manageable directly from here, not only from the edit modal */}
            <div className="rounded-md bg-gray-100 p-4">
              <VendorWithholdingTax key={`${vendor._id}-${vendor.whtApplicable}-${vendor.whtTaxCode}`} vendor={vendor} canEdit={canIUpdateVendors} onSaved={handleLoadVendor} />
              <BusinessDocumentsSection
                entityType="vendors"
                entityId={vendor._id}
                documents={vendor.documents}
                onChange={(documents) => setVendor({ ...vendor, documents })}
              />
            </div>

            {/* Order History */}
            {canIReadPurchaseOrders && vendorPurchaseOrders.length > 0 && (
              <div className="rounded-md bg-gray-100 p-4">
                <VendorOrdersHistory orders={vendorPurchaseOrders} />
              </div>
            )}

            {/* Expenses (loaded by the section itself - a failure shows there, never blanks the page) */}
            {canIReadExpenses && (
              <div className="rounded-md bg-gray-100 p-4">
                <VendorExpenses vendorId={vendor._id} />
              </div>
            )}

            {/* Fixed asset acquisitions */}
            {fixedAssetAcquisitions.length > 0 && (
              <div className="rounded-md bg-gray-100 p-4">
                <VendorFixedAssets acquisitions={fixedAssetAcquisitions} />
              </div>
            )}

            {/* Payments */}
            {canIReadPayments && vendorPayments.length > 0 && (
              <div className="rounded-md bg-gray-100 p-4">
                <VendorPaymentsHistory payments={vendorPayments} />
              </div>
            )}
          </section>
        )
      )}

      {/* Modals */}
      {vendor && (
        <>
          <VendorModal
            opened={updateModalOpened}
            close={closeUpdateModal}
            vendorToUpdate={vendor}
            callback={(response) => setVendor(response)}
          />
          <DeleteVendorModal opened={deleteModalOpened} close={closeDeleteModal} vendor={vendor} />
          <UpdateBalanceModal opened={balanceModalOpened} close={closeBalanceModal} vendor={vendor} setVendor={setVendor} />
        </>
      )}
    </AdminLayoutBox>
  );
}
