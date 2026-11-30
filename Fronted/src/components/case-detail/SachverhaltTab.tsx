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
  canEdit: boolean;
}

function formatAmount(value: number): string {
  return new Intl.NumberFormat("de-DE", {
    style: "currency",
    currency: "EUR",
  }).format(value);
}

function EventRow({
  event,
  sourcesById,
}: {
  event: AssistantChronologyEvent;
  sourcesById: Map<string, AssistantSource>;
}) {
  return (
    <li className="grid gap-x-5 gap-y-1 py-4 first:pt-0 last:pb-0 md:grid-cols-[8rem_minmax(0,1fr)]">
      <p className="text-sm font-semibold text-ink-soft">
        {event.date || "Datum nicht eindeutig belegt"}
      </p>
      <div className="min-w-0">
        <p className="font-semibold text-ink">{event.event}</p>
        {event.significance && (
          <p className="mt-1 text-sm text-ink-soft">{event.significance}</p>
        )}
        <SourceList sources={resolveSources(event.source_ids, sourcesById)} />
      </div>
    </li>
  );
}

function FactRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="py-3 first:pt-0 last:pb-0">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="mt-1 break-words text-sm text-ink">{children}</dd>
    </div>
  );
}

function CaseFacts({ caseItem, tasks }: { caseItem: CaseItem; tasks: TaskItem[] }) {
  const parties = [caseItem.company, caseItem.external_contact]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  const amount = caseItem.financial_amount;
  const completed = caseItem.status === "Completed";
  const openTasks = tasks.filter((task) => task.status !== "Completed");
  const nextDate = completed ? null : nextDateEntry(caseItem, openTasks);

  const rows: ReactNode[] = [];
  if (parties.length > 0) {
    rows.push(
      <FactRow key="parties" label="Beteiligte">
        {parties.map((party) => (
          <p key={party}>{party}</p>
        ))}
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
          <p className="mt-1 text-ink-soft">
            Hauptfrist: {formatApiDate(caseItem.primary_deadline)}
          </p>
        )}
      </FactRow>,
    );
  }

  return (
    <Card title="Fallangaben">
      {rows.length > 0 ? (
        <dl className="divide-y divide-line">{rows}</dl>
      ) : (
        <p className="text-sm text-muted">Keine Fallangaben hinterlegt</p>
      )}
    </Card>
  );
}

export default function SachverhaltTab({ caseItem, tasks, canEdit }: SachverhaltTabProps) {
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

      <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card title="Chronologie" subline="Relevante Ereignisse mit Quellen">
          <IntelligenceLoadStates state={state} loadingText="Sachverhalt wird geladen …" />
          {loadState === "ready" && data !== null && events.length === 0 && (
            <p className="text-sm text-ink-soft">
              Die gespeicherte KI-Analyse enthält keine Ereignisse.
            </p>
          )}
          {events.length > 0 && (
            <ol className="divide-y divide-line">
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

        <div className="space-y-5">
          {summary && (
            <Card title="KI-Zusammenfassung">
              <p className="text-sm leading-6 text-ink-soft">{summary}</p>
            </Card>
          )}
          <CaseFacts caseItem={caseItem} tasks={tasks} />
        </div>
      </div>
    </div>
  );
}
