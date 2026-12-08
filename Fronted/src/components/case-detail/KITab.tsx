import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";

import {
  CASE_SEARCH_INDEX_HINT,
  analyzeDocument as requestDocumentAnalysis,
  approveAISuggestion,
  approveManagementSummary,
  generateManagementSummary,
  getCaseAISuggestions,
  getManagementSummaries,
  getUndatedDeadlines,
  processDocument,
  rejectAISuggestion,
  rejectManagementSummary,
} from "../../services/ai";
import type {
  AISuggestion,
  CaseAISummary,
  CaseItem,
  CaseStatus,
  DeadlinePrefill,
  DocumentItem,
  RiskLevel,
  UndatedDeadline,
} from "../../types";
import { cleanAIText } from "../../utils/aiText";
import { AnalysisCoverageNote } from "./analysisCoverage";
import { UnavailableSourceNote, unavailableChunksText } from "../sources/UnavailableSource";

type KITabProps = {
  caseItem: CaseItem;
  documents: DocumentItem[];
  canEdit: boolean;
  isManager: boolean;
  onCaseChanged: () => Promise<void>;
  /** Opens "Was ist zu tun?", where deadlines are confirmed (step 25, part 3). */
  onOpenDeadlines?: () => void;
  /** "Als Frist anlegen": opens the add form of the deadline list, prefilled. */
  onCreateDeadline?: (prefill: DeadlinePrefill) => void;
};

function messageFromError(error: any, fallback: string): string {
  const detail = error?.response?.data?.detail;
  return typeof detail === "string" ? detail : fallback;
}

type ProcessingStatus = {
  processing_status: string;
  embedding_status: string;
  processing_error: string | null;
};

async function documentFailureMessage(documentId: number, error: unknown): Promise<string> {
  const original = messageFromError(error, "Dokumentverarbeitung fehlgeschlagen.");
  try {
    const { data } = await api.get<ProcessingStatus>(
      `/documents/${documentId}/processing-status`,
    );
    if (data.processing_error?.trim()) {
      return `Verarbeitung: ${data.processing_status}; Embedding: ${data.embedding_status}. Ursache: ${data.processing_error.trim()}`;
    }
  } catch (statusError) {
    console.error("Dokumentstatus konnte nicht abgerufen werden:", statusError);
  }
  return original;
}

function formatDate(value: string | null): string {
  if (!value) return "Keine Frist erkannt";
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("de-DE");
}

function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    Pending: "Prüfung ausstehend",
    Approved: "Bestätigt",
    EditedAndApproved: "Bearbeitet und bestätigt",
    Rejected: "Abgelehnt",
    Outdated: "Nicht mehr aktuell",
  };
  return labels[status] ?? status;
}

function caseStatusLabel(value: string | null | undefined): string {
  const labels: Record<string, string> = {
    New: "Neu",
    "Under Review": "In Prüfung",
    "In Progress": "In Bearbeitung",
    Waiting: "Wartend",
    Completed: "Abgeschlossen",
    Critical: "Kritisch",
  };
  return value ? labels[value] ?? value : "Nicht bewertet";
}

function confidenceLabel(value: number | null): string {
  if (value === null) return "Keine Bewertung";
  if (value >= 0.9) return "Hohe Übereinstimmung";
  if (value >= 0.7) return "Mittlere Übereinstimmung";
  return "Niedrige Übereinstimmung";
}

function riskLabel(value: string | null | undefined): string {
  const labels: Record<string, string> = {
    Low: "Niedrig",
    Medium: "Mittel",
    High: "Hoch",
  };
  return value ? labels[value] ?? value : "Nicht bewertet";
}

function displayValue(value: string | null | undefined, fallback = "Nicht angegeben"): string {
  return value?.trim() || fallback;
}

/** "1 Dokumentanalyse ist" / "n Dokumentanalysen sind" and the like. */
function analysesText(count: number, singularVerb: string, pluralVerb: string): string {
  return count === 1
    ? `1 Dokumentanalyse ${singularVerb}`
    : `${count} Dokumentanalysen ${pluralVerb}`;
}

/**
 * Deadlines of one document analysis (step 25, part 3). The analysis has put
 * them into the deadline list as "unbestätigt"; they are confirmed there, not
 * by approving the analysis.
 */
function DocumentDeadlines({
  suggestion,
  pending,
  onOpenDeadlines,
}: {
  suggestion: AISuggestion;
  pending: boolean;
  onOpenDeadlines?: () => void;
}) {
  const items = suggestion.extracted_deadlines ?? [];
  const legacy = items.length === 0 && suggestion.suggested_deadline;
  return (
    <div className="rounded-xl border border-amber-200 bg-white p-4 text-sm text-slate-700">
      <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Fristen aus diesem Dokument</p>
      {items.length > 0 ? (
        <ul className="mt-2 space-y-2">
          {items.map((item) => (
            <li key={`${item.due_date}-${item.deadline_type}`}>
              <span className="font-semibold text-slate-900">
                {item.deadline_type} · {formatDate(item.due_date)}
              </span>
              {item.description && <> – {item.description}</>}
              {item.source_page !== null && <> (S. {item.source_page})</>}
              {item.outcome === "duplicate" && (
                <span className="ml-2 text-xs text-slate-500">bereits in der Fristenliste</span>
              )}
            </li>
          ))}
        </ul>
      ) : legacy ? (
        <p className="mt-2">
          Erkannte Frist (ältere Analyse): {formatDate(suggestion.suggested_deadline)}
          {pending && " – wird bei Bestätigung als unbestätigte Frist in die Fristenliste übernommen."}
        </p>
      ) : (
        <p className="mt-2">Keine Fristen erkannt</p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <p className="text-xs text-slate-500">Fristen werden unter „Was ist zu tun?“ bestätigt.</p>
        {onOpenDeadlines && (
          <button
            type="button"
            onClick={onOpenDeadlines}
            className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Zur Fristenliste
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * "Fristen ohne festes Datum – bitte prüfen" (follow-up to step 25, part 3):
 * relative deadlines and items the code check did not put into the list,
 * from the latest analysis of each document. The person enters the date.
 */
function UndatedDeadlines({
  items,
  loadFailed,
  canCreate,
  onCreate,
}: {
  items: UndatedDeadline[];
  loadFailed: boolean;
  canCreate: boolean;
  onCreate: (prefill: DeadlinePrefill) => void;
}) {
  if (loadFailed) {
    return (
      <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
        Die Fristen ohne festes Datum konnten nicht geladen werden.
      </p>
    );
  }
  if (items.length === 0) return null;
  return (
    <section
      aria-label="Fristen ohne festes Datum"
      className="rounded-2xl border border-amber-200 bg-amber-50 p-6 shadow-sm"
    >
      <h2 className="text-lg font-semibold text-amber-950">Fristen ohne festes Datum – bitte prüfen</h2>
      <p className="mt-1 text-sm text-amber-800">
        Diese Fristen stehen nicht in der Fristenliste. Das Datum wird von Hand eingetragen.
      </p>
      <ul className="mt-4 space-y-3">
        {items.map((item) => {
          const where = item.source_page !== null
            ? `${item.file_name ?? `Dokument ${item.document_id}`}, S. ${item.source_page}`
            : item.file_name ?? `Dokument ${item.document_id}`;
          return (
            <li
              key={`${item.suggestion_id}-${item.item_key}`}
              className="rounded-xl border border-amber-200 bg-white p-4 text-sm text-slate-700"
            >
              <p className="font-semibold text-slate-900">
                {item.deadline_type}
                {item.description && <> – {item.description}</>}
              </p>
              <p className="mt-1 text-xs text-slate-500">{where}</p>
              {item.kind === "relative" && item.trigger_event && (
                <p className="mt-1">Fristbeginn: {item.trigger_event}</p>
              )}
              {item.kind === "dropped" && item.reason && <p className="mt-1 text-amber-800">{item.reason}</p>}
              {item.source_quote && (
                <p className="mt-2 border-l-2 border-amber-200 pl-3 text-slate-600">
                  „{item.source_quote}“
                  {!item.quote_found && (
                    <span className="ml-2 text-xs font-semibold text-red-700">nicht im Dokument gefunden</span>
                  )}
                </p>
              )}
              <div className="mt-3">
                {item.created_deadline_id !== null ? (
                  <span className="text-xs font-semibold text-emerald-700">Als Frist angelegt</span>
                ) : (
                  canCreate && (
                    <button
                      type="button"
                      onClick={() =>
                        onCreate({
                          suggestion_id: item.suggestion_id,
                          item_key: item.item_key,
                          deadline_type: item.deadline_type,
                          description: item.description ?? "",
                          file_name: item.file_name,
                          source_page: item.source_page,
                          source_quote: item.source_quote,
                          quote_found: item.quote_found,
                        })
                      }
                      className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Als Frist anlegen
                    </button>
                  )
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default function KITab({
  caseItem,
  documents,
  canEdit,
  isManager,
  onCaseChanged,
  onOpenDeadlines,
  onCreateDeadline,
}: KITabProps) {
  const [summaries, setSummaries] = useState<CaseAISummary[]>([]);
  const [suggestions, setSuggestions] = useState<AISuggestion[]>([]);
  const [undatedDeadlines, setUndatedDeadlines] = useState<UndatedDeadline[]>([]);
  const [undatedError, setUndatedError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // Asked before generating while document analyses still wait for review:
  // the summary uses confirmed analyses only.
  const [confirmGenerate, setConfirmGenerate] = useState(false);
  const pendingAnalysesRef = useRef<HTMLElement>(null);

  const pendingSummary = useMemo(
    () => summaries.find((item) => item.status === "Pending"),
    [summaries],
  );
  const visibleSummary = useMemo(
    () =>
      pendingSummary ||
      summaries.find((item) => item.status === "Approved") ||
      summaries[0],
    [pendingSummary, summaries],
  );
  const pendingSuggestion = useMemo(
    () => suggestions.find((item) => item.status === "Pending"),
    [suggestions],
  );
  // Since step 25, part 3 a new analysis outdates only analyses of the same
  // document, so several can wait for review; they are shown one at a time.
  const pendingAnalysesCount = useMemo(
    () => suggestions.filter((item) => item.status === "Pending").length,
    [suggestions],
  );
  const furtherPendingCount = Math.max(0, pendingAnalysesCount - 1);
  const suggestionsById = useMemo(
    () => new Map(suggestions.map((item) => [item.id, item])),
    [suggestions],
  );
  const approvedSuggestion = useMemo(
    () =>
      suggestions.find((item) =>
        ["Approved", "EditedAndApproved"].includes(item.status),
      ),
    [suggestions],
  );
  const documentsById = useMemo(
    () => new Map(documents.map((document) => [document.id, document])),
    [documents],
  );

  const [summaryForm, setSummaryForm] = useState({
    short_case_summary: "",
    document_facts: "",
    interpretation: "",
    responsible_role: "",
    action_justification: "",
    uncertainty_notes: "",
    latest_development: "",
    next_required_action: "",
    open_deadline: "",
    deadline_comment: "",
    risk: "" as "" | RiskLevel,
    risk_comment: "",
    status: "" as "" | CaseStatus,
    status_reason: "",
  });

  const [suggestionForm, setSuggestionForm] = useState({
    summary: "",
    latest_development: "",
    next_action: "",
    risk: "" as "" | RiskLevel,
    risk_reason: "",
  });

  async function loadUndatedDeadlines(): Promise<void> {
    // Separate from the main load: if it fails, the rest of KI-Prüfung stays.
    try {
      setUndatedDeadlines(await getUndatedDeadlines(caseItem.id));
      setUndatedError(false);
    } catch (requestError) {
      console.error("Die Fristen ohne festes Datum konnten nicht geladen werden:", requestError);
      setUndatedError(true);
    }
  }

  async function loadAIData(): Promise<void> {
    void loadUndatedDeadlines();
    try {
      setLoading(true);
      setError("");
      const [summaryData, suggestionData] = await Promise.all([
        getManagementSummaries(caseItem.id),
        getCaseAISuggestions(caseItem.id),
      ]);
      setSummaries(summaryData);
      setSuggestions(suggestionData);
    } catch (requestError) {
      setError(
        messageFromError(
          requestError,
          "Die KI-Daten konnten nicht geladen werden.",
        ),
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAIData();
  }, [caseItem.id]);

  useEffect(() => {
    if (!visibleSummary) return;
    setSummaryForm({
      short_case_summary: cleanAIText(visibleSummary.short_case_summary),
      document_facts: (visibleSummary.document_facts || []).join("\n"),
      interpretation: cleanAIText(visibleSummary.interpretation),
      responsible_role: cleanAIText(visibleSummary.responsible_role),
      action_justification: cleanAIText(visibleSummary.action_justification),
      uncertainty_notes: (visibleSummary.uncertainty_notes || []).join("\n"),
      latest_development: cleanAIText(visibleSummary.latest_development),
      next_required_action: cleanAIText(visibleSummary.next_required_action).replace(/^(?:Als\s+)?KI[- ]Vorschlag\s*:\s*/i, ""),
      open_deadline: visibleSummary.open_deadline || "",
      deadline_comment: cleanAIText(visibleSummary.deadline_comment),
      risk: (visibleSummary.suggested_risk || "") as "" | RiskLevel,
      risk_comment: cleanAIText(visibleSummary.risk_comment),
      status: (visibleSummary.suggested_status || "") as "" | CaseStatus,
      status_reason: cleanAIText(visibleSummary.status_reason),
    });
  }, [visibleSummary?.id]);

  useEffect(() => {
    if (!pendingSuggestion) return;
    setSuggestionForm({
      summary: cleanAIText(pendingSuggestion.suggested_summary),
      latest_development:
        cleanAIText(pendingSuggestion.suggested_latest_development),
      next_action: cleanAIText(pendingSuggestion.suggested_next_action).replace(/^(?:Als\s+)?KI[- ]Vorschlag\s*:\s*/i, ""),
      risk: (pendingSuggestion.suggested_risk || "") as "" | RiskLevel,
      risk_reason: cleanAIText(pendingSuggestion.suggested_risk_reason),
    });
  }, [pendingSuggestion?.id]);

  async function generateSummary(): Promise<void> {
    try {
      setWorking("summary");
      setError("");
      setNotice("");
      // A Partial document with embedding_status Ready is already processed:
      // it is never re-processed here (only via the explicit retry action),
      // it only gets a document analysis if it has none yet.
      const analyzedDocumentIds = new Set(
        suggestions.map((suggestion) => suggestion.document_id),
      );
      const isIndexed = (document: DocumentItem) =>
        document.embedding_status === "Ready" &&
        (document.processing_status === "Ready" ||
          document.processing_status === "Partial");
      const pendingDocuments = documents.filter(
        (document) =>
          !isIndexed(document) ||
          (document.processing_status === "Partial" &&
            !analyzedDocumentIds.has(document.id)),
      );
      for (const document of pendingDocuments) {
        try {
          if (!isIndexed(document)) {
            await processDocument(document.id);
          }
          await requestDocumentAnalysis(document.id);
        } catch (documentError) {
          const reason = await documentFailureMessage(document.id, documentError);
          throw new Error(`Dokument „${document.file_name}“: ${reason}`);
        }
      }
      await generateManagementSummary(caseItem.id);
      setNotice(
        pendingDocuments.length > 0
          ? `${pendingDocuments.length} Dokument(e) verarbeitet und KI-Analysen zur Prüfung erstellt. Die Management-Zusammenfassung wurde aktualisiert. Dokumentanalysen müssen weiterhin fachlich bestätigt werden.`
          : "Eine neue Management-Zusammenfassung wurde erstellt.",
      );
      await loadAIData();
    } catch (requestError) {
      setError(
        requestError instanceof Error && requestError.message.startsWith("Dokument „")
          ? requestError.message
          : messageFromError(
              requestError,
              "Die Management-Zusammenfassung konnte nicht erstellt werden.",
            ),
      );
    } finally {
      setWorking(null);
    }
  }

  function requestSummary(): void {
    if (pendingAnalysesCount > 0) {
      setConfirmGenerate(true);
      return;
    }
    void generateSummary();
  }

  function reviewPendingAnalysesFirst(): void {
    setConfirmGenerate(false);
    pendingAnalysesRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function generateAnyway(): void {
    setConfirmGenerate(false);
    void generateSummary();
  }

  const summaryPendingIds = visibleSummary?.pending_analysis_ids ?? [];
  const summaryPendingFiles = Array.from(
    new Set(
      summaryPendingIds
        .map((id) => suggestionsById.get(id)?.document_id)
        .filter((documentId): documentId is number => documentId !== undefined)
        .map((documentId) => documentsById.get(documentId)?.file_name || `Dokument ${documentId}`),
    ),
  );

  async function approveSummary(): Promise<void> {
    if (!pendingSummary) return;
    try {
      setWorking("approve-summary");
      setError("");
      await approveManagementSummary(pendingSummary.id, {
        short_case_summary: summaryForm.short_case_summary || null,
        document_facts: summaryForm.document_facts.split("\n").map((v) => v.trim()).filter(Boolean),
        interpretation: summaryForm.interpretation || null,
        responsible_role: summaryForm.responsible_role || null,
        action_justification: summaryForm.action_justification || null,
        uncertainty_notes: summaryForm.uncertainty_notes.split("\n").map((v) => v.trim()).filter(Boolean),
        latest_development: summaryForm.latest_development || null,
        next_required_action: summaryForm.next_required_action || null,
        open_deadline: summaryForm.open_deadline || null,
        deadline_comment: summaryForm.deadline_comment || null,
        risk: isManager && summaryForm.risk ? summaryForm.risk : null,
        risk_comment: summaryForm.risk_comment || null,
        status: isManager && summaryForm.status ? summaryForm.status : null,
        status_reason: summaryForm.status_reason || null,
        relevant_document_ids: pendingSummary.relevant_document_ids,
      });
      setNotice("Der KI-Entwurf wurde bestätigt. Die freigegebene Handlungsempfehlung ist jetzt im Tab „Was ist zu tun?“ verfügbar.");
      await Promise.all([loadAIData(), onCaseChanged()]);
    } catch (requestError) {
      setError(
        messageFromError(
          requestError,
          "Die Zusammenfassung konnte nicht bestätigt werden.",
        ),
      );
    } finally {
      setWorking(null);
    }
  }

  async function rejectSummary(): Promise<void> {
    if (!pendingSummary) return;
    try {
      setWorking("reject-summary");
      await rejectManagementSummary(pendingSummary.id);
      setNotice("Die Management-Zusammenfassung wurde abgelehnt.");
      await loadAIData();
    } catch (requestError) {
      setError(
        messageFromError(
          requestError,
          "Die Zusammenfassung konnte nicht abgelehnt werden.",
        ),
      );
    } finally {
      setWorking(null);
    }
  }

  async function analyzeDocument(document: DocumentItem): Promise<void> {
    try {
      setWorking(`document-${document.id}`);
      setError("");
      setNotice("");
      if (document.embedding_status !== "Ready") {
        await processDocument(document.id);
      }
      await requestDocumentAnalysis(document.id);
      setNotice(`KI-Analyse für „${document.file_name}“ wurde erstellt.`);
      await Promise.all([loadAIData(), onCaseChanged()]);
    } catch (requestError) {
      const reason = await documentFailureMessage(document.id, requestError);
      setError(`Dokument „${document.file_name}“: ${reason}`);
    } finally {
      setWorking(null);
    }
  }

  async function approveSuggestion(): Promise<void> {
    if (!pendingSuggestion) return;
    try {
      setWorking("approve-suggestion");
      setError("");
      const result = await approveAISuggestion(pendingSuggestion.id, {
        selected_case_id: caseItem.id,
        summary: suggestionForm.summary || null,
        latest_development: suggestionForm.latest_development || null,
        next_action: suggestionForm.next_action || null,
        risk:
          isManager && suggestionForm.risk
            ? suggestionForm.risk
            : null,
        risk_reason:
          isManager && suggestionForm.risk
            ? suggestionForm.risk_reason || null
            : null,
      });
      const approvedNotice = result.management_summary_created
        ? "Die Dokumentanalyse wurde bestätigt. Eine neue Management-Empfehlung steht zur Prüfung bereit."
        : "Die Dokumentanalyse wurde bestätigt. Die Management-Empfehlung konnte nicht automatisch aktualisiert werden; bitte aktualisieren Sie sie manuell.";
      setNotice(
        result.case_search_index_update_failed
          ? `${approvedNotice} ${CASE_SEARCH_INDEX_HINT}`
          : approvedNotice,
      );
      await Promise.all([loadAIData(), onCaseChanged()]);
    } catch (requestError) {
      setError(
        messageFromError(
          requestError,
          "Die Dokumentvorschläge konnten nicht bestätigt werden.",
        ),
      );
    } finally {
      setWorking(null);
    }
  }

  async function rejectSuggestion(): Promise<void> {
    if (!pendingSuggestion) return;
    try {
      setWorking("reject-suggestion");
      await rejectAISuggestion(pendingSuggestion.id);
      setNotice("Die Dokumentvorschläge wurden abgelehnt.");
      await loadAIData();
    } catch (requestError) {
      setError(
        messageFromError(
          requestError,
          "Die Dokumentvorschläge konnten nicht abgelehnt werden.",
        ),
      );
    } finally {
      setWorking(null);
    }
  }

  const documentFacts = summaryForm.document_facts
    .split("\n")
    .map((fact) => fact.trim())
    .filter(Boolean);

  function updateDocumentFact(index: number, value: string): void {
    const nextFacts = [...documentFacts];
    nextFacts[index] = value;
    setSummaryForm((current) => ({
      ...current,
      document_facts: nextFacts.join("\n"),
    }));
  }

  function removeDocumentFact(index: number): void {
    setSummaryForm((current) => ({
      ...current,
      document_facts: documentFacts.filter((_, factIndex) => factIndex !== index).join("\n"),
    }));
  }

  function addDocumentFact(): void {
    setSummaryForm((current) => ({
      ...current,
      document_facts: [...documentFacts, "Neuer belegter Fakt"].join("\n"),
    }));
  }

  if (loading) {
    return <div className="p-8 text-slate-500">KI-Daten werden geladen...</div>;
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-700">
          {notice}
        </div>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-violet-700">
              KI-Vorschläge prüfen
            </p>
            <h2 className="mt-2 text-xl font-semibold text-slate-950">
              KI-Ergebnisse fachlich prüfen und freigeben
            </h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
              Die KI wertet bestätigte Dokumente aus und erstellt Vorschläge für Fakten,
              Handlung, Frist, Risiko und Status. Erst Ihre Bestätigung übernimmt einen
              Vorschlag in die offiziellen Falldaten.
            </p>
            <div className="mt-3 flex flex-wrap gap-2 text-xs font-semibold">
              <span className="rounded-full bg-violet-100 px-3 py-1 text-violet-800">KI-Vorschlag = noch nicht freigegeben</span>
              <span className="rounded-full bg-emerald-100 px-3 py-1 text-emerald-800">Bestätigt = offizielle Fallinformation</span>
              <span className="rounded-full bg-slate-100 px-3 py-1 text-slate-700">Abgelehnt = wird nicht übernommen</span>
            </div>
          </div>
          {canEdit && (
            <button
              type="button"
              disabled={working !== null || documents.length === 0}
              onClick={requestSummary}
              className="rounded-xl bg-slate-950 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {working === "summary"
                ? "Wird erstellt..."
                : visibleSummary
                  ? "Dokumente analysieren & Zusammenfassung aktualisieren"
                  : "Dokumente analysieren & KI-Zusammenfassung erstellen"}
            </button>
          )}
        </div>

        {confirmGenerate && canEdit && pendingAnalysesCount > 0 && (
          <div role="alert" className="mt-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <p className="font-semibold">
              {analysesText(pendingAnalysesCount, "ist", "sind")} noch nicht bestätigt.
            </p>
            <p className="mt-1">
              Die Management-Zusammenfassung berücksichtigt nur bestätigte Dokumentanalysen.
              Prüfen Sie die Dokumentanalysen zuerst, damit ihre Ergebnisse einfließen.
            </p>
            <div className="mt-3 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={reviewPendingAnalysesFirst}
                className="rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-700"
              >
                Erst Dokumentanalysen prüfen
              </button>
              <button
                type="button"
                disabled={working !== null}
                onClick={generateAnyway}
                className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
              >
                Trotzdem erstellen
              </button>
            </div>
          </div>
        )}

        {!visibleSummary ? (
          <div className="mt-6 rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
            Noch keine KI-Management-Zusammenfassung vorhanden. Mindestens ein
            verarbeitetes Dokument ist für eine fundierte RAG-Auswertung empfohlen.
          </div>
        ) : (
          <>
            {summaryPendingIds.length > 0 && (
              <div className="mt-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                <p className="font-semibold">
                  Erstellt, während {analysesText(summaryPendingIds.length, "noch nicht bestätigt war", "noch nicht bestätigt waren")}
                </p>
                <p className="mt-1 text-xs leading-5 text-amber-800">
                  Ihre Ergebnisse sind in dieser Zusammenfassung nicht berücksichtigt.
                  {summaryPendingFiles.length > 0 && ` Betroffen: ${summaryPendingFiles.join(" · ")}`}
                </p>
              </div>
            )}
            {pendingSummary && (
              <div className="mt-6 rounded-2xl border border-violet-200 bg-violet-50 p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-[0.18em] text-violet-700">Neue KI-Managementempfehlung</p>
                    <h3 className="mt-1 text-lg font-semibold text-slate-950">Aktuellen Fall mit dem KI-Vorschlag vergleichen</h3>
                    <p className="mt-1 text-sm text-slate-600">Bestätigte Dokumentanalysen dienen als Evidenz. Erst Ihre Bestätigung ändert die offiziellen Falldaten.</p>
                  </div>
                  <span className="rounded-full border border-violet-200 bg-white px-3 py-1 text-xs font-semibold text-violet-700">Prüfung ausstehend</span>
                </div>

                <div className="mt-4 grid gap-3 md:grid-cols-2">
                  <div className="rounded-xl border border-violet-100 bg-white p-4">
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Risiko</p>
                    <div className="mt-2 grid grid-cols-2 gap-3 text-sm">
                      <div><p className="text-xs text-slate-500">Aktuell</p><p className="mt-1 font-semibold">{riskLabel(caseItem.risk)}</p></div>
                      <div><p className="text-xs text-violet-600">KI-Vorschlag</p><p className="mt-1 font-semibold text-violet-900">{riskLabel(pendingSummary.suggested_risk)}</p></div>
                    </div>
                  </div>
                  <div className="rounded-xl border border-violet-100 bg-white p-4">
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Status</p>
                    <div className="mt-2 grid grid-cols-2 gap-3 text-sm">
                      <div><p className="text-xs text-slate-500">Aktuell</p><p className="mt-1 font-semibold">{caseStatusLabel(caseItem.status)}</p></div>
                      <div><p className="text-xs text-violet-600">KI-Vorschlag</p><p className="mt-1 font-semibold text-violet-900">{pendingSummary.suggested_status ? caseStatusLabel(pendingSummary.suggested_status) : "Neu berechnen"}</p></div>
                    </div>
                    {pendingSummary.status_reason && (
                      <p className="mt-2 text-xs leading-5 text-slate-500">{cleanAIText(pendingSummary.status_reason)}</p>
                    )}
                  </div>
                  <div className="rounded-xl border border-violet-100 bg-white p-4">
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Frist</p>
                    <div className="mt-2 grid grid-cols-2 gap-3 text-sm">
                      <div><p className="text-xs text-slate-500">Aktuell</p><p className="mt-1 font-semibold">{formatDate(caseItem.primary_deadline)}</p></div>
                      <div><p className="text-xs text-violet-600">KI-Vorschlag</p><p className="mt-1 font-semibold text-violet-900">{formatDate(pendingSummary.open_deadline)}</p></div>
                    </div>
                  </div>
                  <div className="rounded-xl border border-violet-100 bg-white p-4 md:col-span-2">
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Nächste Maßnahme</p>
                    <div className="mt-2 grid gap-3 md:grid-cols-2 text-sm">
                      <div><p className="text-xs text-slate-500">Aktuell</p><p className="mt-1 whitespace-pre-wrap">{displayValue(caseItem.next_action)}</p></div>
                      <div><p className="text-xs text-violet-600">KI-Vorschlag</p><p className="mt-1 whitespace-pre-wrap text-violet-950">{displayValue(pendingSummary.next_required_action)}</p></div>
                    </div>
                  </div>
                </div>
              </div>
            )}

          <div className="mt-6 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-5">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-700">Entwurf der Handlungsempfehlung</p>
            <p className="mt-1 text-sm text-slate-600">Hier prüfen und bearbeiten Sie den noch nicht freigegebenen KI-Entwurf. Erst nach Ihrer Bestätigung erscheint die freigegebene Fassung im Tab „Was ist zu tun?“.</p>
            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <div className="lg:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-700">1. Fakten aus den Dokumenten</p>
                    <p className="mt-1 text-xs leading-5 text-slate-500">Jeder belegte Fakt wird separat angezeigt. Prüfen oder bearbeiten Sie die Fakten vor der Freigabe.</p>
                  </div>
                  {pendingSummary && canEdit && (
                    <button
                      type="button"
                      onClick={addDocumentFact}
                      className="rounded-lg border border-emerald-300 bg-white px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
                    >
                      + Fakt hinzufügen
                    </button>
                  )}
                </div>

                <div className="mt-3 space-y-3">
                  {documentFacts.length ? documentFacts.map((fact, index) => (
                    <div key={`${index}-${fact.slice(0, 24)}`} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700">Fakt {index + 1}</p>
                        {pendingSummary && canEdit && (
                          <button
                            type="button"
                            onClick={() => removeDocumentFact(index)}
                            className="text-xs font-semibold text-slate-500 hover:text-red-700"
                          >
                            Entfernen
                          </button>
                        )}
                      </div>
                      <textarea
                        rows={3}
                        disabled={!pendingSummary || !canEdit}
                        value={fact}
                        onChange={(event) => updateDocumentFact(index, event.target.value)}
                        className="mt-2 w-full resize-y rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm leading-6 text-slate-700 disabled:cursor-default disabled:border-transparent disabled:bg-transparent disabled:p-0"
                      />
                      {(visibleSummary?.document_fact_sources || []).filter((source) => source.fact_index === index).map((source) => (
                        source.source_unavailable ? (
                          <p key={`${source.fact_index}-${source.chunk_id}`} className="mt-2 text-xs leading-5">
                            <UnavailableSourceNote fileName={source.file_name} reason={source.unavailable_reason} />
                          </p>
                        ) : (
                        <p key={`${source.fact_index}-${source.chunk_id}`} className="mt-2 text-xs leading-5 text-slate-500">
                          <span className="font-semibold text-slate-600">Quelle:</span> {source.file_name}
                          {source.document_date ? ` · ${source.document_date}` : ""}
                          {source.sender ? ` · Absender: ${source.sender}` : ""}
                          {source.page_number != null ? ` · Seite ${source.page_number}` : ""}
                          {source.email_section ? ` · ${source.email_section}` : ""}
                        </p>
                        )
                      ))}
                    </div>
                  )) : (
                    <div className="rounded-xl border border-dashed border-slate-300 bg-white p-4 text-sm text-slate-500">
                      Keine belegten Dokumentfakten vorhanden.
                    </div>
                  )}
                </div>

                {visibleSummary?.relevant_document_ids?.length ? (
                  <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Für diese Zusammenfassung verwendete Dokumente</p>
                    <ul className="mt-2 space-y-1 text-xs leading-5 text-slate-600">
                      {visibleSummary.relevant_document_ids.map((documentId) => (
                        <li key={documentId}>• {documentsById.get(documentId)?.file_name || `Dokument ${documentId}`}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
              <label><span className="text-sm font-semibold text-slate-700">2. Einordnung / Interpretation</span><textarea rows={5} disabled={!pendingSummary || !canEdit} value={summaryForm.interpretation} onChange={(e) => setSummaryForm((c) => ({...c, interpretation:e.target.value}))} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm disabled:bg-slate-50" /></label>
              <label><span className="text-sm font-semibold text-slate-700">3. Begründung der Maßnahme</span><textarea rows={5} disabled={!pendingSummary || !canEdit} value={summaryForm.action_justification} onChange={(e) => setSummaryForm((c) => ({...c, action_justification:e.target.value}))} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm disabled:bg-slate-50" /></label>
              <label><span className="text-sm font-semibold text-slate-700">4. Verantwortlich / Rolle</span><input disabled={!pendingSummary || !canEdit} value={summaryForm.responsible_role} onChange={(e) => setSummaryForm((c) => ({...c, responsible_role:e.target.value}))} placeholder="z. B. Geschäftsführung, Legal, Buchhaltung" className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm disabled:bg-slate-50" /></label>
              <label><span className="text-sm font-semibold text-slate-700">5. Unsicherheit / noch zu prüfen</span><textarea rows={4} disabled={!pendingSummary || !canEdit} value={summaryForm.uncertainty_notes} onChange={(e) => setSummaryForm((c) => ({...c, uncertainty_notes:e.target.value}))} placeholder="Ein offener Punkt pro Zeile" className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm disabled:bg-slate-50" /></label>
            </div>
          </div>

          <div className="mt-6 grid gap-5 lg:grid-cols-2">
            <label className="lg:col-span-2">
              <span className="text-sm font-semibold text-slate-700">Kurze Fallzusammenfassung</span>
              <textarea
                rows={8}
                disabled={!pendingSummary || !canEdit}
                value={summaryForm.short_case_summary}
                onChange={(event) =>
                  setSummaryForm((current) => ({
                    ...current,
                    short_case_summary: event.target.value,
                  }))
                }
                className="mt-2 block w-full max-w-reading rounded-xl border border-slate-300 p-3 text-sm disabled:bg-slate-50"
              />
            </label>
            <label>
              <span className="text-sm font-semibold text-slate-700">Letzte Entwicklung</span>
              <textarea
                rows={6}
                disabled={!pendingSummary || !canEdit}
                value={summaryForm.latest_development}
                onChange={(event) =>
                  setSummaryForm((current) => ({
                    ...current,
                    latest_development: event.target.value,
                  }))
                }
                className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm disabled:bg-slate-50"
              />
            </label>
            <label>
              <span className="text-sm font-semibold text-slate-700">Nächste erforderliche Maßnahme</span>
              <textarea
                rows={6}
                disabled={!pendingSummary || !canEdit}
                value={summaryForm.next_required_action}
                onChange={(event) =>
                  setSummaryForm((current) => ({
                    ...current,
                    next_required_action: event.target.value,
                  }))
                }
                className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm disabled:bg-slate-50"
              />
            </label>
            <label>
              <span className="text-sm font-semibold text-slate-700">Offene Frist</span>
              <input
                type="date"
                disabled={!pendingSummary || !canEdit}
                value={summaryForm.open_deadline}
                onChange={(event) =>
                  setSummaryForm((current) => ({
                    ...current,
                    open_deadline: event.target.value,
                  }))
                }
                className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm disabled:bg-slate-50"
              />
              <p className="mt-1 text-xs text-slate-400">
                {formatDate(visibleSummary.open_deadline)}
              </p>
            </label>
            <label>
              <span className="text-sm font-semibold text-slate-700">Vorgeschlagenes Risiko</span>
              <select
                disabled={!pendingSummary || !isManager}
                value={summaryForm.risk}
                onChange={(event) =>
                  setSummaryForm((current) => ({
                    ...current,
                    risk: event.target.value as "" | RiskLevel,
                  }))
                }
                className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm disabled:bg-slate-50"
              >
                <option value="">Nicht ändern</option>
                <option value="Low">Niedrig</option>
                <option value="Medium">Mittel</option>
                <option value="High">Hoch</option>
              </select>
            </label>
            <label>
              <span className="text-sm font-semibold text-slate-700">Vorgeschlagener Status</span>
              <select
                disabled={!pendingSummary || !isManager}
                value={summaryForm.status}
                onChange={(event) =>
                  setSummaryForm((current) => ({
                    ...current,
                    status: event.target.value as "" | CaseStatus,
                  }))
                }
                className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm disabled:bg-slate-50"
              >
                <option value="">Nicht ändern</option>
                <option value="New">Neu</option>
                <option value="Under Review">In Prüfung</option>
                <option value="In Progress">In Bearbeitung</option>
                <option value="Waiting">Wartend</option>
                <option value="Completed">Abgeschlossen</option>
                <option value="Critical">Kritisch</option>
              </select>
              {summaryForm.status_reason && (
                <p className="mt-2 text-xs leading-5 text-slate-500">
                  {summaryForm.status_reason}
                </p>
              )}
            </label>
            <label>
              <span className="text-sm font-semibold text-slate-700">Risikohinweis</span>
              <textarea
                rows={3}
                disabled={!pendingSummary || !canEdit}
                value={summaryForm.risk_comment}
                onChange={(event) =>
                  setSummaryForm((current) => ({
                    ...current,
                    risk_comment: event.target.value,
                  }))
                }
                className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm disabled:bg-slate-50"
              />
            </label>
            <div className="lg:col-span-2 rounded-xl bg-slate-50 p-4 text-sm text-slate-600">
              <p><strong>Status:</strong> {statusLabel(visibleSummary.status)}</p>
              <div className="mt-2">
                <strong>Relevante Dokumente:</strong>
                {visibleSummary.relevant_document_ids.length ? (
                  <ul className="mt-2 list-disc space-y-1 pl-5">
                    {visibleSummary.relevant_document_ids.map((documentId) => {
                      const document = documentsById.get(documentId);
                      return (
                        <li key={documentId}>
                          {document?.file_name || `Dokument ${documentId}`}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <span className="ml-1">Keine sicher ermittelt</span>
                )}
              </div>
            </div>
          </div>
          </>
        )}

        {pendingSummary && canEdit && (
          <div className="mt-5 flex flex-wrap gap-3">
            <button
              type="button"
              disabled={working !== null}
              onClick={() => void approveSummary()}
              className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {working === "approve-summary" ? "Wird gespeichert..." : "Bestätigen und in Fall übernehmen"}
            </button>
            <button
              type="button"
              disabled={working !== null}
              onClick={() => void rejectSummary()}
              className="rounded-xl border border-red-200 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
            >
              Ablehnen
            </button>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-950">Dokumentanalyse</h2>
        <p className="mt-1 text-sm text-slate-500">
          Dokumente werden extrahiert, eingebettet und anschließend mit RAG analysiert.
        </p>
        <div className="mt-5 space-y-3">
          {documents.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 p-5 text-sm text-slate-500">
              Noch keine Dokumente vorhanden.
            </p>
          ) : (
            documents.map((document) => (
              <div key={document.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4">
                <div>
                  <p className="font-semibold text-slate-900">{document.file_name}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    Verarbeitung: {document.processing_status} · Embedding: {document.embedding_status} · Chunks: {document.chunk_count}
                  </p>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    disabled={working !== null}
                    onClick={() => void analyzeDocument(document)}
                    className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {working === `document-${document.id}` ? "Wird analysiert..." : "KI analysieren"}
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </section>

      <UndatedDeadlines
        items={undatedDeadlines}
        loadFailed={undatedError}
        canCreate={Boolean(isManager && canEdit && onCreateDeadline)}
        onCreate={(prefill) => onCreateDeadline?.(prefill)}
      />

      {pendingSuggestion && (
        <section
          ref={pendingAnalysesRef}
          aria-label="Dokumentvorschläge prüfen"
          className="scroll-mt-6 rounded-2xl border border-amber-200 bg-amber-50 p-6 shadow-sm"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-amber-700">✦ KI-Vorschlag</p>
              <h2 className="mt-2 text-lg font-semibold text-amber-950">Dokumentvorschläge prüfen</h2>
              <p className="mt-1 text-sm text-amber-800">
                Vorgeschlagener Fall: CF-{String(pendingSuggestion.suggested_case_id || caseItem.id).padStart(4, "0")}
              </p>
              {furtherPendingCount > 0 && (
                <p className="mt-1 text-sm text-amber-800">Weitere Dokumentanalysen zur Prüfung: {furtherPendingCount}</p>
              )}
            </div>
            {pendingSuggestion.case_match_confidence !== null && (
              <div className="rounded-xl border border-amber-200 bg-white px-4 py-3 text-right">
                <p className="text-xs font-semibold uppercase tracking-wider text-amber-700">{confidenceLabel(pendingSuggestion.case_match_confidence)}</p>
                <p className="mt-1 text-2xl font-bold text-amber-950">{(pendingSuggestion.case_match_confidence * 100).toFixed(0)} %</p>
              </div>
            )}
          </div>

          <div className="mt-5 grid gap-3 md:grid-cols-2">
            <div className="rounded-xl border border-amber-200 bg-white p-4 text-sm text-slate-700">
              <p className="font-semibold text-slate-900">Quelle</p>
              <p className="mt-1">{documentsById.get(pendingSuggestion.document_id)?.file_name || `Dokument ${pendingSuggestion.document_id}`}</p>
              <AnalysisCoverageNote coverage={pendingSuggestion.analysis_coverage} beforeApproval />
            </div>
            <div className="rounded-xl border border-amber-200 bg-white p-4 text-sm text-slate-700">
              <p className="font-semibold text-slate-900">RAG-Quellen</p>
              <p className="mt-1">{pendingSuggestion.relevant_document_ids.length} relevante Dokument(e) · {pendingSuggestion.relevant_chunk_ids.length} Textabschnitt(e)</p>
              {(pendingSuggestion.unavailable_chunk_ids?.length ?? 0) > 0 && (
                <p className="mt-1 text-xs leading-5 text-amber-800">
                  {`${unavailableChunksText(pendingSuggestion, documentsById)}: ${pendingSuggestion.unavailable_chunk_ids!.length} Textabschnitt(e)`}
                </p>
              )}
              {pendingSuggestion.relevant_document_ids.length > 0 && (
                <p className="mt-2 text-xs leading-5 text-slate-500">
                  {pendingSuggestion.relevant_document_ids.map((id) => documentsById.get(id)?.file_name || `Dokument ${id}`).join(" · ")}
                </p>
              )}
            </div>
          </div>

          <div className="mt-5 grid gap-4 lg:grid-cols-2">
            <label className="lg:col-span-2 text-sm font-semibold text-slate-700">
              Dokumentzusammenfassung
              <textarea rows={4} value={suggestionForm.summary} onChange={(event) => setSuggestionForm((current) => ({ ...current, summary: event.target.value }))} className="mt-2 w-full rounded-xl border border-amber-200 bg-white p-3 font-normal" />
            </label>
            <label className="text-sm font-semibold text-slate-700">
              Letzte Entwicklung
              <textarea rows={3} value={suggestionForm.latest_development} onChange={(event) => setSuggestionForm((current) => ({ ...current, latest_development: event.target.value }))} className="mt-2 w-full rounded-xl border border-amber-200 bg-white p-3 font-normal" />
            </label>
            <label className="text-sm font-semibold text-slate-700">
              Nächste Maßnahme
              <textarea rows={3} value={suggestionForm.next_action} onChange={(event) => setSuggestionForm((current) => ({ ...current, next_action: event.target.value }))} className="mt-2 w-full rounded-xl border border-amber-200 bg-white p-3 font-normal" />
            </label>
            <div className="lg:col-span-2">
              <DocumentDeadlines suggestion={pendingSuggestion} pending onOpenDeadlines={onOpenDeadlines} />
            </div>
            <label className="text-sm font-semibold text-slate-700">
              Vorgeschlagenes Risiko
              <select disabled={!isManager} value={suggestionForm.risk} onChange={(event) => setSuggestionForm((current) => ({ ...current, risk: event.target.value as "" | RiskLevel }))} className="mt-2 w-full rounded-xl border border-amber-200 bg-white p-3 font-normal disabled:bg-slate-100">
                <option value="">Nicht übernehmen</option>
                <option value="Low">Niedrig</option>
                <option value="Medium">Mittel</option>
                <option value="High">Hoch</option>
              </select>
            </label>
            <label className="lg:col-span-2 text-sm font-semibold text-slate-700">
              Risikobegründung
              <textarea rows={2} disabled={!isManager} value={suggestionForm.risk_reason} onChange={(event) => setSuggestionForm((current) => ({ ...current, risk_reason: event.target.value }))} className="mt-2 w-full rounded-xl border border-amber-200 bg-white p-3 font-normal disabled:bg-slate-100" />
            </label>
          </div>
          {canEdit && (
            <div className="mt-5 flex flex-wrap gap-3">
              <button type="button" disabled={working !== null} onClick={() => void approveSuggestion()} className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                {working === "approve-suggestion" ? "Wird gespeichert..." : "Dokumentanalyse bestätigen"}
              </button>
              <button type="button" disabled={working !== null} onClick={() => void rejectSuggestion()} className="rounded-xl border border-red-200 bg-white px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50">
                Ablehnen
              </button>
            </div>
          )}
        </section>
      )}

      {!pendingSuggestion && approvedSuggestion && (
        <section className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-6 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-700">✓ Letzte bestätigte Dokumentanalyse</p>
              <h2 className="mt-2 text-lg font-semibold text-slate-950">Bestätigte Dokument-Evidenz</h2>
              <p className="mt-1 text-sm text-slate-600">
                Quelle: {documentsById.get(approvedSuggestion.document_id)?.file_name || `Dokument ${approvedSuggestion.document_id}`}
              </p>
              <AnalysisCoverageNote coverage={approvedSuggestion.analysis_coverage} />
            </div>
            <span className="rounded-full border border-emerald-200 bg-white px-3 py-1 text-xs font-semibold text-emerald-700">
              {statusLabel(approvedSuggestion.status)}
            </span>
          </div>

          <div className="mt-5 grid gap-4 lg:grid-cols-2">
            <div className="lg:col-span-2 rounded-xl border border-emerald-100 bg-white p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Dokumentzusammenfassung</p>
              <p className="mt-2 max-w-reading whitespace-pre-wrap text-sm leading-6 text-slate-700">{cleanAIText(approvedSuggestion.suggested_summary) || "Keine Zusammenfassung gespeichert."}</p>
            </div>
            <div className="rounded-xl border border-emerald-100 bg-white p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Letzte Entwicklung</p>
              <p className="mt-2 text-sm leading-6 text-slate-700">{cleanAIText(approvedSuggestion.suggested_latest_development) || "Nicht angegeben"}</p>
            </div>
            <div className="rounded-xl border border-emerald-100 bg-white p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Nächste Maßnahme</p>
              <p className="mt-2 text-sm leading-6 text-slate-700">{cleanAIText(approvedSuggestion.suggested_next_action) || "Nicht angegeben"}</p>
            </div>
            <DocumentDeadlines suggestion={approvedSuggestion} pending={false} onOpenDeadlines={onOpenDeadlines} />
            <div className="rounded-xl border border-emerald-100 bg-white p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Risikohinweis</p>
              <p className="mt-2 text-sm font-semibold text-slate-900">{approvedSuggestion.suggested_risk || "Nicht angegeben"}</p>
              {approvedSuggestion.suggested_risk_reason && <p className="mt-1 text-sm leading-6 text-slate-600">{cleanAIText(approvedSuggestion.suggested_risk_reason)}</p>}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
