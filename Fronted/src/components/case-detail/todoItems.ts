import type { TaskItem, TaskPriority } from "../../types";

// Order and labels of the list in Was ist zu tun? (UX simulation V5.2, p. 6).
// The rule is documented in docs/plan.md, section "Was ist zu tun? tab".

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  High: "Hoch",
  Medium: "Mittel",
  Low: "Niedrig",
};

const PRIORITY_RANK: Record<TaskPriority, number> = {
  High: 0,
  Medium: 1,
  Low: 2,
};

function priorityRank(priority: string): number {
  return PRIORITY_RANK[priority as TaskPriority] ?? 3;
}

export function isOpenTask(task: TaskItem): boolean {
  return task.status !== "Completed";
}

/**
 * Open tasks by priority (Hoch, Mittel, Niedrig), then due date (none last),
 * then newest first. The order agrees with the priority badge on each item.
 */
export function orderOpenTasks(tasks: TaskItem[]): TaskItem[] {
  return tasks.filter(isOpenTask).sort((a, b) => {
    const byPriority = priorityRank(a.priority) - priorityRank(b.priority);
    if (byPriority !== 0) return byPriority;
    if (a.due_date !== b.due_date) {
      if (!a.due_date) return 1;
      if (!b.due_date) return -1;
      return a.due_date.localeCompare(b.due_date);
    }
    const byCreated = (b.created_at ?? "").localeCompare(a.created_at ?? "");
    if (byCreated !== 0) return byCreated;
    return b.id - a.id;
  });
}

/** 1 -> "01". */
export function itemNumber(position: number): string {
  return String(position).padStart(2, "0");
}
