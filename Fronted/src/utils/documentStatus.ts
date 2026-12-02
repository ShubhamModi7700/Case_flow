// German labels for the stored document states and the failure text a user
// may read. The raw values ("Embedding", "Failed") stay in the data only.

const PROCESSING_LABELS: Record<string, string> = {
  Uploaded: "Wartet auf Verarbeitung",
  Extracting: "Text wird gelesen",
  Chunking: "Wird aufgeteilt",
  Embedding: "Wird indexiert",
  Ready: "Verarbeitet",
  Partial: "Teilweise verarbeitet",
  Failed: "Fehlgeschlagen",
  Error: "Fehlgeschlagen",
};

const EMBEDDING_LABELS: Record<string, string> = {
  Pending: "Ausstehend",
  Processing: "Läuft",
  Ready: "Abgeschlossen",
  Failed: "Fehlgeschlagen",
  Error: "Fehlgeschlagen",
};

export function processingStatusLabel(status: string): string {
  return PROCESSING_LABELS[status] ?? "Unbekannt";
}

export function embeddingStatusLabel(status: string): string {
  return EMBEDDING_LABELS[status] ?? "Unbekannt";
}

/** "Verarbeitung: Teilweise verarbeitet · Indexierung: Fehlgeschlagen" */
export function documentStatusLine(processing: string, embedding: string): string {
  return `Verarbeitung: ${processingStatusLabel(processing)} · Indexierung: ${embeddingStatusLabel(embedding)}`;
}

export const PROCESSING_FAILED_TEXT = "Die Datei konnte nicht verarbeitet werden.";

// Fixed German sentences the backend writes into processing_error of a failed
// document (services/processing_failures.py and the fixed ValueError texts of
// extraction, OCR and indexing). Anything else may carry exception text.
export const FIXED_FAILURE_TEXTS: ReadonlySet<string> = new Set([
  "Die Dokumentverarbeitung ist nicht vollständig eingerichtet. Bitte die Administration informieren.",
  "Die Datei ist beschädigt, verschlüsselt oder hat ein ungültiges Format und konnte nicht gelesen werden.",
  "Die KI-Schnittstelle hat die Anfrage abgelehnt.",
  "Die KI-Antwort konnte nicht gelesen werden.",
  "Kein lesbarer Text erkannt.",
  "Das DOCX-Dokument enthält keinen extrahierbaren Text.",
  "Die XLSX-Datei enthält keine verwertbaren Zellwerte.",
  "Die Textdatei enthält keinen extrahierbaren Inhalt.",
  "Die MSG-Datei enthält keinen extrahierbaren Inhalt.",
  "Legacy-DOC/XLS muss vor der KI-Verarbeitung in DOCX/XLSX umgewandelt werden.",
  "Keine verwertbaren Textabschnitte gefunden.",
  "Die Bilddatei ist leer.",
  "Das Bild überschreitet die maximale Größe von 10 MB.",
  "Im Bild wurde kein ausreichender lesbarer Text erkannt.",
  "Die PDF-Datei ist leer.",
  "Das PDF überschreitet die maximale Größe von 49 MB.",
]);

/** The stored failure text if it is a fixed backend sentence, else a fixed one. */
export function failureText(processingError: string | null | undefined): string {
  const text = processingError?.trim() ?? "";
  return FIXED_FAILURE_TEXTS.has(text) ? text : PROCESSING_FAILED_TEXT;
}
