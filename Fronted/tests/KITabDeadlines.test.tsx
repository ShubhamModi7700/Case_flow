import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import KITab from "../src/components/case-detail/KITab";
import { approveAISuggestion, getCaseAISuggestions, getManagementSummaries } from "../src/services/ai";
import type { AISuggestion, CaseItem, DocumentItem, ExtractedDeadline } from "../src/types";

// Step 25, part 3 (docs/plan.md, "Several deadlines per case"): the document
// analysis puts every deadline of a document into the deadline list as
// "unbestätigt". KI-Prüfung lists them and points to the list; it has no
// single "Erkannte Frist" field any more, and approving sends no deadline.

vi.mock("../src/services/ai", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/ai")>();
  return {
    ...original,
    getCaseAISuggestions: vi.fn(),
    getManagementSummaries: vi.fn(),
    getUndatedDeadlines: vi.fn(async () => []),
    approveAISuggestion: vi.fn(),
  };
});

const CASE = { id: 12, title: "Lieferstreit", status: "In Progress", risk: "Medium" } as unknown as CaseItem;

const DOCUMENTS: DocumentItem[] = [{
  id: 11, case_id: 12, file_name: "mahnung.pdf", content_type: "application/pdf",
  file_size: 100, description: null, uploaded_by: null, uploaded_at: "2026-11-20T10:00:00Z",
  processing_status: "Ready", processing_error: null, embedding_status: "Ready",
  chunk_count: 3, processed_at: null,
}];

const ANTWORTFRIST: ExtractedDeadline = {
  due_date: "2027-01-15", deadline_type: "Antwortfrist", description: "Zur Forderung Stellung nehmen",
  source_page: 2, source_passage: "Bitte nehmen Sie bis zum 15. Januar 2027 Stellung.", outcome: "suggested",
};
const ZAHLUNGSFRIST: ExtractedDeadline = {
  due_date: "2027-01-20", deadline_type: "Zahlungsfrist", description: null,
  source_page: null, source_passage: "Zahlung bis 20.01.2027.", outcome: "duplicate",
};

function suggestion(overrides: Partial<AISuggestion> = {}): AISuggestion {
  return {
    id: 1, document_id: 11, current_case_id: 12, suggested_case_id: 12,
    case_match_confidence: null, suggested_summary: "Mahnung",
    suggested_latest_development: null, suggested_deadline: "2027-01-15", deadline_source: null,
    suggested_next_action: null, suggested_risk: null, suggested_risk_reason: null,
    relevant_chunk_ids: [], relevant_document_ids: [], status: "Pending",
    created_at: "2026-11-20T10:00:00Z", reviewed_at: null, analysis_coverage: null,
    extracted_deadlines: [ANTWORTFRIST, ZAHLUNGSFRIST],
    ...overrides,
  };
}

function renderTab(onOpenDeadlines = vi.fn()) {
  const view = render(
    <KITab caseItem={CASE} documents={DOCUMENTS} canEdit isManager onCaseChanged={vi.fn().mockResolvedValue(undefined)}
      onOpenDeadlines={onOpenDeadlines} />,
  );
  return { ...view, onOpenDeadlines };
}

beforeEach(() => {
  vi.mocked(getManagementSummaries).mockReset().mockResolvedValue([]);
  vi.mocked(getCaseAISuggestions).mockReset();
  vi.mocked(approveAISuggestion).mockReset().mockResolvedValue({ status: "approved", case_id: 12 });
});
afterEach(cleanup);

describe("KI-Prüfung: Fristen aus der Dokumentanalyse (Schritt 25, Teil 3)", () => {
  it("lists every deadline of the document with type, date, page and the duplicate label", async () => {
    vi.mocked(getCaseAISuggestions).mockResolvedValue([suggestion()]);
    renderTab();

    expect(await screen.findByText("Fristen aus diesem Dokument")).toBeTruthy();
    const items = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(items[0]).toMatch(/^Antwortfrist · 15\.0?1\.2027 – Zur Forderung Stellung nehmen \(S\. 2\)$/);
    expect(items[1]).toMatch(/^Zahlungsfrist · 20\.0?1\.2027bereits in der Fristenliste$/);
    expect(screen.getByText("Fristen werden unter „Was ist zu tun?“ bestätigt.")).toBeTruthy();
  });

  it("has no date field for a single deadline any more", async () => {
    vi.mocked(getCaseAISuggestions).mockResolvedValue([suggestion()]);
    const { container } = renderTab();

    await screen.findByText("Fristen aus diesem Dokument");
    expect(screen.queryByText("Erkannte Frist")).toBeNull();
    expect(container.querySelector('input[type="date"]')).toBeNull();
  });

  it("opens the deadline list", async () => {
    vi.mocked(getCaseAISuggestions).mockResolvedValue([suggestion()]);
    const { onOpenDeadlines } = renderTab();

    fireEvent.click(await screen.findByRole("button", { name: "Zur Fristenliste" }));
    expect(onOpenDeadlines).toHaveBeenCalledTimes(1);
  });

  it("says when the analysis found no deadline", async () => {
    vi.mocked(getCaseAISuggestions).mockResolvedValue([
      suggestion({ extracted_deadlines: [], suggested_deadline: null }),
    ]);
    renderTab();

    expect(await screen.findByText("Keine Fristen erkannt")).toBeTruthy();
  });

  it("explains what happens to the single deadline of an older analysis", async () => {
    vi.mocked(getCaseAISuggestions).mockResolvedValue([suggestion({ extracted_deadlines: undefined })]);
    renderTab();

    expect(
      await screen.findByText(
        /^Erkannte Frist \(ältere Analyse\): 15\.0?1\.2027 – wird bei Bestätigung als unbestätigte Frist in die Fristenliste übernommen\.$/,
      ),
    ).toBeTruthy();
  });

  it("approves without sending a deadline", async () => {
    vi.mocked(getCaseAISuggestions).mockResolvedValue([suggestion()]);
    renderTab();

    fireEvent.click(await screen.findByRole("button", { name: "Dokumentanalyse bestätigen" }));

    await waitFor(() => expect(approveAISuggestion).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(approveAISuggestion).mock.calls[0][1];
    expect(payload.selected_case_id).toBe(12);
    expect("deadline" in payload).toBe(false);
  });

  it("shows how many further document analyses wait for review", async () => {
    vi.mocked(getCaseAISuggestions).mockResolvedValue([
      suggestion({ id: 3 }),
      suggestion({ id: 2, document_id: 12 }),
      suggestion({ id: 1, document_id: 13, status: "Outdated" }),
    ]);
    renderTab();

    expect(await screen.findByText("Weitere Dokumentanalysen zur Prüfung: 1")).toBeTruthy();
  });

  it("shows the list read-only on the confirmed analysis", async () => {
    vi.mocked(getCaseAISuggestions).mockResolvedValue([suggestion({ status: "EditedAndApproved" })]);
    renderTab();

    expect(await screen.findByText("Bestätigte Dokument-Evidenz")).toBeTruthy();
    expect(screen.getByText("Fristen aus diesem Dokument")).toBeTruthy();
    expect(screen.queryByText(/wird bei Bestätigung/)).toBeNull();
    expect(screen.queryByText("Weitere Dokumentanalysen zur Prüfung: 1")).toBeNull();
  });
});
