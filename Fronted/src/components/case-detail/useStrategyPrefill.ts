import { useEffect, useState } from "react";

import type { CaseItem } from "../../types";
import {
  cleanApprovedDisplayText,
  pickApprovedRecommendation,
  useApprovedContent,
} from "./approvedRecommendation";

// Strategy prefill shared by Schriftsatz prüfen (p. 9) and Entwurf erstellen
// (p. 10). Same rule as the Fallübersicht: the approved recommendation,
// otherwise the next action stored on the case. Read only (GETs of the
// approved summary and the suggestions). Mount it only where the form is
// shown, so viewers send no prefill requests.

export const STRATEGY_MAX = 3000;

export interface StrategyPrefill {
  strategy: string;
  /** Typed input: marks the field as touched, so it is never replaced. */
  setStrategy: (value: string) => void;
  touched: boolean;
  /** The current value came from the prefill rule. */
  prefilled: boolean;
}

export function useStrategyPrefill(caseItem: CaseItem): StrategyPrefill {
  const [strategy, setStrategyValue] = useState("");
  const [touched, setTouched] = useState(false);
  const [prefilled, setPrefilled] = useState(false);

  const approved = useApprovedContent(caseItem.id, caseItem.updated_at);
  useEffect(() => {
    if (approved.loadState === "loading" || touched) return;
    const action =
      (approved.loadState === "ready"
        ? pickApprovedRecommendation(approved.summary, approved.suggestion).action
        : "") || cleanApprovedDisplayText(caseItem.next_action);
    setStrategyValue(action.slice(0, STRATEGY_MAX));
    setPrefilled(action !== "");
    // Typed text is never replaced: once touched, the field is left alone.
  }, [approved.loadState, approved.summary, approved.suggestion, caseItem.next_action, touched]);

  return {
    strategy,
    setStrategy: (value: string) => {
      setTouched(true);
      setStrategyValue(value);
    },
    touched,
    prefilled,
  };
}
