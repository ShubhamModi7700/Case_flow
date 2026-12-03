import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import CaseAssistant from "../src/components/case-detail/assistant/CaseAssistant";
import { getCaseChatConversation, listCaseChatConversations, type AssistantSource, type CaseAssistantResponse, type ChatMessage } from "../src/services/ai";

vi.mock("../src/services/ai", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/ai")>();
  return { ...original, getCaseChatConversation: vi.fn(), listCaseChatConversations: vi.fn() };
});

const WARNING = "Seite 3: Text nicht lesbar";

function source(id: string, documentId: number, filename: string, incomplete: boolean): AssistantSource {
  return {
    source_id: id, chunk_id: documentId, document_id: documentId, filename,
    document_date: null, sender: null, page_number: 1,
    sheet_name: null, email_section: null, is_attachment: false,
    parent_filename: null, root_email_filename: null, attachment_depth: 0,
    document_incomplete: incomplete, document_warning: incomplete ? WARNING : null,
  };
}

function answer(): ChatMessage {
  return {
    id: 301, role: "assistant", content: "Belegte Aussage [S1] [S2]",
    response: {
      sources: [source("S1", 1, "Ready.pdf", false), source("S2", 2, "Partial.pdf", true)],
      claims: [],
      coverage: {
        total_documents: 2, ready_documents: 1, failed_documents: 0, other_documents: 0,
        supplied_documents: 2, supplied_chunks: 2, omitted_documents: [],
        partial_documents: 1,
        incomplete_documents: [{ document_id: 2, filename: "Partial.pdf", processing_error: WARNING, supplied: true }],
      },
    } as unknown as CaseAssistantResponse,
  };
}

beforeEach(() => {
  vi.mocked(getCaseChatConversation).mockReset();
  vi.mocked(listCaseChatConversations).mockReset();
  vi.mocked(listCaseChatConversations).mockResolvedValue([{ id: 1, title: "Gespräch", created_at: null, updated_at: null }]);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe("KI-Chat: unvollständig verarbeitete Dokumente", () => {
  it("marks the Partial document in coverage and sources with its warning", async () => {
    vi.mocked(getCaseChatConversation).mockResolvedValue([answer()]);
    render(<CaseAssistant caseId={12} />);

    await screen.findByRole("button", { name: "Quelle S2 anzeigen: Partial.pdf" });
    expect(screen.getByText("1 unvollständig")).toBeTruthy();
    expect(screen.getByText(/1 vollständig verarbeitet · 1 unvollständig verarbeitet/)).toBeTruthy();
    expect(screen.getByText("Unvollständig verarbeitet (1)")).toBeTruthy();
    expect(screen.getByText(`Partial.pdf – ${WARNING}`)).toBeTruthy();

    const partialEntry = document.getElementById("chat-301-source-S2")!;
    expect(partialEntry.textContent).toContain(`Dokument unvollständig verarbeitet: ${WARNING}`);
    const readyEntry = document.getElementById("chat-301-source-S1")!;
    expect(readyEntry.textContent).not.toContain("unvollständig");
  });
});
