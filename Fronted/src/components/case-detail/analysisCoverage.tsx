import type { AnalysisCoverage } from "../../types";

/** "1–9 und 47", "1–4, 6 und 9", "3" from sorted page numbers. */
export function formatPageRanges(pages: number[]): string {
  const ranges: string[] = [];
  let start: number | null = null;
  let previous: number | null = null;
  for (const page of [...pages].sort((a, b) => a - b)) {
    if (start !== null && previous !== null && page === previous + 1) {
      previous = page;
      continue;
    }
    if (start !== null && previous !== null) {
      ranges.push(start === previous ? `${start}` : `${start}–${previous}`);
    }
    start = page;
    previous = page;
  }
  if (start !== null && previous !== null) {
    ranges.push(start === previous ? `${start}` : `${start}–${previous}`);
  }
  if (ranges.length <= 1) return ranges.join("");
  return `${ranges.slice(0, -1).join(", ")} und ${ranges[ranges.length - 1]}`;
}

function abschnitte(count: number): string {
  return count === 1 ? "1 Abschnitt" : `${count} Abschnitte`;
}

/** German one-line description of which part of the document the AI analysed (audit 1.8a). */
export function formatAnalysisCoverage(coverage: AnalysisCoverage): string {
  if (coverage.complete) {
    return coverage.total_chunks === 1
      ? "Ausgewertet: der einzige Abschnitt des Dokuments"
      : `Ausgewertet: alle ${coverage.total_chunks} Abschnitte des Dokuments`;
  }
  const used = coverage.fixed_chunks + coverage.additional_chunks;
  const share = coverage.total_chunks > 0 ? (used / coverage.total_chunks) * 100 : 0;
  const shareText = share > 0 && share < 1 ? "unter 1 %" : `${Math.round(share)} %`;
  const counts = coverage.additional_chunks > 0
    ? `${coverage.fixed_chunks} + ${coverage.additional_chunks}`
    : `${coverage.fixed_chunks}`;
  let text = `Ausgewertet: ${counts} von ${coverage.total_chunks} Abschnitten (${shareText})`;
  if (coverage.used_pages.length > 0) {
    const label = coverage.used_pages.length === 1 ? "Seite" : "Seiten";
    text += `, ${label} ${formatPageRanges(coverage.used_pages)}`;
    if (coverage.total_pages) text += ` von ${coverage.total_pages}`;
  }
  return text;
}

type AnalysisCoverageNoteProps = {
  coverage: AnalysisCoverage | null | undefined;
  /** True on the review card: the note then asks to check before confirming. */
  beforeApproval?: boolean;
};

/** Coverage line plus a warning when the AI did not see the whole document. */
export function AnalysisCoverageNote({ coverage, beforeApproval = false }: AnalysisCoverageNoteProps) {
  if (!coverage) {
    return <p className="mt-2 text-xs leading-5 text-slate-400">Abdeckung der Analyse nicht erfasst</p>;
  }
  return (
    <div className="mt-2">
      <p className="text-xs leading-5 text-slate-600">{formatAnalysisCoverage(coverage)}</p>
      {coverage.other_document_chunks > 0 && (
        <p className="text-xs leading-5 text-slate-500">
          Zusätzlich {abschnitte(coverage.other_document_chunks)} aus anderen Dokumenten des Falls
        </p>
      )}
      {!coverage.complete && (
        <p role="note" className="mt-2 rounded-lg border border-amber-300 bg-amber-100 px-3 py-2 text-xs font-medium leading-5 text-amber-900">
          Nicht das ganze Dokument wurde ausgewertet. Die KI hat nur die genannten Abschnitte gesehen; spätere Teile können fehlen.
          {beforeApproval && " Bitte vor dem Bestätigen mit dem Dokument abgleichen."}
        </p>
      )}
    </div>
  );
}
