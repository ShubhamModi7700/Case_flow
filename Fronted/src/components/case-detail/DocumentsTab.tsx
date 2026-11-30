import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { api } from "../../api";
import type { DocumentItem } from "../../types";
import ProcessingWarnings from "../documents/ProcessingWarnings";

// Dokumente der Fallakte (UX simulation V5.2, p. 8).
//
// One row per document: file name, tag, "Hochgeladen am … · description".
// Only the tag "Neuer Eingang" has data (is_new_incoming, computed by the
// backend with the ranking's window and the Berlin server date); Kernbeleg,
// Prüfpunkt and Second Review are not shown. No document date is stored, so
// the upload date is shown and labelled as such. Mapping in docs/plan.md,
// section "Dokumente tab".

type DocumentsTabProps = {
  caseId: number;
  documents: DocumentItem[];
  reload: () => Promise<void>;
  canEdit: boolean;
  isManager: boolean;
};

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

  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }

  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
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

const SECONDARY_ACTION =
  "rounded-control border border-line bg-surface px-3 py-1.5 text-sm font-semibold text-ink-soft hover:bg-canvas disabled:cursor-not-allowed disabled:opacity-60";

export default function DocumentsTab({
  caseId,
  documents,
  reload,
  canEdit,
  isManager,
}: DocumentsTabProps) {
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [openingId, setOpeningId] = useState<number | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [error, setError] = useState("");

  async function openDocument(
    document: DocumentItem,
  ): Promise<void> {
    const previewWindow = window.open("", "_blank");

    if (!previewWindow) {
      setError(
        "Bitte erlauben Sie Pop-ups für Case Flow.",
      );
      return;
    }

    try {
      setOpeningId(document.id);
      setError("");

      const response = await api.get<Blob>(
        `/documents/${document.id}/preview`,
        {
          responseType: "blob",
        },
      );

      const rawContentType =
        response.headers["content-type"];

      const contentType =
        typeof rawContentType === "string" &&
        rawContentType.length > 0
          ? rawContentType
          : "application/octet-stream";

      const blob = new Blob([response.data], {
        type: contentType,
      });

      const previewUrl = URL.createObjectURL(blob);

      previewWindow.opener = null;
      previewWindow.location.replace(previewUrl);

      window.addEventListener(
        "pagehide",
        () => URL.revokeObjectURL(previewUrl),
        { once: true },
      );
    } catch (requestError) {
      previewWindow.close();

      console.error(
        "Dokumentvorschau fehlgeschlagen:",
        requestError,
      );

      setError(
        `Die Vorschau für „${document.file_name}“ konnte nicht geöffnet werden.`,
      );
    } finally {
      setOpeningId(null);
    }
  }

  async function downloadDocument(
    document: DocumentItem,
  ): Promise<void> {
    try {
      setDownloadingId(document.id);
      setError("");

      const response = await api.get<{
        download_url: string;
        file_name: string;
        expires_in: number;
      }>(`/documents/${document.id}/download`);

      const anchor = window.document.createElement("a");

      anchor.href = response.data.download_url;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";

      window.document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (requestError) {
      console.error(
        "Dokument konnte nicht heruntergeladen werden:",
        requestError,
      );

      setError(
        `„${document.file_name}“ konnte nicht heruntergeladen werden.`,
      );
    } finally {
      setDownloadingId(null);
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
          <h2 className="text-2xl font-bold text-ink">Dokumente der Fallakte</h2>
          {documents.length > 0 && (
            <p className="mt-1 text-sm text-ink-soft">{countLabel(documents.length)}</p>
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
        <div className="divide-y divide-line rounded-card border border-line bg-surface">
          {documents.map((document) => {
            const isDeleting = deletingId === document.id;
            const isOpening = openingId === document.id;
            const isDownloading = downloadingId === document.id;
            const chip = processingChip(document.processing_status);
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
              showEmbedding ? `Embedding: ${document.embedding_status}` : null,
            ].filter(Boolean).join(" · ");

            return (
              <article
                key={document.id}
                aria-label={document.file_name}
                className="flex flex-wrap items-start justify-between gap-4 p-5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="min-w-0 break-all font-semibold text-ink">
                      {document.file_name}
                    </h3>
                    {document.is_new_incoming && (
                      <Chip className="bg-brand-soft text-brand">Neuer Eingang</Chip>
                    )}
                    {chip && <Chip className={chip.className}>{chip.label}</Chip>}
                  </div>

                  {subline && (
                    <p className="mt-1 text-sm text-ink-soft">{subline}</p>
                  )}

                  <p className="mt-1 text-xs text-muted">{details}</p>

                  {document.processing_error && (
                    <p
                      className={`mt-1 text-xs ${
                        document.processing_status === "Partial" ? "text-warning" : "text-danger"
                      }`}
                    >
                      {document.processing_error}
                    </p>
                  )}

                  <ProcessingWarnings
                    documentId={document.id}
                    processingStatus={document.processing_status}
                  />
                </div>

                <div className="flex shrink-0 flex-wrap gap-2">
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
                      className="rounded-control border border-danger/30 bg-surface px-3 py-1.5 text-sm font-medium text-danger hover:bg-danger-soft disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {isDeleting ? "Wird gelöscht..." : "Löschen"}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
