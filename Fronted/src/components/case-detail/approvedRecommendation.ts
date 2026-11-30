import { useEffect, useState } from "react";

import {
  getCaseAISuggestions,
  getLatestApprovedManagementSummary,
  getManagementSummaries,
} from "../../services/ai";
import type {
  AISuggestion,
  CaseAISummary,
  ManagementFactSource,
} from "../../types";
import { cleanAIText } from "../../utils/aiText";

// The approved recommendation of a case, shared by Fallübersicht and
// Was ist zu tun?. Only content a lawyer has approved is used: the latest
// approved management summary, otherwise the latest approved suggestion.
// Pending and rejected items are never returned.

const APPROVED_STATUSES = ["Approved", "EditedAndApproved"];

export function cleanApprovedDisplayText(
  value: string | null | undefined,
): string {
  return cleanAIText(value)
    .replace(/^(?:Als\s+)?KI[- ]Vorschlag\s*:\s*/i, "")
    .trim();
}

/** Newest approved suggestion, or null. */
export function latestApprovedSuggestion(
  suggestions: AISuggestion[],
): AISuggestion | null {
  return (
    suggestions
      .filter((item) => APPROVED_STATUSES.includes(item.status))
      .sort(
        (a, b) =>
          new Date(b.created_at).getTime() -
          new Date(a.created_at).getTime(),
      )[0] ?? null
  );
}

export interface ApprovedRecommendation {
  /** Cleaned next action; empty when nothing approved names one. */
  action: string;
  /** Justification; only an approved summary has one. */
  reason: string;
  /** Fact sources of the approved summary, one per chunk. */
  sources: ManagementFactSource[];
  /** Where the action comes from; null without an approved action. */
  origin: "summary" | "suggestion" | null;
}

export function pickApprovedRecommendation(
  summary: CaseAISummary | null,
  suggestion: AISuggestion | null,
): ApprovedRecommendation {
  const action = cleanApprovedDisplayText(
    summary?.next_required_action || suggestion?.suggested_next_action,
  );
  const fromSummary = Boolean(summary?.next_required_action);
  const reason = fromSummary
    ? cleanApprovedDisplayText(summary?.action_justification)
    : "";
  const sources = fromSummary
    ? [
        ...new Map(
          (summary?.document_fact_sources ?? []).map((source) => [
            source.chunk_id,
            source,
          ]),
        ).values(),
      ]
    : [];
  return {
    action,
    reason,
    sources,
    origin: fromSummary ? "summary" : action ? "suggestion" : null,
  };
}

export type ApprovedContentLoadState = "loading" | "error" | "ready";

export interface ApprovedContent {
  loadState: ApprovedContentLoadState;
  summary: CaseAISummary | null;
  suggestion: AISuggestion | null;
  /** A management summary or suggestion waits for review (only with withPending). */
  hasPending: boolean;
  reload: () => void;
}

/**
 * Loads the approved summary and the latest approved suggestion.
 * withPending also reads the summary list to tell whether a draft waits for
 * review; the draft itself is never returned.
 */
export function useApprovedContent(
  caseId: number,
  refreshKey: unknown = null,
  { withPending = false }: { withPending?: boolean } = {},
): ApprovedContent {
  const [loadState, setLoadState] =
    useState<ApprovedContentLoadState>("loading");
  const [summary, setSummary] = useState<CaseAISummary | null>(null);
  const [suggestion, setSuggestion] = useState<AISuggestion | null>(null);
  const [hasPending, setHasPending] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoadState("loading");
    void Promise.all([
      getLatestApprovedManagementSummary(caseId),
      getCaseAISuggestions(caseId),
      withPending ? getManagementSummaries(caseId) : Promise.resolve([]),
    ])
      .then(([approvedSummary, suggestions, summaries]) => {
        if (cancelled) return;
        setSummary(approvedSummary);
        setSuggestion(latestApprovedSuggestion(suggestions));
        setHasPending(
          withPending &&
            [...suggestions, ...summaries].some(
              (item) => item.status === "Pending",
            ),
        );
        setLoadState("ready");
      })
      .catch(() => {
        if (cancelled) return;
        setSummary(null);
        setSuggestion(null);
        setHasPending(false);
        setLoadState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [caseId, refreshKey, withPending, reloadKey]);

  return {
    loadState,
    summary,
    suggestion,
    hasPending,
    reload: () => setReloadKey((key) => key + 1),
  };
}
