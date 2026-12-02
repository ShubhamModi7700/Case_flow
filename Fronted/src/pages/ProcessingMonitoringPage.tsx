import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { api } from "../api";
import { useAuth } from "../AuthContext";
import { caseTabUrl } from "../components/case-detail/caseTabs";
import { CARD_CLASS, LoadError } from "../components/ranking/rankingDisplay";
import ManagerAccessRequired from "../components/settings/ManagerAccessRequired";
import SettingsNav from "../components/settings/SettingsNav";
import { formatCaseNumber } from "../types/case";
import type {
  DocumentProcessingMonitoring,
  ProcessingRateWindow,
  StuckProcessingJob,
} from "../types/monitoring";

// Einstellungen / Dokumentverarbeitung (managers only) on
// GET /monitoring/document-processing (docs/plan.md, "Monitoring of document
// processing"). Read-only: numbers are loaded once and on "Aktualisieren";
// there is no automatic polling and no action on the jobs.

const ENDPOINT = "/monitoring/document-processing";

const DOCUMENT_STATUS_LABELS: Record<string, string> = {
  Uploaded: "Wartet auf Verarbeitung",
  Extracting: "Text wird gelesen",
  Chunking: "Wird aufgeteilt",
  Embedding: "Wird indexiert",
  Ready: "Verarbeitet",
  Partial: "Teilweise verarbeitet",
  Failed: "Fehlgeschlagen",
};

const JOB_STATUS_LABELS: Record<string, string> = {
  Pending: "Wartend",
  Running: "In Verarbeitung",
  Ready: "Erledigt",
  Failed: "Fehlgeschlagen",
};

const STUCK_REASON_LABELS: Record<StuckProcessingJob["reason"], string> = {
  lease_expired: "Sperre abgelaufen",
  waiting: "Wartet zu lange",
};

export const EMPTY_VALUE = "–";

// ---------------------------------------------------------------- validation

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isCountOrNull = (value: unknown) => value === null || isCount(value);

function isCountMap(value: unknown): value is Record<string, number> {
  return isRecord(value) && Object.values(value).every(isCount);
}

function isRateWindow(value: unknown): value is ProcessingRateWindow {
  return (
    isRecord(value) &&
    ["days", "uploaded", "finished", "in_progress", "partial", "failed"].every((key) =>
      isCount(value[key]),
    ) &&
    isCountOrNull(value.partial_rate) &&
    isCountOrNull(value.failed_rate)
  );
}

function isStuckJob(value: unknown): value is StuckProcessingJob {
  return (
    isRecord(value) &&
    isCount(value.job_id) &&
    isCount(value.document_id) &&
    (value.case_id === null || value.case_id === undefined || isCount(value.case_id)) &&
    (value.reason === "lease_expired" || value.reason === "waiting") &&
    isCount(value.attempts) &&
    isCount(value.minutes)
  );
}

/** true only for an answer with the shape of DocumentProcessingMonitoring. */
export function isProcessingMonitoringData(
  value: unknown,
): value is DocumentProcessingMonitoring {
  if (!isRecord(value)) return false;
  const stuck = value.stuck_jobs;
  const turnaround = value.turnaround;
  return (
    typeof value.generated_at === "string" &&
    isCountMap(value.documents_by_status) &&
    isCountMap(value.jobs_by_status) &&
    Array.isArray(value.rates) &&
    value.rates.every(isRateWindow) &&
    isRecord(stuck) &&
    isCount(stuck.waiting_threshold_minutes) &&
    isCount(stuck.lease_minutes) &&
    isCount(stuck.total) &&
    Array.isArray(stuck.items) &&
    stuck.items.every(isStuckJob) &&
    isRecord(turnaround) &&
    isCount(turnaround.days) &&
    isCount(turnaround.count) &&
    isCountOrNull(turnaround.median_seconds) &&
    isCountOrNull(turnaround.p90_seconds)
  );
}

// ---------------------------------------------------------------- formatting

/** 0.125 -> "12,5 %"; null (nothing finished) -> "–". */
export function formatRate(rate: number | null): string {
  if (rate === null) return EMPTY_VALUE;
  const percent = (rate * 100).toLocaleString("de-DE", {
    maximumFractionDigits: 1,
  });
  return `${percent} %`;
}

/** 45 -> "45 Sek.", 252 -> "4 Min. 12 Sek.", 3900 -> "1 Std. 5 Min."; null -> "–". */
export function formatDuration(seconds: number | null): string {
  if (seconds === null) return EMPTY_VALUE;
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total} Sek.`;
  if (total < 3600) {
    const minutes = Math.floor(total / 60);
    const rest = total % 60;
    return rest ? `${minutes} Min. ${rest} Sek.` : `${minutes} Min.`;
  }
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return minutes ? `${hours} Std. ${minutes} Min.` : `${hours} Std.`;
}

/** ISO time -> "01.12.2026, 10:15" in Europe/Berlin; unparsable -> as is. */
export function formatStand(value: string): string {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return value;
  return new Intl.DateTimeFormat("de-DE", {
    timeZone: "Europe/Berlin",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(time);
}

function documentCount(count: number): string {
  return count === 1 ? "1 Dokument" : `${count} Dokumenten`;
}

/** Where a stuck job leads: its case's Dokumente tab, else the Dokumente page. */
export function stuckJobLink(job: StuckProcessingJob): { to: string; label: string } {
  if (job.case_id !== null && job.case_id !== undefined) {
    return { to: caseTabUrl(job.case_id, "documents"), label: "Zur Fallakte" };
  }
  return { to: "/documents", label: "Zu den Dokumenten" };
}

// ---------------------------------------------------------------------- page

export default function ProcessingMonitoringPage() {
  const { user } = useAuth();
  const isManager = user?.role === "Manager";
  const [data, setData] = useState<DocumentProcessingMonitoring | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);

  // Old numbers stay visible while "Aktualisieren" reloads.
  const load = useCallback(() => {
    setFailed(false);
    setLoading(true);
    api
      .get<unknown>(ENDPOINT)
      .then((response) => {
        if (isProcessingMonitoringData(response.data)) {
          setData(response.data);
        } else {
          console.error(`Ungültige Antwort von ${ENDPOINT}`);
          setFailed(true);
        }
      })
      .catch((requestError) => {
        console.error(requestError);
        setFailed(true);
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (isManager) load();
  }, [isManager, load]);

  if (!isManager) return <ManagerAccessRequired />;

  // Only a failed first load replaces the page; a failed refresh keeps the
  // numbers already shown and adds a note above them.
  if (failed && !data) {
    return (
      <LoadError
        message="Die Dokumentverarbeitung konnte nicht geladen werden."
        onRetry={load}
      />
    );
  }

  return (
    <div className="p-8 text-ink-soft xl:px-page-gutter">
      <SettingsNav />

      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-page-title font-bold leading-tight text-ink">
            Dokumentverarbeitung
          </h1>
          <p className="mt-2 text-lg text-muted">
            {data ? `Stand: ${formatStand(data.generated_at)}` : "Kennzahlen der Verarbeitung hochgeladener Dokumente"}
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="rounded-control bg-brand px-5 py-2.5 font-semibold text-white hover:bg-brand/90 disabled:cursor-default disabled:opacity-60"
        >
          Aktualisieren
        </button>
      </header>

      {failed && data && (
        <div
          role="alert"
          className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-card border border-danger/30 bg-danger-soft p-4 text-danger"
        >
          <span>
            Die Zahlen konnten nicht aktualisiert werden. Angezeigt wird der Stand vom{" "}
            {formatStand(data.generated_at)}.
          </span>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="rounded-control bg-surface px-4 py-2 font-semibold text-danger ring-1 ring-danger/30 hover:bg-danger-soft disabled:opacity-60"
          >
            Erneut versuchen
          </button>
        </div>
      )}

      {!data ? (
        <p role="status" className="mt-8 text-muted">
          Dokumentverarbeitung wird geladen …
        </p>
      ) : (
        <div className="mt-8 space-y-8">
          <StatusTiles
            title="Dokumente nach Status"
            counts={data.documents_by_status}
            labels={DOCUMENT_STATUS_LABELS}
          />
          <StatusTiles
            title="Aufträge nach Status"
            counts={data.jobs_by_status}
            labels={JOB_STATUS_LABELS}
          />
          <Rates rates={data.rates} />
          <StuckJobs stuck={data.stuck_jobs} />
          <Turnaround turnaround={data.turnaround} />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- sections

function Section({
  title,
  note,
  children,
}: {
  title: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <h2 className="text-xl font-bold text-ink">{title}</h2>
      {note && <p className="mt-1 max-w-reading text-sm text-muted">{note}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function tileTone(status: string, count: number): string {
  if (count > 0 && status === "Failed") return "border-danger/30 bg-danger-soft text-danger";
  if (count > 0 && status === "Partial") return "border-warning/30 bg-warning-soft text-warning";
  return "border-line bg-surface text-ink";
}

function StatusTiles({
  title,
  counts,
  labels,
}: {
  title: string;
  counts: Record<string, number>;
  labels: Record<string, string>;
}) {
  return (
    <Section title={title}>
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
        {Object.entries(counts).map(([status, count]) => (
          <li
            key={status}
            data-status={status}
            className={`rounded-card border p-4 ${tileTone(status, count)}`}
          >
            <p className="text-sm font-semibold">{labels[status] ?? status}</p>
            <p className="mt-1 text-3xl font-bold">{count}</p>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Rates({ rates }: { rates: ProcessingRateWindow[] }) {
  return (
    <Section
      title="Quoten"
      note="Grundlage ist der aktuelle Status der Dokumente, nicht jeder einzelne Verarbeitungslauf: Ein Dokument, das nach einem Fehler erfolgreich wiederholt wurde, zählt als verarbeitet."
    >
      <div className="grid gap-4 md:grid-cols-2">
        {rates.map((window) => (
          <section
            key={window.days}
            aria-label={`Letzte ${window.days} Tage`}
            className={`${CARD_CLASS} p-5`}
          >
            <h3 className="text-kicker font-semibold uppercase tracking-wide text-muted">
              Letzte {window.days} Tage
            </h3>
            <dl className="mt-3 grid grid-cols-2 gap-4">
              <div>
                <dt className="text-sm">Teilweise verarbeitet</dt>
                <dd className="mt-1 text-2xl font-bold text-ink">{formatRate(window.partial_rate)}</dd>
              </div>
              <div>
                <dt className="text-sm">Fehlgeschlagen</dt>
                <dd className="mt-1 text-2xl font-bold text-ink">{formatRate(window.failed_rate)}</dd>
              </div>
            </dl>
            <p className="mt-3 text-sm text-muted">
              {window.partial} teilweise, {window.failed} fehlgeschlagen von{" "}
              {window.finished} abgeschlossenen Dokumenten · {window.uploaded} hochgeladen,{" "}
              {window.in_progress} noch in Verarbeitung
            </p>
          </section>
        ))}
      </div>
    </Section>
  );
}

function StuckJobs({ stuck }: { stuck: DocumentProcessingMonitoring["stuck_jobs"] }) {
  const hidden = stuck.total - stuck.items.length;
  return (
    <Section
      title={`Hängende Aufträge (${stuck.total})`}
      note={`Wartend länger als ${stuck.waiting_threshold_minutes} Min. oder Sperre (${stuck.lease_minutes} Min.) abgelaufen. Ein Auftrag bleibt hier, bis die Verarbeitung ihn wieder aufnimmt.`}
    >
      {stuck.items.length === 0 ? (
        <p className={`${CARD_CLASS} p-5`}>Keine hängenden Aufträge.</p>
      ) : (
        <ul className="space-y-2">
          {stuck.items.map((job) => {
            const link = stuckJobLink(job);
            return (
              <li
                key={job.job_id}
                className={`${CARD_CLASS} flex flex-wrap items-center justify-between gap-3 px-5 py-3`}
              >
                <div className="min-w-0">
                  <p className="font-semibold text-ink">
                    {STUCK_REASON_LABELS[job.reason]}
                    {job.case_id !== null && job.case_id !== undefined && (
                      <span className="font-normal text-ink-soft">
                        {" "}· Fall {formatCaseNumber(job.case_id)}
                      </span>
                    )}
                  </p>
                  <p className="text-sm text-muted">
                    {job.attempts === 1 ? "1 Versuch" : `${job.attempts} Versuche`} · seit{" "}
                    {job.minutes} Min.
                  </p>
                </div>
                <Link
                  to={link.to}
                  className="font-semibold text-brand hover:underline"
                >
                  {link.label} <span aria-hidden="true">›</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {hidden > 0 && (
        <p className="mt-2 text-sm text-muted">{hidden} weitere nicht angezeigt.</p>
      )}
    </Section>
  );
}

function Turnaround({ turnaround }: { turnaround: DocumentProcessingMonitoring["turnaround"] }) {
  return (
    <Section
      title={`Durchlaufzeit ab Upload (letzte ${turnaround.days} Tage)`}
      note="Enthält die Wartezeit in der Warteschlange; nach einer Wiederholung zählt sie ab dem ursprünglichen Upload."
    >
      <div className={`${CARD_CLASS} p-5`}>
        <dl className="grid grid-cols-2 gap-4 md:max-w-xl">
          <div>
            <dt className="text-sm">Median</dt>
            <dd className="mt-1 text-2xl font-bold text-ink">
              {formatDuration(turnaround.median_seconds)}
            </dd>
          </div>
          <div>
            <dt className="text-sm">90. Perzentil</dt>
            <dd className="mt-1 text-2xl font-bold text-ink">
              {formatDuration(turnaround.p90_seconds)}
            </dd>
          </div>
        </dl>
        <p className="mt-3 text-sm text-muted">aus {documentCount(turnaround.count)}</p>
      </div>
    </Section>
  );
}
