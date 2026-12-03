import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import CaseAssistant from "../src/components/case-detail/assistant/CaseAssistant";
import { clearCaseChat, getCaseChat, type ChatMessage } from "../src/services/ai";

vi.mock("../src/services/ai", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/ai")>();
  return { ...original, getCaseChat: vi.fn(), clearCaseChat: vi.fn() };
});

const chat: ChatMessage[] = [
  { id: 11, role: "user", content: "Wann ist die Frist?", response: null, created_at: "2026-12-01T09:30:00Z" },
  { id: 12, role: "assistant", content: "Am 19.12.2026.", response: null, created_at: "2026-12-01T09:30:20Z" },
  { id: 13, role: "user", content: "Wer ist zuständig?", response: null, created_at: "2026-12-02T09:30:00Z" },
  { id: 14, role: "assistant", content: "Frau Berger.", response: null, created_at: "2026-12-02T09:30:20Z" },
];

beforeEach(() => {
  vi.mocked(getCaseChat).mockReset();
  vi.mocked(getCaseChat).mockResolvedValue(chat);
  vi.mocked(clearCaseChat).mockReset();
  vi.mocked(clearCaseChat).mockResolvedValue(undefined);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cleanup();
});

async function openHistory() {
  render(<CaseAssistant caseId={12} />);
  fireEvent.click(await screen.findByRole("button", { name: "Frühere Fragen" }));
  return screen.getByRole("dialog", { name: "Frühere Fragen" });
}

describe("KI-Chat: Frühere Fragen", () => {
  it("is the only button in the KI-Chat header; 'Verlauf löschen' is in its panel", async () => {
    render(<CaseAssistant caseId={12} />);
    const button = await screen.findByRole("button", { name: "Frühere Fragen" });
    const header = within(screen.getByRole("region", { name: "KI-Chat" })).getByText("KI-Chat", { selector: "h3" }).closest("header")!;
    expect(within(header).getAllByRole("button")).toEqual([button]);
    // Nothing between the header and the chat log.
    expect(header.nextElementSibling?.getAttribute("role")).toBe("log");
    fireEvent.click(button);
    expect(within(screen.getByRole("dialog", { name: "Frühere Fragen" })).getByRole("button", { name: "Verlauf löschen" })).toBeTruthy();
  });

  it("keeps the history when the confirmation is cancelled", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const panel = await openHistory();
    fireEvent.click(within(panel).getByRole("button", { name: "Verlauf löschen" }));
    expect(confirm).toHaveBeenCalledWith("Eigenen Chatverlauf dieses Falls dauerhaft löschen?");
    expect(clearCaseChat).not.toHaveBeenCalled();
    expect(within(screen.getByRole("log", { name: "Chatverlauf" })).getByText("Wann ist die Frist?")).toBeTruthy();
  });

  it("clears the history after the confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const panel = await openHistory();
    fireEvent.click(within(panel).getByRole("button", { name: "Verlauf löschen" }));
    expect(confirm).toHaveBeenCalledWith("Eigenen Chatverlauf dieses Falls dauerhaft löschen?");
    expect(clearCaseChat).toHaveBeenCalledWith(12);
    expect(await within(screen.getByRole("log", { name: "Chatverlauf" })).findByText("Wie kann ich Ihnen helfen?")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Frühere Fragen" })).toBeNull();
  });

  it("shows an error when clearing fails", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(clearCaseChat).mockRejectedValue(new Error("network"));
    const panel = await openHistory();
    fireEvent.click(within(panel).getByRole("button", { name: "Verlauf löschen" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Die Anfrage an den KI-Assistenten konnte nicht verarbeitet werden.");
    expect(within(screen.getByRole("log", { name: "Chatverlauf" })).getByText("Wann ist die Frist?")).toBeTruthy();
  });

  it("is not shown while the history loads", async () => {
    vi.mocked(getCaseChat).mockReturnValue(new Promise(() => {}));
    render(<CaseAssistant caseId={12} />);
    expect(await screen.findByText("Chatverlauf wird geladen...")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Frühere Fragen" })).toBeNull();
  });

  it("scrolls to the chosen question, highlights it and its answer and closes the panel", async () => {
    const panel = await openHistory();
    fireEvent.click(within(panel).getByTitle("Wann ist die Frist?"));

    const question = document.getElementById("chat-turn-11")!;
    const answer = document.getElementById("chat-turn-12")!;
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts[0]).toBe(question);
    expect(document.activeElement).toBe(question);
    expect(question.className).toContain("ring-blue-400");
    expect(answer.className).toContain("ring-blue-400");
    expect(document.getElementById("chat-turn-13")!.className).not.toContain("ring-blue-400");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("removes the highlight after two seconds", async () => {
    const panel = await openHistory();
    vi.useFakeTimers();
    fireEvent.click(within(panel).getByTitle("Wer ist zuständig?"));
    expect(document.getElementById("chat-turn-14")!.className).toContain("ring-blue-400");

    act(() => { vi.advanceTimersByTime(1999); });
    expect(document.getElementById("chat-turn-13")!.className).toContain("ring-blue-400");
    act(() => { vi.advanceTimersByTime(1); });
    expect(document.getElementById("chat-turn-13")!.className).not.toContain("ring-blue-400");
    expect(document.getElementById("chat-turn-14")!.className).not.toContain("ring-blue-400");
  });
});
