import { useMemo, useState } from "react";
import type { ReactNode } from "react";

import { api } from "../../api";
import type { CaseAISummary, DocumentItem } from "../../types";
import { cleanAIText } from "../../utils/aiText";
import { formatApiDate } from "../../utils/apiDate";
import { UnavailableSourceNote } from "../sources/UnavailableSource";

// Full content of the approved management summary, opened from item 01 in
// Was ist zu tun?. Moved from the former RecommendedActionTab.

function Block({
  title,
  children,
  className = "border-line bg-surface",
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={title} className={`min-w-0 rounded-control border p-4 ${className}`}>
      <h4 className="text-sm font-semibold text-ink">{title}</h4>
      <div className="mt-2">{children}</div>
    </section>
  );
}

export default function RecommendationDetails({
  summary,
  documents,
}: {
  summary: CaseAISummary;
  documents: DocumentItem[];
}) {
  const [openingDocumentId, setOpeningDocumentId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [showDocumentBasis, setShowDocumentBasis] = useState(false);

  const docMap = useMemo(
    () => new Map(documents.map((document) => [document.id, document.file_name])),
    [documents],
  );

  async function openDocument(documentId: number) {
    const target = window.open("", "_blank");
    if (!target) {
      setError("Bitte erlauben Sie Pop-ups für Case Flow.");
      return;
    }
    try {
      setOpeningDocumentId(documentId);
      setError("");
      const response = await api.get<{ download_url: string }>(`/documents/${documentId}/download`);
      target.opener = null;
      target.location.href = response.data.download_url;
    } catch {
      target.close();
      setError("Die Quelldatei konnte nicht geöffnet werden.");
    } finally {
      setOpeningDocumentId(null);
    }
  }

  const hasEvidenceBasis =
    Boolean(summary.document_facts?.length) && Boolean(summary.relevant_document_ids?.length);

  return (
    <div className="mt-4 space-y-3 text-sm">
      {error && (
        <p role="alert" className="rounded-control border border-danger bg-danger-soft p-3 text-danger">
          {error}
        </p>
      )}

      <div className="grid gap-3 md:grid-cols-2">
        <Block title="Verantwortlich">
          <p className="font-semibold text-ink">
            {cleanAIText(summary.responsible_role) || "Nicht eindeutig festgelegt"}
          </p>
        </Block>
        <Block title="Frist">
          <p className="font-semibold text-ink">
            {summary.open_deadline
              ? formatApiDate(summary.open_deadline)
              : "Keine klare Frist aus dem Dokument erkennbar"}
          </p>
          {summary.deadline_comment && (
            <p className="mt-1 text-ink-soft">{cleanAIText(summary.deadline_comment)}</p>
          )}
        </Block>
      </div>

      <Block title="Bestätigte Fakten aus den Dokumenten">
        {summary.document_facts?.length ? (
          <ul className="space-y-2 text-ink-soft">
            {summary.document_facts.map((fact, index) => {
              const sources = (summary.document_fact_sources || []).filter(
                (source) => source.fact_index === index,
              );
              return (
                <li key={index} className="rounded-nav bg-surface-subtle p-3">
                  <div className="leading-6">{cleanAIText(fact)}</div>
                  {sources.length > 0 && (
                    <div className="mt-2 space-y-1 border-t border-line pt-2">
                      {sources.map((source) =>
                        source.source_unavailable ? (
                          <div key={`${source.fact_index}-${source.chunk_id}`} className="break-all text-xs">
                            <UnavailableSourceNote fileName={source.file_name} reason={source.unavailable_reason} />
                          </div>
                        ) : (
                          <div
                            key={`${source.fact_index}-${source.chunk_id}`}
                            className="flex flex-wrap items-center gap-x-2 gap-y-1 break-all text-xs text-muted"
                          >
                            <span className="font-medium text-ink-soft">Quelle:</span>
                            <span>{source.file_name}</span>
                            {source.document_date && <span>· {source.document_date}</span>}
                            {source.sender && <span>· Absender: {source.sender}</span>}
                            {source.page_number != null && <span>· Seite {source.page_number}</span>}
                            {source.email_section && <span>· {source.email_section}</span>}
                            <button
                              type="button"
                              onClick={() => void openDocument(source.document_id)}
                              disabled={openingDocumentId === source.document_id}
                              className="font-semibold text-brand hover:underline disabled:opacity-50"
                            >
                              {openingDocumentId === source.document_id ? "Öffnen..." : "Dokument öffnen"}
                            </button>
                          </div>
                        ),
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-muted">Keine strukturierten Dokumentfakten hinterlegt.</p>
        )}
      </Block>

      <Block title="Einordnung">
        <p className="max-w-reading whitespace-pre-wrap break-words leading-6 text-ink-soft">
          {cleanAIText(summary.interpretation) || "Keine zusätzliche Einordnung hinterlegt."}
        </p>
      </Block>

      <Block title="Begründung aus der Evidenz">
        <p className="max-w-reading whitespace-pre-wrap break-words leading-6 text-ink-soft">
          {cleanAIText(summary.action_justification) || "Keine gesonderte Begründung hinterlegt."}
        </p>
      </Block>

      <Block title="Unsicherheit / noch zu prüfen" className="border-warning bg-warning-soft">
        {summary.uncertainty_notes?.length ? (
          <ul className="list-disc space-y-1 pl-5 leading-6 text-ink-soft">
            {summary.uncertainty_notes.map((note, index) => (
              <li key={index}>{cleanAIText(note)}</li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-soft">Keine zusätzlichen offenen Punkte hinterlegt.</p>
        )}
      </Block>

      <Block
        title="Dokumentgrundlage"
        className={hasEvidenceBasis ? "border-line bg-surface" : "border-warning bg-surface"}
      >
        <p className="text-muted">
          {hasEvidenceBasis
            ? "Diese bestätigte Empfehlung enthält dokumentierte Fakten und konkrete Dokumentreferenzen."
            : "Die Empfehlung wurde zwar bestätigt, enthält aber keine vollständige strukturierte Dokumentgrundlage. Die Quellen sollten fachlich nachgeprüft werden."}
        </p>
        <button
          type="button"
          onClick={() => setShowDocumentBasis((visible) => !visible)}
          aria-expanded={showDocumentBasis}
          className="mt-3 rounded-control border border-line px-3 py-1.5 font-medium text-ink-soft hover:bg-surface-subtle"
        >
          {showDocumentBasis
            ? "Dokumentliste ausblenden"
            : `Dokumentliste anzeigen (${summary.relevant_document_ids?.length || 0})`}
        </button>
        {showDocumentBasis && (
          <div className="mt-3 flex flex-wrap gap-2">
            {summary.relevant_document_ids?.length ? (
              summary.relevant_document_ids.map((id) => (
                <span key={id} className="rounded-nav bg-surface-muted px-3 py-1.5 text-ink-soft">
                  {docMap.get(id) || `Dokument ${id}`}
                </span>
              ))
            ) : (
              <span className="text-muted">Keine Dokumentreferenz hinterlegt.</span>
            )}
          </div>
        )}
      </Block>
    </div>
  );
}
