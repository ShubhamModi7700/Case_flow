import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ChatHistoryList from "../src/components/case-detail/assistant/ChatHistoryList";
import type { ChatMessage } from "../src/services/ai";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

function msg(id: number, role: "user" | "assistant", content: string, created_at: string | null = null): ChatMessage {
  return { id, role, content, response: null, created_at };
}

const chat: ChatMessage[] = [
  msg(1, "user", "Wann wurde der Kaufvertrag unterschrieben?", "2026-07-15T08:05:00Z"),
  msg(2, "assistant", "Am 12.02.2026 laut Vertrag [S1].", "2026-07-15T08:05:30Z"),
  msg(3, "user", "Welche Rechnungen sind offen?", "2026-12-01T09:30:00Z"),
  msg(4, "assistant", "Zwei Rechnungen der Nordwerk GmbH sind offen.", "2026-12-01T09:30:40Z"),
];

function toggle(): HTMLElement {
  return screen.getByRole("button", { name: "Frühere Fragen" });
}

function openPanel(messages: ChatMessage[] = chat, onSelect = vi.fn()) {
  render(<ChatHistoryList messages={messages} onSelect={onSelect} />);
  fireEvent.click(toggle());
  return screen.getByRole("dialog", { name: "Frühere Fragen" });
}

function rowTitles(panel: HTMLElement): string[] {
  return [...panel.querySelectorAll("li span[title]")].map((span) => span.getAttribute("title") ?? "");
}

function row(panel: HTMLElement, question: string): HTMLElement {
  return within(panel).getByTitle(question).closest("button")!;
}

function times(panel: HTMLElement): string[] {
  return [...panel.querySelectorAll("time")].map((time) => time.textContent ?? "");
}

describe("ChatHistoryList", () => {
  it("is not shown without own questions", () => {
    const { container } = render(<ChatHistoryList messages={[msg(9, "assistant", "Hallo")]} onSelect={vi.fn()} />);
    expect(container.innerHTML).toBe("");
  });

  it("is a clock button with the number of own questions as a badge, closed at first", () => {
    render(<ChatHistoryList messages={chat} onSelect={vi.fn()} />);
    const button = toggle();
    expect(button.querySelector("svg")).toBeTruthy();
    expect(within(button).getByTestId("chat-history-count").textContent).toBe("2");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens a panel with a focused search field and closes it with a second click", () => {
    const panel = openPanel();
    const search = within(panel).getByRole("searchbox", { name: "Fragen durchsuchen" });
    expect(search.getAttribute("placeholder")).toBe("Fragen durchsuchen …");
    expect(document.activeElement).toBe(search);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(panel.className).toContain("w-[380px]");
    expect(within(panel).queryByRole("tab")).toBeNull();

    fireEvent.click(toggle());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lists the questions newest first, one line each with the full text in title", () => {
    const long = "Bitte fassen Sie alle Einwände der Gegenseite zusammen und ordnen Sie jeden Einwand den Belegen in der Akte zu";
    const panel = openPanel([...chat, msg(5, "user", long, "2026-12-02T10:00:00Z")]);
    expect(rowTitles(panel)).toEqual([long, "Welche Rechnungen sind offen?", "Wann wurde der Kaufvertrag unterschrieben?"]);
    const span = within(panel).getByTitle(long);
    expect(span.textContent).toBe(long);
    expect(span.className).toContain("truncate");
  });

  it("filters by words in the question or in the answer, every word must match", async () => {
    const user = userEvent.setup();
    const panel = openPanel();
    const search = within(panel).getByRole("searchbox");

    await user.type(search, "kaufvertrag");
    expect(rowTitles(panel)).toEqual(["Wann wurde der Kaufvertrag unterschrieben?"]);

    await user.clear(search);
    await user.type(search, "Nordwerk");
    expect(rowTitles(panel)).toEqual(["Welche Rechnungen sind offen?"]);

    await user.clear(search);
    await user.type(search, "rechnungen kaufvertrag");
    expect(rowTitles(panel)).toEqual([]);
    expect(within(panel).getByText("Keine Treffer für „rechnungen kaufvertrag“.")).toBeTruthy();
  });

  it("shows short relative times and the full Berlin time in title, winter and summer", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T11:00:00Z")); // 12:00 in Berlin
    const panel = openPanel([
      msg(1, "user", "a", "2026-07-15T08:05:00Z"),
      msg(2, "user", "b", "2026-12-01T09:30:00Z"),
      msg(3, "user", "c", "2026-12-02T08:00:00Z"),
      msg(4, "user", "d", "2026-12-03T09:00:00Z"),
      msg(5, "user", "e", "2026-12-03T10:55:00Z"),
      msg(6, "user", "f", "2026-12-03T10:59:30Z"),
    ]);
    expect(times(panel)).toEqual(["jetzt", "5 Min.", "2 Std.", "gestern", "01.12.", "15.07."]);
    const titles = [...panel.querySelectorAll("time")].map((time) => time.getAttribute("title"));
    expect(titles.slice(-2)).toEqual(["01.12.2026, 10:30", "15.07.2026, 10:05"]);
    expect(panel.querySelector("time")!.getAttribute("datetime")).toBe("2026-12-03T10:59:30Z");
  });

  it("counts calendar days in Berlin time, also across midnight", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T00:30:00Z")); // 01:30 in Berlin
    const panel = openPanel([msg(1, "user", "a", "2026-12-02T22:30:00Z")]); // 23:30 the day before
    expect(times(panel)).toEqual(["gestern"]);
    cleanup();

    vi.setSystemTime(new Date("2026-12-03T08:00:00Z")); // 09:00 in Berlin
    const today = openPanel([msg(1, "user", "a", "2026-12-02T23:30:00Z")]); // 00:30 in Berlin, same day
    expect(times(today)).toEqual(["8 Std."]);
  });

  it("adds the year for questions from another year", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-01T09:00:00Z")); // 01.01.2027, 10:00 in Berlin
    const panel = openPanel([
      msg(1, "user", "a", "2026-12-30T10:00:00Z"),
      msg(2, "user", "b", "2026-12-31T20:00:00Z"),
      msg(3, "user", "c", "2026-12-31T23:30:00Z"), // 00:30 on 01.01.2027 in Berlin
    ]);
    expect(times(panel)).toEqual(["9 Std.", "gestern", "30.12.2026"]);
  });

  it("moves through the rows with the arrow keys, jumps with Enter and closes", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    const panel = openPanel(chat, onSelect);
    const search = within(panel).getByRole("searchbox");
    const newest = row(panel, "Welche Rechnungen sind offen?");
    const older = row(panel, "Wann wurde der Kaufvertrag unterschrieben?");

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(newest);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(older);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(older);
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(document.activeElement).toBe(search);

    await user.keyboard("{ArrowDown}{Enter}");
    expect(onSelect).toHaveBeenLastCalledWith(3, 4);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("jumps to the first hit with Enter in the search field", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    openPanel(chat, onSelect);
    await user.keyboard("kaufvertrag{Enter}");
    expect(onSelect).toHaveBeenLastCalledWith(1, 2);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes with Escape and returns focus to the button", async () => {
    const user = userEvent.setup();
    openPanel();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(toggle());
  });

  it("closes on a click outside, not on a click inside", () => {
    const panel = openPanel();
    fireEvent.mouseDown(within(panel).getByRole("searchbox"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  describe("Verlauf löschen", () => {
    function openWithClear(props: { onClear?: () => void; clearDisabled?: boolean; onSelect?: () => void } = {}) {
      render(<ChatHistoryList messages={chat} onSelect={props.onSelect ?? vi.fn()} onClear={props.onClear ?? vi.fn()} clearDisabled={props.clearDisabled} />);
      fireEvent.click(toggle());
      return screen.getByRole("dialog", { name: "Frühere Fragen" });
    }

    it("is the last row of the panel, red and separated by a line, also without hits", async () => {
      const user = userEvent.setup();
      const panel = openWithClear();
      const clear = within(panel).getByRole("button", { name: "Verlauf löschen" });
      const buttons = within(panel).getAllByRole("button");
      expect(buttons[buttons.length - 1]).toBe(clear);
      expect(buttons).toHaveLength(3);
      expect(clear.className).toContain("text-red-700");
      expect(clear.parentElement!.className).toContain("border-t");
      expect(clear.closest("ul")).toBeNull();

      await user.type(within(panel).getByRole("searchbox"), "Mietminderung");
      expect(within(panel).getByText("Keine Treffer für „Mietminderung“.")).toBeTruthy();
      expect(within(panel).getByRole("button", { name: "Verlauf löschen" })).toBeTruthy();
    });

    it("calls onClear once and closes the panel, without a jump", () => {
      const onClear = vi.fn();
      const onSelect = vi.fn();
      const panel = openWithClear({ onClear, onSelect });
      fireEvent.click(within(panel).getByRole("button", { name: "Verlauf löschen" }));
      expect(onClear).toHaveBeenCalledTimes(1);
      expect(onSelect).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("is the last stop of the arrow keys and runs with Enter", async () => {
      const onClear = vi.fn();
      const user = userEvent.setup();
      const panel = openWithClear({ onClear });
      const clear = within(panel).getByRole("button", { name: "Verlauf löschen" });

      await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
      expect(document.activeElement).toBe(clear);
      await user.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(clear);
      await user.keyboard("{ArrowUp}");
      expect(document.activeElement).toBe(row(panel, "Wann wurde der Kaufvertrag unterschrieben?"));
      await user.keyboard("{ArrowDown}{Enter}");
      expect(onClear).toHaveBeenCalledTimes(1);
    });

    it("is disabled with clearDisabled", () => {
      const panel = openWithClear({ clearDisabled: true });
      expect((within(panel).getByRole("button", { name: "Verlauf löschen" }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("is not there without onClear", () => {
      const panel = openPanel();
      expect(within(panel).queryByRole("button", { name: "Verlauf löschen" })).toBeNull();
    });
  });

  it("reports the chosen question and its answer and marks it as selected", () => {
    const onSelect = vi.fn();
    let panel = openPanel([...chat, msg(5, "user", "Noch offen?", "2026-12-02T10:00:00Z")], onSelect);
    expect(panel.querySelector("[aria-current]")).toBeNull();

    fireEvent.click(row(panel, "Welche Rechnungen sind offen?"));
    expect(onSelect).toHaveBeenLastCalledWith(3, 4);
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(toggle());
    panel = screen.getByRole("dialog");
    const selected = row(panel, "Welche Rechnungen sind offen?");
    expect(selected.getAttribute("aria-current")).toBe("true");
    expect(selected.className).toContain("font-semibold");
    expect(selected.className).toContain("bg-slate-200");
    const other = row(panel, "Noch offen?");
    expect(other.getAttribute("aria-current")).toBeNull();
    expect(other.className).not.toContain("font-semibold");

    fireEvent.click(other);
    expect(onSelect).toHaveBeenLastCalledWith(5, null);
  });
});
