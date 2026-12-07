import type { CaseAccessInput, CaseCategory, CaseStatus, RiskLevel } from "../../types";

/**
 * Views of a case. The first seven are in the tab bar; "review" (AI approval)
 * and "activity" (activity log) are opened from the case header.
 */
export type TabName =
  | "overview"
  | "facts"
  | "todo"
  | "risks"
  | "documents"
  | "draft_review"
  | "draft_create"
  | "assistant"
  | "review"
  | "activity";

/**
 * PATCH payload: every property is optional because Users and Managers are
 * allowed to submit different subsets of fields.
 */
export interface CaseUpdatePayload {
  title?: string;
  company?: string | null;
  department?: string | null;
  category?: CaseCategory;
  external_contact?: string | null;
  responsible_person?: string | null;
  status?: CaseStatus;

  risk?: RiskLevel;
  risk_reason?: string | null;
  risk_is_manual?: boolean;

  management_summary?: string | null;
  financial_amount?: number | null;
  description?: string | null;
  next_action?: string | null;
  // No primary_deadline: the Hauptfrist follows the deadline list (step 25).
  follow_up_date?: string | null;
  access?: CaseAccessInput[];
}