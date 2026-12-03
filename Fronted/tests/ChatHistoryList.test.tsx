import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ChatHistoryList from "../src/components/case-detail/assistant/ChatHistoryList";
import type { ChatMessage } from "../src/services/ai";

afterEach(cleanup);

function msg(id: number, role: "user" | "assistant", content: string, created_at: string | null = null): ChatMessage {
  return { id, role, content, response: null, created_at };
}

const chat: ChatMessage[] = [
  msg(1, "user", "Wann wurde der Kaufvertrag unterschrieben?", "2026-07-15T08:05:00Z"),
  msg(2, "assistant", "Am 12.02.2026 laut Vertrag [S1].", "2026-07-15T08:05:30Z"),
  msg(3, "user", "Welche Rechnungen sind offen?", "2026-12-01T09:30:00Z"),
  msg(4, "assistant", "Zwei Rechnungen der Nordwerk GmbH sind offen.", "2026-12-01T09:30:40Z"),
];

function openList() {
  render(<ChatHistoryList messages={chat} onSelect={vi.fn()} />);
  const details = screen.getByText("Frühere Fragen (2)").closest("details")!;
  details.open = true;
  return details;
}

function rowTexts(details: HTMLElement): string[] {
  return within(details).queryAllByRole("button").map((b) => b.getAttribute("title") ?? "");
}

describe("ChatHistoryList", () => {
  it("is not shown without own questions", () => {
    const { container } = render(<ChatHistoryList messages={[msg(9, "assistant", "Hallo")]} onSelect={vi.fn()} />);
    expect(container.innerHTML).toBe("");
  });

  it("is collapsed and counts only the user's own questions", () => {
    render(<ChatHistoryList messages={chat} onSelect={vi.fn()} />);
    const details = screen.getByText("Frühere Fragen (2)").closest("details")!;
    expect(details.open).toBe(false);
  });

  it("lists the questions newest first", () => {
    const details = openList();
    expect(rowTexts(details)).toEqual(["Welche Rechnungen sind offen?", "Wann wurde der Kaufvertrag unterschrieben?"]);
  });

  it("shows each question on one line with the full text in title", () => {
    const long = "Bitte fassen Sie alle Einwände der Gegenseite zusammen und ordnen Sie jeden Einwand den Belegen in der Akte zu";
    render(<ChatHistoryList messages={[msg(1, "user", long)]} onSelect={vi.fn()} />);
    const button = screen.getByRole("button", { hidden: true });
    expect(button.getAttribute("title")).toBe(long);
    expect(within(button).getByText(long).className).toContain("truncate");
  });

  it("shows date and time in Berlin time, winter and summer", () => {
    const details = openList();
    const times = within(details).getAllByText(/\d{2}\.\d{2}\.\d{4}/);
    expect(times.map((t) => t.textContent)).toEqual(["01.12.2026, 10:30", "15.07.2026, 10:05"]);
    expect(times[0].tagName).toBe("TIME");
    expect(times[0].getAttribute("datetime")).toBe("2026-12-01T09:30:00Z");
  });

  it("filters by words in the question or in the answer, every word must match", async () => {
    const user = userEvent.setup();
    const details = openList();
    const search = within(details).getByRole("searchbox", { name: "Frühere Fragen durchsuchen" });

    await user.type(search, "kaufvertrag");
    expect(rowTexts(details)).toEqual(["Wann wurde der Kaufvertrag unterschrieben?"]);

    await user.clear(search);
    await user.type(search, "Nordwerk");
    expect(rowTexts(details)).toEqual(["Welche Rechnungen sind offen?"]);

    await user.clear(search);
    await user.type(search, "rechnungen kaufvertrag");
    expect(rowTexts(details)).toEqual([]);
  });

  it("says when nothing matches", async () => {
    const user = userEvent.setup();
    const details = openList();
    await user.type(within(details).getByRole("searchbox"), "Mietminderung");
    expect(within(details).getByText("Keine Treffer für „Mietminderung“.")).toBeTruthy();
  });

  it("reports the chosen question and its answer", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<ChatHistoryList messages={[...chat, msg(5, "user", "Noch offen?")]} onSelect={onSelect} />);
    const details = screen.getByText("Frühere Fragen (3)").closest("details")!;
    details.open = true;

    await user.click(within(details).getByTitle("Welche Rechnungen sind offen?"));
    expect(onSelect).toHaveBeenLastCalledWith(3, 4);
    await user.click(within(details).getByTitle("Noch offen?"));
    expect(onSelect).toHaveBeenLastCalledWith(5, null);
  });
});
