import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import { api } from "../src/api";
import KITab from "../src/components/case-detail/KITab";
import OverviewTab from "../src/components/case-detail/OverviewTab";
import TodoTab from "../src/components/case-detail/TodoTab";
import CaseAssistant from "../src/components/case-detail/assistant/CaseAssistant";
import type { AssistantSource, CaseAssistantResponse, ChatMessage } from "../src/services/ai";
import type { AISuggestion, CaseAISummary, CaseItem, DocumentItem, ManagementFactSource } from "../src/types";

// Audit 3.9, option A: after a document is processed again, its old text
// sections (chunks) are gone. The API marks every stored reference to them
// (source_unavailable, no page or date; unavailable_chunk_ids). Each screen
// must show "Quelle nicht mehr verfügbar – Dokument wurde neu verarbeitet"
// instead of a valid-looking source, and show existing sources unchanged.

vi.mock("../src/api", () => {
  const api = { get: vi.fn(), post: vi.fn() };
  return { api, default: api };
});

const NOTE = "Quelle nicht mehr verfügbar – Dokument wurde neu verarbeitet";
const NOTE_A = `${NOTE} (vertrag.pdf)`;

function documentItem(id: number, file_name: string): DocumentItem {
  return {
    id, case_id: 1, file_name, content_type: "application/pdf", file_size: 100,
    description: null, uploaded_by: null, uploaded_at: "2026-11-20T10:00:00Z",
    processing_status: "Ready", processing_error: null, embedding_status: "Ready",
    chunk_count: 3, processed_at: null,
  };
}
const DOCUMENTS = [documentItem(1, "vertrag.pdf"), documentItem(2, "rechnung.pdf")];

const CASE = {
  id: 1, title: "Lieferstreit", company: "Muster GmbH", department: null, category: "Contract",
  external_contact: null, responsible_person: "Anna Kern", status: "In Progress", risk: "Medium",
  risk_reason: null, suggested_risk: null, suggested_risk_reason: null, risk_is_manual: false,
  management_summary: null, financial_amount: null, description: null, next_action: null,
  primary_deadline: null, follow_up_date: null, is_archived: false,
  created_at: "2026-11-01T10:00:00Z", updated_at: "2026-11-01T10:00:00Z", access: [],
  user_can_edit: true,
} as CaseItem;

/** What the API returns for a source whose chunk was deleted by re-processing. */
const SOURCE_A: ManagementFactSource = {
  fact_index: 0, document_id: 1, chunk_id: 10, file_name: "vertrag.pdf",
  page_number: null, document_date: null, sender: null, email_section: null,
  source_unavailable: true, unavailable_reason: "reprocessed",
};
const SOURCE_B: ManagementFactSource = {
  fact_index: 1, document_id: 2, chunk_id: 30, file_name: "rechnung.pdf",
  page_number: 3, document_date: "2026-11-16", sender: null, email_section: null,
  source_unavailable: false, unavailable_reason: null,
};

const APPROVED_SUMMARY: CaseAISummary = {
  id: 3, case_id: 1, short_case_summary: "Lieferstreit ist offen.",
  document_facts: ["Lieferung vereinbart.", "Rechnung über 12.000 EUR."],
  document_fact_sources: [SOURCE_A, SOURCE_B],
  interpretation: null, responsible_role: null, action_justification: "Zahlung steht aus.",
  uncertainty_notes: [], latest_development: null, next_required_action: "Stellungnahme vorbereiten",
  open_deadline: null, deadline_comment: null, suggested_risk: null, risk_comment: null,
  suggested_status: null, status_reason: null, relevant_document_ids: [1, 2],
  relevant_chunk_ids: [30], unavailable_chunk_ids: [10], status: "Approved",
  created_at: "2026-11-16T10:00:00Z", reviewed_at: "2026-11-16T11:00:00Z",
};

const PENDING_SUGGESTION: AISuggestion = {
  id: 1, document_id: 1, current_case_id: 1, suggested_case_id: 1, case_match_confidence: null,
  suggested_summary: "Lieferung offen.", suggested_latest_development: null, suggested_deadline: null,
  deadline_source: null, suggested_next_action: null, suggested_risk: null,
  suggested_risk_reason: null, relevant_chunk_ids: [30], unavailable_chunk_ids: [10, 11],
  relevant_document_ids: [2], status: "Pending", created_at: "2026-11-20T10:00:00Z", reviewed_at: null,
};

let responses: Record<string, unknown>;

beforeEach(() => {
  responses = {
    "/dashboard/today": { today: "2026-11-20", timezone: "Europe/Berlin", total_open_cases: 1, items: [] },
    "/cases/1/ai-suggestions": [PENDING_SUGGESTION],
    "/cases/1/management-summaries": [APPROVED_SUMMARY],
    "/cases/1/management-summaries/latest-approved": APPROVED_SUMMARY,
    "/cases/1/undated-deadlines": [],
  };
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    if (!(url in responses)) throw new Error(`unexpected GET ${url}`);
    return { data: responses[url] };
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Quellen nach erneuter Verarbeitung (Audit 3.9)", () => {
  it("KI-Prüfung: pending suggestion counts only existing sections and notes the missing ones", async () => {
    render(<KITab caseItem={CASE} documents={DOCUMENTS} canEdit isManager onCaseChanged={vi.fn()} />);

    expect(await screen.findByText("1 relevante Dokument(e) · 1 Textabschnitt(e)")).toBeTruthy();
    expect(screen.getByText(`${NOTE}: 2 Textabschnitt(e)`)).toBeTruthy();
  });

  describe("KI-Prüfung: cause of the missing sections on the suggestion card", () => {
    // Suggestion created 20.11. at 10:00; documents processed before that
    // still have the sections the suggestion cited.
    const BEFORE = "2026-11-19T10:00:00Z";
    const AFTER = "2026-11-21T10:00:00Z";
    const processed = (id: number, name: string, at: string) => ({ ...documentItem(id, name), processed_at: at });

    it("says 'gelöscht' when a relevant document is gone and no remaining one was processed again", async () => {
      responses["/cases/1/ai-suggestions"] = [{ ...PENDING_SUGGESTION, relevant_document_ids: [2, 7] }];
      const documents = [processed(1, "vertrag.pdf", BEFORE), processed(2, "rechnung.pdf", BEFORE)];
      render(<KITab caseItem={CASE} documents={documents} canEdit isManager onCaseChanged={vi.fn()} />);

      expect(
        await screen.findByText("Quelle nicht mehr verfügbar – Dokument wurde gelöscht: 2 Textabschnitt(e)"),
      ).toBeTruthy();
      expect(document.body.textContent).not.toContain("neu verarbeitet: 2");
    });

    it("keeps 'neu verarbeitet' when no relevant document is gone", async () => {
      const documents = [processed(1, "vertrag.pdf", AFTER), processed(2, "rechnung.pdf", BEFORE)];
      render(<KITab caseItem={CASE} documents={documents} canEdit isManager onCaseChanged={vi.fn()} />);

      expect(await screen.findByText(`${NOTE}: 2 Textabschnitt(e)`)).toBeTruthy();
    });

    it("names both causes when a document is gone and another was processed again after the suggestion", async () => {
      responses["/cases/1/ai-suggestions"] = [{ ...PENDING_SUGGESTION, relevant_document_ids: [2, 7] }];
      const documents = [processed(1, "vertrag.pdf", AFTER), processed(2, "rechnung.pdf", BEFORE)];
      render(<KITab caseItem={CASE} documents={documents} canEdit isManager onCaseChanged={vi.fn()} />);

      expect(
        await screen.findByText(
          "Quelle nicht mehr verfügbar – Dokument wurde gelöscht oder neu verarbeitet: 2 Textabschnitt(e)",
        ),
      ).toBeTruthy();
    });
  });

  it("KI-Prüfung: approved summary shows the note for the old source, the other source unchanged", async () => {
    render(<KITab caseItem={CASE} documents={DOCUMENTS} canEdit isManager onCaseChanged={vi.fn()} />);

    expect(await screen.findByText(NOTE_A)).toBeTruthy();
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("Quelle: vertrag.pdf");
    expect(text).toContain("Quelle: rechnung.pdf · 2026-11-16 · Seite 3");
  });

  it("Fallübersicht: 'Belege zum Fallkontext' shows the note instead of file and page", async () => {
    render(
      <MemoryRouter>
        <OverviewTab caseItem={CASE} tasks={[]} documents={DOCUMENTS} timeline={[]} canEdit
          isManager={false} onEditCase={vi.fn()} onRiskConfirmed={vi.fn()} />
      </MemoryRouter>,
    );
    const recommendation = within(await screen.findByRole("region", { name: "Empfehlung" }));
    await userEvent.click(
      await recommendation.findByRole("button", { name: /Belege zum Fallkontext anzeigen/ }),
    );

    const items = recommendation.getAllByRole("listitem").map((item) => item.textContent);
    expect(items).toEqual([NOTE_A, "rechnung.pdf · Seite 3 · 2026-11-16"]);
  });

  it("Was ist zu tun?: fact sources show the note, no page and no 'Dokument öffnen' for it", async () => {
    render(
      <TodoTab caseId={1} documents={DOCUMENTS} tasks={[]} canEdit={false} onTaskCreated={vi.fn()}
        onTaskUpdated={vi.fn()} onTaskDeleted={vi.fn()} refreshHistory={vi.fn(async () => {})} onOpenAI={vi.fn()} />,
    );

    // QUELLE line of the recommendation: the note, file and page of the other source.
    const quelle = within(await screen.findByRole("list", { name: "Quellen" }));
    expect(quelle.getAllByRole("listitem").map((item) => item.textContent)).toEqual([NOTE_A, "rechnung.pdf, S. 3"]);

    await userEvent.click(screen.getByRole("button", { name: "Details zur Empfehlung anzeigen" }));
    const facts = within(screen.getByRole("region", { name: "Bestätigte Fakten aus den Dokumenten" }));
    expect(facts.getByText(NOTE_A)).toBeTruthy();
    const buttons = facts.getAllByRole("button", { name: "Dokument öffnen" });
    expect(buttons).toHaveLength(1);
    expect(buttons[0].parentElement?.textContent).toContain("rechnung.pdf");
    expect(buttons[0].parentElement?.textContent).toContain("Seite 3");
  });

  it("KI-Chat: a stored answer marks the old source in citations and in the source list", async () => {
    function source(id: string, documentId: number, filename: string, extra: Partial<AssistantSource>): AssistantSource {
      return {
        source_id: id, chunk_id: documentId * 10, document_id: documentId, filename,
        document_date: null, sender: null, page_number: null, sheet_name: null, email_section: null,
        is_attachment: false, parent_filename: null, root_email_filename: null, attachment_depth: 0,
        ...extra,
      };
    }
    const chat: ChatMessage[] = [{
      id: 7, role: "assistant", content: "Die Lieferung ist vereinbart [S1] [S2].",
      response: {
        claims: [],
        sources: [
          source("S1", 1, "vertrag.pdf", { source_unavailable: true, unavailable_reason: "reprocessed" }),
          source("S2", 2, "rechnung.pdf", { page_number: 3 }),
        ],
      } as unknown as CaseAssistantResponse,
    }];
    responses["/cases/12/assistant/conversations"] = [{ id: 3, title: "Lieferung", created_at: null, updated_at: null }];
    responses["/cases/12/assistant/conversations/3/messages"] = chat;
    render(<CaseAssistant caseId={12} />);

    expect(await screen.findByRole("button", { name: `Quelle S1 anzeigen: ${NOTE_A}` })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Quelle S2 anzeigen: rechnung.pdf" })).toBeTruthy();
    await waitFor(() => expect(document.getElementById("chat-7-source-S1")).not.toBeNull());
    expect(document.getElementById("chat-7-source-S1")!.textContent).toBe(`[S1] ${NOTE_A}`);
    expect(document.getElementById("chat-7-source-S2")!.textContent).toBe("[S2] rechnung.pdf · Seite 3");
  });
});
