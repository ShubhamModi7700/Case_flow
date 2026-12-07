import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import KITab from "../src/components/case-detail/KITab";
import { formatPageRanges } from "../src/components/case-detail/analysisCoverage";
import { getCaseAISuggestions, getManagementSummaries } from "../src/services/ai";
import type { AISuggestion, AnalysisCoverage, CaseItem, DocumentItem } from "../src/types";

// Audit 1.8a: the document analysis sees the first 12 chunks plus up to 8
// vector-search hits. The review card must say which part was analysed and
// warn when it was not the whole document.

vi.mock("../src/services/ai", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/ai")>();
  return {
    ...original,
    getCaseAISuggestions: vi.fn(),
    getManagementSummaries: vi.fn(),
    getUndatedDeadlines: vi.fn(async () => []),
  };
});

const CASE = { id: 12, title: "Lieferstreit", status: "In Progress", risk: "Medium" } as unknown as CaseItem;

const DOCUMENTS: DocumentItem[] = [{
  id: 11, case_id: 12, file_name: "vertrag.pdf", content_type: "application/pdf",
  file_size: 100, description: null, uploaded_by: null, uploaded_at: "2026-11-20T10:00:00Z",
  processing_status: "Ready", processing_error: null, embedding_status: "Ready",
  chunk_count: 140, processed_at: null,
}];

const LONG: AnalysisCoverage = {
  total_chunks: 140,
  fixed_chunks: 12,
  additional_chunks: 5,
  used_chunk_indexes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 92],
  used_pages: [1, 2, 3, 4, 5, 6, 7, 8, 9, 47],
  total_pages: 70,
  other_document_chunks: 2,
  complete: false,
};

const SHORT: AnalysisCoverage = {
  total_chunks: 5,
  fixed_chunks: 5,
  additional_chunks: 0,
  used_chunk_indexes: [0, 1, 2, 3, 4],
  used_pages: [1, 2, 3],
  total_pages: 3,
  other_document_chunks: 0,
  complete: true,
};

function suggestion(status: string, coverage: AnalysisCoverage | null): AISuggestion {
  return {
    id: 1, document_id: 11, current_case_id: 12, suggested_case_id: 12,
    case_match_confidence: null, suggested_summary: "Zusammenfassung",
    suggested_latest_development: null, suggested_deadline: null, deadline_source: null,
    suggested_next_action: null, suggested_risk: null, suggested_risk_reason: null,
    relevant_chunk_ids: [], relevant_document_ids: [], status,
    created_at: "2026-11-20T10:00:00Z", reviewed_at: null,
    analysis_coverage: coverage,
  };
}

function renderTab() {
  render(<KITab caseItem={CASE} documents={DOCUMENTS} canEdit isManager onCaseChanged={vi.fn()} />);
}

beforeEach(() => {
  vi.mocked(getManagementSummaries).mockReset().mockResolvedValue([]);
  vi.mocked(getCaseAISuggestions).mockReset();
});
afterEach(cleanup);

describe("KI-Tab: Abdeckung der Dokumentanalyse (Audit 1.8a)", () => {
  it("shows the coverage and a warning for a partly analysed long document under review", async () => {
    vi.mocked(getCaseAISuggestions).mockResolvedValue([suggestion("Pending", LONG)]);
    renderTab();

    expect(
      await screen.findByText(
        "Ausgewertet: 12 + 5 von 140 Abschnitten (12 %), Seiten 1–9 und 47 von 70",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Zusätzlich 2 Abschnitte aus anderen Dokumenten des Falls")).toBeTruthy();
    const note = screen.getByRole("note");
    expect(note.textContent).toContain("Nicht das ganze Dokument wurde ausgewertet.");
    expect(note.textContent).toContain("Bitte vor dem Bestätigen mit dem Dokument abgleichen.");
  });

  it("shows full coverage without a warning for a short document", async () => {
    vi.mocked(getCaseAISuggestions).mockResolvedValue([suggestion("Pending", SHORT)]);
    renderTab();

    expect(await screen.findByText("Ausgewertet: alle 5 Abschnitte des Dokuments")).toBeTruthy();
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.queryByText(/Nicht das ganze Dokument/)).toBeNull();
  });

  it("keeps the warning on the confirmed analysis", async () => {
    vi.mocked(getCaseAISuggestions).mockResolvedValue([suggestion("Approved", LONG)]);
    renderTab();

    expect(await screen.findByText("Bestätigte Dokument-Evidenz")).toBeTruthy();
    expect(screen.getByText(/Ausgewertet: 12 \+ 5 von 140 Abschnitten/)).toBeTruthy();
    const note = screen.getByRole("note");
    expect(note.textContent).toContain("Nicht das ganze Dokument wurde ausgewertet.");
    expect(note.textContent).not.toContain("vor dem Bestätigen");
  });

  it("says when an older analysis has no recorded coverage", async () => {
    vi.mocked(getCaseAISuggestions).mockResolvedValue([suggestion("Pending", null)]);
    renderTab();

    expect(await screen.findByText("Abdeckung der Analyse nicht erfasst")).toBeTruthy();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("formats page ranges in German", () => {
    expect(formatPageRanges([3])).toBe("3");
    expect(formatPageRanges([1, 2, 3, 4, 6, 9])).toBe("1–4, 6 und 9");
    expect(formatPageRanges([47, 1, 2])).toBe("1–2 und 47");
  });
});
