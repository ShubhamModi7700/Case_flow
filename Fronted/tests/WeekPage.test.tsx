import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import { api } from "../src/api";
import WeekPage from "../src/pages/WeekPage";
import type {
  DashboardWeekData,
  DashboardWeekGroup,
  DashboardWeekItem,
  RankingClass,
  RankingDateKind,
} from "../src/types/dashboard";
import { addDays } from "../src/utils/apiDate";

vi.mock("../src/api", () => ({ api: { get: vi.fn() } }));

function item(
  case_id: number,
  company: string,
  title: string,
  classification: RankingClass,
  entry_kind: RankingDateKind,
  entry_step: string,
  extra: Partial<DashboardWeekItem> = {},
): DashboardWeekItem {
  return {
    case_id, title, company, responsible_person: "Anna Kern", rank: case_id,
    classification, classification_reasons: [], next_step: entry_step,
    next_date: null, next_date_kind: entry_kind, entry_kind, entry_step, ...extra,
  };
}

const nordwerk = item(1, "Nordwerk", "Kaufpreisforderung", "Hoch", "deadline", "Stellungnahme vorbereiten");
const westpark = item(3, "Westpark", "Vertragsverlängerung", "Im Blick", "follow_up", "Aktenstand prüfen");
const rheinwerk = item(4, "Rheinwerk", "Dokumentennachtrag", "Geplant", "task", "Dokumentennachtrag prüfen");

function week(groups: DashboardWeekGroup[], today = "2026-11-18"): DashboardWeekData {
  return { today, through: addDays(today, 7) ?? today, timezone: "Europe/Berlin", groups };
}

function mockWeek(data: DashboardWeekData) {
  vi.mocked(api.get).mockResolvedValue({ data });
}

function open() {
  render(<MemoryRouter><WeekPage /></MemoryRouter>);
}

function groupHeadings() {
  return screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
}

function groupSection(day: string) {
  return screen.getByRole("region", { name: day });
}

beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Diese Woche", () => {
  it("shows one group per date in date order", async () => {
    mockWeek(week([
      { day: "2026-11-25", items: [rheinwerk] },
      { day: "2026-11-19", items: [nordwerk] },
      { day: "2026-11-24", items: [westpark] },
    ]));
    open();

    expect(await screen.findByRole("heading", { level: 1, name: "Nächste 7 Tage" })).toBeTruthy();
    expect(groupHeadings()).toEqual(["19.11.2026", "24.11.2026", "25.11.2026"]);
    expect(within(groupSection("24.11.2026")).getByText("Westpark · Vertragsverlängerung")).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith("/dashboard/week");
  });

  it("lists a case once, under its earliest date", async () => {
    const nordwerkLater = { ...nordwerk, entry_kind: "follow_up" as const, entry_step: "Später" };
    mockWeek(week([
      { day: "2026-11-24", items: [nordwerkLater, westpark] },
      { day: "2026-11-19", items: [nordwerk] },
      { day: "2026-11-25", items: [{ ...nordwerk, entry_kind: "task" as const }] },
    ]));
    open();

    expect(await screen.findAllByText("Nordwerk · Kaufpreisforderung")).toHaveLength(1);
    expect(within(groupSection("19.11.2026")).getByText("Nordwerk · Kaufpreisforderung")).toBeTruthy();
    expect(within(groupSection("24.11.2026")).queryByText("Nordwerk · Kaufpreisforderung")).toBeNull();
    // The group that only held the duplicate is gone.
    expect(groupHeadings()).toEqual(["19.11.2026", "24.11.2026"]);
  });

  it("takes the first day of the window from the API, not from the browser clock", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-06-15T12:00:00Z"));
    mockWeek(week([{ day: "2026-11-19", items: [nordwerk] }], "2026-11-18"));
    open();

    expect(await screen.findByText("Vorschau ab 19.11.2026")).toBeTruthy();
  });

  it("crosses the year end when the API says it is New Year's Eve", async () => {
    mockWeek(week([], "2026-12-31"));
    open();

    expect(await screen.findByText("Vorschau ab 01.01.2027")).toBeTruthy();
  });

  it("shows title, kind and step of the group's date and the classification", async () => {
    // next_* point elsewhere (an overdue deadline); the card must use entry_*.
    const overdue = item(7, "Altstadt", "Räumung", "Hoch", "deadline", "Antwort vorbereiten", {
      next_date: "2026-11-10", next_date_kind: "task", next_step: "Mahnung prüfen",
    });
    mockWeek(week([{ day: "2026-11-20", items: [overdue] }]));
    open();

    const card = within(await screen.findByRole("listitem"));
    expect(card.getByRole("heading", { level: 3 }).textContent).toBe("Altstadt · Räumung");
    expect(card.getByText("Frist · Antwort vorbereiten")).toBeTruthy();
    expect(card.queryByText(/Mahnung prüfen/)).toBeNull();
    expect(card.getByText("Hoch")).toBeTruthy();
  });

  it("shows the case number above the title on each card", async () => {
    mockWeek(week([
      { day: "2026-11-19", items: [nordwerk] },
      { day: "2026-11-24", items: [westpark] },
    ]));
    open();

    await screen.findAllByRole("listitem");
    const first = within(within(groupSection("19.11.2026")).getByRole("listitem"));
    expect(first.getByText("CF-0001")).toBeTruthy();
    expect(first.getByRole("heading", { level: 3 }).textContent).toBe("Nordwerk · Kaufpreisforderung");
    expect(within(groupSection("24.11.2026")).getByText("CF-0003")).toBeTruthy();
  });

  it("colours the dot like the Alle Vorgänge badge (Hoch red, Mittel amber, Im Blick blue, Geplant grey)", async () => {
    const suedwerk = item(2, "Südwerk", "Leistungsabrechnung", "Mittel", "task", "Prüfen");
    mockWeek(week([{ day: "2026-11-19", items: [nordwerk, suedwerk, westpark, rheinwerk] }]));
    open();

    const cards = await screen.findAllByRole("listitem");
    const tones = cards.map((card) =>
      card.querySelector('span.rounded-full[aria-hidden="true"]')?.className.match(/\bbg-([a-z-]+)/)?.[1],
    );
    expect(tones).toEqual(["danger", "warning", "brand", "muted"]);
  });

  it("links each card to its case", async () => {
    mockWeek(week([
      { day: "2026-11-19", items: [nordwerk] },
      { day: "2026-11-24", items: [item(7, "", "Ohne Firma", "Mittel", "task", "Prüfen")] },
    ]));
    open();

    expect(
      (await screen.findByRole("link", { name: "Nordwerk · Kaufpreisforderung" })).getAttribute("href"),
    ).toBe("/cases/1");
    expect(screen.getByRole("link", { name: "Ohne Firma" }).getAttribute("href")).toBe("/cases/7");
    for (const card of screen.getAllByRole("listitem")) {
      expect(within(card).getAllByRole("link")).toHaveLength(1);
    }
  });

  it("says when there are no dates in the next seven days and links to Heute wichtig", async () => {
    mockWeek(week([]));
    open();

    expect(await screen.findByText("Keine Termine in den nächsten 7 Tagen.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Zu Heute wichtig/ }).getAttribute("href")).toBe("/");
    expect(screen.getByRole("heading", { level: 1, name: "Nächste 7 Tage" })).toBeTruthy();
    expect(screen.getByText("Vorschau ab 19.11.2026")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("shows an error with a retry that loads again", async () => {
    vi.mocked(api.get)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ data: week([{ day: "2026-11-19", items: [nordwerk] }]) });
    open();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Diese Woche konnte nicht geladen werden.");
    await userEvent.click(within(alert).getByRole("button", { name: "Erneut versuchen" }));

    expect(await screen.findByText("Nordwerk · Kaufpreisforderung")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it("shows a loading state until the API answers", () => {
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}));
    open();

    expect(screen.getByRole("status").textContent).toContain("Diese Woche wird geladen");
  });
});

describe("addDays", () => {
  it("adds days across month, year and leap day boundaries", () => {
    expect(addDays("2026-11-18", 1)).toBe("2026-11-19");
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-03-28", 7)).toBe("2026-04-04");
  });

  it("returns null for invalid dates", () => {
    expect(addDays("2026-02-30", 1)).toBeNull();
    expect(addDays("heute", 1)).toBeNull();
  });
});
