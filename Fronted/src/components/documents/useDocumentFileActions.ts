import { useState } from "react";

import { api } from "../../api";
import type { DocumentItem } from "../../types";

// Preview ("Öffnen") and download of one document, shared by the case tab
// Dokumente and the Dokumente page. Moved unchanged from DocumentsTab.tsx;
// each caller shows the error text in its own error box.

export function useDocumentFileActions(onError: (message: string) => void) {
  const [openingId, setOpeningId] = useState<number | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);

  async function openDocument(document: DocumentItem): Promise<void> {
    const previewWindow = window.open("", "_blank");

    if (!previewWindow) {
      onError("Bitte erlauben Sie Pop-ups für Case Flow.");
      return;
    }

    try {
      setOpeningId(document.id);
      onError("");

      const response = await api.get<Blob>(
        `/documents/${document.id}/preview`,
        { responseType: "blob" },
      );

      const rawContentType = response.headers["content-type"];

      const contentType =
        typeof rawContentType === "string" && rawContentType.length > 0
          ? rawContentType
          : "application/octet-stream";

      const blob = new Blob([response.data], { type: contentType });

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

      console.error("Dokumentvorschau fehlgeschlagen:", requestError);

      onError(
        `Die Vorschau für „${document.file_name}“ konnte nicht geöffnet werden.`,
      );
    } finally {
      setOpeningId(null);
    }
  }

  async function downloadDocument(
    document: Pick<DocumentItem, "id" | "file_name">,
  ): Promise<void> {
    try {
      setDownloadingId(document.id);
      onError("");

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

      onError(
        `„${document.file_name}“ konnte nicht heruntergeladen werden.`,
      );
    } finally {
      setDownloadingId(null);
    }
  }

  return { openingId, downloadingId, openDocument, downloadDocument };
}
