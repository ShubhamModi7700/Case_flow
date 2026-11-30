import type { UnavailableReason } from "../../types";

/**
 * A stored source whose text section no longer exists (audit 3.9): the
 * document was processed again, or deleted. The API marks such sources and
 * removes their page and date; they are never shown as a valid source.
 */
export function unavailableSourceText(
  fileName?: string | null,
  reason?: UnavailableReason | null,
): string {
  const cause =
    reason === "document_deleted"
      ? "Dokument wurde gelöscht"
      : "Dokument wurde neu verarbeitet";
  const name = fileName?.trim();
  return `Quelle nicht mehr verfügbar – ${cause}${name ? ` (${name})` : ""}`;
}

type CitingItem = {
  document_id: number;
  relevant_document_ids: number[];
  created_at: string;
};

function processedAfter(processedAt: string | null | undefined, createdAt: string): boolean {
  if (!processedAt) return true; // unknown: may have been processed again
  const processed = Date.parse(processedAt);
  const created = Date.parse(createdAt);
  if (Number.isNaN(processed) || Number.isNaN(created)) return true;
  return processed > created;
}

/**
 * Note for chunk ids of an AI suggestion that no longer exist. The API sends
 * only the ids, without their document, so the cause is inferred from the
 * case's documents (frontend only):
 * - a relevant document missing from the case was deleted;
 * - a document still there was processed again only if its processed_at is
 *   later than the suggestion (re-indexing replaces the chunks and sets
 *   processed_at in the same step).
 * Deleted and none processed again: "gelöscht". None deleted: "neu verarbeitet"
 * (as before). Both possible: the note names both.
 */
export function unavailableChunksText(
  item: CitingItem,
  documentsById: ReadonlyMap<number, { processed_at?: string | null }>,
): string {
  const cited = [...new Set([item.document_id, ...item.relevant_document_ids])];
  const deleted = cited.some((id) => !documentsById.has(id));
  if (!deleted) return unavailableSourceText(null, "reprocessed");

  const reprocessed = cited.some((id) => {
    const document = documentsById.get(id);
    return document !== undefined && processedAfter(document.processed_at, item.created_at);
  });
  if (!reprocessed) return unavailableSourceText(null, "document_deleted");
  return "Quelle nicht mehr verfügbar – Dokument wurde gelöscht oder neu verarbeitet";
}

export function UnavailableSourceNote({
  fileName,
  reason,
  className = "",
}: {
  fileName?: string | null;
  reason?: UnavailableReason | null;
  className?: string;
}) {
  return (
    <span className={`text-amber-800 ${className}`.trim()}>
      {unavailableSourceText(fileName, reason)}
    </span>
  );
}
