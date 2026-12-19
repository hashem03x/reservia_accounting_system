import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import ErrorSection from "@/components/ui/sections/error";
import LoadingSection from "@/components/ui/sections/loading";
import { failureMessage, workflowDocumentPath } from "@/components/global/workflow/workflow-labels";
import ExpenseModal from "@/pages/admin/home/expenses/_components/expense-modal";
import NewSalesOrder from "@/pages/admin/home/sales-orders/new";
import NewPurchaseOrder from "@/pages/admin/home/purchase-orders/new";
import NewPurchaseRequisition from "@/pages/admin/home/purchase-requisitions/new";
import CreateJournalEntryModal from "@/pages/admin/journal-entries/_components/create-journal-entry-modal";
import { WorkflowDocument } from "@/types/workflow";

/** Edits a document still in its workflow, in the module's own form. */
export default function EditWorkflowDocument() {
  const { id } = useParams();
  const { language, translate } = useLanguage();
  const navigate = useNavigate();
  const privateRequest = usePrivateRequest();
  const [doc, setDoc] = useState<WorkflowDocument | null>(null);
  const [error, setError] = useState("");
  const back = () => navigate(workflowDocumentPath(id || ""), { replace: true });

  useEffect(() => {
    let cancelled = false;
    privateRequest({ url: `workflow/instances/${id}`, language })
      .then((res) => !cancelled && setDoc(res.data))
      .catch((err) => !cancelled && setError(failureMessage(err, language)));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (error || (doc && !doc.actions.includes("edit")))
    return (
      <ErrorSection
        errorTitle={translate("This document cannot be edited", "لا يمكن تعديل هذا المستند")}
        errorMessage={error || translate("It is locked at its current stage, or you are not one of the people who edit it there.", "المستند مقفل في مرحلته الحالية، أو لست ممن يعدلونه فيها.")}
        button={{ text: translate("Back to the document", "العودة إلى المستند"), onClick: back }}
      />
    );
  if (!doc) return <LoadingSection />;

  switch (doc.module) {
    case "expense":
      return <ExpenseModal opened close={back} callback={back} workflowDocument={doc} />;
    case "journalEntry":
      return <CreateJournalEntryModal opened close={back} onCreated={back} workflowDocument={doc} />;
    case "salesOrder":
      return <NewSalesOrder workflowDocument={doc} />;
    case "purchaseInvoice":
      return <NewPurchaseOrder workflowDocument={doc} />;
    default:
      return <NewPurchaseRequisition workflowDocument={doc} />;
  }
}
