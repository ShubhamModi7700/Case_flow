import type { CaseItem, TaskItem } from "../../types";

// "Nächster Termin": one rule for Fallübersicht and Sachverhalt.

export type DateKind = "deadline" | "follow_up" | "task";

export interface DateEntry {
  date: string;
  kind: DateKind;
  label: string;
}

/** Earliest of main deadline, follow-up date and open task due dates. */
export function nextDateEntry(
  caseItem: CaseItem,
  openTasks: TaskItem[],
): DateEntry | null {
  const entries: DateEntry[] = [];
  if (caseItem.primary_deadline) {
    entries.push({
      date: caseItem.primary_deadline,
      kind: "deadline",
      label: "Frist",
    });
  }
  if (caseItem.follow_up_date) {
    entries.push({
      date: caseItem.follow_up_date,
      kind: "follow_up",
      label: "Wiedervorlage",
    });
  }
  for (const task of openTasks) {
    if (task.due_date) {
      entries.push({
        date: task.due_date,
        kind: "task",
        label: task.title,
      });
    }
  }
  // API dates are YYYY-MM-DD, so string order is date order. Stable sort
  // keeps the main deadline first on equal dates.
  return (
    [...entries].sort((a, b) => a.date.localeCompare(b.date))[0] ??
    null
  );
}
