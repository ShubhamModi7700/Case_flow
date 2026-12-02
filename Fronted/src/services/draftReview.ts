import api from "../api";
import type { AssistantSource } from "./ai";

// Schriftsatz prüfen (p. 9). Backend: routes/draft_review.py,
// schemas.DraftReviewResponse. GET never starts a review; POST starts a paid
// AI review (edit rights) and marks the chosen document as a draft.

const REVIEW_TIMEOUT_MS = 300_000;

export type DraftReviewKind =
  | "contradiction"
  | "missing_evidence"
  | "strategy_conflict"
  | "legal_risk"
  | "wording_risk";

export type DraftReviewImpact = "Hoch" | "Mittel" | "Niedrig" | "Unklar";

export type DraftReviewOutdatedReason =
  | "draft_reprocessed"
  | "draft_deleted"
  | "case_documents_changed";

export type DraftReviewPoint = {
  kind: DraftReviewKind;
  title: string;
  explanation: string;
  impact: DraftReviewImpact;
  /** "E3": one of `passages`. */
  draft_passage_id: string;
  /** Verbatim quote from the passage; null when it failed the check. */
  draft_quote: string | null;
  supporting_source_ids: string[];
  contradicting_source_ids: string[];
};

/** "Abs. n" (DOCX: paragraph) or "S. n" (PDF: page_number). */
export type DraftPassage = {
  passage_id: string;
  paragraph: number | null;
  page_number: number | null;
  text: string;
};

export type DraftReviewFreshness = {
  status: "current" | "outdated";
  reasons: DraftReviewOutdatedReason[];
};

export type DraftReview = {
  id: number;
  case_id: number;
  document_id: number | null;
  document_filename: string;
  created_at: string;
  created_by: number | null;
  prompt_version: string;
  strategy: string;
  additional_instructions: string | null;
  draft_incomplete: boolean;
  draft_text_uncertain: boolean;
  points: DraftReviewPoint[];
  /** The cited passages and the passage before each, in draft order. */
  passages: DraftPassage[];
  /** Case sources only; the draft is never among them. */
  sources: AssistantSource[];
  unsupported_points: number;
  freshness: DraftReviewFreshness;
};

export type DraftReviewRequest = {
  document_id: number;
  strategy: string;
  additional_instructions: string | null;
};

export async function getLatestDraftReview(caseId: number): Promise<DraftReview | null> {
  const { data } = await api.get<DraftReview | null>(`/cases/${caseId}/draft-reviews/latest`);
  return data ?? null;
}

export async function runDraftReview(
  caseId: number,
  payload: DraftReviewRequest,
): Promise<DraftReview> {
  const { data } = await api.post<DraftReview>(`/cases/${caseId}/draft-reviews`, payload, {
    timeout: REVIEW_TIMEOUT_MS,
  });
  return data;
}
