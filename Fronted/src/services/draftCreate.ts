import api from "../api";
import type { AssistantSource } from "./ai";

// Entwurf erstellen (p. 10). Backend: routes/draft_generation.py,
// schemas.DraftGenerationResponse. GET never starts a generation; POST starts
// a paid AI run (edit rights) and stores a DOCX in the case file with the
// role "draft".

const GENERATION_TIMEOUT_MS = 300_000;

export const DRAFT_TONES = [
  "Sachlich und bestimmt",
  "Sachlich und verbindlich",
  "Deeskalierend",
  "Nachdrücklich",
] as const;

export type DraftTone = (typeof DRAFT_TONES)[number];

export type DraftParagraphKind = "fact" | "argument" | "request" | "formal";

export type DraftGenerationParagraph = {
  kind: DraftParagraphKind;
  text: string;
  source_ids: string[];
  /** A fact without a valid source; marked in the DOCX. */
  needs_source: boolean;
};

export type DraftGenerationSection = {
  heading: string;
  paragraphs: DraftGenerationParagraph[];
};

export type DraftGenerationSettings = {
  document_type: string;
  recipient: string;
  strategy: string;
  tone: string;
  additional_instructions: string | null;
};

export type DraftGenerationOutdatedReason = "document_deleted" | "case_documents_changed";

export type DraftGenerationFreshness = {
  status: "current" | "outdated";
  reasons: DraftGenerationOutdatedReason[];
};

export type DraftGeneration = {
  id: number;
  case_id: number;
  document_id: number | null;
  document_filename: string;
  /** Read live from the generated document; null once it is deleted. */
  document_processing_status: string | null;
  embedding_status: string | null;
  created_at: string;
  created_by: number | null;
  prompt_version: string;
  settings: DraftGenerationSettings;
  title: string;
  sections: DraftGenerationSection[];
  open_issues: string[];
  needs_source_count: number;
  /** Case sources only; a draft is never among them. */
  sources: AssistantSource[];
  freshness: DraftGenerationFreshness;
};

export type DraftGenerationRequest = {
  document_type: string;
  recipient: string;
  strategy: string;
  tone: DraftTone;
  additional_instructions: string | null;
};

export async function getLatestDraftGeneration(caseId: number): Promise<DraftGeneration | null> {
  const { data } = await api.get<DraftGeneration | null>(`/cases/${caseId}/draft-generations/latest`);
  return data ?? null;
}

export async function runDraftGeneration(
  caseId: number,
  payload: DraftGenerationRequest,
): Promise<DraftGeneration> {
  const { data } = await api.post<DraftGeneration>(`/cases/${caseId}/draft-generations`, payload, {
    timeout: GENERATION_TIMEOUT_MS,
  });
  return data;
}
