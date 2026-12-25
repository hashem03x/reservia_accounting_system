import { useState } from "react";
import { Button } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { solidIcons } from "@/components/icons";
import { CategoryDetail, CommercialProject, CommercialRevision } from "@/types/commercial";
import BoqLineModal, { BoqLineModalMode } from "./boq-line-modal";
import BoqTemplateModal from "./boq-template-modal";
import BoqImportModal from "./boq-import-modal";

const ADD: BoqLineModalMode = { kind: "add" };

/** The ways lines get into a BOQ by hand: one line, the category's template, or a pasted / imported sheet. */
export default function BoqAddActions({
  project,
  revision,
  categories,
  units,
  canTypeCost,
  disabled = false,
  title,
  onSaved,
}: {
  project: CommercialProject;
  revision: CommercialRevision | null;
  categories?: CategoryDetail[];
  units?: string[];
  canTypeCost: boolean;
  disabled?: boolean;
  title?: string;
  onSaved: () => void;
}) {
  const { translate } = useLanguage();
  const [open, setOpen] = useState<"line" | "template" | "import" | null>(null);
  const close = () => setOpen(null);
  return (
    <>
      <Button size="xs" variant="light" color="teal" leftSection={<solidIcons.Plus />} disabled={disabled} title={title} onClick={() => setOpen("line")} data-testid="boq-add-line">
        {translate("Add BOQ line", "إضافة بند")}
      </Button>
      <Button size="xs" variant="default" disabled={disabled} title={title} onClick={() => setOpen("template")} data-testid="boq-load-template">
        {translate("Load the BOQ template", "تحميل قالب جدول الكميات")}
      </Button>
      <Button size="xs" variant="default" disabled={disabled} title={title} onClick={() => setOpen("import")} data-testid="boq-import">
        {translate("Paste or import", "لصق أو استيراد")}
      </Button>
      {open === "line" && (
        <BoqLineModal
          opened
          onClose={close}
          mode={ADD}
          projectId={project._id}
          revisionId={revision?._id}
          category={project.category}
          scopes={revision?.extraScopes}
          categories={categories}
          units={units}
          currency={project.currency}
          canTypeCost={canTypeCost}
          onSaved={onSaved}
        />
      )}
      {open === "template" && <BoqTemplateModal opened onClose={close} projectId={project._id} canTypeCost={canTypeCost} onSaved={onSaved} />}
      {open === "import" && <BoqImportModal opened onClose={close} projectId={project._id} onSaved={onSaved} />}
    </>
  );
}
