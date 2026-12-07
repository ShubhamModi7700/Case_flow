import { useState } from "react";

import type { DeadlinePrefill, DocumentItem, ManagementFactSource, TaskItem } from "../../types";
import TaskForm from "../TaskForm";
import { UnavailableSourceNote, unavailableSourceText } from "../sources/UnavailableSource";
import {
  type ApprovedRecommendation,
  pickApprovedRecommendation,
  useApprovedContent,
} from "./approvedRecommendation";
import DeadlineList from "./DeadlineList";
import RecommendationDetails from "./RecommendationDetails";
import TaskEntry from "./TaskEntry";
import { Pill, TodoItemCard } from "./TodoItemCard";
import { isOpenTask, itemNumber, orderOpenTasks } from "./todoItems";
import { useServerToday } from "./useServerToday";

// Was ist zu tun? (UX simulation V5.2, p. 6).
//
// At the top the deadlines of the case (DeadlineList, step 25). Then a
// numbered list: first the approved recommendation (same rule as the
// Fallübersicht, see approvedRecommendation.ts), then the open tasks in the
// order of orderOpenTasks. Unapproved AI content is never shown. Data
// mapping and order are documented in docs/plan.md, section
// "Was ist zu tun? tab".

interface TodoTabProps {
  caseId: number;
  documents: DocumentItem[];
  tasks: TaskItem[];
  canEdit: boolean;
  onTaskCreated: (task: TaskItem) => void;
  onTaskUpdated: (task: TaskItem) => void;
  onTaskDeleted: (taskId: number) => void;
  refreshHistory: () => Promise<void>;
  onOpenAI: () => void;
  /** Deadlines are changed by Managers with edit rights only. */
  isManager?: boolean;
  /** After a deadline change: reload the case (Hauptfrist) and its history. */
  onDeadlinesChanged?: () => void;
  /** "Als Frist anlegen" from KI-Prüfung: the add form opens prefilled. */
  deadlinePrefill?: DeadlinePrefill | null;
  onDeadlinePrefillDone?: () => void;
}

/** Document and page of a source; unavailable ones by file and reason. */
function sourceKey(source: ManagementFactSource): string {
  return source.source_unavailable
    ? `unavailable|${source.file_name ?? ""}|${source.unavailable_reason ?? ""}`
    : `${source.file_name ?? ""}|${source.page_number ?? ""}`;
}

function sourceText(source: ManagementFactSource): string {
  if (source.source_unavailable) {
    return unavailableSourceText(source.file_name, source.unavailable_reason);
  }
  return source.page_number != null
    ? `${source.file_name}, S. ${source.page_number}`
    : source.file_name ?? "";
}

/**
 * The sources are one per chunk; several chunks of one page would repeat the
 * same "Datei, S. n" (CF-0007). Each document and page is shown once, in the
 * order of first citation.
 */
function distinctSources(
  sources: ManagementFactSource[],
): { key: string; source: ManagementFactSource }[] {
  const seen = new Map<string, ManagementFactSource>();
  for (const source of sources) {
    const key = sourceKey(source);
    if (!seen.has(key)) seen.set(key, source);
  }
  return [...seen].map(([key, source]) => ({ key, source }));
}

function RecommendationSources({
  recommendation,
  analysedDocumentName,
}: {
  recommendation: ApprovedRecommendation;
  analysedDocumentName: string | null;
}) {
  if (recommendation.origin === "suggestion" && analysedDocumentName) {
    return (
      <span className="text-ink-soft">
        {analysedDocumentName} · ohne Seitenangabe
      </span>
    );
  }
  if (recommendation.sources.length === 0) {
    return <span className="text-muted">Ohne Quellenangabe</span>;
  }
  const sources = distinctSources(recommendation.sources);
  return (
    // Plain text separated by " · ", as on p. 6, on one line; the full list
    // is in the title attribute. The separator is CSS only, so each list
    // item still holds exactly one source.
    <ul
      aria-label="Quellen"
      title={sources.map(({ source }) => sourceText(source)).join(" · ")}
      className="line-clamp-1 min-w-0 flex-1 break-all"
    >
      {sources.map(({ key, source }) => (
        <li
          key={key}
          className="inline text-ink-soft [&+li]:before:mx-1.5 [&+li]:before:content-['·']"
        >
          {source.source_unavailable ? (
            <UnavailableSourceNote fileName={source.file_name} reason={source.unavailable_reason} />
          ) : source.page_number != null ? (
            `${source.file_name}, S. ${source.page_number}`
          ) : (
            source.file_name
          )}
        </li>
      ))}
    </ul>
  );
}

function NoRecommendation({
  hasPending,
  onOpenAI,
}: {
  hasPending: boolean;
  onOpenAI: () => void;
}) {
  return (
    <section
      aria-label="Keine freigegebene Empfehlung"
      className="rounded-card border border-dashed border-line bg-surface p-6"
    >
      <h3 className="font-semibold text-ink">Keine freigegebene Empfehlung</h3>
      <p className="mt-1 text-sm text-ink-soft">
        Hier erscheinen ausschließlich fachlich geprüfte und bestätigte
        Handlungsempfehlungen. KI-Entwürfe werden zunächst unter
        „KI-Vorschläge prüfen“ bearbeitet, bestätigt oder abgelehnt.
      </p>
      {hasPending && (
        <div className="mt-3 rounded-control border border-warning bg-warning-soft p-3 text-sm">
          <p className="font-semibold text-warning">Ein KI-Vorschlag wartet auf Prüfung</p>
          <p className="mt-1 text-ink-soft">
            Der Entwurf wird hier bewusst noch nicht angezeigt, damit ein
            ungeprüfter KI-Vorschlag nicht mit einer freigegebenen
            Handlungsempfehlung verwechselt wird.
          </p>
        </div>
      )}
      <button
        type="button"
        onClick={onOpenAI}
        className="mt-4 rounded-control bg-brand-soft px-4 py-2 text-sm font-semibold text-brand hover:bg-brand hover:text-white"
      >
        KI-Vorschläge prüfen
      </button>
    </section>
  );
}

export default function TodoTab({
  caseId,
  documents,
  tasks,
  canEdit,
  onTaskCreated,
  onTaskUpdated,
  onTaskDeleted,
  refreshHistory,
  onOpenAI,
  isManager = false,
  onDeadlinesChanged,
  deadlinePrefill = null,
  onDeadlinePrefillDone,
}: TodoTabProps) {
  const today = useServerToday();
  const approved = useApprovedContent(caseId, null, { withPending: true });
  const recommendation = pickApprovedRecommendation(approved.summary, approved.suggestion);
  const [showDetails, setShowDetails] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);

  const openTasks = orderOpenTasks(tasks);
  const completedTasks = tasks.filter((task) => !isOpenTask(task));
  const hasRecommendation =
    approved.loadState === "ready" && recommendation.origin !== null && recommendation.action !== "";
  const firstTaskNumber = hasRecommendation ? 2 : 1;

  const analysedDocumentName =
    recommendation.origin === "suggestion" && approved.suggestion
      ? documents.find((document) => document.id === approved.suggestion!.document_id)?.file_name ??
        `Dokument ${approved.suggestion.document_id}`
      : null;

  function handleUpdated(task: TaskItem) {
    onTaskUpdated(task);
    void refreshHistory();
  }

  function handleDeleted(taskId: number) {
    onTaskDeleted(taskId);
    void refreshHistory();
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-page-title font-bold text-ink">Was ist zu tun?</h2>
        <p className="mt-1 text-base text-muted">
          Priorisierte Empfehlungen · jeweils mit Begründung und Fundstelle
        </p>
      </div>

      <DeadlineList
        caseId={caseId}
        today={today}
        canChange={isManager && canEdit}
        onChanged={() => {
          if (onDeadlinesChanged) onDeadlinesChanged();
          else void refreshHistory();
        }}
        prefill={deadlinePrefill}
        onPrefillDone={onDeadlinePrefillDone}
        onOpenReview={onOpenAI}
      />

      {approved.loadState === "loading" && (
        <p className="text-sm text-muted">Empfehlung wird geladen …</p>
      )}
      {approved.loadState === "error" && (
        <div className="rounded-control border border-danger bg-danger-soft p-4 text-sm text-danger">
          <p>Die Empfehlung konnte nicht geladen werden.</p>
          <button type="button" onClick={approved.reload} className="mt-2 font-semibold underline">
            Erneut versuchen
          </button>
        </div>
      )}
      {approved.loadState === "ready" && !hasRecommendation && (
        <NoRecommendation hasPending={approved.hasPending} onOpenAI={onOpenAI} />
      )}

      {(hasRecommendation || openTasks.length > 0) && (
        <ol aria-label="Empfehlungen und Aufgaben" className="space-y-2.5">
          {hasRecommendation && (
            <TodoItemCard
              number={itemNumber(1)}
              kicker={
                <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-brand">
                  Case-Flow-Empfehlung · freigegeben
                </p>
              }
              title={recommendation.action}
              badge={<Pill className="bg-success-soft text-success">Freigegeben</Pill>}
              reasoning={recommendation.reason || undefined}
              source={
                <RecommendationSources
                  recommendation={recommendation}
                  analysedDocumentName={analysedDocumentName}
                />
              }
            >
              {recommendation.origin === "summary" && approved.summary && (
                <>
                  <button
                    type="button"
                    aria-expanded={showDetails}
                    onClick={() => setShowDetails((visible) => !visible)}
                    className="mt-3 text-sm font-medium text-brand hover:underline"
                  >
                    {showDetails ? "Details zur Empfehlung ausblenden" : "Details zur Empfehlung anzeigen"}
                  </button>
                  {showDetails && (
                    <RecommendationDetails summary={approved.summary} documents={documents} />
                  )}
                </>
              )}
            </TodoItemCard>
          )}
          {openTasks.map((task, index) => (
            <TaskEntry
              key={task.id}
              task={task}
              number={itemNumber(firstTaskNumber + index)}
              today={today}
              canEdit={canEdit}
              onTaskUpdated={handleUpdated}
              onTaskDeleted={handleDeleted}
            />
          ))}
        </ol>
      )}

      {openTasks.length === 0 && (
        <p className="rounded-card border border-line bg-surface p-6 text-sm text-ink-soft">
          Keine offenen Aufgaben.
        </p>
      )}

      {completedTasks.length > 0 && (
        <section aria-label="Erledigte Aufgaben">
          <button
            type="button"
            aria-expanded={showCompleted}
            onClick={() => setShowCompleted((visible) => !visible)}
            className="text-sm font-semibold text-brand hover:underline"
          >
            Erledigte Aufgaben ({completedTasks.length})
          </button>
          {showCompleted && (
            <ul className="mt-3 space-y-4">
              {completedTasks.map((task) => (
                <TaskEntry
                  key={task.id}
                  task={task}
                  today={today}
                  canEdit={canEdit}
                  onTaskUpdated={handleUpdated}
                  onTaskDeleted={handleDeleted}
                />
              ))}
            </ul>
          )}
        </section>
      )}

      {canEdit ? (
        <TaskForm
          caseId={caseId}
          onTaskCreated={(task) => {
            onTaskCreated(task);
            void refreshHistory();
          }}
        />
      ) : (
        <p className="rounded-card border border-line bg-surface-subtle p-6 text-sm text-ink-soft">
          Nur-Lese-Zugriff: Aufgaben können nicht geändert werden.
        </p>
      )}
    </div>
  );
}
