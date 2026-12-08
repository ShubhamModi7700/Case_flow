import api from "../api";
import type {
  AISuggestion,
  CaseAISummary,
  CaseAnalysisStatus,
  CaseStatus,
  ManagementFactSource,
  RiskLevel,
  UnavailableReason,
  UndatedDeadline,
} from "../types";

const AI_TIMEOUT_MS = 120_000;

export type AISuggestionApprovalPayload = {
  selected_case_id: number;
  summary: string | null;
  latest_development: string | null;
  // No deadline: deadlines are confirmed in the deadline list (step 25, part 3).
  next_action: string | null;
  risk: RiskLevel | null;
  risk_reason: string | null;
};

export type ApproveAISuggestionResponse = {
  status: string;
  case_id: number;
  management_summary_created?: boolean;
  /** True when the case search index (case embedding) could not be refreshed. */
  case_search_index_update_failed?: boolean;
};

/** Shown when a saved case could not be written to the case search index. */
export const CASE_SEARCH_INDEX_HINT =
  "Hinweis: Der Suchindex des Falls konnte nicht aktualisiert werden. Bei der KI-Fallzuordnung neuer Dokumente wird dieser Fall möglicherweise nicht gefunden.";

export type ManagementSummaryApprovalPayload = {
  short_case_summary: string | null;
  document_facts: string[];
  document_fact_sources?: ManagementFactSource[];
  interpretation: string | null;
  responsible_role: string | null;
  action_justification: string | null;
  uncertainty_notes: string[];
  latest_development: string | null;
  next_required_action: string | null;
  // No deadline: deadlines are confirmed in the deadline list (Was ist zu tun?).

  risk: RiskLevel | null;
  risk_comment: string | null;
  status: CaseStatus | null;
  status_reason: string | null;

  relevant_document_ids: number[];
};

export type ManagementSummaryApprovalResponse = {
  status: string;
  case_id: number;
};

export type DocumentProcessingResult = {
  document_id: number;
  processing_status: string;
  embedding_status: string;
  chunk_count: number;
  processing_error?: string | null;
};

export async function processDocument(
  documentId: number,
): Promise<DocumentProcessingResult> {
  const { data } = await api.post<DocumentProcessingResult>(
    `/documents/${documentId}/process`,
    undefined,
    { timeout: AI_TIMEOUT_MS },
  );

  return data;
}

export async function analyzeDocument(
  documentId: number,
): Promise<AISuggestion> {
  const { data } = await api.post<AISuggestion>(
    `/documents/${documentId}/analyze`,
    undefined,
    { timeout: AI_TIMEOUT_MS },
  );

  return data;
}

/** State of the automatic analysis after upload (no AI call). */
export async function getCaseAnalysisStatus(
  caseId: number,
): Promise<CaseAnalysisStatus> {
  const { data } = await api.get<CaseAnalysisStatus>(
    `/cases/${caseId}/analysis-status`,
  );

  return data;
}

export async function getCaseAISuggestions(
  caseId: number,
): Promise<AISuggestion[]> {
  const { data } = await api.get<AISuggestion[]>(
    `/cases/${caseId}/ai-suggestions`,
  );

  return data;
}

/** Deadlines without a fixed date in the latest analysis of each document. */
export async function getUndatedDeadlines(caseId: number): Promise<UndatedDeadline[]> {
  const { data } = await api.get<UndatedDeadline[]>(`/cases/${caseId}/undated-deadlines`);
  return data;
}

export async function approveAISuggestion(
  suggestionId: number,
  payload: AISuggestionApprovalPayload,
): Promise<ApproveAISuggestionResponse> {
  const { data } = await api.post<ApproveAISuggestionResponse>(
    `/ai-suggestions/${suggestionId}/approve`,
    payload,
    { timeout: AI_TIMEOUT_MS },
  );

  return data;
}

export async function rejectAISuggestion(
  suggestionId: number,
): Promise<{ status: string }> {
  const { data } = await api.post<{ status: string }>(
    `/ai-suggestions/${suggestionId}/reject`,
  );

  return data;
}

export async function generateManagementSummary(
  caseId: number,
): Promise<CaseAISummary> {
  const { data } = await api.post<CaseAISummary>(
    `/cases/${caseId}/management-summary`,
    undefined,
    { timeout: AI_TIMEOUT_MS },
  );

  return data;
}

export async function getManagementSummaries(
  caseId: number,
): Promise<CaseAISummary[]> {
  const { data } = await api.get<CaseAISummary[]>(
    `/cases/${caseId}/management-summaries`,
  );

  return data;
}

export async function getLatestApprovedManagementSummary(
  caseId: number,
): Promise<CaseAISummary | null> {
  const { data } = await api.get<CaseAISummary | null>(
    `/cases/${caseId}/management-summaries/latest-approved`,
  );
  return data;
}

export async function approveManagementSummary(
  summaryId: number,
  payload: ManagementSummaryApprovalPayload,
): Promise<ManagementSummaryApprovalResponse> {
  const { data } = await api.post<ManagementSummaryApprovalResponse>(
    `/case-ai-summaries/${summaryId}/approve`,
    payload,
    { timeout: AI_TIMEOUT_MS },
  );

  return data;
}

export async function rejectManagementSummary(
  summaryId: number,
): Promise<{ status: string }> {
  const { data } = await api.post<{ status: string }>(
    `/case-ai-summaries/${summaryId}/reject`,
  );

  return data;
}

export type DocumentCaseDraft = {
  title: string;
  company: string | null;
  department: string | null;
  category:
    | "Customer"
    | "Contract"
    | "Supplier"
    | "Employee"
    | "Project"
    | "Other";
  external_contact: string | null;
  description: string | null;
  management_summary: string | null;
  next_action: string | null;
  primary_deadline: string | null;
  financial_amount: number | null;
};

export type DocumentCaseCandidate = {
  case_id: number;
  title: string;
  company: string | null;
  category: string | null;
  similarity: number | null;
};

export type DocumentCaseRouteSuggestion = {
  document_id: number;
  decision: "existing_case" | "new_case" | "uncertain";
  suggested_case_id: number | null;
  confidence: number;
  reason: string;
  new_case: DocumentCaseDraft | null;
  candidates: DocumentCaseCandidate[];
};

export type DocumentCaseRouteConfirmation = {
  action: "assign_existing" | "create_new";
  case_id?: number | null;
  new_case?: DocumentCaseDraft | null;
};

export type DocumentCaseRouteConfirmationResponse = {
  document_id: number;
  case_id: number;
  action: string;
  message: string;
  /** True when the case search index (case embedding) could not be refreshed. */
  case_search_index_update_failed?: boolean;
};

export async function suggestDocumentCase(
  documentId: number,
): Promise<DocumentCaseRouteSuggestion> {
  const { data } = await api.post<DocumentCaseRouteSuggestion>(
    `/documents/${documentId}/suggest-case`,
    undefined,
    { timeout: AI_TIMEOUT_MS },
  );

  return data;
}

export async function confirmDocumentCaseRoute(
  documentId: number,
  payload: DocumentCaseRouteConfirmation,
): Promise<DocumentCaseRouteConfirmationResponse> {
  const { data } = await api.post<DocumentCaseRouteConfirmationResponse>(
    `/documents/${documentId}/confirm-case-route`,
    payload,
    { timeout: AI_TIMEOUT_MS },
  );

  return data;
}
export type AssistantTaskType = "question" | "chronology" | "evidence" | "entities" | "intelligence";

export type AssistantEvidenceStatement = {
  text: string;
  source_ids: string[];
};

export type AssistantChronologyEvent = {
  date: string | null;
  event: string;
  significance?: string | null;
  source_ids: string[];
};

export type AssistantEvidenceLink = {
  claim: string;
  relevance: string | null;
  source_ids: string[];
  evidence_status?: "direct" | "indirect" | "contradicted" | "insufficient";
  evidence_reason?: string | null;
  limitations?: string[];
  missing_proof?: string[];
};

export type AssistantEntity = {
  name: string;
  entity_type: "Person" | "Unternehmen" | "Organisation" | "Unbekannt";
  role: string | null;
  role_is_explicit: boolean;
  source_ids: string[];
};

export type AssistantCaseIntelligence = {
  issues?: { title: string; facts: AssistantEvidenceStatement[]; party_claims: AssistantEvidenceStatement[]; counterevidence: AssistantEvidenceStatement[]; gaps: string[] }[];
  executive_summary: AssistantEvidenceStatement[];
  key_facts: AssistantEvidenceStatement[];
  documented_obligations: AssistantEvidenceStatement[];
  key_events: AssistantChronologyEvent[];
  key_entities: AssistantEntity[];
  evidence_map: AssistantEvidenceLink[];
  contradictions: AssistantEvidenceStatement[];
  information_gaps: string[];
  unresolved_issues: string[];
};

export type AssistantOpenTask = {
  id: number;
  title: string;
  description: string | null;
  category: string | null;
  responsible_person: string | null;
  due_date: string | null;
  priority: string;
  status: string;
  is_overdue: boolean;
};

export type AssistantOpenDecision = {
  task_id: number;
  title: string;
  description: string | null;
  responsible_person: string | null;
  due_date: string | null;
};

export type AssistantCaseWorkStatus = {
  primary_deadline: string | null;
  primary_deadline_is_overdue: boolean;
  follow_up_date: string | null;
  next_action: string | null;
  open_tasks: AssistantOpenTask[];
  open_decisions: AssistantOpenDecision[];
  note: string;
};

export type AssistantCaseIntelligenceFreshness = {
  snapshot_id: number | null;
  status: "current" | "outdated";
  generated_at: string | null;
  generated_by: number | null;
  can_refresh: boolean;
};

export type AssistantCaseIntelligenceResponse = {
  intelligence: AssistantCaseIntelligence;
  work_status: AssistantCaseWorkStatus;
  sources: AssistantSource[];
  freshness: AssistantCaseIntelligenceFreshness | null;
};

export async function getCaseAssistantIntelligence(caseId: number, refresh = false): Promise<AssistantCaseIntelligenceResponse> {
  const { data } = await api.post<AssistantCaseIntelligenceResponse>(
    `/cases/${caseId}/assistant/intelligence`,
    undefined,
    { params: { refresh }, timeout: AI_TIMEOUT_MS },
  );
  return data;
}

/** Latest stored snapshot, or null. Read-only: never starts an AI analysis. */
export async function getLatestCaseIntelligence(caseId: number): Promise<AssistantCaseIntelligenceResponse | null> {
  const { data } = await api.get<AssistantCaseIntelligenceResponse | null>(
    `/cases/${caseId}/assistant/intelligence/latest`,
  );
  return data ?? null;
}

export type AssistantSource = {
  source_id: string;
  chunk_id: number;
  document_id: number;
  filename: string;
  document_date: string | null;
  sender: string | null;
  page_number: number | null;
  sheet_name: string | null;
  email_section: string | null;
  is_attachment: boolean;
  parent_filename: string | null;
  root_email_filename: string | null;
  attachment_depth: number;
  // Source document is Partial: only its readable content was analysed.
  // Optional: older stored responses do not have these fields.
  document_incomplete?: boolean;
  document_warning?: string | null;
  /** The cited chunk no longer exists (document re-processed or deleted, audit 3.9). */
  source_unavailable?: boolean;
  unavailable_reason?: UnavailableReason | null;
};

export type IncompleteCoverageDocument = { document_id: number; filename: string; processing_error: string | null; supplied: boolean };

export type EvidenceCoverage = { total_documents: number; ready_documents: number; failed_documents: number; other_documents: number; supplied_documents: number; supplied_chunks: number; omitted_documents: {document_id: number; filename: string}[]; partial_documents?: number; incomplete_documents?: IncompleteCoverageDocument[] };

export type CaseAssistantResponse = {
  coverage?: EvidenceCoverage | null;
  task_type: AssistantTaskType;
  answer: string;
  claims: AssistantEvidenceStatement[];
  contradictions: AssistantEvidenceStatement[];
  missing_information: string[];
  unsupported_statements: string[];
  chronology: AssistantChronologyEvent[];
  evidence: AssistantEvidenceLink[];
  entities: AssistantEntity[];
  sources: AssistantSource[];
};

export type ChatMessage = { id: number; role: "user" | "assistant"; content: string; response: CaseAssistantResponse | null; created_at?: string | null };
/** One own KI-Chat conversation ("Gespräch"); updated_at = last activity. */
export type ChatConversation = { id: number; title: string; created_at: string | null; updated_at: string | null };
export type ChatTurnResponse = CaseAssistantResponse & { conversation_id: number };

/** Own conversations of the case, newest activity first. With a query, every
 * word must appear in the title or in a message of the conversation. */
export async function listCaseChatConversations(caseId: number, query?: string): Promise<ChatConversation[]> {
  const q = query?.trim();
  const { data } = await api.get<ChatConversation[]>(`/cases/${caseId}/assistant/conversations`, q ? { params: { q } } : undefined);
  return data;
}
export async function getCaseChatConversation(caseId: number, conversationId: number): Promise<ChatMessage[]> {
  const { data } = await api.get<ChatMessage[]>(`/cases/${caseId}/assistant/conversations/${conversationId}/messages`);
  return data;
}
/** Sends into the given conversation; null starts a new one (see conversation_id in the answer). */
export async function sendCaseChat(caseId: number, message: string, conversationId: number | null): Promise<ChatTurnResponse> {
  const { data } = await api.post<ChatTurnResponse>(`/cases/${caseId}/assistant/chat`, { message, conversation_id: conversationId }, { timeout: AI_TIMEOUT_MS });
  return data;
}
export async function deleteCaseChatConversation(caseId: number, conversationId: number): Promise<void> {
  await api.delete(`/cases/${caseId}/assistant/conversations/${conversationId}`);
}
