import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";

import { api } from "../src/api";
import CaseList from "../src/pages/CaseList";
import type { CaseItem, UserRole } from "../src/types";

// "Alle Vorgänge" (UX simulation V5.2, p. 3) on GET /cases: rank order,
// quick filters, the existing filters, overdue against the server date and
// the line with the number of suggestions waiting for review.

vi.mock("../src/api", () => ({ api: { get: vi.fn() } }));

const auth = vi.hoisted(() => ({ role: "Manager" as string }));
vi.mock("../src/AuthContext", () => ({
  useAuth: () => ({
    user: { id: 1, full_name: "Anna Kern", email: "a@example.test", role: auth.role },
    loading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

function makeCase(id: number, extra: Partial<CaseItem> = {}): CaseItem {
  return {
    id,
    title: `Titel ${id}`,
    company: `Firma ${id}`,
    department: null,
    category: "Contract",
    external_contact: null,
    responsible_person: "Anna Kern",
    status: "In Progress",
    risk: "Low",
    risk_reason: null,
    suggested_risk: null,
    suggested_risk_reason: null,
    risk_is_manual: false,
    management_summary: null,
    financial_amount: null,
    description: null,
    next_action: "Weiter bearbeiten",
    primary_deadline: null,
    follow_up_date: null,
    is_archived: false,
    created_at: `2026-11-${String(id).padStart(2, "0")}T10:00:00Z`,
    updated_at: "2026-11-20T10:00:00Z",
    access: [],
    user_can_edit: true,
    rank: null,
    classification: null,
    classification_reasons: [],
    next_step: null,
    next_date: null,
    next_date_kind: null,
    ...extra,
  };
}

function ranked(id: number, rank: number, extra: Partial<CaseItem> = {}): CaseItem {
  return makeCase(id, {
    rank,
    classification: "Geplant",
    next_step: `Schritt ${id}`,
    ...extra,
  });
}

const server = {
  cases: [] as CaseItem[],
  today: "2026-11-18" as string | null,
  summary: { pending_ai_suggestions: 0, pending_management_summaries: 0 } as
    | { pending_ai_suggestions: number; pending_management_summaries: number }
    | null,
};

beforeEach(() => {
  auth.role = "Manager";
  server.cases = [];
  server.today = "2026-11-18";
  server.summary = { pending_ai_suggestions: 0, pending_management_summaries: 0 };
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    if (url === "/cases/") return { data: server.cases };
    if (url === "/dashboard/today") {
      if (!server.today) throw new Error("today failed");
      return {
        data: { today: server.today, timezone: "Europe/Berlin", total_open_cases: 0, items: [] },
      };
    }
    if (url === "/dashboard/summary") {
      if (!server.summary) throw new Error("summary failed");
      return { data: server.summary };
    }
    throw new Error(`unexpected GET ${url}`);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.search}</output>;
}

function params(): URLSearchParams {
  return new URLSearchParams(screen.getByTestId("location").textContent ?? "");
}

function open(search = "", role: UserRole = "Manager") {
  auth.role = role;
  render(
    <MemoryRouter initialEntries={[`/cases${search}`]}>
      <CaseList />
      <LocationProbe />
    </MemoryRouter>,
  );
}

async function bodyRows(): Promise<HTMLElement[]> {
  const table = await screen.findByRole("table");
  return within(table).getAllByRole("row").slice(1);
}

async function rankColumn(): Promise<string[]> {
  return (await bodyRows()).map((row) => within(row).getAllByRole("cell")[0].textContent ?? "");
}

function lastCaseRequest(): Record<string, unknown> {
  const calls = vi.mocked(api.get).mock.calls.filter(([url]) => url === "/cases/");
  const options = calls.at(-1)?.[1] as { params: Record<string, unknown> };
  return options.params;
}

async function rowOf(title: string): Promise<HTMLElement> {
  const link = await screen.findByRole("link", { name: title });
  return link.closest("tr") as HTMLElement;
}

// Waits until both side requests have settled.
async function settle() {
  await waitFor(() => {
    const urls = vi.mocked(api.get).mock.calls.map(([url]) => url);
    expect(urls).toContain("/dashboard/today");
    expect(urls).toContain("/dashboard/summary");
  });
  await act(async () => {});
}

// Group, chips, search and the detailed filters sit behind "Filter".
async function openFilters() {
  const toggle = await screen.findByRole("button", { name: /^Filter( \(\d+\))?$/ });
  if (toggle.getAttribute("aria-expanded") !== "true") await userEvent.click(toggle);
}

describe("rank order", () => {
  it("lists ranked cases by rank as two digits and cases without rank last with –", async () => {
    server.cases = [
      ranked(3, 3),
      makeCase(9, { status: "Completed" }),
      ranked(1, 1, { classification: "Hoch" }),
      makeCase(8, { status: "Completed" }),
      ranked(2, 2, { classification: "Mittel" }),
    ];
    open();

    expect(await rankColumn()).toEqual(["01", "02", "03", "–", "–"]);

    const rows = await bodyRows();
    expect(within(rows[0]).getByRole("link", { name: "Firma 1 · Titel 1" }).getAttribute("href")).toBe(
      "/cases/1",
    );
    // Cases without rank keep the API order.
    expect(within(rows[3]).getByRole("link", { name: "Firma 9 · Titel 9" })).toBeTruthy();
    expect(within(rows[4]).getByRole("link", { name: "Firma 8 · Titel 8" })).toBeTruthy();
    expect(rows[3].textContent).toContain("Fall abgeschlossen");
    expect(rows[3].textContent).toContain("Keine – Fall abgeschlossen");
  });

  it("shows company · title, next date with its kind, next step and the Einstufung badge", async () => {
    server.cases = [
      ranked(1, 1, {
        company: "Nordwerk",
        title: "Kaufpreisforderung",
        classification: "Hoch",
        next_step: "Antwort vorbereiten",
        next_date: "2026-11-19",
        next_date_kind: "deadline",
      }),
      ranked(2, 2, { company: "Südwerk", title: "Leistungsabrechnung", classification: "Mittel" }),
    ];
    open();

    const nordwerk = await rowOf("Nordwerk · Kaufpreisforderung");
    // Date line as on p. 3: case number, then "<kind> am <date>".
    expect(within(nordwerk).getByText("CF-0001").parentElement?.textContent).toBe(
      "CF-0001 · Frist am 19.11.2026",
    );
    expect(nordwerk.textContent).not.toContain("Frist · 19.11.2026");
    expect(nordwerk.textContent).toContain("Antwort vorbereiten · Frist morgen");
    expect(within(nordwerk).getByText("Hoch").parentElement?.textContent).toBe("Einstufung Hoch");

    const suedwerk = await rowOf("Südwerk · Leistungsabrechnung");
    expect(suedwerk.textContent).toContain("Kein Termin hinterlegt");
    expect(suedwerk.textContent).toContain("Einstufung Mittel");
  });

  it("writes 'Wiedervorlage am' and 'Aufgabe am' in the date line", async () => {
    server.cases = [
      ranked(1, 1, { next_date: "2026-11-24", next_date_kind: "follow_up" }),
      ranked(2, 2, { next_date: "2026-11-25", next_date_kind: "task" }),
    ];
    open();
    expect(within(await rowOf("Firma 1 · Titel 1")).getByText("CF-0001").parentElement?.textContent).toBe(
      "CF-0001 · Wiedervorlage am 24.11.2026",
    );
    expect(within(await rowOf("Firma 2 · Titel 2")).getByText("CF-0002").parentElement?.textContent).toBe(
      "CF-0002 · Aufgabe am 25.11.2026",
    );
  });

  it("highlights the rows Heute wichtig shows (rank 1-3 and every Hoch case) without reordering", async () => {
    server.cases = [
      ranked(1, 1, { classification: "Hoch" }),
      ranked(2, 2, { classification: "Mittel" }),
      ranked(3, 3, { classification: "Geplant" }),
      ranked(4, 4, { classification: "Hoch" }),
      ranked(5, 5, { classification: "Im Blick" }),
      makeCase(6, { status: "Completed" }),
    ];
    open();
    const rows = await bodyRows();
    expect(await rankColumn()).toEqual(["01", "02", "03", "04", "05", "–"]);
    expect(rows.map((row) => row.getAttribute("data-emphasis"))).toEqual([
      "true", "true", "true", "true", "false", "false",
    ]);
    // Rank number in brand colour and bold title only for those rows.
    expect(within(rows[2]).getAllByRole("cell")[0].className).toContain("text-brand");
    expect(within(rows[4]).getAllByRole("cell")[0].className).toContain("text-muted");
    expect(within(rows[2]).getByRole("link", { name: "Firma 3 · Titel 3" }).className).toContain("font-semibold");
    expect(within(rows[4]).getByRole("link", { name: "Firma 5 · Titel 5" }).className).toContain("font-normal");
  });

  it("frames only the row ranked 01 and gives it the brand bar", async () => {
    server.cases = [ranked(2, 2), ranked(1, 1), makeCase(3, { status: "Completed" })];
    open();
    const rows = await bodyRows();
    expect(rows.map((row) => row.getAttribute("data-top"))).toEqual(["true", null, null]);
    expect(within(rows[0]).getAllByRole("cell")[0].className).toContain("border-l-brand");
    expect(within(rows[1]).getAllByRole("cell")[0].className).not.toContain("border-l-brand");
  });

  it("shows the case number at the start of the date line in the Vorgang column, also for cases without rank", async () => {
    server.cases = [
      ranked(2, 1, { company: "Südwerk", title: "Leistungsabrechnung", classification: "Mittel" }),
      makeCase(12, { status: "Completed" }),
    ];
    open();

    const suedwerk = await rowOf("Südwerk · Leistungsabrechnung");
    const vorgang = within(suedwerk).getAllByRole("cell")[1];
    expect(within(vorgang).getByText("CF-0002")).toBeTruthy();
    expect(within(await rowOf("Firma 12 · Titel 12")).getByText("CF-0012")).toBeTruthy();
  });

  it("shows ranks above 99 unchanged", async () => {
    server.cases = [ranked(1, 104)];
    open();
    expect(await rankColumn()).toEqual(["104"]);
  });
});

describe("header", () => {
  it("names the page 'Alle N Vorgänge' with the kicker and keeps the subline", async () => {
    server.cases = [ranked(1, 1), ranked(2, 2), makeCase(3, { status: "Completed" })];
    open();
    expect(await screen.findByRole("heading", { level: 1, name: "Alle 3 Vorgänge" })).toBeTruthy();
    expect(screen.getByText("Meine Fälle / Gesamtübersicht")).toBeTruthy();
    expect(
      await screen.findByText(
        "Erst die Auswahl öffnet eine Fallübersicht. Reihenfolge nach Handlungsbedarf.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/3 Vorgänge ·/)).toBeNull();
  });

  it("names the page 'Alle Vorgänge' without a number while loading", () => {
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}));
    open();
    expect(screen.getByRole("heading", { level: 1, name: "Alle Vorgänge" })).toBeTruthy();
  });

  it("leaves out the order note in the subline under another sort", async () => {
    server.cases = [ranked(1, 1)];
    open("?sort=caseAsc");
    expect(await screen.findByText("Erst die Auswahl öffnet eine Fallübersicht.")).toBeTruthy();
    expect(screen.queryByText(/Reihenfolge nach Handlungsbedarf/)).toBeNull();
  });

  it.each<[UserRole, boolean]>([
    ["Manager", true],
    ["User", true],
    ["Viewer", false],
    ["Shareholder", false],
  ])("Fall anlegen for the role %s: shown = %s", async (role, shown) => {
    open("", role);
    await screen.findByText("Keine Fälle gefunden");
    expect(screen.queryByRole("link", { name: "+ Fall anlegen" }) !== null).toBe(shown);
  });
});

describe("quick filters", () => {
  it.each([
    ["Überfällig", "overdue", "true", true],
    ["Hohes Risiko", "risk", "High", "High"],
    ["Ohne Zuständigkeit", "missing_owner", "true", true],
    ["Maßnahme fehlt", "missing_next_action", "true", true],
  ] as const)("%s switches ?%s on and off and keeps other parameters", async (label, param, value, sent) => {
    open("?search=abc");
    await openFilters();
    const chip = await screen.findByRole("button", { name: label });
    expect(chip.getAttribute("aria-pressed")).toBe("false");

    await userEvent.click(chip);

    expect(params().get(param)).toBe(value);
    expect(params().get("search")).toBe("abc");
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(lastCaseRequest()[param]).toBe(sent));

    await userEvent.click(chip);

    expect(params().has(param)).toBe(false);
    expect(params().get("search")).toBe("abc");
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    await waitFor(() => expect(lastCaseRequest()[param]).toBeUndefined());
  });

  it("shows a chip as pressed when its parameter is in the URL and combines chips", async () => {
    open("?overdue=true");
    await openFilters();
    expect((await screen.findByRole("button", { name: "Überfällig" })).getAttribute("aria-pressed")).toBe(
      "true",
    );

    await userEvent.click(screen.getByRole("button", { name: "Maßnahme fehlt" }));

    expect(params().get("overdue")).toBe("true");
    expect(params().get("missing_next_action")).toBe("true");
    expect(screen.getByText("Überfällige Fristen · Ohne nächste Maßnahme")).toBeTruthy();
  });
});

describe("existing filters", () => {
  it("keeps the detailed filters behind a closed Filter button", async () => {
    open();
    const toggle = await screen.findByRole("button", { name: "Filter" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("combobox", { name: "Status" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Sortierung" })).toBeNull();

    await userEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("combobox", { name: "Status" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Risiko" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Sortierung" })).toBeTruthy();
  });

  it("applies search, status and risk with Suchen", async () => {
    open();
    await userEvent.click(await screen.findByRole("button", { name: "Filter" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Status" }), "Waiting");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Risiko" }), "Medium");
    await userEvent.type(screen.getByPlaceholderText(/^Fallnummer, Titel/), "Nordwerk");
    await userEvent.click(screen.getByRole("button", { name: "Suchen" }));

    expect(params().get("status")).toBe("Waiting");
    expect(params().get("risk")).toBe("Medium");
    expect(params().get("search")).toBe("Nordwerk");
    await waitFor(() =>
      expect(lastCaseRequest()).toEqual(
        expect.objectContaining({ status: "Waiting", risk: "Medium", search: "Nordwerk" }),
      ),
    );
  });

  it("sets status_group with Offen and clears the management filters", async () => {
    open("?overdue=true&missing_owner=true&search=x");
    await openFilters();
    await userEvent.click(await screen.findByRole("button", { name: "Offen" }));

    expect(params().get("status_group")).toBe("open");
    expect(params().has("overdue")).toBe(false);
    expect(params().has("missing_owner")).toBe(false);
    expect(params().get("search")).toBe("x");
    await waitFor(() => expect(lastCaseRequest().status_group).toBe("open"));

    await userEvent.click(screen.getByRole("button", { name: "Abgeschlossen" }));
    expect(params().get("status_group")).toBe("completed");

    await userEvent.click(screen.getByRole("button", { name: "Alle" }));
    expect(params().has("status_group")).toBe(false);
  });

  it("counts every active filter and clears everything with Zurücksetzen", async () => {
    open("?status=New&risk=Low&sort=caseAsc&search=x&overdue=true");
    const toggle = await screen.findByRole("button", { name: "Filter (5)" });
    await userEvent.click(toggle);

    await userEvent.click(screen.getByRole("button", { name: "Zurücksetzen" }));

    expect(screen.getByTestId("location").textContent).toBe("");
    expect((screen.getByRole("combobox", { name: "Sortierung" }) as HTMLSelectElement).value).toBe(
      "priority",
    );
    expect((screen.getByPlaceholderText(/^Fallnummer, Titel/) as HTMLInputElement).value).toBe("");
  });

  it("writes the sort to the URL and reorders the rows", async () => {
    server.cases = [ranked(2, 1), ranked(3, 2), ranked(1, 3)];
    open();
    expect(await rankColumn()).toEqual(["01", "02", "03"]);

    await userEvent.click(screen.getByRole("button", { name: "Filter" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sortierung" }), "caseAsc");

    expect(params().get("sort")).toBe("caseAsc");
    const titles = (await bodyRows()).map((row) => within(row).getAllByRole("link")[0].textContent);
    expect(titles).toEqual(["Firma 1 · Titel 1", "Firma 2 · Titel 2", "Firma 3 · Titel 3"]);
    expect(screen.queryByText(/Reihenfolge nach Handlungsbedarf/)).toBeNull();
  });

  it("sorts by priority by default and ignores an unknown sort value", async () => {
    server.cases = [ranked(5, 2), ranked(9, 1)];
    open("?sort=unbekannt");
    expect(await rankColumn()).toEqual(["01", "02"]);
    await userEvent.click(screen.getByRole("button", { name: /^Filter/ }));
    expect((screen.getByRole("combobox", { name: "Sortierung" }) as HTMLSelectElement).value).toBe(
      "priority",
    );
  });

  it("shows the banner for URL filters and removes them with Filter entfernen", async () => {
    open("?upcoming=true&risk=High");
    expect(await screen.findByText("Anstehende Fristen · Hohes Risiko")).toBeTruthy();
    await openFilters();
    expect(screen.getByRole("button", { name: "Hohes Risiko" }).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() =>
      expect(lastCaseRequest()).toEqual(expect.objectContaining({ upcoming: true, risk: "High" })),
    );

    await userEvent.click(screen.getByRole("button", { name: "Filter entfernen" }));

    expect(screen.getByTestId("location").textContent).toBe("");
    expect(screen.queryByText(/Aktiver Management-Filter/)).toBeNull();
  });
});

describe("default view: list only, filters behind the Filter button", () => {
  it("hides group buttons, quick-filter chips and the search box until Filter is opened", async () => {
    server.cases = [ranked(1, 1)];
    open();
    await rowOf("Firma 1 · Titel 1");

    const toggle = screen.getByRole("button", { name: "Filter" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    for (const name of ["Alle", "Offen", "Abgeschlossen", "Überfällig", "Hohes Risiko", "Ohne Zuständigkeit", "Maßnahme fehlt", "Suchen"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByRole("textbox", { name: "Vorgänge durchsuchen" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Schnellfilter" })).toBeNull();
    // The review line and "+ Fall anlegen" stay outside.
    expect(screen.getByRole("link", { name: "+ Fall anlegen" })).toBeTruthy();

    await userEvent.click(toggle);

    expect(screen.getByRole("group", { name: "Schnellfilter" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Offen" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Vorgänge durchsuchen" })).toBeTruthy();
  });

  it.each([
    ["?overdue=true&search=abc", "Filter (2)"],
    ["?status_group=open&missing_owner=true&missing_next_action=true", "Filter (3)"],
    ["?risk=High", "Filter (1)"],
    ["?upcoming=true", "Filter (1)"],
    ["", "Filter"],
  ])("counts the active filters of %s on the button", async (search, label) => {
    open(search);
    expect(await screen.findByRole("button", { name: label })).toBeTruthy();
  });

  it("shows the search term in the banner, since the search box is hidden", async () => {
    open("?search=Nordwerk&overdue=true");
    expect(await screen.findByText("Überfällige Fristen · Suche: „Nordwerk“")).toBeTruthy();
    await waitFor(() =>
      expect(lastCaseRequest()).toEqual(expect.objectContaining({ search: "Nordwerk", overdue: true })),
    );
  });

  it("a chip behind the button still sets its URL parameter and request, and raises the count", async () => {
    open("?search=abc");
    await openFilters();
    await userEvent.click(screen.getByRole("button", { name: "Ohne Zuständigkeit" }));

    expect(params().get("missing_owner")).toBe("true");
    expect(params().get("search")).toBe("abc");
    await waitFor(() => expect(lastCaseRequest().missing_owner).toBe(true));
    expect(screen.getByRole("button", { name: "Filter (2)" }).getAttribute("aria-expanded")).toBe("true");
  });
});

describe("compact rows with long texts", () => {
  const LONG_STEP = `Stellungnahme vorbereiten. ${"Weitere Einzelheiten zum Vorgehen. ".repeat(20)}Ende.`;
  const LONG_COMPANY = "Nordwerk Maschinen- und Anlagenbau Gesellschaft mit beschränkter Haftung & Co. KG";

  it("cuts the title and next step to one line and keeps the full text in a title attribute", async () => {
    server.cases = [
      ranked(1, 1, {
        company: LONG_COMPANY,
        title: "Kaufpreisforderung",
        next_step: LONG_STEP,
        classification: "Hoch",
      }),
    ];
    open();

    const fullTitle = `${LONG_COMPANY} · Kaufpreisforderung`;
    const link = await screen.findByRole("link", { name: fullTitle });
    expect(link.getAttribute("title")).toBe(fullTitle);
    expect(link.className).toContain("truncate");

    const step = within(link.closest("tr") as HTMLElement).getByText(LONG_STEP);
    expect(step.getAttribute("title")).toBe(LONG_STEP);
    expect(step.className).toContain("truncate");
  });

  it("keeps the overdue marker outside the cut step text", async () => {
    server.today = "2026-11-26";
    server.cases = [
      ranked(1, 1, {
        company: "Nordwerk",
        title: "A",
        next_step: LONG_STEP,
        next_date: "2026-11-20",
        next_date_kind: "task",
      }),
    ];
    open();

    const row = await rowOf("Nordwerk · A");
    const marker = await within(row).findByText("überfällig");
    const step = within(row).getByText(LONG_STEP);
    expect(step.contains(marker)).toBe(false);
    const suffix = marker.parentElement as HTMLElement;
    expect(suffix.className).toContain("shrink-0");
    expect(suffix.className).not.toContain("truncate");
  });
});

describe("overdue uses the server date", () => {
  function useBrowserClock(iso: string) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(iso));
  }

  it("marks a deadline overdue by the server date although the browser's UTC date is a day behind", async () => {
    useBrowserClock("2026-11-26T23:30:00Z"); // 00:30 on 27.11. in Berlin
    server.today = "2026-11-27";
    server.cases = [
      ranked(1, 1, {
        company: "Nordwerk",
        title: "A",
        classification: "Hoch",
        primary_deadline: "2026-11-26",
        next_date: "2026-11-26",
        next_date_kind: "deadline",
      }),
    ];
    open();

    const row = await rowOf("Nordwerk · A");
    expect(await within(row).findByText("überfällig")).toBeTruthy();
  });

  it("does not mark a future deadline although the browser clock is later", async () => {
    useBrowserClock("2026-12-31T12:00:00Z");
    server.today = "2026-11-26";
    server.cases = [
      ranked(1, 1, {
        company: "Nordwerk",
        title: "A",
        primary_deadline: "2026-11-30",
        next_date: "2026-11-30",
        next_date_kind: "deadline",
      }),
      ranked(2, 2, {
        company: "Kontrolle",
        title: "B",
        next_date: "2026-11-26",
        next_date_kind: "task",
        next_step: "Heute erledigen",
      }),
    ];
    open();

    // The server date has arrived once "heute" is shown.
    const control = await rowOf("Kontrolle · B");
    expect(await within(control).findByText("· Aufgabe heute")).toBeTruthy();
    expect(within(control).getByText("Heute erledigen")).toBeTruthy();
    expect(within(await rowOf("Nordwerk · A")).queryByText("überfällig")).toBeNull();
  });

  it("marks an overdue task but not a past follow-up date", async () => {
    server.today = "2026-11-26";
    server.cases = [
      ranked(1, 1, { company: "Aufgabe", title: "A", next_date: "2026-11-20", next_date_kind: "task" }),
      ranked(2, 2, { company: "Wiedervorlage", title: "B", next_date: "2026-11-20", next_date_kind: "follow_up" }),
    ];
    open();

    expect(await within(await rowOf("Aufgabe · A")).findByText("überfällig")).toBeTruthy();
    expect(within(await rowOf("Wiedervorlage · B")).queryByText("überfällig")).toBeNull();
  });

  it("marks nothing when the server date cannot be loaded", async () => {
    server.today = null;
    server.cases = [
      ranked(1, 1, {
        company: "Nordwerk",
        title: "A",
        primary_deadline: "2000-01-01",
        next_date: "2000-01-01",
        next_date_kind: "deadline",
      }),
    ];
    open();
    await settle();

    expect(within(await rowOf("Nordwerk · A")).queryByText("überfällig")).toBeNull();
    expect(api.get).toHaveBeenCalledWith("/dashboard/today", { params: { limit: 1 } });
  });
});

describe("suggestions waiting for review", () => {
  function reviewLine() {
    return screen.queryByText(/zur Prüfung/);
  }

  it("is hidden when nothing waits for review", async () => {
    open();
    await settle();
    expect(reviewLine()).toBeNull();
  });

  it("shows the sum of AI suggestions and management summaries", async () => {
    server.summary = { pending_ai_suggestions: 2, pending_management_summaries: 1 };
    open();
    const line = await screen.findByText(/zur Prüfung/);
    expect(line.textContent).toBe(
      "3 Vorschläge zur Prüfung (KI-Vorschläge und Management-Zusammenfassungen)",
    );
  });

  it("uses the singular for one item", async () => {
    server.summary = { pending_ai_suggestions: 0, pending_management_summaries: 1 };
    open();
    expect((await screen.findByText(/zur Prüfung/)).textContent).toMatch(/^1 Vorschlag zur Prüfung/);
  });

  it("is hidden when the summary cannot be loaded", async () => {
    server.summary = null;
    server.cases = [ranked(1, 1)];
    open();
    await settle();
    expect(await rankColumn()).toEqual(["01"]);
    expect(reviewLine()).toBeNull();
  });
});

// The list used to show "Serverstatus: 500", "Das Backend konnte nicht
// erreicht werden." or the raw backend detail, with no way to retry.
describe("load failure", () => {
  const DEVELOPER_TEXT = /Backend|Server|Route|Status|\b\d{3}\b|Error|unexpected|\/cases/i;

  function failCases(error: unknown) {
    const fallback = vi.mocked(api.get).getMockImplementation()!;
    vi.mocked(api.get).mockImplementation(async (url: string, ...rest: unknown[]) => {
      if (url === "/cases/") throw error;
      return fallback(url, ...(rest as []));
    });
    return fallback;
  }

  function axiosError(status?: number, detail?: string) {
    return Object.assign(new Error(status ? `Request failed with status code ${status}` : "Network Error"), {
      isAxiosError: true,
      response: status ? { status, data: detail ? { detail } : {} } : undefined,
    });
  }

  it.each([
    ["a server error with a detail", axiosError(500, "Route /cases/ raised KeyError")],
    ["a server error without detail", axiosError(502)],
    ["no response", axiosError()],
    ["a non-HTTP error", new Error("unexpected")],
  ])("shows a German note with retry for %s", async (_name, error) => {
    failCases(error);
    open();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Die Fälle konnten nicht geladen werden.");
    expect(within(alert).getByRole("button", { name: "Erneut versuchen" })).toBeTruthy();
    expect(alert.textContent!.replace("Erneut versuchen", "")).not.toMatch(DEVELOPER_TEXT);
    expect(screen.queryByText("Keine Fälle gefunden")).toBeNull();
  });

  it("keeps the session text for 401", async () => {
    failCases(axiosError(401, "Not authenticated"));
    open();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Ihre Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.");
    expect(alert.textContent).not.toContain("Not authenticated");
  });

  it("loads the cases again with Erneut versuchen", async () => {
    server.cases = [ranked(1, 1)];
    const fallback = failCases(axiosError(500));
    open();
    const retry = await screen.findByRole("button", { name: "Erneut versuchen" });
    vi.mocked(api.get).mockImplementation(fallback);
    await userEvent.click(retry);
    expect(await rankColumn()).toEqual(["01"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
