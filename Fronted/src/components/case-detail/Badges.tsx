import type {
  CaseStatus,
  RiskLevel,
} from "../../types";

const statusLabels: Record<CaseStatus, string> = {
  New: "Neu",
  "Under Review": "In Prüfung",
  "In Progress": "In Bearbeitung",
  Waiting: "Wartend",
  Completed: "Abgeschlossen",
  Critical: "Kritisch",
};

const riskLabels: Record<RiskLevel, string> = {
  Low: "Niedrig",
  Medium: "Mittel",
  High: "Hoch",
};

// Shape and colours as on p. 4 of the UX simulation: 28 px high, 14 px
// semibold. The status is blue there ("In Bearbeitung"); a colour per status
// is an open decision (docs/plan.md). The badges on p. 6 (Hoch, Mittel)
// have the same shape; TodoItemCard's Pill reuses it.
export const badgeClass =
  "inline-block shrink-0 rounded-nav px-4 py-1 text-sm font-semibold";

const riskColours: Record<RiskLevel, string> = {
  High: "bg-danger-soft text-danger",
  Medium: "bg-warning-soft text-warning",
  Low: "bg-surface-muted text-ink-soft",
};

export function StatusBadge({
  value,
}: {
  value: CaseStatus;
}) {
  return (
    <span className={`${badgeClass} bg-brand-soft text-brand`}>
      {statusLabels[value]}
    </span>
  );
}

export function RiskBadge({
  value,
}: {
  value: RiskLevel;
}) {
  return (
    <span className={`${badgeClass} ${riskColours[value]}`}>
      {riskLabels[value]}
    </span>
  );
}