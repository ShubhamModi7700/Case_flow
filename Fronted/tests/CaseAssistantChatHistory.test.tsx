import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import CaseAssistant from "../src/components/case-detail/assistant/CaseAssistant";
import {
  deleteCaseChatConversation, getCaseChatConversation, listCaseChatConversations, sendCaseChat,
  type ChatConversation, type ChatMessage, type ChatTurnResponse,
} from "../src/services/ai";

vi.mock("../src/services/ai", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/ai")>();
  return {
    ...original,
    listCaseChatConversations: vi.fn(),
    getCaseChatConversation: vi.fn(),
    sendCaseChat: vi.fn(),
    deleteCaseChatConversation: vi.fn(),
  };
});

function conv(id: number, title: string, updated_at: string): ChatConversation {
  return { id, title, created_at: updated_at, updated_at };
}

function msg(id: number, role: "user" | "assistant", content: string, created_at: string): ChatMessage {
  return { id, role, content, response: null, created_at };
}

const ZUSTAENDIG = conv(7, "Zuständigkeit", "2026-12-02T09:30:20Z");
const FORDERUNG = conv(5, "Forderung", "2026-12-01T08:00:20Z");

let conversations: ChatConversation[];
let messages: Record<number, ChatMessage[]>;

beforeEach(() => {
  conversations = [ZUSTAENDIG, FORDERUNG];
  messages = {
    7: [
      msg(11, "user", "Wann ist die Frist?", "2026-12-01T09:30:00Z"),
      msg(12, "assistant", "Am 19.12.2026.", "2026-12-01T09:30:20Z"),
      msg(13, "user", "Wer ist zuständig?", "2026-12-02T09:30:00Z"),
      msg(14, "assistant", "Frau Berger.", "2026-12-02T09:30:20Z"),
    ],
    5: [
      msg(21, "user", "Wie hoch ist die Forderung?", "2026-12-01T08:00:00Z"),
      msg(22, "assistant", "12.000 EUR.", "2026-12-01T08:00:20Z"),
    ],
  };
  vi.mocked(listCaseChatConversations).mockReset().mockImplementation(async (_caseId, query) => (
    query ? conversations.filter((c) => (messages[c.id] ?? []).some((m) => m.content.toLowerCase().includes(query.toLowerCase()))) : conversations
  ));
  vi.mocked(getCaseChatConversation).mockReset().mockImplementation(async (_caseId, id) => messages[id] ?? []);
  vi.mocked(sendCaseChat).mockReset();
  vi.mocked(deleteCaseChatConversation).mockReset().mockResolvedValue(undefined);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cleanup();
});

function log() {
  return within(screen.getByRole("log", { name: "Chatverlauf" }));
}

function header(): HTMLElement {
  return within(screen.getByRole("region", { name: "KI-Chat" })).getByText("KI-Chat", { selector: "h3" }).closest("header")!;
}

async function renderChat() {
  render(<CaseAssistant caseId={12} />);
  await log().findByText("Wer ist zuständig?");
}

async function openPanel() {
  fireEvent.click(screen.getByRole("button", { name: "Gespräche" }));
  return screen.getByRole("dialog", { name: "Gespräche" });
}

async function send(text: string) {
  fireEvent.change(screen.getByLabelText("Nachricht an Case Flow"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Senden ↑" }));
}

describe("KI-Chat: Gespräche", () => {
  it("has exactly the buttons Gespräche and Neues Gespräch in the header", async () => {
    await renderChat();
    const buttons = within(header()).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(["Gespräche", "Neues Gespräch"]);
    expect(buttons[1].getAttribute("title")).toBe("Neues Gespräch");
    expect(buttons[1].querySelector("svg")).toBeTruthy();
    // Nothing between the header and the chat log.
    expect(header().nextElementSibling?.getAttribute("role")).toBe("log");
  });

  it("opens the conversation with the newest activity", async () => {
    await renderChat();
    expect(listCaseChatConversations).toHaveBeenCalledWith(12);
    expect(getCaseChatConversation).toHaveBeenCalledTimes(1);
    expect(getCaseChatConversation).toHaveBeenCalledWith(12, 7);
    expect(log().queryByText("Wie hoch ist die Forderung?")).toBeNull();
    const panel = await openPanel();
    expect(within(panel).getByTitle("Zuständigkeit").closest("button")!.getAttribute("aria-current")).toBe("true");
  });

  it("starts empty without conversations", async () => {
    conversations = [];
    render(<CaseAssistant caseId={12} />);
    expect(await log().findByText("Wie kann ich Ihnen helfen?")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Gespräche" })).toBeNull();
    expect((screen.getByRole("button", { name: "Neues Gespräch" }) as HTMLButtonElement).disabled).toBe(true);
    expect(getCaseChatConversation).not.toHaveBeenCalled();
  });

  it("shows nothing in the header while loading", async () => {
    vi.mocked(listCaseChatConversations).mockReturnValue(new Promise(() => {}));
    render(<CaseAssistant caseId={12} />);
    expect(await screen.findByText("Chatverlauf wird geladen...")).toBeTruthy();
    expect(within(header()).queryAllByRole("button")).toEqual([]);
  });

  it("loads another conversation from its row", async () => {
    await renderChat();
    const panel = await openPanel();
    fireEvent.click(within(panel).getByTitle("Forderung"));
    expect(await log().findByText("Wie hoch ist die Forderung?")).toBeTruthy();
    expect(getCaseChatConversation).toHaveBeenLastCalledWith(12, 5);
    expect(log().queryByText("Wer ist zuständig?")).toBeNull();
  });

  it("shows a note with 'Erneut versuchen' when a conversation cannot be loaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await renderChat();
    vi.mocked(getCaseChatConversation).mockRejectedValueOnce(new Error("network"));
    fireEvent.click(within(await openPanel()).getByTitle("Forderung"));
    expect((await screen.findByRole("alert")).textContent).toContain("Das Gespräch konnte nicht geladen werden.");

    fireEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    expect(await log().findByText("Wie hoch ist die Forderung?")).toBeTruthy();
    expect(getCaseChatConversation).toHaveBeenLastCalledWith(12, 5);
    await waitFor(() => expect(screen.queryByText("Das Gespräch konnte nicht geladen werden.")).toBeNull());
  });

  it("Neues Gespräch empties the chat; the first message creates the conversation", async () => {
    await renderChat();
    const newButton = screen.getByRole("button", { name: "Neues Gespräch" }) as HTMLButtonElement;
    expect(newButton.disabled).toBe(false);
    fireEvent.click(newButton);
    expect(log().getByText("Wie kann ich Ihnen helfen?")).toBeTruthy();
    expect(log().queryByText("Wer ist zuständig?")).toBeNull();
    expect(newButton.disabled).toBe(true);
    expect(document.activeElement).toBe(screen.getByLabelText("Nachricht an Case Flow"));

    const created = conv(9, "Neue Frage?", "2026-12-03T10:00:00Z");
    vi.mocked(sendCaseChat).mockImplementation(async () => {
      conversations = [created, ...conversations.filter((c) => c.id !== 9)];
      messages[9] = [msg(31, "user", "Neue Frage?", "2026-12-03T10:00:00Z"), msg(32, "assistant", "Neue Antwort.", "2026-12-03T10:00:10Z")];
      return { conversation_id: 9 } as ChatTurnResponse;
    });
    await send("Neue Frage?");
    expect(await log().findByText("Neue Antwort.")).toBeTruthy();
    expect(sendCaseChat).toHaveBeenCalledWith(12, "Neue Frage?", null);
    expect(getCaseChatConversation).toHaveBeenLastCalledWith(12, 9);
    expect(within(screen.getByRole("button", { name: "Gespräche" })).getByTestId("chat-history-count").textContent).toBe("3");

    // The next message goes into the conversation just created.
    await send("Und dann?");
    await waitFor(() => expect(sendCaseChat).toHaveBeenLastCalledWith(12, "Und dann?", 9));
  });

  it("sends into the open conversation", async () => {
    vi.mocked(sendCaseChat).mockResolvedValue({ conversation_id: 7 } as ChatTurnResponse);
    await renderChat();
    await send("Und warum?");
    await waitFor(() => expect(sendCaseChat).toHaveBeenCalledWith(12, "Und warum?", 7));
    await waitFor(() => expect(getCaseChatConversation).toHaveBeenLastCalledWith(12, 7));
  });

  describe("delete", () => {
    it("keeps the conversation when the confirmation is cancelled", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      await renderChat();
      fireEvent.click(within(await openPanel()).getByRole("button", { name: "Gespräch löschen: Forderung" }));
      expect(confirm).toHaveBeenCalledWith("Dieses Gespräch dauerhaft löschen?");
      expect(deleteCaseChatConversation).not.toHaveBeenCalled();
      expect(within(await openPanel()).getByTitle("Forderung")).toBeTruthy();
    });

    it("deletes another conversation and keeps the open one", async () => {
      vi.spyOn(window, "confirm").mockReturnValue(true);
      await renderChat();
      fireEvent.click(within(await openPanel()).getByRole("button", { name: "Gespräch löschen: Forderung" }));
      await waitFor(() => expect(deleteCaseChatConversation).toHaveBeenCalledWith(12, 5));
      await waitFor(() => expect(within(screen.getByRole("button", { name: "Gespräche" })).getByTestId("chat-history-count").textContent).toBe("1"));
      expect(log().getByText("Wer ist zuständig?")).toBeTruthy();
      expect(within(await openPanel()).queryByTitle("Forderung")).toBeNull();
    });

    it("switches to an empty conversation when the open one is deleted", async () => {
      vi.spyOn(window, "confirm").mockReturnValue(true);
      await renderChat();
      fireEvent.click(within(await openPanel()).getByRole("button", { name: "Gespräch löschen: Zuständigkeit" }));
      expect(await log().findByText("Wie kann ich Ihnen helfen?")).toBeTruthy();
      expect(deleteCaseChatConversation).toHaveBeenCalledWith(12, 7);
      expect(log().queryByText("Wer ist zuständig?")).toBeNull();
      const panel = await openPanel();
      expect(within(panel).queryByTitle("Zuständigkeit")).toBeNull();
      expect(panel.querySelector("[aria-current]")).toBeNull();
    });

    it("shows an error when deleting fails", async () => {
      vi.spyOn(window, "confirm").mockReturnValue(true);
      vi.mocked(deleteCaseChatConversation).mockRejectedValue(new Error("network"));
      await renderChat();
      fireEvent.click(within(await openPanel()).getByRole("button", { name: "Gespräch löschen: Zuständigkeit" }));
      expect((await screen.findByRole("alert")).textContent).toContain("Die Anfrage an den KI-Assistenten konnte nicht verarbeitet werden.");
      expect(log().getByText("Wer ist zuständig?")).toBeTruthy();
    });
  });

  describe("jump to a question of the open conversation", () => {
    async function searchHit(text: string) {
      const panel = await openPanel();
      await userEvent.setup().type(within(panel).getByRole("searchbox"), text);
      const hits = await within(panel).findByRole("list", { name: "Treffer in diesem Gespräch" });
      return within(hits).getByTitle(text === "frist" ? "Wann ist die Frist?" : "Wer ist zuständig?");
    }

    it("scrolls to the question found by the search, highlights it and its answer and closes the panel", async () => {
      await renderChat();
      fireEvent.click(await searchHit("frist"));

      const question = document.getElementById("chat-turn-11")!;
      const answer = document.getElementById("chat-turn-12")!;
      expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
      expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts[0]).toBe(question);
      expect(document.activeElement).toBe(question);
      expect(question.className).toContain("ring-blue-400");
      expect(answer.className).toContain("ring-blue-400");
      expect(document.getElementById("chat-turn-13")!.className).not.toContain("ring-blue-400");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(getCaseChatConversation).toHaveBeenCalledTimes(1); // no reload
    });

    it("removes the highlight after two seconds", async () => {
      await renderChat();
      const hit = await searchHit("zuständig");
      vi.useFakeTimers();
      fireEvent.click(hit);
      expect(document.getElementById("chat-turn-14")!.className).toContain("ring-blue-400");

      act(() => { vi.advanceTimersByTime(1999); });
      expect(document.getElementById("chat-turn-13")!.className).toContain("ring-blue-400");
      act(() => { vi.advanceTimersByTime(1); });
      expect(document.getElementById("chat-turn-13")!.className).not.toContain("ring-blue-400");
      expect(document.getElementById("chat-turn-14")!.className).not.toContain("ring-blue-400");
    });
  });
});
