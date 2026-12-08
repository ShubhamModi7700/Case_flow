import type { RankingClass, RankingDateKind } from "./types/dashboard";

export type RiskLevel = "Low" | "Medium" | "High";

export type CaseStatus =
  | "New"
  | "Under Review"
  | "In Progress"
  | "Waiting"
  | "Completed"
  | "Critical";

export type CaseCategory =
  | "Customer"
  | "Contract"
  | "Supplier"
  | "Employee"
  | "Project"
  | "Other";

export type AuthUser = {
  id: number;
  email: string;
  full_name: string;
  role: UserRole;
};

export type LoginResponse = {
  message: string;
  user: AuthUser;
};

export type CaseAccessEntry = {
  user_id: number;
  full_name: string;
  email: string;
  can_edit: boolean;
};

export type CaseAccessInput = {
  user_id: number;
  can_edit: boolean;
};

export type CaseItem = {
  id: number;
  title: string;
  company: string | null;
  department: string | null;
  category: CaseCategory;
  external_contact: string | null;
  responsible_person: string | null;
  status: CaseStatus;
  risk: RiskLevel;
  risk_reason: string | null;
  suggested_risk: RiskLevel | null;
  suggested_risk_reason: string | null;
  risk_is_manual: boolean;
  management_summary: string | null;
  financial_amount: number | null;
  description: string | null;
  next_action: string | null;
  primary_deadline: string | null;
  follow_up_date: string | null;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
  access: CaseAccessEntry[];
  user_can_edit: boolean;
  // Case-level ranking (GET /cases); absent or null for closed cases.
  rank?: number | null;
  classification?: RankingClass | null;
  classification_reasons?: string[];
  next_step?: string | null;
  next_date?: string | null;
  next_date_kind?: RankingDateKind | null;
};

export type TaskPriority = "Low" | "Medium" | "High";

export type TaskStatus = "Open" | "Completed";

export type TaskItem = {
  id: number;
  case_id: number | null;
  title: string;
  description: string | null;
  category: string | null;
  responsible_person: string | null;
  due_date: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  created_at: string;
};

/** Deadline types; equal to the backend (services/case_deadlines.py). */
export const DEADLINE_TYPES = [
  "Antwortfrist",
  "Zahlungsfrist",
  "Gerichtsfrist",
  "Gerichtstermin",
  "Vertragsfrist",
  "Verjährung",
  "Sonstige",
] as const;

export type DeadlineType = (typeof DEADLINE_TYPES)[number];

export type DeadlineStatus = "suggested" | "confirmed" | "rejected" | "done";

/** GET /cases/{id}/deadlines (step 25). */
export type CaseDeadline = {
  id: number;
  case_id: number;
  due_date: string;
  deadline_type: DeadlineType;
  description: string | null;
  preparation_lead_days: number;
  preparation_start: string;
  status: DeadlineStatus;
  source_document_id: number | null;
  source_file_name: string | null;
  source_page: number | null;
  source_passage: string | null;
  source_suggestion_id: number | null;
  created_by_name: string | null;
  created_at: string;
  confirmed_by_name: string | null;
  confirmed_at: string | null;
  closed_by_name: string | null;
  closed_at: string | null;
};

/**
 * GET /cases/{id}/undated-deadlines: a deadline without a fixed date in the
 * latest analysis of a document (follow-up to step 25, part 3).
 */
export type UndatedDeadline = {
  suggestion_id: number;
  item_key: string;
  document_id: number;
  file_name: string | null;
  /** relative: "binnen 14 Tagen nach Zugang"; dropped: not put into the list by the check. */
  kind: "relative" | "dropped";
  deadline_type: DeadlineType;
  description: string | null;
  source_quote: string | null;
  /** False: the quote is not verbatim in the analysed document. */
  quote_found: boolean;
  source_page: number | null;
  trigger_event: string | null;
  reason: string | null;
  ai_due_date: string | null;
  /** Set once "Als Frist anlegen" was used. */
  created_deadline_id: number | null;
};

/** Opens the add form of the deadline list from KI-Prüfung ("Als Frist anlegen"). */
export type DeadlinePrefill = {
  suggestion_id: number;
  item_key: string;
  deadline_type: DeadlineType;
  description: string;
  file_name: string | null;
  source_page: number | null;
  source_quote: string | null;
  quote_found: boolean;
};

export type DocumentItem = {
  id: number;
  case_id: number | null;
  file_name: string;
  content_type: string;
  file_size: number;
  description: string | null;
  uploaded_by: string | null;
  uploaded_at: string;
  processing_status: string;
  processing_error: string | null;
  embedding_status: string;
  chunk_count: number;
  processed_at: string | null;
  company?: string | null;
  department?: string | null;
  /** "evidence" (default) or "draft": a document chosen for Schriftsatz prüfen. */
  document_role?: string;
  /** Only from GET /cases/:id/documents: uploaded in the ranking's "Neuer Eingang" window. */
  is_new_incoming?: boolean;
};

export type UserRole = "Manager" | "Shareholder" | "User" | "Viewer";

export type UserItem = {
  id: number;
  email: string;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  created_at: string;
};

export type UserCreatePayload = {
  email: string;
  full_name: string;
  password: string;
  role: UserRole;
  is_active: boolean;
};

export type TimelineEventType =
  | "Created"
  | "Completed"
  | "Document"
  | "Note"
  | "Milestone"
  | "Task deadline"
  | "Task"
  | "Archived"
  | "Update";

export type TimelineEvent = {
  id: string;
  case_id: number;
  event_type: TimelineEventType;
  title: string;
  description: string | null;
  occurred_at: string;
  person: string | null;
  is_future: boolean;
};

export type TimelineEventCreatePayload = {
  event_type: "Note" | "Update" | "Milestone";
  title: string;
  description?: string | null;
};

export function formatCaseNumber(id: number): string {
  return `CF-${String(id).padStart(4, "0")}`;
}

export type AISuggestion = {
  id: number;
  document_id: number;
  current_case_id: number | null;
  suggested_case_id: number | null;
  case_match_confidence: number | null;
  suggested_summary: string | null;
  suggested_latest_development: string | null;
  suggested_deadline: string | null;
  deadline_source: string | null;
  suggested_next_action: string | null;
  suggested_risk: RiskLevel | null;
  suggested_risk_reason: string | null;
  relevant_chunk_ids: number[];
  /** Stored chunk ids that no longer exist (audit 3.9); not in relevant_chunk_ids. */
  unavailable_chunk_ids?: number[];
  relevant_document_ids: number[];
  status: string;
  created_at: string;
  reviewed_at: string | null;
  /** Which part of the document the AI saw (audit 1.8a); null for older analyses. */
  analysis_coverage?: AnalysisCoverage | null;
  /** Every deadline of the document (step 25, part 3); empty for older analyses. */
  extracted_deadlines?: ExtractedDeadline[];
};

/** A deadline found by the document analysis and what happened to it. */
export type ExtractedDeadline = {
  due_date: string;
  deadline_type: DeadlineType;
  description: string | null;
  source_page: number | null;
  source_passage: string | null;
  /** suggested: in the deadline list; duplicate: the case already had it; no_case: not stored. */
  outcome: "suggested" | "duplicate" | "no_case";
};

/** Automatic analysis after upload, per document (GET /cases/:id/analysis-status). */
export type DocumentAnalysisState = "pending" | "done" | "failed";

export type CaseAnalysisStatus = {
  /** null: the case never had an automatic analysis. */
  case_status: "running" | "done" | "failed" | null;
  finished_at: string | null;
  documents: { document_id: number; status: DocumentAnalysisState }[];
};

/** Chunks of the analysed document that went into the AI context (audit 1.8a). */
export type AnalysisCoverage = {
  total_chunks: number;
  fixed_chunks: number;
  additional_chunks: number;
  used_chunk_indexes: number[];
  used_pages: number[];
  total_pages: number | null;
  other_document_chunks: number;
  complete: boolean;
};

export type ManagementFactSource = {
  fact_index: number;
  document_id: number;
  chunk_id: number;
  file_name: string;
  page_number: number | null;
  document_date: string | null;
  sender: string | null;
  email_section: string | null;
  /** The cited chunk no longer exists (document re-processed or deleted, audit 3.9). */
  source_unavailable?: boolean;
  unavailable_reason?: UnavailableReason | null;
};

/** Why a stored source is no longer available (audit 3.9). */
export type UnavailableReason = "reprocessed" | "document_deleted";

export type CaseAISummary = {
  id: number;
  case_id: number;
  short_case_summary: string | null;
  document_facts: string[];
  document_fact_sources?: ManagementFactSource[];
  interpretation: string | null;
  responsible_role: string | null;
  action_justification: string | null;
  uncertainty_notes: string[];
  latest_development: string | null;
  next_required_action: string | null;
  // No deadline: the summary points to the deadline list (case_deadlines).
  suggested_risk: RiskLevel | null;
  risk_comment: string | null;
  suggested_status: CaseStatus | null;
  status_reason: string | null;
  relevant_document_ids: number[];
  relevant_chunk_ids: number[];
  /** Stored chunk ids that no longer exist (audit 3.9); not in relevant_chunk_ids. */
  unavailable_chunk_ids?: number[];
  /** Document analyses not yet confirmed when the summary was built (derived by the backend). */
  pending_analysis_ids?: number[];
  status: string;
  created_at: string;
  reviewed_at: string | null;
};
