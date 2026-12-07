import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import KITab from "../src/components/case-detail/KITab";
import {
  analyzeDocument,
  approveAISuggestion,
  approveManagementSummary,
  generateManagementSummary,
  getCaseAISuggestions,
  getManagementSummaries,
  processDocument,
} from "../src/services/ai";
import type { AISuggestion, CaseAISummary, CaseItem, DocumentItem } from "../src/types";

vi.mock("../src/services/ai", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/ai")>();
  return {
    ...original,
    analyzeDocument: vi.fn(),
    approveAISuggestion: vi.fn(),
    approveManagementSummary: vi.fn(),
    generateManagementSummary: vi.fn(),
    getCaseAISuggestions: vi.fn(),
    getManagementSummaries: vi.fn(),
    getUndatedDeadlines: vi.fn(async () => []),
    processDocument: vi.fn(),
  };
});

const CASE = { id: 12, title: "Lieferstreit", status: "In Progress", risk: "Medium" } as unknown as CaseItem;

function doc(id: number, processing_status: string, embedding_status: string): DocumentItem {
  return {
    id, case_id: 12, file_name: `dokument-${id}.pdf`, content_type: "application/pdf",
    file_size: 100, description: null, uploaded_by: null, uploaded_at: "2026-11-20T10:00:00Z",
    processing_status, processing_error: processing_status === "Partial" ? "Seite 3 nicht lesbar" : null,
    embedding_status, chunk_count: 3, processed_at: null,
  };
}

function suggestion(id: number, documentId: number, status: string): AISuggestion {
  return {
    id, document_id: documentId, current_case_id: 12, suggested_case_id: 12,
    case_match_confidence: null, suggested_summary: "Zusammenfassung",
    suggested_latest_development: null, suggested_deadline: null, deadline_source: null,
    suggested_next_action: null, suggested_risk: null, suggested_risk_reason: null,
    relevant_chunk_ids: [], relevant_document_ids: [], status,
    created_at: "2026-11-20T10:00:00Z", reviewed_at: null,
  };
}

beforeEach(() => {
  vi.mocked(getManagementSummaries).mockReset().mockResolvedValue([]);
  vi.mocked(getCaseAISuggestions).mockReset().mockResolvedValue([]);
  vi.mocked(processDocument).mockReset().mockResolvedValue({
    document_id: 0, processing_status: "Ready", embedding_status: "Ready", chunk_count: 1,
  });
  vi.mocked(analyzeDocument).mockReset().mockResolvedValue(suggestion(99, 0, "Pending"));
  vi.mocked(generateManagementSummary).mockReset();
  vi.mocked(approveAISuggestion).mockReset();
});
afterEach(cleanup);

describe("KI-Tab: Dokumente analysieren & Zusammenfassung", () => {
  it("does not re-process Partial documents whose embeddings are Ready", async () => {
    // #1 Partial/Ready with analysis, #2 Partial/Ready without, #3 Failed, #4 Ready/Ready.
    vi.mocked(getCaseAISuggestions).mockResolvedValue([suggestion(50, 1, "Approved")]);
    const documents = [
      doc(1, "Partial", "Ready"),
      doc(2, "Partial", "Ready"),
      doc(3, "Failed", "Failed"),
      doc(4, "Ready", "Ready"),
    ];
    render(
      <KITab caseItem={CASE} documents={documents} canEdit isManager onCaseChanged={vi.fn()} />,
    );

    await userEvent.click(
      await screen.findByRole("button", { name: "Dokumente analysieren & KI-Zusammenfassung erstellen" }),
    );

    await waitFor(() => expect(generateManagementSummary).toHaveBeenCalledWith(12));
    expect(vi.mocked(processDocument).mock.calls.map((call) => call[0])).toEqual([3]);
    expect(vi.mocked(analyzeDocument).mock.calls.map((call) => call[0])).toEqual([2, 3]);
    expect(await screen.findByText(/^2 Dokument\(e\) verarbeitet/)).toBeTruthy();
  });

  it("shows a German hint when the case search index could not be updated", async () => {
    vi.mocked(getCaseAISuggestions).mockResolvedValue([suggestion(51, 1, "Pending")]);
    vi.mocked(approveAISuggestion).mockResolvedValue({
      status: "approved", case_id: 12, management_summary_created: true,
      case_search_index_update_failed: true,
    });
    render(
      <KITab caseItem={CASE} documents={[doc(1, "Ready", "Ready")]} canEdit isManager onCaseChanged={vi.fn().mockResolvedValue(undefined)} />,
    );

    await userEvent.click(await screen.findByRole("button", { name: "Dokumentanalyse bestätigen" }));

    expect(await screen.findByText(/Der Suchindex des Falls konnte nicht aktualisiert werden/)).toBeTruthy();
    expect(approveAISuggestion).toHaveBeenCalledOnce();
  });
});

describe("KI-Tab: points to the tab „Was ist zu tun?“", () => {
  const PENDING_SUMMARY = {
    id: 7, case_id: 12, short_case_summary: "Lieferstreit offen.", document_facts: [],
    document_fact_sources: [], interpretation: null, responsible_role: null,
    action_justification: null, uncertainty_notes: [], latest_development: null,
    next_required_action: "Stellungnahme vorbereiten", open_deadline: null, deadline_comment: null,
    suggested_risk: null, risk_comment: null, suggested_status: null, status_reason: null,
    relevant_document_ids: [], relevant_chunk_ids: [], status: "Pending",
    created_at: "2026-11-20T10:00:00Z", reviewed_at: null,
  } as CaseAISummary;

  it("names „Was ist zu tun?“, not the old tab „Handlungsempfehlung“, in the draft hint and after approval", async () => {
    vi.mocked(getManagementSummaries).mockResolvedValue([PENDING_SUMMARY]);
    vi.mocked(approveManagementSummary).mockResolvedValue(undefined as never);
    render(
      <KITab caseItem={CASE} documents={[]} canEdit isManager onCaseChanged={vi.fn().mockResolvedValue(undefined)} />,
    );

    expect(await screen.findByText(/erscheint die freigegebene Fassung im Tab „Was ist zu tun\?“/)).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Bestätigen und in Fall übernehmen" }));

    expect(
      await screen.findByText(/Die freigegebene Handlungsempfehlung ist jetzt im Tab „Was ist zu tun\?“ verfügbar/),
    ).toBeTruthy();
    expect(approveManagementSummary).toHaveBeenCalledOnce();
    expect(document.body.textContent).not.toContain("Tab „Handlungsempfehlung“");
  });

  it("keeps the full-width short case summary at a readable line length", async () => {
    vi.mocked(getManagementSummaries).mockResolvedValue([PENDING_SUMMARY]);
    render(
      <KITab caseItem={CASE} documents={[]} canEdit isManager onCaseChanged={vi.fn().mockResolvedValue(undefined)} />,
    );
    const field = await screen.findByDisplayValue("Lieferstreit offen.");
    expect(field.className).toContain("max-w-reading");
  });
});
