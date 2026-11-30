import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import {
  type AssistantCaseIntelligenceResponse,
  type AssistantChronologyEvent,
  type AssistantSource,
  getCaseAssistantIntelligence,
  getLatestCaseIntelligence,
} from "../../services/ai";
import type { CaseItem, TaskItem } from "../../types";
import { formatApiDate } from "../../utils/apiDate";
import { unavailableSourceText } from "../sources/UnavailableSource";
import { nextDateEntry } from "./nextDate";

// Sachverhalt & Chronologie (UX simulation V5.2, p. 5).
//
// Chronology and summary come from the stored case-intelligence snapshot.
// Opening the tab only reads it (GET …/intelligence/latest); an AI analysis
// starts only when an editor clicks the button. The content has no approval
// step and is labelled "nicht bestätigt". Fallangaben come from the case.

interface SachverhaltTabProps {
  caseItem: CaseItem;
  tasks: TaskItem[];
  canEdit: boolean;
}

type LoadState = "loading" | "error" | "ready";

const RUN_ERROR =
  "Die KI-Analyse konnte nicht erstellt werden. Bitte versuchen Sie es später erneut.";

function formatGeneratedAt(value: string | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleString("de-DE", {
    timeZone: "Europe/Berlin",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatAmount(value: number): string {
  return new Intl.NumberFormat("de-DE", {
    style: "currency",
    currency: "EUR",
  }).format(value);
}

function sourceText(source: AssistantSource): string {
  if (source.source_unavailable) {
    return unavailableSourceText(source.filename, source.unavailable_reason);
  }
  return source.page_number !== null && source.page_number !== undefined
    ? `${source.filename}, S. ${source.page_number}`
    : source.filename;
}

function Card({
  title,
  subline,
  children,
  className = "",
}: {
  title: string;
  subline?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={title}
      className={`min-w-0 rounded-card border border-line bg-surface p-6 ${className}`.trim()}
    >
      <h3 className="text-lg font-semibold text-ink">{title}</h3>
      {subline && <p className="mt-1 text-sm text-muted">{subline}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function EventRow({
  event,
  sourcesById,
}: {
  event: AssistantChronologyEvent;
  sourcesById: Map<string, AssistantSource>;
}) {
  const sources = event.source_ids
    .map((id) => sourcesById.get(id))
    .filter((source): source is AssistantSource => Boolean(source));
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
        {sources.length > 0 ? (
          <ul aria-label="Quellen" className="mt-2 flex flex-wrap gap-2 text-xs">
            {sources.map((source) => (
              <li
                key={source.source_id}
                className={
                  source.source_unavailable
                    ? "text-amber-800"
                    : "rounded-nav bg-surface-muted px-2 py-1 text-ink-soft"
                }
              >
                {sourceText(source)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-xs text-muted">Ohne Quellenangabe</p>
        )}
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
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [data, setData] = useState<AssistantCaseIntelligenceResponse | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState("");

  // Read only. Never starts an analysis.
  useEffect(() => {
    let active = true;
    setLoadState("loading");
    getLatestCaseIntelligence(caseItem.id)
      .then((response) => {
        if (!active) return;
        setData(response);
        setLoadState("ready");
      })
      .catch((requestError: unknown) => {
        if (!active) return;
        console.error("KI-Analyse konnte nicht geladen werden:", requestError);
        setLoadState("error");
      });
    return () => {
      active = false;
    };
  }, [caseItem.id, reloadKey]);

  const outdated = data?.freshness?.status === "outdated";
  const runLabel = data === null ? "KI-Analyse starten" : outdated ? "Analyse aktualisieren" : null;

  async function runAnalysis(): Promise<void> {
    if (running) return;
    try {
      setRunning(true);
      setRunError("");
      // refresh=true only replaces an existing (outdated) snapshot.
      await getCaseAssistantIntelligence(caseItem.id, data !== null);
      setReloadKey((key) => key + 1);
    } catch (requestError) {
      console.error("KI-Analyse fehlgeschlagen:", requestError);
      setRunError(RUN_ERROR);
    } finally {
      setRunning(false);
    }
  }

  const sourcesById = new Map((data?.sources ?? []).map((source) => [source.source_id, source]));
  const events = data?.intelligence.key_events ?? [];
  const summary = (data?.intelligence.executive_summary ?? [])
    .map((statement) => statement.text.trim())
    .filter(Boolean)
    .join(" ");
  const generatedAt = formatGeneratedAt(data?.freshness?.generated_at ?? null);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-ink">Sachverhalt &amp; Chronologie</h2>
          {data && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <span className="rounded-full bg-brand-soft px-3 py-1 text-xs font-semibold text-brand">
                KI-Analyse · nicht bestätigt
              </span>
              <span className={outdated ? "font-semibold text-warning" : "text-ink-soft"}>
                {outdated ? "Veraltet" : "Aktuell"}
                {generatedAt && ` · erstellt am ${generatedAt}`}
              </span>
            </div>
          )}
          {outdated && (
            <p className="mt-1 text-sm text-warning">
              Falldaten, Dokumente oder Aufgaben haben sich seitdem geändert.
            </p>
          )}
        </div>

        {canEdit && runLabel && loadState === "ready" && (
          <div className="flex flex-col items-end gap-1">
            <button
              type="button"
              onClick={() => void runAnalysis()}
              disabled={running}
              className="rounded-xl bg-brand px-5 py-3 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {runLabel}
            </button>
            {running && (
              <p role="status" className="text-sm text-ink-soft">
                KI-Analyse läuft … Das kann einige Minuten dauern.
              </p>
            )}
            {runError && (
              <p role="alert" className="text-sm text-danger">
                {runError}
              </p>
            )}
          </div>
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card title="Chronologie" subline="Relevante Ereignisse mit Quellen">
          {loadState === "loading" && (
            <p className="text-sm text-muted">Sachverhalt wird geladen …</p>
          )}
          {loadState === "error" && (
            <div className="rounded-control border border-danger bg-danger-soft p-4 text-sm text-danger">
              <p>Die KI-Analyse konnte nicht geladen werden.</p>
              <button
                type="button"
                onClick={() => setReloadKey((key) => key + 1)}
                className="mt-2 font-semibold underline"
              >
                Erneut versuchen
              </button>
            </div>
          )}
          {loadState === "ready" && data === null && (
            <p className="text-sm text-ink-soft">
              Für diesen Fall liegt noch keine KI-Analyse vor.
            </p>
          )}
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
