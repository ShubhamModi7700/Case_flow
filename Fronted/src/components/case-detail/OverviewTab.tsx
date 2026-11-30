import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api";
import type {
  AISuggestion,
  CaseAISummary,
  CaseItem,
  DocumentItem,
  TaskItem,
  TimelineEvent,
} from "../../types";
import type { DashboardTodayData } from "../../types/dashboard";
import {
  getCaseAISuggestions,
  getLatestApprovedManagementSummary,
} from "../../services/ai";
import { cleanAIText } from "../../utils/aiText";
import { formatApiDate } from "../../utils/apiDate";
import { RiskBadge, StatusBadge } from "./Badges";
import { caseTabUrl } from "./caseTabs";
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
type DateKind = "deadline" | "follow_up" | "task";
interface DateEntry {
  date: string;
  kind: DateKind;
  label: string;
}
function cleanApprovedDisplayText(
  value: string | null | undefined,
): string {
  return cleanAIText(value)
    .replace(/^(?:Als\s+)?KI[- ]Vorschlag\s*:\s*/i, "")
    .trim();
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
/** Earliest of main deadline, follow-up date and open task due dates. */
function nextDateEntry(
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
const OVERDUE_TEXT: Record<DateKind, string> = {
  deadline: "Frist ist überfällig.",
  task: "Aufgabe ist überfällig.",
  follow_up: "Wiedervorlage ist fällig.",
};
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
    <div className="min-w-0 border-line py-3 md:px-5 md:first:pl-0 md:[&:not(:first-child)]:border-l">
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
}: OverviewTabProps) {
  const [approvedSummary, setApprovedSummary] =
    useState<CaseAISummary | null>(null);
  const [latestApprovedSuggestion, setLatestApprovedSuggestion] =
    useState<AISuggestion | null>(null);
  const [expandedDetail, setExpandedDetail] =
    useState<ExpandedDetail>(null);
  // Server date (Europe/Berlin). Null until known or if the request fails;
  // then nothing is marked overdue.
  const [today, setToday] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    api
      .get<DashboardTodayData>("/dashboard/today", {
        params: { limit: 1 },
      })
      .then((response) => {
        if (active) setToday(response.data.today);
      })
      .catch((requestError: unknown) => {
        console.error(
          "Serverdatum konnte nicht geladen werden:",
          requestError,
        );
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      getLatestApprovedManagementSummary(caseItem.id),
      getCaseAISuggestions(caseItem.id),
    ])
      .then(([summary, suggestions]) => {
        if (cancelled) return;
        setApprovedSummary(summary);
        const latestSuggestion =
          suggestions
            .filter((item) =>
              ["Approved", "EditedAndApproved"].includes(
                item.status,
              ),
            )
            .sort(
              (a, b) =>
                new Date(b.created_at).getTime() -
                new Date(a.created_at).getTime(),
            )[0] ?? null;
        setLatestApprovedSuggestion(latestSuggestion);
      })
      .catch(() => {
        if (!cancelled) {
          setApprovedSummary(null);
          setLatestApprovedSuggestion(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [caseItem.id, caseItem.updated_at]);

  const completed = caseItem.status === "Completed";
  const isPast = (date: string | null | undefined): boolean =>
    Boolean(today && date && date < today);

  const deadlineOverdue =
    !completed && isPast(caseItem.primary_deadline);
  const openTasks = tasks.filter(
    (task) => task.status !== "Completed",
  );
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
  const approvedAction = cleanApprovedDisplayText(
    approvedSummary?.next_required_action ||
      latestApprovedSuggestion?.suggested_next_action,
  );
  const caseAction = cleanApprovedDisplayText(caseItem.next_action);
  const nextAction = approvedAction || caseAction;
  const actionFromApprovedSummary = Boolean(
    approvedSummary?.next_required_action,
  );
  const actionReason = actionFromApprovedSummary
    ? cleanApprovedDisplayText(
        approvedSummary?.action_justification,
      )
    : "";
  const contextSources = actionFromApprovedSummary
    ? [
        ...new Map(
          (approvedSummary?.document_fact_sources ?? []).map(
            (source) => [source.chunk_id, source],
          ),
        ).values(),
      ]
    : [];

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
  const isCritical =
    caseItem.risk === "High" ||
    caseItem.status === "Critical" ||
    deadlineOverdue ||
    overdueTasks.length > 0;

  const todoUrl = caseTabUrl(caseItem.id, "todo");

  function toggleDetail(detail: Exclude<ExpandedDetail, null>) {
    setExpandedDetail((current) =>
      current === detail ? null : detail,
    );
  }
  return (
    <div className="space-y-5">
      <h2 className="text-2xl font-bold text-ink">Fallübersicht</h2>

      <section
        aria-label="Fall auf einen Blick"
        className={`rounded-card border bg-surface p-6 ${
          isCritical ? "border-danger" : "border-line"
        }`}
      >
        <h3 className="text-lg font-semibold text-ink">
          Fall auf einen Blick
        </h3>
        <div className="mt-3 grid gap-y-2 md:grid-cols-[1fr_1.5fr_1fr_1.5fr]">
          <GlanceCell label="Status">
            <StatusBadge value={caseItem.status} />
          </GlanceCell>
          <GlanceCell label="Nächster Termin">
            {completed ? (
              <p className="font-semibold">Keine offene Frist</p>
            ) : nextDate ? (
              <>
                <p className="font-semibold">
                  {formatApiDate(nextDate.date)} · {nextDate.label}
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
            ) : (
              <p className="font-semibold">Keine klare Frist</p>
            )}
          </GlanceCell>
          <GlanceCell label="Risiko">
            <RiskBadge value={caseItem.risk} />
            {riskInfo.explanation && (
              <p className="mt-2 text-ink-soft">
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
                <p className="font-semibold">
                  {latestDevelopment.date && (
                    <span className="mr-1 text-muted">
                      {latestDevelopment.date} ·
                    </span>
                  )}
                  {latestDevelopment.headline}
                </p>
                {latestDevelopment.detail !==
                  latestDevelopment.headline && (
                  <p className="mt-1 line-clamp-3 text-ink-soft">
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
              <p className="whitespace-pre-wrap break-words text-sm leading-6 text-ink-soft">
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
                <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-ink-soft">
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

      <div className="grid items-start gap-5 lg:grid-cols-[2fr_1fr]">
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
              <p className="mt-3 break-words text-2xl font-semibold text-ink">
                {nextAction}
              </p>
              {actionReason && (
                <p className="mt-2 text-base text-ink-soft">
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
              className="mt-5 inline-block rounded-control bg-brand-soft px-5 py-2.5 text-sm font-semibold text-brand hover:bg-brand hover:text-white"
            >
              Zu den nächsten Schritten
            </Link>
          )}
          {expandedDetail === "reason" && (
            <DetailPanel
              title="Begründung der Maßnahme"
              onClose={() => setExpandedDetail(null)}
            >
              <p className="whitespace-pre-wrap break-words text-sm leading-6 text-ink-soft">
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
          <h3 className="text-lg font-semibold text-ink">
            Nächste Schritte
          </h3>
          {nextSteps.length === 0 ? (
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
                    className="flex items-center justify-between gap-3 py-2.5 text-sm text-ink hover:text-brand"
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
        className="grid gap-4 md:grid-cols-3"
      >
        {[
          {
            title: "Was ist zu tun?",
            detail: plural(
              openTasks.length,
              "offene Aufgabe",
              "offene Aufgaben",
            ),
            to: todoUrl,
          },
          {
            title: "Dokumente",
            detail: plural(documents.length, "Dokument", "Dokumente"),
            to: caseTabUrl(caseItem.id, "documents"),
          },
          {
            title: "Verlauf",
            detail: plural(timeline.length, "Eintrag", "Einträge"),
            to: caseTabUrl(caseItem.id, "activity"),
          },
        ].map((tile) => (
          <Link
            key={tile.title}
            to={tile.to}
            state={{ from: "overview" }}
            className="rounded-card border border-line bg-surface p-4 hover:border-brand"
          >
            <span className="block text-base font-semibold text-ink">
              {tile.title}
            </span>
            <span className="mt-1 block text-sm text-muted">
              {tile.detail}
            </span>
          </Link>
        ))}
      </nav>

      <section className="rounded-card border border-line bg-surface p-5">
        <Kicker>Kurzkontext</Kicker>
        <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-ink-soft">
          {compact(
            caseItem.management_summary || caseItem.description,
            700,
          ) || "Noch keine bestätigte Zusammenfassung vorhanden."}
        </p>
      </section>
    </div>
  );
}
