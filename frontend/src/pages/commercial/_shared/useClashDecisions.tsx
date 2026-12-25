import { createContext, ReactNode, useContext, useRef, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import { CommercialProject, CommercialRevision } from "@/types/commercial";
import BoqClashDialog, { ClashPair, LineDecision } from "../projects/[id]/_components/boq-clash-dialog";

/**
 * B-17 for the PV engineering forms: called just before the first engineering revision is created.
 * Resolves to the decisions to send as `lineDecisions` ([] when nothing clashes) or null when cancelled.
 */
type Decide = (engineeringInput: Record<string, unknown>) => Promise<LineDecision[] | null>;
const ClashContext = createContext<Decide>(async () => []);
export const useClashDecisions = () => useContext(ClashContext);

export function ClashProvider({ project, revision, children }: { project: CommercialProject; revision: CommercialRevision | null; children: ReactNode }) {
  const { language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [pairs, setPairs] = useState<ClashPair[] | null>(null);
  const done = useRef<(d: LineDecision[] | null) => void>(() => {});
  const manualCount = revision?.manualLines?.length || 0;

  const decide: Decide = async (engineeringInput) => {
    if (!manualCount) return [];
    const res = await privateRequest({ url: `commercial/projects/${project._id}/engineering/clashes`, method: "POST", data: { engineeringInput }, language });
    const found = (res.data?.pairs || []) as ClashPair[];
    if (!found.length) return [];
    setPairs(found);
    return new Promise((resolve) => {
      done.current = resolve;
    });
  };
  const close = (result: LineDecision[] | null) => {
    setPairs(null);
    done.current(result);
  };

  return (
    <ClashContext.Provider value={decide}>
      {children}
      {pairs && <BoqClashDialog pairs={pairs} onResolve={close} onCancel={() => close(null)} />}
    </ClashContext.Provider>
  );
}
