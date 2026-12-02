import type { ReactNode } from "react";

import type { AssistantChronologyEvent, AssistantSource } from "../../services/ai";
import type { CaseItem, TaskItem } from "../../types";
import { formatApiDate } from "../../utils/apiDate";
import {
  Card,
  IntelligenceHeader,
  IntelligenceLoadStates,
  SourceList,
  resolveSources,
  sourcesByIdOf,
  useLatestCaseIntelligence,
} from "./caseIntelligenceParts";
import { nextDateEntry } from "./nextDate";

// Sachverhalt & Chronologie (UX simulation V5.2, p. 5).
//
// Chronology and summary come from the stored case-intelligence snapshot
// (read only, see caseIntelligenceParts). Fallangaben come from the case.

interface SachverhaltTabProps {
  caseItem: CaseItem;
  tasks: TaskItem[];
  // Set when the tasks could not be loaded: "Nächster Termin" then uses only
  // the case's own dates, and this note (with its retry) says so.
  tasksNote?: ReactNode;
  canEdit: boolean;
}

/** "395.000 €" as on p. 5; cents only when the amount has them. */
function formatAmount(value: number): string {
  const whole = Number.isInteger(value);
  return new Intl.NumberFormat("de-DE", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
}

// One event on the timeline. Title and explanation are one line each, as on
// p. 5; the full text is in their title attribute. An ISO date ("2026-07-30")
// is shown as dd.mm.yyyy; other date texts as stored. The sources are one
// plain line (the Risiken variant), all of them in the title attribute. The
// rail and the dot are decoration only.
function EventRow({
  event,
  sourcesById,
}: {
  event: AssistantChronologyEvent;
  sourcesById: Map<string, AssistantSource>;
}) {
  return (
    <li className="relative grid gap-x-5 gap-y-1 border-line py-4 first:pt-0 last:pb-0 [&+li]:border-t md:grid-cols-[8rem_minmax(0,1fr)]">
      <span
        aria-hidden="true"
        data-timeline-dot
        className="absolute -left-[30px] top-[22px] h-2.5 w-2.5 rounded-full bg-brand [li:first-child>&]:top-1.5"
      />
      <p className="text-sm font-semibold text-brand">
        {event.date?.trim() ? formatApiDate(event.date.trim()) : "Datum nicht eindeutig belegt"}
      </p>
      <div className="min-w-0">
        <p title={event.event} className="line-clamp-1 break-words font-semibold text-ink">
          {event.event}
        </p>
        {event.significance && (
          <p
            title={event.significance}
            className="mt-1 line-clamp-1 break-words text-sm text-ink-soft"
          >
            {event.significance}
          </p>
        )}
        <SourceList sources={resolveSources(event.source_ids, sourcesById)} variant="plain" />
      </div>
    </li>
  );
}

// Label left, value right, as on p. 5.
function FactRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2.5">
      <dt className="shrink-0 text-sm text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-right text-sm font-semibold text-ink">
        {children}
      </dd>
    </div>
  );
}

function CaseFacts({
  caseItem,
  tasks,
  tasksNote,
}: {
  caseItem: CaseItem;
  tasks: TaskItem[];
  tasksNote: ReactNode;
}) {
  const parties = [caseItem.company, caseItem.external_contact]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  const amount = caseItem.financial_amount;
  const completed = caseItem.status === "Completed";
  const tasksFailed = tasksNote !== null;
  const openTasks = tasksFailed
    ? []
    : tasks.filter((task) => task.status !== "Completed");
  const nextDate = completed ? null : nextDateEntry(caseItem, openTasks);

  const rows: ReactNode[] = [];
  if (parties.length > 0) {
    rows.push(
      <FactRow key="parties" label="Beteiligte">
        {parties.join(" / ")}
      </FactRow>,
    );
  }
  if (amount !== null && amount !== undefined) {
    rows.push(
      <FactRow key="amount" label="Forderung">
        {formatAmount(amount)}
      </FactRow>,
    );
  }
  if (nextDate) {
    rows.push(
      <FactRow key="next-date" label="Nächster Termin">
        <p>
          {formatApiDate(nextDate.date)} · {nextDate.label}
        </p>
        {caseItem.primary_deadline && nextDate.kind !== "deadline" && (
          <p className="mt-1 font-normal text-ink-soft">
            Hauptfrist: {formatApiDate(caseItem.primary_deadline)}
          </p>
        )}
      </FactRow>,
    );
  }

  return (
    <Card title="Fallangaben" className="flex-1">
      {rows.length > 0 ? (
        <dl className="divide-y divide-line border-b border-line">{rows}</dl>
      ) : (
        <p className="text-sm text-muted">Keine Fallangaben hinterlegt</p>
      )}
      {!completed && tasksFailed && (
        <div className="mt-3">
          <p className="mb-2 text-sm text-ink-soft">
            Termine aus Aufgaben nicht geladen
          </p>
          {tasksNote}
        </div>
      )}
    </Card>
  );
}

export default function SachverhaltTab({
  caseItem,
  tasks,
  tasksNote = null,
  canEdit,
}: SachverhaltTabProps) {
  const state = useLatestCaseIntelligence(caseItem.id);
  const { data, loadState } = state;

  const sourcesById = sourcesByIdOf(data);
  const events = data?.intelligence.key_events ?? [];
  const summary = (data?.intelligence.executive_summary ?? [])
    .map((statement) => statement.text.trim())
    .filter(Boolean)
    .join(" ");

  return (
    <div className="space-y-5">
      <IntelligenceHeader title="Sachverhalt & Chronologie" state={state} canEdit={canEdit} />

      {/* Columns about 1.57 : 1 as on p. 5; the right column ends level with
          the Chronologie card (Fallangaben fills the rest). */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,11fr)_minmax(0,7fr)]">
        <Card title="Chronologie" subline="Relevante Ereignisse mit Quellen">
          <IntelligenceLoadStates state={state} loadingText="Sachverhalt wird geladen …" />
          {loadState === "ready" && data !== null && events.length === 0 && (
            <p className="text-sm text-ink-soft">
              Die gespeicherte KI-Analyse enthält keine Ereignisse.
            </p>
          )}
          {events.length > 0 && (
            <ol
              aria-label="Ereignisse"
              className="relative pl-10 before:absolute before:bottom-0 before:left-[14px] before:top-1.5 before:w-0.5 before:bg-brand"
            >
              {events.map((event, index) => (
                <EventRow
                  key={`${event.date ?? "ohne-datum"}-${index}`}
                  event={event}
                  sourcesById={sourcesById}
                />
              ))}
            </ol>
          )}
        </Card>

        <div className="flex flex-col gap-5">
          {summary && (
            <Card title="KI-Zusammenfassung">
              {/* Three lines as on p. 5; the full summary is in the title. */}
              <p title={summary} className="line-clamp-3 max-w-reading text-base leading-6 text-ink-soft">
                {summary}
              </p>
            </Card>
          )}
          <CaseFacts caseItem={caseItem} tasks={tasks} tasksNote={tasksNote} />
        </div>
      </div>
    </div>
  );
}
