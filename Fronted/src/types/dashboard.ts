export interface DashboardAction {
  case_id: number;
  title: string;
  next_action: string;
  deadline: string | null;
}

export interface DashboardAttentionItem {
  case_id: number;
  title: string;
  reason: string;
  risk: string;
  next_action: string | null;
  has_pending_ai_action?: boolean;
  responsible_person: string | null;
  deadline: string | null;
}

export interface DashboardData {
  open_cases: number;
  completed_cases: number;
  low_risk_cases: number;
  medium_risk_cases: number;
  high_risk_cases: number;
  overdue_deadlines: number;
  upcoming_deadlines: number;
  cases_without_responsible: number;
  cases_without_next_action: number;
  pending_ai_suggestions: number;
  pending_management_summaries: number;
  documents_ready_for_ai: number;
  next_due_actions: DashboardAction[];
  attention_items: DashboardAttentionItem[];
}

// Case-level ranking (backend services/case_ranking.py, schemas.py).
export type RankingClass = "Hoch" | "Mittel" | "Im Blick" | "Geplant";
export type RankingDateKind = "deadline" | "task" | "follow_up";

// An open deadline as the dashboard rows show it (step 25, part 2).
export interface RankingDeadline {
  due_date: string;
  deadline_type: string;
  preparation_start: string;
  status: "suggested" | "confirmed";
}

export interface RankedCaseItem {
  case_id: number;
  title: string;
  company: string | null;
  responsible_person: string | null;
  rank: number;
  classification: RankingClass;
  classification_reasons: string[];
  next_step: string | null;
  next_date: string | null;
  next_date_kind: RankingDateKind | null;
  // The open deadline that decides the row (dashboard endpoints only).
  deadline?: RankingDeadline | null;
}

// GET /dashboard/today
export interface DashboardTodayData {
  today: string;
  timezone: string;
  total_open_cases: number;
  items: RankedCaseItem[];
}

// GET /dashboard/week. next_* describe the case overall; entry_* the date of
// the group the item is listed under.
export interface DashboardWeekItem extends RankedCaseItem {
  entry_kind: RankingDateKind;
  entry_step: string;
  // The deadline of the entry the item is listed under (entry_kind "deadline").
  entry_deadline?: RankingDeadline | null;
}

export interface DashboardWeekGroup {
  day: string;
  items: DashboardWeekItem[];
}

export interface DashboardWeekData {
  today: string;
  through: string;
  timezone: string;
  groups: DashboardWeekGroup[];
}

