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
