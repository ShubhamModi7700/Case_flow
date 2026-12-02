import { useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type {
  CaseItem,
  DocumentItem,
  TaskItem,
  TimelineEvent,
} from "../../types";
import { cleanAIText } from "../../utils/aiText";
import { formatApiDate } from "../../utils/apiDate";
import {
  cleanApprovedDisplayText,
  pickApprovedRecommendation,
  useApprovedContent,
} from "./approvedRecommendation";
import { RiskBadge, StatusBadge } from "./Badges";
import { caseTabUrl } from "./caseTabs";
import { type DateKind, nextDateEntry } from "./nextDate";
import { useServerToday } from "./useServerToday";
import { UnavailableSourceNote } from "../sources/UnavailableSource";

// Fallübersicht (UX simulation V5.2, p. 4).
//
// Only content a lawyer has approved appears as the recommendation. Overdue
// is decided against the server's Berlin date from GET /dashboard/today; the
// browser clock is never used. Without that date nothing is marked overdue.

interface OverviewTabProps {
  caseItem: CaseItem;
  tasks: TaskItem[];
  documents: DocumentItem[];
  timeline: TimelineEvent[];
  // Set when that part could not be loaded: the note (with its retry) is shown
  // instead of counts and lists that would otherwise read as empty.
  tasksNote?: ReactNode;
  documentsNote?: ReactNode;
  timelineNote?: ReactNode;
  // Passed by CaseDetail but unused: "Fall bearbeiten" is in the case header.
  canEdit: boolean;
  isManager: boolean;
  onEditCase: () => void;
  // Passed by CaseDetail; the overview has no risk confirmation at present.
  onRiskConfirmed: (updatedCase: CaseItem) => void;
}
type ExpandedDetail = "risk" | "reason" | "sources" | null;
interface Development {
  date: string | null;
  headline: string;
  detail: string;
}
function compact(
  value: string | null | undefined,
  limit = 320,
): string | null {
  const cleaned = cleanApprovedDisplayText(value)
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  if (cleaned.length <= limit) return cleaned;
  const cut = cleaned.slice(0, limit);
  const lastStop = Math.max(
    cut.lastIndexOf(". "),
    cut.lastIndexOf("; "),
  );
  const result =
    lastStop > 120 ? cut.slice(0, lastStop + 1) : cut;
  return `${result.trim()}…`;
}
function isValidGermanDate(value: string): boolean {
  const [day, month, year] = value.split(".").map(Number);
  if (!day || !month || !year) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}
/**
 * Formats an approved development without changing its factual meaning.
 *
 * A leading date is moved into the heading and removed from the
 * description. Dates elsewhere in the text are not removed.
 */
function formatLatestDevelopment(
  value: string | null,
): Development | null {
  const cleaned = cleanApprovedDisplayText(value)
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  const leadingDateMatch = cleaned.match(
    /^(?:(?:Am|Vom|Zum)\s+)?(\d{2}\.\d{2}\.\d{4})(?=\s|[·:–-]|$)/i,
  );
  let date: string | null = null;
  let detail = cleaned;
  if (
    leadingDateMatch &&
    isValidGermanDate(leadingDateMatch[1])
  ) {
    date = leadingDateMatch[1];
    const remaining = cleaned
      .slice(leadingDateMatch[0].length)
      .replace(/^\s*[·:–-]\s*/, "")
      .trim();

    const verbFirst = remaining.match(
      /^(übersandte|übermittelte|sandte|stellte|teilte)\s+(printvision)\b(.*)$/i,
    );
    detail = verbFirst
      ? `${verbFirst[2].charAt(0).toLocaleUpperCase("de-DE")}${verbFirst[2].slice(1)} ${verbFirst[1].toLowerCase()}${verbFirst[3]}`
      : remaining;
  } else {
    const openingText = cleaned.slice(0, 200);
    const embeddedDate = openingText.match(
      /\b(?:am|vom|zum)\s+(\d{2}\.\d{2}\.\d{4})\b/i,
    );
    if (
      embeddedDate &&
      isValidGermanDate(embeddedDate[1])
    ) {
      date = embeddedDate[1];
      const position = cleaned.indexOf(embeddedDate[0]);
      if (position >= 0) {
        detail = (
          cleaned.slice(0, position) +
          cleaned.slice(position + embeddedDate[0].length)
        )
          .replace(/\s+/g, " ")
          .trim();
      }
    }
  }
  if (detail && /^[a-zäöü]/.test(detail)) {
    detail =
      detail.charAt(0).toLocaleUpperCase("de-DE") +
      detail.slice(1);
  }
  const invoiceEvent =
    /Ablöserechnung/i.test(cleaned) &&
    /(?:übersand|übermittelt|gestellt|erhalten|zugesandt)/i.test(
      cleaned,
    );
  const firstSentence =
    detail.match(/^(.+?[.!?])(?:\s|$)/)?.[1] || detail;
  const headline = invoiceEvent
    ? "Ablöserechnung übermittelt"
    : compact(firstSentence, 110) ||
      "Neue Entwicklung dokumentiert";
  return {
    date,
    headline,
    detail,
  };
}
function riskDisplay(
  reason: string | null | undefined,
): {
  headline: string;
  explanation: string;
} {
  const original = cleanApprovedDisplayText(reason)
    .replace(/\s+/g, " ")
    .trim();
  const explanation = original
    .replace(
      /^(?:(?:Das\s+aktuelle|Das\s+derzeitige|Das\s+bestehende)\s+)?(?:Rest)?risiko\s+ist\s+(?:hoch|mittel|niedrig)\s*[.!:]?\s*/i,
      "",
    )
    .trim();
  if (!explanation) {
    return {
      headline: "Keine Risikobegründung hinterlegt",
      explanation: "",
    };
  }
  const payment = /(?:zahl|begleich|rechnung)/i.test(
    explanation,
  );
  const dismantling = /(?:abbau|demontage)/i.test(
    explanation,
  );
  if (payment && dismantling) {
    return {
      headline: "Zahlung und Geräteabbau ungeklärt",
      explanation,
    };
  }
  const firstSentence =
    explanation.match(/^(.+?[.!?])(?:\s|$)/)?.[1] ||
    explanation;
  return {
    headline: compact(firstSentence, 110) || firstSentence,
    explanation,
  };
}
const OVERDUE_TEXT: Record<DateKind, string> = {
  deadline: "Frist ist überfällig.",
  task: "Aufgabe ist überfällig.",
  follow_up: "Wiedervorlage ist fällig.",
};
const NOT_LOADED = "Nicht geladen";
function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}
function Kicker({ children }: { children: ReactNode }) {
  return (
    <p className="text-xs font-semibold uppercase tracking-wider text-muted">
      {children}
    </p>
  );
}
function GlanceCell({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 border-line py-1 md:px-4 md:first:pl-0 md:[&:not(:first-child)]:border-l">
      <p className="text-sm text-muted">{label}</p>
      <div className="mt-2 break-words text-sm text-ink">
        {children}
      </div>
    </div>
  );
}
function DetailPanel({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="mt-4 rounded-control border border-line bg-surface-subtle p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-ink">{title}</p>
        <button
          type="button"
          onClick={onClose}
          className="text-sm text-ink-soft hover:text-ink"
        >
          Schließen
        </button>
      </div>
      <div className="mt-2">{children}</div>
    </div>
  );
}
const linkButtonClass =
  "block text-left text-sm font-medium text-brand hover:underline";
export default function OverviewTab({
  caseItem,
  tasks,
  documents,
  timeline,
  tasksNote = null,
  documentsNote = null,
  timelineNote = null,
}: OverviewTabProps) {
  const tasksFailed = tasksNote !== null;
  const [expandedDetail, setExpandedDetail] =
    useState<ExpandedDetail>(null);
  // Server date (Europe/Berlin). Null until known or if the request fails;
  // then nothing is marked overdue.
  const today = useServerToday();
  // Approved content only; a load failure leaves both empty.
  const {
    summary: approvedSummary,
    suggestion: latestApprovedSuggestion,
  } = useApprovedContent(caseItem.id, caseItem.updated_at);

  const completed = caseItem.status === "Completed";
  const isPast = (date: string | null | undefined): boolean =>
    Boolean(today && date && date < today);

  const deadlineOverdue =
    !completed && isPast(caseItem.primary_deadline);
  // Without loaded tasks only the case's own dates are known.
  const openTasks = tasksFailed
    ? []
    : tasks.filter((task) => task.status !== "Completed");
  const overdueTasks = today
    ? openTasks.filter((task) => isPast(task.due_date))
    : [];
  const nextSteps = [...openTasks]
    .sort((a, b) => {
      if (a.due_date && b.due_date) {
        return a.due_date.localeCompare(b.due_date);
      }
      if (a.due_date) return -1;
      if (b.due_date) return 1;
      return 0;
    })
    .slice(0, 3);
  const nextDate = completed
    ? null
    : nextDateEntry(caseItem, openTasks);
  const nextDateOverdue = Boolean(nextDate && isPast(nextDate.date));

  const latestDevelopment = formatLatestDevelopment(
    cleanApprovedDisplayText(
      approvedSummary?.latest_development ||
        latestApprovedSuggestion?.suggested_latest_development,
    ),
  );

  // Recommendation: approved AI content first, then the action stored on
  // the case. Pending or rejected suggestions are never read here.
  const {
    action: approvedAction,
    reason: actionReason,
    sources: contextSources,
  } = pickApprovedRecommendation(
    approvedSummary,
    latestApprovedSuggestion,
  );
  const caseAction = cleanApprovedDisplayText(caseItem.next_action);
  const nextAction = approvedAction || caseAction;

  // Only the confirmed reason is the case's risk reason. An unconfirmed
  // suggestion is shown only when no reason is confirmed, and marked.
  const riskInfo = riskDisplay(caseItem.risk_reason);
  const unconfirmedRiskReason = riskInfo.explanation
    ? ""
    : cleanAIText(caseItem.suggested_risk_reason);
  const hasRiskDetail = Boolean(
    riskInfo.explanation || unconfirmedRiskReason,
  );

  const missingOwner =
    !completed && !caseItem.responsible_person?.trim();
  const missingAction = !completed && !nextAction;

  const todoUrl = caseTabUrl(caseItem.id, "todo");
  const nextDateText = nextDate
    ? `${formatApiDate(nextDate.date)} · ${nextDate.label}`
    : "";
  // Full text of the latest development for the title attribute.
  const developmentFullText = latestDevelopment
    ? `${latestDevelopment.date ? `${latestDevelopment.date} · ` : ""}${latestDevelopment.detail}`
    : "";

  function toggleDetail(detail: Exclude<ExpandedDetail, null>) {
    setExpandedDetail((current) =>
      current === detail ? null : detail,
    );
  }
  return (
    <div className="space-y-5">
      <h2 className="text-page-title font-bold text-ink">Fallübersicht</h2>

      {/* p. 4 keeps the grey border even for a Hoch case; overdue items are
          flagged in "Offener Handlungsbedarf" and in red text. */}
      <section
        aria-label="Fall auf einen Blick"
        className="rounded-card border border-line bg-surface px-6 pb-6 pt-4"
      >
        <h3 className="text-xl font-semibold text-ink">
          Fall auf einen Blick
        </h3>
        <div className="mt-4 grid gap-y-2 md:grid-cols-[1.35fr_1.8fr_1fr_1.8fr]">
          <GlanceCell label="Status">
            <StatusBadge value={caseItem.status} />
          </GlanceCell>
          <GlanceCell label="Nächster Termin">
            {completed ? (
              <p className="text-[15px] font-semibold">Keine offene Frist</p>
            ) : nextDate ? (
              <>
                <p
                  title={nextDateText}
                  className="line-clamp-2 text-[15px] font-semibold"
                >
                  {nextDateText}
                </p>
                {nextDateOverdue && (
                  <p className="mt-1 text-danger">
                    {OVERDUE_TEXT[nextDate.kind]}
                  </p>
                )}
                {caseItem.primary_deadline &&
                  nextDate.kind !== "deadline" && (
                    <p className="mt-1 text-ink-soft">
                      Hauptfrist:{" "}
                      {formatApiDate(caseItem.primary_deadline)}
                      {deadlineOverdue && (
                        <span className="text-danger">
                          {" "}
                          (überfällig)
                        </span>
                      )}
                    </p>
                  )}
              </>
            ) : tasksFailed ? null : (
              <p className="text-[15px] font-semibold">Keine klare Frist</p>
            )}
            {!completed && tasksFailed && (
              <p className="mt-1 text-ink-soft">
                Termine aus Aufgaben nicht geladen
              </p>
            )}
          </GlanceCell>
          <GlanceCell label="Risiko">
            <RiskBadge value={caseItem.risk} />
            {riskInfo.explanation && (
              <p
                title={riskInfo.explanation}
                className="mt-2 line-clamp-2 text-ink-soft"
              >
                {riskInfo.headline}
              </p>
            )}
            {hasRiskDetail && (
              <button
                type="button"
                onClick={() => toggleDetail("risk")}
                className={`mt-2 ${linkButtonClass}`}
              >
                Risikobegründung anzeigen
              </button>
            )}
          </GlanceCell>
          <GlanceCell label="Letzte Entwicklung">
            {latestDevelopment ? (
              <>
                <p
                  title={developmentFullText}
                  className="line-clamp-2 text-[15px] font-semibold"
                >
                  {latestDevelopment.date && (
                    <span className="mr-1 text-muted">
                      {latestDevelopment.date} ·
                    </span>
                  )}
                  {latestDevelopment.headline}
                </p>
                {latestDevelopment.detail !==
                  latestDevelopment.headline && (
                  <p
                    title={latestDevelopment.detail}
                    className="mt-1 line-clamp-2 text-ink-soft"
                  >
                    {latestDevelopment.detail}
                  </p>
                )}
              </>
            ) : (
              <p className="text-ink-soft">
                Keine neue bestätigte Entwicklung
              </p>
            )}
          </GlanceCell>
        </div>
        <p
          className={`mt-4 border-t border-line pt-3 text-sm ${
            missingOwner ? "text-warning" : "text-ink-soft"
          }`}
        >
          Verantwortlich:{" "}
          <span className="font-semibold">
            {caseItem.responsible_person?.trim() ||
              "Nicht zugewiesen"}
          </span>
        </p>
        {expandedDetail === "risk" && (
          <DetailPanel
            title="Risikobegründung"
            onClose={() => setExpandedDetail(null)}
          >
            {riskInfo.explanation ? (
              <p className="max-w-reading whitespace-pre-wrap break-words text-sm leading-6 text-ink-soft">
                {riskInfo.explanation}
              </p>
            ) : (
              <div className="rounded-control border border-warning bg-warning-soft p-3">
                <p className="text-xs font-semibold uppercase tracking-wider text-warning">
                  KI-Vorschlag · nicht bestätigt
                </p>
                {caseItem.suggested_risk && (
                  <div className="mt-2">
                    <RiskBadge value={caseItem.suggested_risk} />
                  </div>
                )}
                <p className="mt-2 max-w-reading whitespace-pre-wrap break-words text-sm leading-6 text-ink-soft">
                  {unconfirmedRiskReason}
                </p>
              </div>
            )}
          </DetailPanel>
        )}
      </section>

      {(deadlineOverdue ||
        overdueTasks.length > 0 ||
        missingOwner ||
        missingAction) && (
        <section className="rounded-card border border-warning bg-warning-soft p-4">
          <h3 className="text-sm font-semibold text-warning">
            Offener Handlungsbedarf
          </h3>
          <div className="mt-2 flex flex-wrap gap-2 text-sm text-ink">
            {deadlineOverdue && (
              <span className="rounded-nav bg-surface px-3 py-1.5">
                Hauptfrist überfällig
              </span>
            )}
            {overdueTasks.length > 0 && (
              <span className="rounded-nav bg-surface px-3 py-1.5">
                {overdueTasks.length} Aufgabe(n) überfällig
              </span>
            )}
            {missingOwner && (
              <span className="rounded-nav bg-surface px-3 py-1.5">
                Verantwortung offen
              </span>
            )}
            {missingAction && (
              <span className="rounded-nav bg-surface px-3 py-1.5">
                Nächste Maßnahme offen
              </span>
            )}
          </div>
        </section>
      )}

      <div className="grid gap-5 lg:grid-cols-[5fr_3fr]">
        <section
          aria-label="Empfehlung"
          className="min-w-0 rounded-card border border-line bg-surface p-6"
        >
          {completed ? (
            <>
              <Kicker>Nächste Maßnahme</Kicker>
              <p className="mt-3 text-2xl font-semibold text-ink">
                Fall abgeschlossen
              </p>
            </>
          ) : nextAction ? (
            <>
              <p className="text-xs font-semibold uppercase tracking-wider text-brand">
                {approvedAction
                  ? "Case-Flow-Empfehlung · freigegeben"
                  : "Nächste Maßnahme (im Fall hinterlegt)"}
              </p>
              {/* Two lines at most (CF-0007 ran to eight); full text in title. */}
              <p
                title={nextAction}
                className="mt-4 line-clamp-2 break-words text-[30px] font-bold leading-tight text-ink"
              >
                {nextAction}
              </p>
              {actionReason && (
                <p className="mt-2 text-[17px] text-ink-soft">
                  {compact(actionReason, 200)}
                </p>
              )}
              <div className="mt-3 space-y-1">
                {actionReason && (
                  <button
                    type="button"
                    onClick={() => toggleDetail("reason")}
                    className={linkButtonClass}
                  >
                    Begründung anzeigen
                  </button>
                )}
                {contextSources.length > 0 && (
                  <button
                    type="button"
                    onClick={() => toggleDetail("sources")}
                    className={linkButtonClass}
                  >
                    Belege zum Fallkontext anzeigen (
                    {contextSources.length})
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <Kicker>Nächste Maßnahme</Kicker>
              <p className="mt-3 text-base font-semibold text-ink">
                Keine freigegebene Empfehlung
              </p>
              <Link
                to={caseTabUrl(caseItem.id, "review")}
                state={{ from: "overview" }}
                className={`mt-2 ${linkButtonClass}`}
              >
                KI-Vorschläge prüfen
              </Link>
            </>
          )}
          {!completed && (
            <Link
              to={todoUrl}
              className="mt-5 inline-block rounded-control bg-brand-soft px-10 py-[7px] text-base font-semibold text-brand hover:bg-brand hover:text-white"
            >
              Zu den nächsten Schritten
            </Link>
          )}
          {expandedDetail === "reason" && (
            <DetailPanel
              title="Begründung der Maßnahme"
              onClose={() => setExpandedDetail(null)}
            >
              <p className="max-w-reading whitespace-pre-wrap break-words text-sm leading-6 text-ink-soft">
                {actionReason}
              </p>
            </DetailPanel>
          )}
          {expandedDetail === "sources" && (
            <DetailPanel
              title="Belege zum Fallkontext"
              onClose={() => setExpandedDetail(null)}
            >
              <ul className="space-y-2 text-sm text-ink-soft">
                {contextSources.map((source) => (
                  <li
                    key={source.chunk_id}
                    className="rounded-nav bg-surface p-2"
                  >
                    {source.source_unavailable ? (
                      <UnavailableSourceNote
                        fileName={source.file_name}
                        reason={source.unavailable_reason}
                      />
                    ) : (
                      <>
                        <span className="font-medium">
                          {source.file_name}
                        </span>
                        {source.page_number != null && (
                          <span> · Seite {source.page_number}</span>
                        )}
                        {source.document_date && (
                          <span> · {source.document_date}</span>
                        )}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </DetailPanel>
          )}
        </section>

        <section
          aria-label="Nächste Schritte"
          className="min-w-0 rounded-card border border-line bg-surface p-6"
        >
          <h3 className="text-xl font-semibold text-ink">
            Nächste Schritte
          </h3>
          {tasksFailed ? (
            <div className="mt-3">{tasksNote}</div>
          ) : nextSteps.length === 0 ? (
            <div className="mt-3 text-sm">
              <p className="text-ink-soft">Keine offenen Aufgaben</p>
              <Link to={todoUrl} className={`mt-2 ${linkButtonClass}`}>
                Was ist zu tun? öffnen
              </Link>
            </div>
          ) : (
            <ul className="mt-2 divide-y divide-line">
              {nextSteps.map((task) => (
                <li key={task.id}>
                  <Link
                    to={todoUrl}
                    className="flex items-center justify-between gap-3 py-2.5 text-[15px] text-ink hover:text-brand"
                  >
                    <span className="min-w-0">
                      <span className="block break-words">
                        {task.title}
                      </span>
                      {task.due_date && (
                        <span
                          className={`block text-xs ${
                            isPast(task.due_date)
                              ? "text-danger"
                              : "text-muted"
                          }`}
                        >
                          {isPast(task.due_date)
                            ? `überfällig seit ${formatApiDate(task.due_date)}`
                            : `fällig am ${formatApiDate(task.due_date)}`}
                        </span>
                      )}
                    </span>
                    <span aria-hidden="true" className="text-brand">
                      ›
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {openTasks.length > nextSteps.length && (
            <Link to={todoUrl} className={`mt-2 ${linkButtonClass}`}>
              Alle {openTasks.length} Aufgaben anzeigen
            </Link>
          )}
        </section>
      </div>

      <nav
        aria-label="Fallbereiche im Überblick"
        className="grid gap-4 md:grid-cols-4"
      >
        {[
          {
            title: "Sachverhalt",
            detail: "Chronologie und Belege",
            to: caseTabUrl(caseItem.id, "facts"),
          },
          {
            title: "Was ist zu tun?",
            detail: tasksFailed
              ? NOT_LOADED
              : plural(
                  openTasks.length,
                  "offene Aufgabe",
                  "offene Aufgaben",
                ),
            to: todoUrl,
          },
          {
            title: "Dokumente",
            detail: documentsNote
              ? NOT_LOADED
              : plural(documents.length, "Aktenstück", "Aktenstücke"),
            to: caseTabUrl(caseItem.id, "documents"),
          },
          {
            title: "Verlauf",
            detail: timelineNote
              ? NOT_LOADED
              : plural(timeline.length, "Eintrag", "Einträge"),
            to: caseTabUrl(caseItem.id, "activity"),
          },
        ].map((tile) => (
          <Link
            key={tile.title}
            to={tile.to}
            state={{ from: "overview" }}
            className="rounded-card border border-line bg-surface p-4 hover:border-brand"
          >
            <span className="block text-[17px] font-semibold text-ink">
              {tile.title}
            </span>
            <span className="mt-1 block text-sm text-muted">
              {tile.detail}
            </span>
          </Link>
        ))}
      </nav>

      {/* The task note sits in "Nächste Schritte"; a retry button cannot sit
          inside a tile link, so the other notes follow the tiles. */}
      {documentsNote}
      {timelineNote}

      <section className="rounded-card border border-line bg-surface p-5">
        <Kicker>Kurzkontext</Kicker>
        <p className="mt-3 max-w-reading whitespace-pre-wrap text-sm leading-6 text-ink-soft">
          {compact(
            caseItem.management_summary || caseItem.description,
            700,
          ) || "Noch keine bestätigte Zusammenfassung vorhanden."}
        </p>
      </section>
    </div>
  );
}
