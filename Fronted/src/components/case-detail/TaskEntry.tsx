import { useState } from "react";

import { api } from "../../api";
import type { TaskItem, TaskPriority } from "../../types";
import { formatApiDate } from "../../utils/apiDate";
import { Pill, TodoItemCard } from "./TodoItemCard";
import { TASK_PRIORITY_LABELS } from "./todoItems";

// One task in Was ist zu tun?: item card plus edit, complete and delete.
// The actions and the edit form were moved here from the former TaskList.

const PRIORITY_CLASSES: Record<TaskPriority, string> = {
  High: "bg-danger-soft text-danger",
  Medium: "bg-warning-soft text-warning",
  Low: "bg-surface-muted text-ink-soft",
};

export const TASK_SOURCE_TEXT = "Aufgabe im Fall – ohne Dokumentquelle";

const secondaryButton =
  "rounded-control border border-line px-3 py-1.5 text-sm font-medium text-ink-soft hover:bg-surface-subtle disabled:opacity-50";

export function TaskPriorityBadge({ priority }: { priority: string }) {
  const known = priority as TaskPriority;
  return (
    <Pill className={PRIORITY_CLASSES[known] ?? "bg-surface-muted text-ink-soft"}>
      {TASK_PRIORITY_LABELS[known] ?? priority}
    </Pill>
  );
}

export default function TaskEntry({
  task,
  number,
  today,
  canEdit,
  onTaskUpdated,
  onTaskDeleted,
}: {
  task: TaskItem;
  number?: string;
  /** Server date (Europe/Berlin); null marks nothing as overdue. */
  today: string | null;
  canEdit: boolean;
  onTaskUpdated: (task: TaskItem) => void;
  onTaskDeleted: (taskId: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<TaskItem | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  const completed = task.status === "Completed";
  const overdue = Boolean(
    !completed && today && task.due_date && task.due_date < today,
  );

  function beginEdit() {
    setError("");
    setDraft({ ...task });
    setEditing(true);
  }

  function cancelEdit() {
    setEditing(false);
    setDraft(null);
  }

  async function saveEdit(): Promise<void> {
    if (!draft?.title.trim()) {
      setError("Ein Aufgabentitel ist erforderlich.");
      return;
    }
    try {
      setWorking(true);
      setError("");
      const response = await api.patch<TaskItem>(`/tasks/${task.id}`, {
        title: draft.title.trim(),
        description: draft.description?.trim() || null,
        category: draft.category?.trim() || null,
        responsible_person: draft.responsible_person?.trim() || null,
        due_date: draft.due_date || null,
        priority: draft.priority,
      });
      onTaskUpdated(response.data);
      setEditing(false);
      setDraft(null);
    } catch (requestError: unknown) {
      setError(getApiErrorMessage(requestError, "Die Aufgabe konnte nicht aktualisiert werden."));
    } finally {
      setWorking(false);
    }
  }

  async function completeTask(): Promise<void> {
    try {
      setWorking(true);
      setError("");
      const response = await api.patch<TaskItem>(`/tasks/${task.id}/complete`);
      onTaskUpdated(response.data);
    } catch (requestError: unknown) {
      console.error(requestError);
      setError(getApiErrorMessage(requestError, "Die Aufgabe konnte nicht abgeschlossen werden."));
    } finally {
      setWorking(false);
    }
  }

  async function deleteTask(): Promise<void> {
    const confirmed = window.confirm(
      `Möchten Sie die Aufgabe „${task.title}“ wirklich löschen?`,
    );
    if (!confirmed) return;
    try {
      setWorking(true);
      setError("");
      await api.delete(`/tasks/${task.id}`);
      onTaskDeleted(task.id);
    } catch (requestError: unknown) {
      console.error(requestError);
      setError(getApiErrorMessage(requestError, "Die Aufgabe konnte nicht gelöscht werden."));
      setWorking(false);
    }
  }

  return (
    <TodoItemCard
      number={number}
      title={task.title}
      muted={completed}
      badge={
        <>
          <TaskPriorityBadge priority={task.priority} />
          {completed && <Pill className="bg-success-soft text-success">Erledigt</Pill>}
        </>
      }
      reasoning={task.description?.trim() || undefined}
      source={<span className="text-ink-soft">{TASK_SOURCE_TEXT}</span>}
    >
      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-soft">
        <span className={overdue ? "font-semibold text-danger" : undefined}>
          {task.due_date
            ? overdue
              ? `überfällig seit ${formatApiDate(task.due_date)}`
              : `fällig am ${formatApiDate(task.due_date)}`
            : "Ohne Fälligkeitsdatum"}
        </span>
        <span>Verantwortlich: {task.responsible_person?.trim() || "Nicht zugewiesen"}</span>
        {task.category && <span>Bereich: {task.category}</span>}
      </p>

      {error && (
        <p role="alert" className="mt-3 rounded-control border border-danger bg-danger-soft p-3 text-sm text-danger">
          {error}
        </p>
      )}

      {canEdit && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={working}
            onClick={() => (editing ? cancelEdit() : beginEdit())}
            className={secondaryButton}
          >
            {editing ? "Abbrechen" : "Bearbeiten"}
          </button>
          {!completed && (
            <button
              type="button"
              disabled={working}
              onClick={() => void completeTask()}
              className={secondaryButton}
            >
              {working ? "Wird verarbeitet..." : "Als erledigt markieren"}
            </button>
          )}
          <button
            type="button"
            disabled={working}
            onClick={() => void deleteTask()}
            className="rounded-control border border-danger px-3 py-1.5 text-sm font-medium text-danger hover:bg-danger-soft disabled:opacity-50"
          >
            Löschen
          </button>
        </div>
      )}

      {canEdit && editing && draft && (
        <form
          aria-label="Aufgabe bearbeiten"
          className="mt-4 grid gap-3 rounded-control border border-line bg-surface-subtle p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void saveEdit();
          }}
        >
          <label className="text-sm font-medium">Titel<input className="input mt-1" required value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
          <label className="text-sm font-medium">Beschreibung<textarea className="input mt-1" rows={3} value={draft.description ?? ""} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label>
          <label className="text-sm font-medium">Kategorie<input className="input mt-1" value={draft.category ?? ""} onChange={(event) => setDraft({ ...draft, category: event.target.value })} /></label>
          <label className="text-sm font-medium">Verantwortlich<input className="input mt-1" value={draft.responsible_person ?? ""} onChange={(event) => setDraft({ ...draft, responsible_person: event.target.value })} /></label>
          <label className="text-sm font-medium">Fälligkeitsdatum<input className="input mt-1" type="date" value={draft.due_date ?? ""} onChange={(event) => setDraft({ ...draft, due_date: event.target.value })} /></label>
          <label className="text-sm font-medium">Priorität<select className="input mt-1" value={draft.priority} onChange={(event) => setDraft({ ...draft, priority: event.target.value as TaskItem["priority"] })}><option value="Low">Niedrig</option><option value="Medium">Mittel</option><option value="High">Hoch</option></select></label>
          <button className="rounded-control bg-ink px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={working} type="submit">{working ? "Speichern…" : "Änderungen speichern"}</button>
        </form>
      )}
    </TodoItemCard>
  );
}

export function getApiErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === "object" && error !== null && "response" in error) {
    const response = (error as { response?: { data?: { detail?: string | Array<{ msg?: string }> } } }).response;
    const detail = response?.data?.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      const message = detail.map((item) => item.msg).filter(Boolean).join("; ");
      if (message) return message;
    }
  }
  return fallback;
}
