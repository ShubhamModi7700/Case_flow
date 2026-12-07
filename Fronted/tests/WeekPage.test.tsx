import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import { api } from "../src/api";
import WeekPage, { isDashboardWeekData } from "../src/pages/WeekPage";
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

    expect(await screen.findByText("Vorschau ab 19.11.2026 · nicht identisch mit der Gesamtliste")).toBeTruthy();
  });

  it("crosses the year end when the API says it is New Year's Eve", async () => {
    mockWeek(week([], "2026-12-31"));
    open();

    expect(await screen.findByText("Vorschau ab 01.01.2027 · nicht identisch mit der Gesamtliste")).toBeTruthy();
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

  it("shows the Einstufung as a filled badge in the Alle Vorgänge colours (Hoch red, Mittel amber, Im Blick blue, Geplant grey)", async () => {
    const suedwerk = item(2, "Südwerk", "Leistungsabrechnung", "Mittel", "task", "Prüfen");
    mockWeek(week([{ day: "2026-11-19", items: [nordwerk, suedwerk, westpark, rheinwerk] }]));
    open();

    const cards = await screen.findAllByRole("listitem");
    const badges = cards.map((card) => within(card).getByText(/^(Hoch|Mittel|Im Blick|Geplant)$/));
    expect(badges.map((badge) => badge?.textContent)).toEqual([
      "Einstufung Hoch", "Einstufung Mittel", "Einstufung Im Blick", "Einstufung Geplant",
    ]);
    expect(badges.map((badge) => badge?.className.match(/\bbg-([a-z]+)-(?:soft|muted)\b/)?.[0])).toEqual([
      "bg-danger-soft", "bg-warning-soft", "bg-brand-soft", "bg-surface-muted",
    ]);
    // Size of the box on p. 2, and no dot any more.
    expect(badges[0]?.className).toContain("h-[45px]");
    expect(badges[0]?.className).toContain("xl:w-[263px]");
    expect(cards[0].querySelector("span.rounded-full")).toBeNull();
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
    expect(screen.getByText("Vorschau ab 19.11.2026 · nicht identisch mit der Gesamtliste")).toBeTruthy();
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

describe("comparison with p. 2", () => {
  it("shows 'Diese Woche / Stand' with the API date above the heading", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-06-15T12:00:00Z"));
    mockWeek(week([{ day: "2026-11-19", items: [nordwerk] }], "2026-11-18"));
    open();

    const kicker = await screen.findByText("Diese Woche / Stand: 18.11.2026");
    const heading = screen.getByRole("heading", { level: 1, name: "Nächste 7 Tage" });
    expect(kicker.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says that the preview is not the full list", async () => {
    mockWeek(week([{ day: "2026-11-19", items: [nordwerk] }]));
    open();

    expect(await screen.findByText("Vorschau ab 19.11.2026 · nicht identisch mit der Gesamtliste")).toBeTruthy();
  });

  it("shows the date in a box on every card and keeps the date as the group's name for screen readers", async () => {
    const suedwerk = item(2, "Südwerk", "Leistungsabrechnung", "Mittel", "task", "Prüfen");
    mockWeek(week([
      { day: "2026-11-19", items: [nordwerk, suedwerk] },
      { day: "2026-11-24", items: [westpark] },
    ]));
    open();

    const cards = await screen.findAllByRole("listitem");
    expect(cards.map((card) => within(card).getByTestId("week-date").textContent)).toEqual([
      "19.11.2026", "19.11.2026", "24.11.2026",
    ]);
    expect(within(cards[0]).getByTestId("week-date").getAttribute("aria-hidden")).toBe("true");
    const heading = within(groupSection("19.11.2026")).getByRole("heading", { level: 2 });
    expect(heading.className).toContain("sr-only");
    expect(within(groupSection("19.11.2026")).getAllByRole("listitem")).toHaveLength(2);
  });
});

describe("deadlines (step 25, part 2)", () => {
  const antwortfrist = {
    due_date: "2026-11-19", deadline_type: "Antwortfrist",
    preparation_start: "2026-11-16", status: "suggested" as const,
  };
  const verjaehrung = {
    due_date: "2026-12-18", deadline_type: "Verjährung",
    preparation_start: "2026-11-20", status: "confirmed" as const,
  };

  it("shows the deadline the card is listed under, marked unbestätigt when suggested", async () => {
    mockWeek(week([
      { day: "2026-11-19", items: [{ ...nordwerk, entry_deadline: antwortfrist, deadline: verjaehrung }] },
    ]));
    open();

    const card = within(await screen.findByRole("listitem"));
    const line = card.getByTestId("ranking-deadline");
    expect(line.textContent).toBe("Antwortfrist · 19.11.2026 · Vorbereitung ab Mo., 16.11.2026unbestätigt");
    expect(within(line).getByText("unbestätigt").className).toContain("bg-warning-soft");
    expect(card.queryByText(/Verjährung/)).toBeNull();
  });

  it("falls back to the case's deciding deadline, and shows none without one", async () => {
    mockWeek(week([
      { day: "2026-11-20", items: [{ ...westpark, entry_deadline: null, deadline: verjaehrung }] },
      { day: "2026-11-25", items: [rheinwerk] },
    ]));
    open();

    await screen.findAllByRole("listitem");
    const line = within(groupSection("20.11.2026")).getByTestId("ranking-deadline");
    expect(line.textContent).toBe("Verjährung · 18.12.2026 · Vorbereitung ab Fr., 20.11.2026");
    expect(within(line).queryByText("unbestätigt")).toBeNull();
    expect(within(groupSection("25.11.2026")).queryByTestId("ranking-deadline")).toBeNull();
  });

  it("says below the list that an unconfirmed deadline is not shown as secured (p. 2)", async () => {
    mockWeek(week([{ day: "2026-11-19", items: [nordwerk] }]));
    open();

    const note = await screen.findByText("Eine unbestätigte Frist wird nicht als gesichert dargestellt.");
    const list = screen.getByRole("list");
    expect(list.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("validates the deadline fields; items without them stay valid", () => {
    const ok = (extra: Partial<DashboardWeekItem>) =>
      isDashboardWeekData(week([{ day: "2026-11-19", items: [{ ...nordwerk, ...extra }] }]));
    expect(ok({})).toBe(true);
    expect(ok({ deadline: null, entry_deadline: null })).toBe(true);
    expect(ok({ deadline: verjaehrung, entry_deadline: antwortfrist })).toBe(true);
    expect(ok({ entry_deadline: { ...antwortfrist, preparation_start: "bald" } })).toBe(false);
    expect(ok({ deadline: { ...verjaehrung, status: "rejected" as never } })).toBe(false);
  });
});

describe("long texts from real data", () => {
  const LONG_STEP = Array.from(
    { length: 8 },
    (_, line) => `Zeile ${line + 1}: Schriftsatz prüfen und Fristen abgleichen.`,
  ).join("\n");
  const LONG_COMPANY = "Nordwerk Maschinen- und Anlagenbau Gesellschaft mit beschränkter Haftung & Co. KG";

  it("clamps title and step to two lines and keeps the full text in a title attribute", async () => {
    mockWeek(week([
      { day: "2026-11-19", items: [item(1, LONG_COMPANY, "Kaufpreisforderung", "Hoch", "deadline", LONG_STEP)] },
    ]));
    open();

    const card = within(await screen.findByRole("listitem"));
    const fullTitle = `${LONG_COMPANY} · Kaufpreisforderung`;
    const heading = card.getByRole("heading", { level: 3 });
    expect(heading.textContent).toBe(fullTitle);
    expect(heading.getAttribute("title")).toBe(fullTitle);
    expect(heading.className).toContain("line-clamp-2");
    expect(card.getByRole("link", { name: fullTitle }).getAttribute("href")).toBe("/cases/1");

    const fullStep = `Frist · ${LONG_STEP}`;
    const step = card.getByText((_, element) => element?.tagName === "P" && element.textContent === fullStep);
    expect(step.getAttribute("title")).toBe(fullStep);
    expect(step.className).toContain("line-clamp-2");
  });
});

describe("invalid API answer", () => {
  const HTML = "<!doctype html><html><head><title>Case Flow</title></head><body><div id=\"root\"></div></body></html>";
  const valid = week([{ day: "2026-11-19", items: [nordwerk] }]);

  it.each([
    ["an HTML page", HTML],
    ["an empty answer", ""],
    ["an object without groups", { today: "2026-11-18", through: "2026-11-25", timezone: "Europe/Berlin" }],
    ["an object without a date", { ...valid, today: "heute" }],
    ["a group without items", { ...valid, groups: [{ day: "2026-11-19" }] }],
    ["an item without a classification", { ...valid, groups: [{ day: "2026-11-19", items: [{ ...nordwerk, classification: "Dringend" }] }] }],
    ["an item without its date kind", { ...valid, groups: [{ day: "2026-11-19", items: [{ ...nordwerk, entry_kind: undefined }] }] }],
  ])("shows the German error state for %s instead of broken content", async (_, data) => {
    vi.mocked(api.get)
      .mockResolvedValueOnce({ data })
      .mockResolvedValueOnce({ data: valid });
    open();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Diese Woche konnte nicht geladen werden.");
    expect(document.body.textContent).not.toContain("undefined");
    expect(document.body.textContent).not.toContain("Invalid");
    expect(screen.queryByRole("list")).toBeNull();

    await userEvent.click(within(alert).getByRole("button", { name: "Erneut versuchen" }));
    expect(await screen.findByText("Nordwerk · Kaufpreisforderung")).toBeTruthy();
  });

  it("accepts a valid answer", () => {
    expect(isDashboardWeekData(valid)).toBe(true);
    expect(isDashboardWeekData(week([]))).toBe(true);
    expect(isDashboardWeekData(null)).toBe(false);
  });
});

describe("layout", () => {
  it("fills the width next to the sidebar with the 29 px gutter on both sides", async () => {
    mockWeek(week([{ day: "2026-11-19", items: [nordwerk] }]));
    open();

    const root = (await screen.findByRole("heading", { level: 1 })).closest("header")?.parentElement;
    expect(root?.className).not.toContain("mx-auto");
    expect(root?.className).not.toMatch(/\bmax-w-/);
    expect(root?.className).toContain("xl:px-page-gutter");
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
