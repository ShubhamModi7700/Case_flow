import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { api } from "../src/api";
import CaseAssistant from "../src/components/case-detail/assistant/CaseAssistant";
import type { ChatMessage } from "../src/services/ai";

// A failed chat history load (for example a plain 500 without detail) shows a
// short German note with "Erneut versuchen", like the other load errors of
// the case page, and never the technical fallback text of the assistant.

vi.mock("../src/api", () => {
  const api = { get: vi.fn(), post: vi.fn(), delete: vi.fn() };
  return { api, default: api };
});

const LIST_URL = "/cases/6/assistant/conversations";
const MESSAGES_URL = "/cases/6/assistant/conversations/4/messages";
const TECHNICAL = "Die Anfrage an den KI-Assistenten konnte nicht verarbeitet werden.";
const CONVERSATIONS = [{ id: 4, title: "Wann endet die Frist?", created_at: null, updated_at: null }];
const HISTORY: ChatMessage[] = [{ id: 1, role: "user", content: "Wann endet die Frist?", response: null }];

function serverError() {
  return Object.assign(new Error("Request failed with status code 500"), {
    response: { status: 500, data: "Internal Server Error" },
  });
}

let chatCalls: number;

beforeEach(() => {
  chatCalls = 0;
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    if (url === MESSAGES_URL) return { data: HISTORY };
    if (url !== LIST_URL) throw new Error(`unexpected GET ${url}`);
    chatCalls += 1;
    if (chatCalls === 1) throw serverError();
    return { data: CONVERSATIONS };
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("KI-Chat: Chatverlauf nicht geladen", () => {
  it("shows a short German note with 'Erneut versuchen' and reloads only the history", async () => {
    render(<CaseAssistant caseId={6} />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Der Chatverlauf konnte nicht geladen werden.");
    expect(document.body.textContent).not.toContain(TECHNICAL);

    await userEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));

    // In the chat log (the closed "Gespräche" panel does not show it).
    expect(await within(screen.getByRole("log", { name: "Chatverlauf" })).findByText("Wann endet die Frist?")).toBeTruthy();
    expect(chatCalls).toBe(2);
    await waitFor(() => expect(screen.queryByText("Der Chatverlauf konnte nicht geladen werden.")).toBeNull());
  });
});
