import { useEffect, useRef, useState } from "react";

import { getCaseAnalysisStatus } from "../../services/ai";
import type { CaseAnalysisStatus, DocumentAnalysisState } from "../../types";
import { useDocumentPolling } from "./useDocumentPolling";

// Automatic analysis after upload (docs/plan.md, "Automatische Analyse nach
// Upload"): the worker analyses new case documents and then refreshes the
// case once. The header shows whether that is running, done or failed; the
// Dokumente tab shows the state per document.

/** The automatic analysis still runs for the case or one of its documents. */
export function analysisIsActive(status: CaseAnalysisStatus | null): boolean {
  return (
    status !== null &&
    (status.case_status === "running" ||
      status.documents.some((item) => item.status === "pending"))
  );
}

const BERLIN_DATE_TIME = new Intl.DateTimeFormat("de-DE", {
  timeZone: "Europe/Berlin",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** Header chip of the automatic analysis; null when there is nothing to show. */
export function analysisStatusChip(
  status: CaseAnalysisStatus | null,
): { label: string; className: string } | null {
  if (status === null) return null;
  if (analysisIsActive(status)) {
    return { label: "Automatische Analyse läuft", className: "bg-brand-soft text-brand" };
  }
  if (status.case_status === "failed") {
    return { label: "Automatische Fallanalyse fehlgeschlagen", className: "bg-danger-soft text-danger" };
  }
  if (status.case_status === "done") {
    const finished = status.finished_at ? new Date(status.finished_at) : null;
    const when =
      finished && !Number.isNaN(finished.getTime())
        ? ` · ${BERLIN_DATE_TIME.format(finished)}`
        : "";
    return {
      label: `Automatische Analyse abgeschlossen${when}`,
      className: "bg-success-soft text-success",
    };
  }
  return null;
}

export function AnalysisStatusChip({ status }: { status: CaseAnalysisStatus | null }) {
  const chip = analysisStatusChip(status);
  if (!chip) return null;
  return (
    <span
      role="status"
      className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${chip.className}`}
    >
      {chip.label}
    </span>
  );
}

/**
 * Reads GET /cases/:id/analysis-status (no AI call) and re-reads it every
 * 5 s while the analysis runs, at most 3 minutes. `onFinished` runs once when
 * a running analysis is done, to read the new suggestions and documents.
 */
export function useCaseAnalysisStatus(caseId: number | null, onFinished: () => void) {
  const [status, setStatus] = useState<CaseAnalysisStatus | null>(null);

  async function load(): Promise<void> {
    if (caseId === null) return;
    try {
      setStatus(await getCaseAnalysisStatus(caseId));
    } catch (requestError) {
      // Optional information: the page works without it.
      console.error("Der Analysestatus konnte nicht geladen werden:", requestError);
    }
  }

  useEffect(() => {
    setStatus(null);
    void load();
  }, [caseId]);

  const active = analysisIsActive(status);
  useDocumentPolling(active, load);

  const onFinishedRef = useRef(onFinished);
  useEffect(() => {
    onFinishedRef.current = onFinished;
  });
  const wasActive = useRef(false);
  useEffect(() => {
    if (wasActive.current && !active) {
      onFinishedRef.current();
    }
    wasActive.current = active;
  }, [active]);

  const documentStates = Object.fromEntries(
    (status?.documents ?? []).map((item) => [item.document_id, item.status]),
  ) as Record<number, DocumentAnalysisState>;

  return { status, documentStates, reload: load };
}
