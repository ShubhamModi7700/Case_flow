import axios from "axios";
import { useEffect, useId, useRef, useState } from "react";

import { api } from "../../api";

type ProcessingWarningsResponse = {
  document_id: number;
  processing_status: string;
  total: number;
  warnings: string[];
};

type ProcessingWarningsProps = {
  documentId: number;
  processingStatus: string;
};

type LoadState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "loaded"; total: number; warnings: string[] }
  | { kind: "error"; detail: string | null };

function errorDetail(error: unknown): string | null {
  if (axios.isAxiosError(error)) {
    const detail = error.response?.data?.detail;
    if (typeof detail === "string" && detail.trim()) return detail.trim();
  }
  return null;
}

function warningCountLabel(total: number): string {
  return total === 1 ? "1 Warnung" : `${total} Warnungen`;
}

/**
 * Full warning list of a Partial document (audit 3.10). processing_error shows
 * only the first warnings and points here; the list is loaded on first open.
 */
export default function ProcessingWarnings({
  documentId,
  processingStatus,
}: ProcessingWarningsProps) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<LoadState>({ kind: "idle" });
  const currentId = useRef(documentId);
  const panelId = useId();

  useEffect(() => {
    currentId.current = documentId;
    setOpen(false);
    setState({ kind: "idle" });
  }, [documentId]);

  if (processingStatus !== "Partial") {
    return null;
  }

  async function load(): Promise<void> {
    const requestedId = documentId;
    setState({ kind: "loading" });
    try {
      const { data } = await api.get<ProcessingWarningsResponse>(
        `/documents/${requestedId}/processing-warnings`,
      );
      if (currentId.current !== requestedId) return;
      const warnings = Array.isArray(data.warnings) ? data.warnings : [];
      setState({
        kind: "loaded",
        total: typeof data.total === "number" ? data.total : warnings.length,
        warnings,
      });
    } catch (requestError) {
      if (currentId.current !== requestedId) return;
      console.error("Verarbeitungswarnungen konnten nicht geladen werden:", requestError);
      setState({ kind: "error", detail: errorDetail(requestError) });
    }
  }

  function toggle(): void {
    const next = !open;
    setOpen(next);
    if (next && state.kind === "idle") {
      void load();
    }
  }

  return (
    <div className="mt-2 text-xs">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={toggle}
        className="font-semibold text-amber-800 hover:underline"
      >
        {open
          ? "Verarbeitungswarnungen ausblenden"
          : "Verarbeitungswarnungen anzeigen"}
      </button>

      {open && (
        <div
          id={panelId}
          className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900"
        >
          {state.kind === "loading" && (
            <p role="status">Verarbeitungswarnungen werden geladen …</p>
          )}

          {state.kind === "error" && (
            <div role="alert" className="text-red-700">
              <p>Die Verarbeitungswarnungen konnten nicht geladen werden.</p>
              {state.detail && <p className="mt-1">{state.detail}</p>}
              <button
                type="button"
                onClick={() => void load()}
                className="mt-2 rounded-lg border border-red-200 bg-white px-3 py-1 font-semibold text-red-700 hover:bg-red-50"
              >
                Erneut versuchen
              </button>
            </div>
          )}

          {state.kind === "loaded" &&
            (state.warnings.length === 0 ? (
              <p>Keine Verarbeitungswarnungen gespeichert.</p>
            ) : (
              <>
                <p className="font-semibold">{warningCountLabel(state.total)}</p>
                <ul className="mt-2 max-h-64 list-disc space-y-1 overflow-auto pl-5">
                  {state.warnings.map((warning, index) => (
                    <li key={index} className="whitespace-pre-wrap break-words">
                      {warning}
                    </li>
                  ))}
                </ul>
              </>
            ))}
        </div>
      )}
    </div>
  );
}
