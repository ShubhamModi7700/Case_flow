import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import CaseAssistant from "../src/components/case-detail/assistant/CaseAssistant";
import { getCaseChat, type ChatMessage } from "../src/services/ai";

vi.mock("../src/services/ai", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/ai")>();
  return { ...original, getCaseChat: vi.fn() };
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
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

async function openHistory() {
  render(<CaseAssistant caseId={12} />);
  const summary = await screen.findByText("Frühere Fragen (2)");
  const details = summary.closest("details")!;
  details.open = true;
  return details;
}

describe("KI-Chat: Frühere Fragen", () => {
  it("scrolls to the chosen question and highlights it and its answer", async () => {
    const details = await openHistory();
    fireEvent.click(within(details).getByTitle("Wann ist die Frist?"));

    const question = document.getElementById("chat-turn-11")!;
    const answer = document.getElementById("chat-turn-12")!;
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts[0]).toBe(question);
    expect(document.activeElement).toBe(question);
    expect(question.className).toContain("ring-blue-400");
    expect(answer.className).toContain("ring-blue-400");
    expect(document.getElementById("chat-turn-13")!.className).not.toContain("ring-blue-400");
  });

  it("removes the highlight after two seconds", async () => {
    const details = await openHistory();
    vi.useFakeTimers();
    fireEvent.click(within(details).getByTitle("Wer ist zuständig?"));
    expect(document.getElementById("chat-turn-14")!.className).toContain("ring-blue-400");

    act(() => { vi.advanceTimersByTime(1999); });
    expect(document.getElementById("chat-turn-13")!.className).toContain("ring-blue-400");
    act(() => { vi.advanceTimersByTime(1); });
    expect(document.getElementById("chat-turn-13")!.className).not.toContain("ring-blue-400");
    expect(document.getElementById("chat-turn-14")!.className).not.toContain("ring-blue-400");
  });
});
