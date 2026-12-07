import type {
  RankedCaseItem,
  RankingClass,
  RankingDateKind,
  RankingDeadline,
} from "../../types/dashboard";
import { formatApiDate, formatApiWeekdayDate } from "../../utils/apiDate";
import { UNCONFIRMED_LABEL } from "../case-detail/DeadlineList";
import { Pill } from "../case-detail/TodoItemCard";

// Display pieces shared by the case-level ranking pages
// (Heute wichtig, Diese Woche, Alle Vorgänge): classification colours,
// date kinds, case title, deciding deadline, card style and the load error box.

// One colour scheme for the Einstufung on every page, taken from the badges
// on Alle Vorgänge (simulation p. 3): Hoch red, Mittel amber, Im Blick blue,
// Geplant grey. The dots on p. 1 and 2 of the simulation differ; see
// docs/plan.md.
export const CLASSIFICATION_COLOURS: Record<RankingClass, { dot: string; badge: string }> = {
  Hoch: { dot: "bg-danger", badge: "bg-danger-soft text-danger" },
  Mittel: { dot: "bg-warning", badge: "bg-warning-soft text-warning" },
  "Im Blick": { dot: "bg-brand", badge: "bg-brand-soft text-brand" },
  Geplant: { dot: "bg-muted", badge: "bg-surface-muted text-muted" },
};

type DotProps = { classification: RankingClass; className?: string };

export function ClassificationDot({ classification, className = "h-2.5 w-2.5" }: DotProps) {
  return (
    <span
      aria-hidden="true"
      className={`${className} rounded-full ${CLASSIFICATION_COLOURS[classification].dot}`}
    />
  );
}

export const DATE_KIND_LABEL: Record<RankingDateKind, string> = {
  deadline: "Frist",
  task: "Aufgabe",
  follow_up: "Wiedervorlage",
};

const CLASSES = new Set<string>(["Hoch", "Mittel", "Im Blick", "Geplant"]);
export const API_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** True for a deadline as the dashboard endpoints send it. */
export function isRankingDeadline(value: unknown): value is RankingDeadline {
  if (typeof value !== "object" || value === null) return false;
  const deadline = value as Record<string, unknown>;
  return (
    typeof deadline.due_date === "string" &&
    API_DATE.test(deadline.due_date) &&
    typeof deadline.preparation_start === "string" &&
    API_DATE.test(deadline.preparation_start) &&
    typeof deadline.deadline_type === "string" &&
    (deadline.status === "suggested" || deadline.status === "confirmed")
  );
}

/** A missing or null deadline is fine (no open deadline, or an older API). */
export function isOptionalRankingDeadline(value: unknown): boolean {
  return value === undefined || value === null || isRankingDeadline(value);
}

/** True for a ranked case as the dashboard endpoints send it. */
export function isRankedCaseItem(value: unknown): value is RankedCaseItem {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.case_id === "number" &&
    typeof item.title === "string" &&
    typeof item.classification === "string" &&
    CLASSES.has(item.classification) &&
    Array.isArray(item.classification_reasons) &&
    isOptionalRankingDeadline(item.deadline)
  );
}

/** "Antwortfrist · 19.11.2026 · Vorbereitung ab Mo., 16.11.2026" */
export function deadlineText(deadline: RankingDeadline): string {
  return (
    `${deadline.deadline_type} · ${formatApiDate(deadline.due_date)}` +
    ` · Vorbereitung ab ${formatApiWeekdayDate(deadline.preparation_start)}`
  );
}

type DeadlineLineProps = { deadline: RankingDeadline; className?: string };

// The deadline that decides a row (step 25, part 2): date, type, preparation
// start, and "unbestätigt" for a suggested deadline, as in "Fristen" on
// Was ist zu tun?. A suggested deadline is never shown as secured.
export function DeadlineLine({ deadline, className = "" }: DeadlineLineProps) {
  const text = deadlineText(deadline);
  const suggested = deadline.status === "suggested";
  return (
    <p
      data-testid="ranking-deadline"
      title={suggested ? `${text} · ${UNCONFIRMED_LABEL}` : text}
      className={`flex min-w-0 items-center gap-2 ${className}`}
    >
      <span className="truncate">{text}</span>
      {suggested && (
        <Pill className="shrink-0 bg-warning-soft text-warning">{UNCONFIRMED_LABEL}</Pill>
      )}
    </p>
  );
}

// Heute wichtig shows at least this many rows (and every Hoch case);
// Alle Vorgänge highlights the same rows.
export const TODAY_MIN_ROWS = 3;

export const CARD_CLASS = "rounded-card border border-line bg-surface";

export function caseTitle(item: Pick<RankedCaseItem, "company" | "title">): string {
  const company = (item.company ?? "").trim();
  return company ? `${company} · ${item.title}` : item.title;
}

type BadgeProps = {
  classification: RankingClass;
  /** Size and padding; the default is the p. 3 badge. */
  sizeClassName?: string;
};

// Filled badge as on Alle Vorgänge (simulation p. 3).
export function ClassificationBadge({
  classification,
  sizeClassName = "px-4 py-1 text-[13px]",
}: BadgeProps) {
  return (
    <span
      className={`inline-flex rounded-control font-semibold ${sizeClassName} ${CLASSIFICATION_COLOURS[classification].badge}`}
    >
      <span className="sr-only">Einstufung </span>
      {classification}
    </span>
  );
}

/** Rank as two digits: 1 -> "01"; 100 and above unchanged. */
export function formatRank(rank: number): string {
  return String(rank).padStart(2, "0");
}

type LoadErrorProps = { message: string; onRetry: () => void };

export function LoadError({ message, onRetry }: LoadErrorProps) {
  return (
    <div className="p-8 xl:px-page-gutter">
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-4 rounded-card border border-danger/30 bg-danger-soft p-5 text-danger"
      >
        <span>{message}</span>
        <button
          type="button"
          onClick={onRetry}
          className="rounded-control bg-surface px-4 py-2 font-semibold text-danger ring-1 ring-danger/30 hover:bg-danger-soft"
        >
          Erneut versuchen
        </button>
      </div>
    </div>
  );
}
