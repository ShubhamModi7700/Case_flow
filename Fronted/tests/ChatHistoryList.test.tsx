import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ChatHistoryList from "../src/components/case-detail/assistant/ChatHistoryList";
import type { ChatConversation, ChatMessage } from "../src/services/ai";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

function msg(id: number, role: "user" | "assistant", content: string, created_at: string | null = null): ChatMessage {
  return { id, role, content, response: null, created_at };
}

function conv(id: number, title: string, updated_at: string | null = null): ChatConversation {
  return { id, title, created_at: updated_at, updated_at };
}

const RECHNUNG = conv(2, "Rechnung Oktober", "2026-12-01T09:30:40Z");
const KAUF = conv(1, "Kaufvertrag", "2026-07-15T08:05:30Z");
const conversations = [RECHNUNG, KAUF];

// Messages of the open conversation (2).
const chat: ChatMessage[] = [
  msg(3, "user", "Welche Rechnungen sind offen?", "2026-12-01T09:30:00Z"),
  msg(4, "assistant", "Zwei Rechnungen der Nordwerk GmbH sind offen.", "2026-12-01T09:30:20Z"),
  msg(5, "user", "Wann wurde die Rechnung gestellt?", "2026-12-01T09:31:00Z"),
  msg(6, "assistant", "Am 01.10.2026.", "2026-12-01T09:31:20Z"),
];

type Props = Parameters<typeof ChatHistoryList>[0];

function props(overrides: Partial<Props> = {}): Props {
  return {
    conversations,
    currentId: 2,
    messages: chat,
    onOpen: vi.fn(),
    onJump: vi.fn(),
    onDelete: vi.fn(),
    search: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function toggle(): HTMLElement {
  return screen.getByRole("button", { name: "Gespräche" });
}

function openPanel(overrides: Partial<Props> = {}) {
  const all = props(overrides);
  render(<ChatHistoryList {...all} />);
  fireEvent.click(toggle());
  return { panel: screen.getByRole("dialog", { name: "Gespräche" }), ...all };
}

function rowTitles(panel: HTMLElement): string[] {
  return [...panel.querySelectorAll("button[aria-current], button[data-nav-row]")]
    .filter((button) => button.closest("ul[aria-label]") === null)
    .map((button) => button.querySelector("span[title]")?.getAttribute("title") ?? "");
}

function row(panel: HTMLElement, title: string): HTMLElement {
  return within(panel).getByTitle(title).closest("button")!;
}

function hitList(panel: HTMLElement) {
  return within(panel).queryByRole("list", { name: "Treffer in diesem Gespräch" });
}

function findHitList(panel: HTMLElement) {
  return within(panel).findByRole("list", { name: "Treffer in diesem Gespräch" });
}

function times(panel: HTMLElement): string[] {
  return [...panel.querySelectorAll("time")].map((time) => time.textContent ?? "");
}

async function typeSearch(panel: HTMLElement, text: string) {
  await userEvent.setup().type(within(panel).getByRole("searchbox"), text);
}

describe("ChatHistoryList: Gespräche", () => {
  it("is not shown without conversations", () => {
    const { container } = render(<ChatHistoryList {...props({ conversations: [], currentId: null, messages: [] })} />);
    expect(container.innerHTML).toBe("");
  });

  it("is a clock button with the number of conversations as a badge, closed at first", () => {
    render(<ChatHistoryList {...props()} />);
    const button = toggle();
    expect(button.getAttribute("title")).toBe("Gespräche");
    expect(button.querySelector("svg")).toBeTruthy();
    expect(within(button).getByTestId("chat-history-count").textContent).toBe("2");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens a panel with a focused search field and closes it with a second click", () => {
    const { panel } = openPanel();
    const search = within(panel).getByRole("searchbox", { name: "Gespräche durchsuchen" });
    expect(search.getAttribute("placeholder")).toBe("Gespräche durchsuchen …");
    expect(document.activeElement).toBe(search);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(panel.className).toContain("w-[380px]");

    fireEvent.click(toggle());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lists one row per conversation in the given order, one line with the full title", () => {
    const long = "Bitte fassen Sie alle Einwände der Gegenseite zusammen und ordnen Sie jeden Einwand den Belegen zu";
    const { panel } = openPanel({ conversations: [conv(9, long), ...conversations] });
    expect(rowTitles(panel)).toEqual([long, "Rechnung Oktober", "Kaufvertrag"]);
    const span = within(panel).getByTitle(long);
    expect(span.textContent).toBe(long);
    expect(span.className).toContain("truncate");
    // No question rows without a search.
    expect(hitList(panel)).toBeNull();
  });

  it("marks the open conversation as selected", () => {
    const { panel } = openPanel();
    const selected = row(panel, "Rechnung Oktober");
    expect(selected.getAttribute("aria-current")).toBe("true");
    expect(selected.className).toContain("font-semibold");
    expect(selected.parentElement!.className).toContain("bg-slate-200");
    const other = row(panel, "Kaufvertrag");
    expect(other.getAttribute("aria-current")).toBeNull();
    expect(other.className).not.toContain("font-semibold");
  });

  it("has no selected row in a new, empty conversation", () => {
    const { panel } = openPanel({ currentId: null, messages: [] });
    expect(panel.querySelector("[aria-current]")).toBeNull();
  });

  it("opens another conversation on click and closes the panel", () => {
    const { panel, onOpen } = openPanel();
    fireEvent.click(row(panel, "Kaufvertrag"));
    expect(onOpen).toHaveBeenCalledWith(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("only closes on a click on the open conversation", () => {
    const { panel, onOpen } = openPanel();
    fireEvent.click(row(panel, "Rechnung Oktober"));
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the relative time of the last activity and the full Berlin time in title", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T11:00:00Z")); // 12:00 in Berlin
    const { panel } = openPanel({
      currentId: null,
      messages: [],
      conversations: [
        conv(6, "f", "2026-12-03T10:59:30Z"),
        conv(5, "e", "2026-12-03T10:55:00Z"),
        conv(4, "d", "2026-12-03T09:00:00Z"),
        conv(3, "c", "2026-12-02T08:00:00Z"),
        conv(2, "b", "2026-12-01T09:30:00Z"),
        conv(1, "a", "2026-07-15T08:05:00Z"),
      ],
    });
    expect(times(panel)).toEqual(["jetzt", "5 Min.", "2 Std.", "gestern", "01.12.", "15.07."]);
    const titles = [...panel.querySelectorAll("time")].map((time) => time.getAttribute("title"));
    expect(titles.slice(-2)).toEqual(["01.12.2026, 10:30", "15.07.2026, 10:05"]);
    expect(panel.querySelector("time")!.getAttribute("datetime")).toBe("2026-12-03T10:59:30Z");
  });

  it("counts calendar days in Berlin time and adds the year for another year", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T00:30:00Z")); // 01:30 in Berlin
    const { panel } = openPanel({ currentId: null, conversations: [conv(1, "a", "2026-12-02T22:30:00Z")] });
    expect(times(panel)).toEqual(["gestern"]);
    cleanup();

    vi.setSystemTime(new Date("2027-01-01T09:00:00Z")); // 01.01.2027, 10:00 in Berlin
    const next = openPanel({
      currentId: null,
      conversations: [conv(3, "c", "2026-12-31T23:30:00Z"), conv(2, "b", "2026-12-31T20:00:00Z"), conv(1, "a", "2026-12-30T10:00:00Z")],
    });
    expect(times(next.panel)).toEqual(["9 Std.", "gestern", "30.12.2026"]);
  });

  describe("delete", () => {
    it("has a small trash icon per row that reports the conversation and closes the panel", () => {
      const { panel, onDelete, onOpen } = openPanel();
      const trash = within(panel).getByRole("button", { name: "Gespräch löschen: Kaufvertrag" });
      expect(trash.getAttribute("title")).toBe("Gespräch löschen");
      expect(trash.querySelector("svg")).toBeTruthy();
      expect(within(panel).getByRole("button", { name: "Gespräch löschen: Rechnung Oktober" })).toBeTruthy();

      fireEvent.click(trash);
      expect(onDelete).toHaveBeenCalledWith(1);
      expect(onOpen).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("while an answer is written, no deleting and no switching", () => {
      const { panel } = openPanel({ busy: true });
      for (const title of ["Kaufvertrag", "Rechnung Oktober"]) {
        expect((within(panel).getByRole("button", { name: `Gespräch löschen: ${title}` }) as HTMLButtonElement).disabled).toBe(true);
      }
      expect((row(panel, "Kaufvertrag") as HTMLButtonElement).disabled).toBe(true);
      expect((row(panel, "Rechnung Oktober") as HTMLButtonElement).disabled).toBe(false);
    });

    it("has no 'Verlauf löschen' row", () => {
      const { panel } = openPanel();
      expect(within(panel).queryByRole("button", { name: "Verlauf löschen" })).toBeNull();
      expect(panel.textContent).not.toContain("Verlauf löschen");
    });
  });

  describe("search", () => {
    it("asks the server once after typing stops and shows only its hits", async () => {
      const search = vi.fn().mockResolvedValue([KAUF]);
      const { panel } = openPanel({ search });
      await typeSearch(panel, " kaufvertrag ");
      await waitFor(() => expect(rowTitles(panel)).toEqual(["Kaufvertrag"]));
      expect(search).toHaveBeenCalledTimes(1);
      expect(search).toHaveBeenCalledWith("kaufvertrag");
      expect(hitList(panel)).toBeNull(); // the hit is not the open conversation
    });

    it("lists the matching questions of the open conversation under its row, every word in question or answer", async () => {
      const search = vi.fn().mockResolvedValue([RECHNUNG]);
      const { panel } = openPanel({ search });
      await typeSearch(panel, "Nordwerk");
      const hits = await findHitList(panel);
      expect([...hits.querySelectorAll("span[title]")].map((span) => span.getAttribute("title"))).toEqual(["Welche Rechnungen sind offen?"]);

      await userEvent.setup().clear(within(panel).getByRole("searchbox"));
      await typeSearch(panel, "rechnung");
      await waitFor(() => expect([...hitList(panel)!.querySelectorAll("span[title]")].map((span) => span.getAttribute("title"))).toEqual([
        "Wann wurde die Rechnung gestellt?", "Welche Rechnungen sind offen?",
      ]));

      await userEvent.setup().clear(within(panel).getByRole("searchbox"));
      await typeSearch(panel, "rechnung gestellt");
      await waitFor(() => expect([...hitList(panel)!.querySelectorAll("span[title]")].map((span) => span.getAttribute("title"))).toEqual([
        "Wann wurde die Rechnung gestellt?",
      ]));
    });

    it("jumps to a question hit and closes the panel without opening anything", async () => {
      const search = vi.fn().mockResolvedValue([RECHNUNG]);
      const { panel, onJump, onOpen } = openPanel({ search });
      await typeSearch(panel, "offen");
      const hits = await findHitList(panel);
      fireEvent.click(within(hits).getByTitle("Welche Rechnungen sind offen?"));
      expect(onJump).toHaveBeenCalledWith(3, 4);
      expect(onOpen).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("shows the no-hit text", async () => {
      const { panel } = openPanel({ search: vi.fn().mockResolvedValue([]) });
      await typeSearch(panel, "Mietminderung");
      expect(await within(panel).findByText("Keine Treffer für „Mietminderung“.")).toBeTruthy();
      expect(rowTitles(panel)).toEqual([]);
    });

    it("never lets an older answer replace a newer one", async () => {
      let resolveFirst: (rows: ChatConversation[]) => void = () => {};
      const search = vi.fn()
        .mockImplementationOnce(() => new Promise<ChatConversation[]>((resolve) => { resolveFirst = resolve; }))
        .mockResolvedValueOnce([]);
      const { panel } = openPanel({ search });
      await typeSearch(panel, "kauf");
      await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
      await typeSearch(panel, "x");
      await waitFor(() => expect(search).toHaveBeenCalledTimes(2));
      expect(await within(panel).findByText("Keine Treffer für „kaufx“.")).toBeTruthy();

      resolveFirst([KAUF]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(rowTitles(panel)).toEqual([]);
    });

    it("says when the search failed", async () => {
      const { panel } = openPanel({ search: vi.fn().mockRejectedValue(new Error("network")) });
      await typeSearch(panel, "frist");
      expect((await within(panel).findByRole("alert")).textContent).toBe("Die Suche konnte nicht ausgeführt werden.");
    });

    it("drops a deleted conversation from the hits", async () => {
      const all = props({ search: vi.fn().mockResolvedValue([RECHNUNG, KAUF]) });
      const { rerender } = render(<ChatHistoryList {...all} />);
      fireEvent.click(toggle());
      const panel = screen.getByRole("dialog");
      await typeSearch(panel, "a");
      await waitFor(() => expect(rowTitles(panel)).toEqual(["Rechnung Oktober", "Kaufvertrag"]));
      rerender(<ChatHistoryList {...all} conversations={[RECHNUNG]} />);
      expect(rowTitles(screen.getByRole("dialog"))).toEqual(["Rechnung Oktober"]);
    });

    it("starts again with the full list after closing", async () => {
      const { panel } = openPanel({ search: vi.fn().mockResolvedValue([KAUF]) });
      await typeSearch(panel, "kauf");
      await waitFor(() => expect(rowTitles(panel)).toEqual(["Kaufvertrag"]));
      fireEvent.click(toggle());
      fireEvent.click(toggle());
      const reopened = screen.getByRole("dialog");
      expect((within(reopened).getByRole("searchbox") as HTMLInputElement).value).toBe("");
      expect(rowTitles(reopened)).toEqual(["Rechnung Oktober", "Kaufvertrag"]);
    });
  });

  describe("keyboard and closing", () => {
    it("moves through conversation and question rows with the arrow keys, not the trash icons", async () => {
      const user = userEvent.setup();
      const { panel, onOpen } = openPanel({ search: vi.fn().mockResolvedValue([RECHNUNG, KAUF]) });
      const search = within(panel).getByRole("searchbox");
      await user.type(search, "rechnung");
      const hits = await findHitList(panel);
      const current = row(panel, "Rechnung Oktober");
      const question = within(hits).getByTitle("Wann wurde die Rechnung gestellt?").closest("button")!;
      const other = row(panel, "Kaufvertrag");

      await user.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(current);
      await user.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(question);
      await user.keyboard("{ArrowDown}{ArrowDown}");
      expect(document.activeElement).toBe(other);
      await user.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(other);
      await user.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}{ArrowUp}");
      expect(document.activeElement).toBe(search);

      await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}");
      expect(onOpen).toHaveBeenCalledWith(1);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("opens the first hit with Enter in the search field", async () => {
      const { panel, onOpen } = openPanel({ search: vi.fn().mockResolvedValue([KAUF]) });
      await typeSearch(panel, "kauf");
      await waitFor(() => expect(rowTitles(panel)).toEqual(["Kaufvertrag"]));
      await userEvent.setup().keyboard("{Enter}");
      expect(onOpen).toHaveBeenCalledWith(1);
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
      const { panel } = openPanel();
      fireEvent.mouseDown(within(panel).getByRole("searchbox"));
      expect(screen.getByRole("dialog")).toBeTruthy();
      fireEvent.mouseDown(document.body);
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });
});
