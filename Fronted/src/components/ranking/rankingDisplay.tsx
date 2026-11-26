import type { RankedCaseItem, RankingClass, RankingDateKind } from "../../types/dashboard";

// Display pieces shared by the case-level ranking pages
// (Heute wichtig, Diese Woche): classification colours, date kinds,
// case title, card style and the load error box.

export const CLASSIFICATION_DOT: Record<RankingClass, string> = {
  Hoch: "bg-danger",
  Mittel: "bg-brand",
  "Im Blick": "bg-success",
  Geplant: "bg-muted",
};

export const DATE_KIND_LABEL: Record<RankingDateKind, string> = {
  deadline: "Frist",
  task: "Aufgabe",
  follow_up: "Wiedervorlage",
};

export const CARD_CLASS = "rounded-card border border-line bg-surface";

export function caseTitle(item: Pick<RankedCaseItem, "company" | "title">): string {
  const company = (item.company ?? "").trim();
  return company ? `${company} · ${item.title}` : item.title;
}

export function ClassificationLabel({ classification }: { classification: RankingClass }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-control border border-line bg-surface-subtle px-3 py-1 text-sm font-semibold text-ink-soft">
      <span
        aria-hidden="true"
        className={`h-2.5 w-2.5 rounded-full ${CLASSIFICATION_DOT[classification]}`}
      />
      <span>
        <span className="sr-only">Einstufung </span>
        {classification}
      </span>
    </span>
  );
}

// Filled badge as on Alle Vorgänge (simulation p. 3). Its colours differ from
// the dots on p. 1 and 2 (Mittel amber, Im Blick blue); see docs/plan.md.
const CLASSIFICATION_BADGE: Record<RankingClass, string> = {
  Hoch: "bg-danger-soft text-danger",
  Mittel: "bg-warning-soft text-warning",
  "Im Blick": "bg-brand-soft text-brand",
  Geplant: "bg-surface-muted text-muted",
};

export function ClassificationBadge({ classification }: { classification: RankingClass }) {
  return (
    <span
      className={`inline-flex rounded-control px-3 py-1 text-sm font-semibold ${CLASSIFICATION_BADGE[classification]}`}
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
    <div className="p-8">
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
