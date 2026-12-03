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

/**
 * A strategy that wins over the recommendation rule: the strategy of the
 * draft or review the user came from (?entwurf, ?aus_pruefung). While
 * `loading`, the prefill waits; a null strategy falls back to the rule.
 */
export interface PreferredStrategy {
  loading: boolean;
  strategy: string | null;
}

export type StrategyPrefillSource = "recommendation" | "preferred";

export interface StrategyPrefill {
  strategy: string;
  /** Typed input: marks the field as touched, so it is never replaced. */
  setStrategy: (value: string) => void;
  touched: boolean;
  /** The current value came from the prefill rule or the preferred strategy. */
  prefilled: boolean;
  /** Where the prefilled value came from; null when nothing was prefilled. */
  prefillSource: StrategyPrefillSource | null;
}

export function useStrategyPrefill(caseItem: CaseItem, preferred?: PreferredStrategy): StrategyPrefill {
  const [strategy, setStrategyValue] = useState("");
  const [touched, setTouched] = useState(false);
  const [prefillSource, setPrefillSource] = useState<StrategyPrefillSource | null>(null);

  const preferredLoading = preferred?.loading ?? false;
  const preferredStrategy = preferred?.strategy?.trim() ?? "";

  const approved = useApprovedContent(caseItem.id, caseItem.updated_at);
  useEffect(() => {
    if (touched || preferredLoading) return;
    if (preferredStrategy) {
      setStrategyValue(preferredStrategy.slice(0, STRATEGY_MAX));
      setPrefillSource("preferred");
      return;
    }
    if (approved.loadState === "loading") return;
    const action =
      (approved.loadState === "ready"
        ? pickApprovedRecommendation(approved.summary, approved.suggestion).action
        : "") || cleanApprovedDisplayText(caseItem.next_action);
    setStrategyValue(action.slice(0, STRATEGY_MAX));
    setPrefillSource(action !== "" ? "recommendation" : null);
    // Typed text is never replaced: once touched, the field is left alone.
  }, [
    approved.loadState,
    approved.summary,
    approved.suggestion,
    caseItem.next_action,
    touched,
    preferredLoading,
    preferredStrategy,
  ]);

  return {
    strategy,
    setStrategy: (value: string) => {
      setTouched(true);
      setStrategyValue(value);
    },
    touched,
    prefilled: prefillSource !== null,
    prefillSource,
  };
}
