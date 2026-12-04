import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { api } from "../../api";
import { analyzeDocument } from "../../services/ai";
import type { DocumentAnalysisState, DocumentItem } from "../../types";
import ProcessingWarnings from "../documents/ProcessingWarnings";
import { useDocumentFileActions } from "../documents/useDocumentFileActions";
import { DocumentIcon } from "../shell/ShellIcons";
import { embeddingStatusLabel, failureText } from "../../utils/documentStatus";

// Dokumente der Fallakte (UX simulation V5.2, p. 8).
//
// One row per document: file name, tag, "Hochgeladen am … · description".
// Only the tag "Neuer Eingang" has data (is_new_incoming, computed by the
// backend with the ranking's window and the Berlin server date); Kernbeleg,
// Prüfpunkt and Second Review are not shown. No document date is stored, so
// the upload date is shown and labelled as such. Mapping in docs/plan.md,
// section "Dokumente tab"; layout as on p. 8 (section "Risiken and Dokumente
// compared with p. 7 and p. 8"): file name, date · note and detail line one
// line each, the full text in a title attribute.

type DocumentsTabProps = {
  caseId: number;
  documents: DocumentItem[];
  reload: () => Promise<void>;
  canEdit: boolean;
  isManager: boolean;
  /** Automatic analysis after upload, per document id; no entry: no chip. */
  analysisStates?: Record<number, DocumentAnalysisState>;
  /** Re-reads the analysis states after a retry. */
  onAnalysisChanged?: () => Promise<void>;
};

const ANALYSIS_CHIP: Record<DocumentAnalysisState, { label: string; className: string }> = {
  pending: { label: "Analyse ausstehend", className: "bg-surface-muted text-ink-soft" },
  done: { label: "Analyse abgeschlossen", className: "bg-success-soft text-success" },
  failed: { label: "Analyse fehlgeschlagen", className: "bg-danger-soft text-danger" },
};

/** Chip of the automatic document analysis; null without a state. */
export function analysisChip(
  state: DocumentAnalysisState | undefined,
): { label: string; className: string } | null {
  return state ? ANALYSIS_CHIP[state] : null;
}

const RETRY_FAILED = "Die Analyse konnte nicht erneut gestartet werden. Bitte versuchen Sie es später erneut.";

const BERLIN_DATE = new Intl.DateTimeFormat("de-DE", {
  timeZone: "Europe/Berlin",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

/** Calendar date of a timestamp in Europe/Berlin; the clock is not read. */
export function formatBerlinDate(value: string): string | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : BERLIN_DATE.format(date);
}

function formatFileSize(size: number): string {
  if (size <= 0) {
    return "Unbekannte Größe";
  }

  if (size < 1024) {
    return `${size} B`;
  }

  // German decimal comma: "71,3 KB".
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1).replace(".", ",")} KB`;
  }

  return `${(size / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

const IN_PROGRESS_STATUSES = ["Extracting", "Chunking", "Embedding"];

/** Status chip for documents that are not Ready; null for Ready. */
export function processingChip(
  status: string,
): { label: string; className: string } | null {
  if (status === "Ready") return null;
  if (status === "Partial") {
    return { label: "Teilweise verarbeitet", className: "bg-warning-soft text-warning" };
  }
  if (status === "Failed") {
    return { label: "Verarbeitung fehlgeschlagen", className: "bg-danger-soft text-danger" };
  }
  if (status === "Uploaded") {
    return { label: "Wartet auf Verarbeitung", className: "bg-surface-muted text-ink-soft" };
  }
  if (IN_PROGRESS_STATUSES.includes(status)) {
    return { label: "In Verarbeitung", className: "bg-brand-soft text-brand" };
  }
  return { label: status, className: "bg-surface-muted text-ink-soft" };
}

function Chip({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${className}`}>
      {children}
    </span>
  );
}

function countLabel(count: number): string {
  return count === 1 ? "1 Dokument" : `${count} Dokumente`;
}

// Same colours as the secondary "Fall bearbeiten" and "Fall löschen" in the
// case header; the former pale border and soft text looked disabled (CF-0007).
const SECONDARY_ACTION =
  "whitespace-nowrap rounded-control border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60";

const DELETE_ACTION =
  "whitespace-nowrap rounded-control border border-red-300 bg-red-50 px-3 py-1.5 text-sm font-semibold text-red-700 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-60";

export default function DocumentsTab({
  caseId,
  documents,
  reload,
  canEdit,
  isManager,
  analysisStates = {},
  onAnalysisChanged,
}: DocumentsTabProps) {
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [analyzingId, setAnalyzingId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const { openingId, downloadingId, openDocument, downloadDocument } =
    useDocumentFileActions(setError);

  // "Erneut analysieren": the analysis of the "KI analysieren" button
  // (POST /documents/:id/analyze); the result is a suggestion for KI-Prüfung.
  async function retryAnalysis(documentId: number): Promise<void> {
    try {
      setAnalyzingId(documentId);
      setError("");
      await analyzeDocument(documentId);
    } catch (requestError) {
      console.error("Analyse konnte nicht erneut gestartet werden:", requestError);
      setError(RETRY_FAILED);
    } finally {
      setAnalyzingId(null);
      await onAnalysisChanged?.();
    }
  }

  async function deleteDocument(
    documentId: number,
  ): Promise<void> {
    const confirmed = window.confirm(
      "Möchten Sie dieses Dokument wirklich dauerhaft löschen?\n\nDieser Vorgang kann nicht rückgängig gemacht werden.",
    );

    if (!confirmed) {
      return;
    }

    try {
      setDeletingId(documentId);
      setError("");

      await api.delete(`/documents/${documentId}`);

      await reload();
    } catch (requestError) {
      console.error(
        "Dokument konnte nicht gelöscht werden:",
        requestError,
      );

      setError(
        "Das Dokument konnte nicht gelöscht werden.",
      );
    } finally {
      setDeletingId(null);
    }
  }

  const uploadLink = canEdit && (
    <Link
      to={`/documents?case_id=${caseId}&upload=1`}
      className="rounded-control bg-brand px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
    >
      + Dokumente hinzufügen
    </Link>
  );

  const manageLink = (
    <Link
      to={`/documents?case_id=${caseId}`}
      className="text-sm font-semibold text-brand hover:underline"
    >
      In der Dokumentverwaltung öffnen
    </Link>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-page-title font-bold text-ink">Dokumente der Fallakte</h2>
          {documents.length > 0 && (
            <p className="mt-1 text-[15px] text-muted">{countLabel(documents.length)}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-4">
          {documents.length > 0 && manageLink}
          {uploadLink}
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-control border border-danger bg-danger-soft p-3 text-sm text-danger">
          {error}
        </div>
      )}

      {documents.length === 0 ? (
        <div className="rounded-card border border-dashed border-line bg-surface p-8 text-center">
          <p className="text-sm text-ink-soft">
            Diesem Fall sind noch keine Dokumente zugeordnet.
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-4">
            {manageLink}
          </div>
        </div>
      ) : (
        // Separate row cards about 9 px apart, as on p. 8.
        <div data-document-list className="space-y-2">
          {documents.map((document) => {
            const isDeleting = deletingId === document.id;
            const isOpening = openingId === document.id;
            const isDownloading = downloadingId === document.id;
            const chip = processingChip(document.processing_status);
            const analysisState = analysisStates[document.id];
            const analysis = analysisChip(analysisState);
            const isAnalyzing = analyzingId === document.id;
            const uploadedOn = formatBerlinDate(document.uploaded_at);
            const note = document.description?.trim();
            const subline = [
              uploadedOn ? `Hochgeladen am ${uploadedOn}` : null,
              note || null,
            ].filter(Boolean).join(" · ");
            const showEmbedding =
              (document.processing_status === "Ready" ||
                document.processing_status === "Partial") &&
              document.embedding_status !== "Ready";
            const details = [
              formatFileSize(document.file_size),
              document.uploaded_by ? `Hochgeladen von ${document.uploaded_by}` : null,
              document.chunk_count > 0 ? `${document.chunk_count} Textabschnitte` : null,
              showEmbedding ? `Indexierung: ${embeddingStatusLabel(document.embedding_status)}` : null,
            ].filter(Boolean).join(" · ");

            return (
              <article
                key={document.id}
                aria-label={document.file_name}
                className="flex flex-wrap items-start gap-4 rounded-card border border-line bg-surface px-5 py-4"
              >
                {/* Icon tile about 55 image px on p. 8. */}
                <span
                  data-document-icon
                  aria-hidden="true"
                  className="flex h-12 w-12 shrink-0 items-center justify-center rounded-control bg-brand-soft text-brand"
                >
                  <DocumentIcon size={24} />
                </span>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h3
                      title={document.file_name}
                      className="line-clamp-1 min-w-0 break-all text-[17px] font-normal text-ink"
                    >
                      {document.file_name}
                    </h3>
                    {chip && <Chip className={chip.className}>{chip.label}</Chip>}
                    {analysis && <Chip className={analysis.className}>{analysis.label}</Chip>}
                  </div>

                  {subline && (
                    <p title={subline} className="mt-1 line-clamp-1 break-words text-sm text-muted">
                      {subline}
                    </p>
                  )}

                  <p title={details} className="mt-1 line-clamp-1 break-words text-xs text-muted">
                    {details}
                  </p>

                  {document.processing_error && (
                    <p
                      className={`mt-1 text-xs ${
                        document.processing_status === "Partial" ? "text-warning" : "text-danger"
                      }`}
                    >
                      {document.processing_status === "Partial"
                        ? document.processing_error
                        : failureText(document.processing_error)}
                    </p>
                  )}

                  <ProcessingWarnings
                    documentId={document.id}
                    processingStatus={document.processing_status}
                  />

                  {analysisState === "failed" && canEdit && (
                    <button
                      type="button"
                      disabled={analyzingId !== null}
                      onClick={() => void retryAnalysis(document.id)}
                      className={`mt-2 ${SECONDARY_ACTION}`}
                    >
                      {isAnalyzing ? "Wird analysiert..." : "Erneut analysieren"}
                    </button>
                  )}
                </div>

                {/* At least the tag width; wider when the three actions need
                    it, so they never wrap onto a second row. */}
                <div className="flex shrink-0 flex-col items-stretch gap-2 xl:min-w-[276px]">
                  {/* Tag box about 317 x 47 image px at the right of the row. */}
                  {document.is_new_incoming && (
                    <span
                      data-document-tag
                      className="flex h-[41px] items-center justify-center rounded-control bg-brand-soft px-4 text-[15px] font-medium text-brand"
                    >
                      Neuer Eingang
                    </span>
                  )}

                  <div className="flex flex-nowrap justify-end gap-2">
                    <button
                      type="button"
                      disabled={isOpening}
                      onClick={() => void openDocument(document)}
                      className={SECONDARY_ACTION}
                    >
                      {isOpening ? "Wird geöffnet..." : "Öffnen"}
                    </button>

                    <button
                      type="button"
                      disabled={isDownloading}
                      onClick={() => void downloadDocument(document)}
                      className={SECONDARY_ACTION}
                    >
                      {isDownloading ? "Wird heruntergeladen..." : "Herunterladen"}
                    </button>

                    {isManager && (
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => void deleteDocument(document.id)}
                        className={DELETE_ACTION}
                      >
                        {isDeleting ? "Wird gelöscht..." : "Löschen"}
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
