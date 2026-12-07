import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";

import { api } from "../src/api";
import {
  FolderIcon,
  LayersIcon,
  PAGE_FOLDER_ICON_SIZE,
  PAGE_LAYERS_ICON_SIZE,
} from "../src/components/shell/ShellIcons";
import TodayPage, { greetingFor, isDashboardTodayData } from "../src/pages/TodayPage";
import type {
  DashboardTodayData,
  RankedCaseItem,
  RankingClass,
  RankingDateKind,
} from "../src/types/dashboard";
import type { UserRole } from "../src/types";
import { daysBetween, formatApiDate } from "../src/utils/apiDate";

vi.mock("../src/api", () => ({ api: { get: vi.fn() } }));

const auth = vi.hoisted(() => ({ role: "User" as string }));
vi.mock("../src/AuthContext", () => ({
  useAuth: () => ({
    user: { id: 1, full_name: "Anna Kern", email: "a@example.test", role: auth.role },
    loading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

function item(
  case_id: number,
  company: string,
  title: string,
  classification: RankingClass,
  next_date: string | null = null,
  next_date_kind: RankingDateKind | null = null,
  extra: Partial<RankedCaseItem> = {},
): RankedCaseItem {
  return {
    case_id, title, company, responsible_person: "Anna Kern", rank: case_id,
    classification, classification_reasons: [], next_step: "Nächsten Schritt prüfen",
    next_date, next_date_kind, ...extra,
  };
}

// The simulation's example list (docs/plan.md, "Provisional ranking rule").
const simulation: RankedCaseItem[] = [
  item(1, "Nordwerk", "Kaufpreisforderung", "Hoch", "2026-11-19", "deadline", {
    next_step: "Antwort vorbereiten", classification_reasons: ["Frist morgen"],
  }),
  item(2, "Südwerk", "Leistungsabrechnung", "Mittel", null, null, {
    next_step: "Neuen Eingang prüfen", classification_reasons: ["Neuer Eingang (1 Dokument)"],
  }),
  item(3, "Westpark", "Vertragsverlängerung", "Im Blick", "2026-11-24", "follow_up", {
    next_step: "Im Blick behalten",
  }),
  item(4, "Rheinwerk", "Mietsache", "Im Blick", "2026-11-25", "follow_up"),
  item(5, "Altstadt", "A", "Geplant", "2026-11-26", "deadline"),
  item(6, "Komet", "B", "Geplant", "2026-11-28", "deadline"),
  item(7, "Bergland", "C", "Geplant", "2026-12-01", "deadline"),
  item(8, "Elbtor", "D", "Geplant", "2026-12-03", "task"),
  item(9, "Weitblick", "E", "Geplant", "2026-12-05", "deadline"),
  item(10, "Hafenblick", "F", "Geplant", "2026-12-07", "deadline"),
];

function response(items: RankedCaseItem[], total = items.length, today = "2026-11-18"): DashboardTodayData {
  return { today, timezone: "Europe/Berlin", total_open_cases: total, items };
}

function mockToday(data: DashboardTodayData) {
  vi.mocked(api.get).mockResolvedValue({ data });
}

function open(role: UserRole = "User") {
  auth.role = role;
  render(<MemoryRouter><TodayPage /></MemoryRouter>);
}

function CaseStub() {
  return <p>Fallseite {useParams().id}</p>;
}

// Heute wichtig at "/" with a stand-in case page, to see whether a click navigates.
function renderWithCaseRoute() {
  auth.role = "User";
  render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<TodayPage />} />
        <Route path="/cases/:id" element={<CaseStub />} />
      </Routes>
    </MemoryRouter>,
  );
}

async function rows() {
  const list = await screen.findByRole("list");
  return within(list).getAllByRole("listitem");
}

function rowTitles(items: HTMLElement[]) {
  return items.map((row) =>
    within(row).getByRole("heading", { level: 3 }).textContent?.replace(/^Einstufung [^:]+: /, ""),
  );
}

// Colour token of the classification dot in a card: "bg-warning" -> "warning".
function dotTone(row: HTMLElement) {
  const dot = row.querySelector('span.rounded-full[aria-hidden="true"]');
  return dot?.className.match(/\bbg-([a-z-]+)/)?.[1];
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

describe("Heute wichtig", () => {
  it("shows the top rows in API order with the counter", async () => {
    mockToday(response(simulation));
    open();

    expect(rowTitles(await rows())).toEqual([
      "Nordwerk · Kaufpreisforderung",
      "Südwerk · Leistungsabrechnung",
      "Westpark · Vertragsverlängerung",
    ]);
    expect(screen.getByText("3 von 10 · nach Handlungsbedarf priorisiert")).toBeTruthy();
    expect(screen.getByText(/^10 offene Fälle\./)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Heute wichtig" })).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith("/dashboard/today", { params: { limit: 100 } });
  });

  it("shows every Hoch case even when there are more than three", async () => {
    const items = [
      ...[1, 2, 3, 4, 5].map((id) => item(id, `Hoch${id}`, "Fall", "Hoch", "2026-11-18", "deadline")),
      item(6, "Mittel6", "Fall", "Mittel"),
      item(7, "Mittel7", "Fall", "Mittel"),
    ];
    mockToday(response(items, 9));
    open();

    expect(rowTitles(await rows())).toEqual([1, 2, 3, 4, 5].map((id) => `Hoch${id} · Fall`));
    expect(screen.getByText("5 von 9 · nach Handlungsbedarf priorisiert")).toBeTruthy();
    expect(screen.getByText("4 weitere Vorgänge vorhanden")).toBeTruthy();
  });

  it("links 'Alle M anzeigen' to the case list", async () => {
    mockToday(response(simulation));
    open();

    await rows();
    expect(screen.getByText("7 weitere Vorgänge vorhanden")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Alle 10 anzeigen/ }).getAttribute("href")).toBe("/cases");
  });

  it("labels every button 'Fall öffnen'; rows 2 and later keep the lighter style", async () => {
    mockToday(response(simulation));
    open();

    const links = (await rows()).map((row) => within(row).getByRole("link"));
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["Fall öffnen", "/cases/1"],
      ["Fall öffnen", "/cases/2"],
      ["Fall öffnen", "/cases/3"],
    ]);
    expect(screen.queryByText("Fallvorschau")).toBeNull();
    const background = (link: HTMLElement) => link.className.match(/\bbg-(brand(?:-soft)?)\b/)?.[1];
    expect(links.map(background)).toEqual(["brand", "brand-soft", "brand-soft"]);
    // Each button names its case through the card title.
    expect(links[1].getAttribute("aria-describedby")).toBe(
      within((await rows())[1]).getByRole("heading", { level: 3 }).id,
    );
  });

  it("opens the full case from 'Fall öffnen' on a later row", async () => {
    mockToday(response(simulation));
    renderWithCaseRoute();

    await userEvent.click(within((await rows())[1]).getByRole("link", { name: "Fall öffnen" }));
    expect(await screen.findByText("Fallseite 2")).toBeTruthy();
  });

  it("takes today from the API, not from the browser clock", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-01T09:00:00Z"));
    mockToday(response(simulation, 10, "2026-11-18"));
    open();

    const [first, , third] = await rows();
    expect(within(first).getByText("Frist morgen · 19.11.2026")).toBeTruthy();
    expect(within(third).getByText("Wiedervorlage · 24.11.2026")).toBeTruthy();
  });

  it("marks overdue and same-day dates against the API date", async () => {
    mockToday(response([
      item(1, "Alt", "Fall", "Hoch", "2026-11-10", "task"),
      item(2, "Heute", "Fall", "Hoch", "2026-11-18", "deadline"),
      item(3, "Ohne", "Fall", "Mittel"),
    ]));
    open();

    const [first, second, third] = await rows();
    expect(within(first).getByText("Aufgabe überfällig · 10.11.2026")).toBeTruthy();
    expect(within(second).getByText("Frist heute · 18.11.2026")).toBeTruthy();
    expect(within(third).getByText("Kein Termin hinterlegt")).toBeTruthy();
  });

  it("puts the reasons into the title attribute of the date line instead of showing them", async () => {
    mockToday(response(simulation));
    open();

    const [first, second, third] = await rows();
    const firstLine = within(first).getByText("Frist morgen · 19.11.2026");
    expect(firstLine.getAttribute("title")).toBe("Hoch: Frist morgen");
    expect(within(second).getByText("Kein Termin hinterlegt").getAttribute("title"))
      .toBe("Mittel: Neuer Eingang (1 Dokument)");
    // Without reasons, the title repeats the (possibly cut) line.
    expect(within(third).getByText("Wiedervorlage · 24.11.2026").getAttribute("title"))
      .toBe("Wiedervorlage · 24.11.2026");

    // The middle column shows one line only; the reasons are hidden text for screen readers.
    const middle = firstLine.parentElement!;
    const visible = Array.from(middle.children).filter((child) => !child.classList.contains("sr-only"));
    expect(visible).toEqual([firstLine]);
    const hidden = within(first).getByText("Hoch: Frist morgen");
    expect(hidden.className).toBe("sr-only");
    expect(within(first).getByText("Einstufung Hoch:")).toBeTruthy();
  });

  it("does not show the case number on the cards", async () => {
    mockToday(response(simulation));
    open();

    const cards = await rows();
    for (const card of cards) {
      expect(card.textContent).not.toMatch(/CF-\d{4}/);
    }
    expect(rowTitles(cards)[0]).toBe("Nordwerk · Kaufpreisforderung");
  });

  it("colours the dot like the Alle Vorgänge badge (Hoch red, Mittel amber, Im Blick blue, Geplant grey)", async () => {
    mockToday(response(simulation));
    open();
    expect((await rows()).map(dotTone)).toEqual(["danger", "warning", "brand"]);

    cleanup();
    mockToday(response(simulation.slice(4), 6));
    open();
    expect((await rows()).map(dotTone)).toEqual(["muted", "muted", "muted"]);
  });

  it("shows an error with a retry button that loads again", async () => {
    vi.mocked(api.get)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ data: response(simulation) });
    open();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Heute wichtig konnte nicht geladen werden.");
    await userEvent.click(within(alert).getByRole("button", { name: "Erneut versuchen" }));

    expect(rowTitles(await rows())[0]).toBe("Nordwerk · Kaufpreisforderung");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it("shows a loading state", async () => {
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}));
    open();
    expect(screen.getByRole("status").textContent).toContain("Heute wichtig wird geladen");
  });

  it("shows the empty state when there are no open cases", async () => {
    mockToday(response([], 0));
    open();

    expect((await screen.findAllByText("Keine offenen Fälle.")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText(/nach Handlungsbedarf priorisiert/)).toBeNull();
    expect(screen.queryByText(/weitere Vorgänge? vorhanden/)).toBeNull();
    expect(screen.getByRole("link", { name: "Mehrfach-Upload" })).toBeTruthy();
  });

  it("notes when every open case is only Geplant", async () => {
    mockToday(response(simulation.slice(4).map((entry) => ({ ...entry })), 6));
    open();

    expect(rowTitles(await rows())).toHaveLength(3);
    expect(screen.getByText(/alle offenen Fälle sind eingeplant/)).toBeTruthy();
    expect(screen.getByText("3 weitere Vorgänge vorhanden")).toBeTruthy();
  });

  it("does not show the Geplant note when a case needs action", async () => {
    mockToday(response(simulation));
    open();
    await rows();
    expect(screen.queryByText(/alle offenen Fälle sind eingeplant/)).toBeNull();
  });

  it("links 'Unterlagen hinzufügen' to the existing upload for editors only", async () => {
    mockToday(response(simulation));
    open("User");
    await rows();
    expect(screen.getByRole("link", { name: "Mehrfach-Upload" }).getAttribute("href"))
      .toBe("/documents?upload=1");
    cleanup();

    open("Viewer");
    await rows();
    expect(screen.queryByRole("link", { name: "Mehrfach-Upload" })).toBeNull();
  });

  it("does not show the KPI cards or the worklist", async () => {
    mockToday(response(simulation));
    open();
    await rows();
    expect(screen.queryByText("Kritisch")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Priorisierte Maßnahmen" })).toBeNull();
    expect(api.get).toHaveBeenCalledTimes(1);
  });
});

describe("long texts from real data", () => {
  const LONG_STEP = Array.from(
    { length: 12 },
    (_, line) => `Zeile ${line + 1}: Schriftsatz prüfen, Fristen abgleichen und Mandanten informieren.`,
  ).join("\n");
  const LONG_COMPANY = "Nordwerk Maschinen- und Anlagenbau Gesellschaft mit beschränkter Haftung & Co. KG";

  it("cuts the title to one line; the next step is only in its title attribute and hidden text", async () => {
    mockToday(response([
      item(1, LONG_COMPANY, "Kaufpreisforderung aus Liefervertrag", "Hoch", "2026-11-19", "deadline", {
        next_step: LONG_STEP,
      }),
    ]));
    open();

    const [row] = await rows();
    const fullTitle = `${LONG_COMPANY} · Kaufpreisforderung aus Liefervertrag`;
    const heading = within(row).getByRole("heading", { level: 3 });
    expect(heading.textContent).toBe(`Einstufung Hoch: ${fullTitle}`);
    expect(heading.getAttribute("title")).toBe(`${fullTitle} – Nächster Schritt: ${LONG_STEP}`);
    expect(heading.className).toContain("truncate");
    expect(heading.className).not.toContain("line-clamp");

    // No visible step line: the only element with the step is screen-reader text.
    const withStep = Array.from(row.querySelectorAll("*")).filter(
      (element) => element.children.length === 0 && element.textContent?.includes("Zeile 1:"),
    );
    expect(withStep).toHaveLength(1);
    expect(withStep[0].className).toBe("sr-only");
    expect(withStep[0].textContent).toBe(`Nächster Schritt: ${LONG_STEP}`);
  });

  it("shows only 'Firma · Titel' in the title attribute when no step is set", async () => {
    mockToday(response([item(1, "Nordwerk", "A", "Hoch", null, null, { next_step: null })]));
    open();

    const [row] = await rows();
    expect(within(row).getByRole("heading", { level: 3 }).getAttribute("title")).toBe("Nordwerk · A");
    expect(row.textContent).not.toContain("Nächste Maßnahme festlegen");
    expect(row.textContent).not.toContain("Nächster Schritt");
  });

  it("shows no visible next-step line on any card", async () => {
    mockToday(response(simulation));
    open();

    const cards = await rows();
    for (const [index, step] of ["Antwort vorbereiten", "Neuen Eingang prüfen", "Im Blick behalten"].entries()) {
      const hidden = within(cards[index]).getByText(`Nächster Schritt: ${step}`);
      expect(hidden.className).toBe("sr-only");
      expect(within(cards[index]).queryByText(step)).toBeNull();
    }
  });

  it("cuts the date line to one line and keeps all reasons in its title attribute", async () => {
    const reasons = ["Frist morgen", "Neuer Eingang (3 Dokumente)", "Aufgabe überfällig", "Hohes Risiko bestätigt"];
    mockToday(response([
      item(1, "Nordwerk", "A", "Hoch", "2026-11-19", "deadline", { classification_reasons: reasons }),
    ]));
    open();

    const line = within((await rows())[0]).getByText("Frist morgen · 19.11.2026");
    expect(line.getAttribute("title")).toBe(`Hoch: ${reasons.join(" · ")}`);
    expect(line.className).toContain("truncate");
  });
});

describe("+ Fall anlegen", () => {
  it.each<[UserRole, boolean]>([
    ["Manager", true],
    ["User", true],
    ["Viewer", false],
    ["Shareholder", false],
  ])("for the role %s: shown = %s", async (role, shown) => {
    mockToday(response(simulation));
    open(role);
    await rows();

    const link = screen.queryByRole("link", { name: "+ Fall anlegen" });
    expect(link !== null).toBe(shown);
    if (link) expect(link.getAttribute("href")).toBe("/cases/new");
  });

  it("sits at the top right in one row with the greeting, in the Alle Vorgänge style", async () => {
    mockToday(response(simulation));
    open("Manager");
    await rows();

    const link = screen.getByRole("link", { name: "+ Fall anlegen" });
    const greeting = screen.getByRole("heading", { level: 1 });
    const row = link.parentElement;
    expect(greeting.parentElement).toBe(row);
    expect(row?.lastElementChild).toBe(link);
    expect(row?.className).toContain("justify-between");
    expect(row?.className).toContain("items-center");
    expect(row?.closest("header")).not.toBeNull();
    expect(link.className).toBe(
      "shrink-0 rounded-control bg-brand px-5 py-3 text-sm font-semibold text-white hover:bg-brand/90",
    );
  });

  it("is shown when there are no open cases", async () => {
    mockToday(response([], 0));
    open("User");

    expect((await screen.findAllByText("Keine offenen Fälle.")).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "+ Fall anlegen" }).getAttribute("href")).toBe("/cases/new");
  });
});

describe("no 'Mehr anzeigen' on the cards", () => {
  const LONG_STEP = "LANG: Schriftsatz prüfen, Fristen abgleichen, Mandanten informieren und Akte ergänzen.";

  // jsdom does no layout: stub the heights so that the long step overflows
  // its box, as it would in the browser.
  beforeEach(() => {
    vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => 24);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
      return this.textContent?.startsWith("LANG") ? 120 : 24;
    });
  });

  it("shows no button on a card, even when the step is cut off", async () => {
    mockToday(response([
      item(1, "Nordwerk", "A", "Hoch", "2026-11-19", "deadline", { next_step: LONG_STEP }),
      item(2, "Südwerk", "B", "Mittel", null, null, { next_step: "Kurz" }),
    ]));
    open();

    const cards = await rows();
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    for (const card of cards) {
      expect(within(card).queryByRole("button")).toBeNull();
    }
    expect(screen.queryByText("Mehr anzeigen")).toBeNull();
    expect(screen.queryByText("Weniger anzeigen")).toBeNull();
  });
});

describe("layout", () => {
  it("fills the width next to the sidebar with the 29 px gutter on both sides", async () => {
    mockToday(response(simulation));
    open();

    await rows();
    const root = screen.getByRole("heading", { level: 1 }).closest("header")?.parentElement;
    expect(root?.className).not.toContain("mx-auto");
    expect(root?.className).not.toMatch(/\bmax-w-/);
    expect(root?.className).toContain("xl:px-page-gutter");
  });
});

describe("header lines and icons", () => {
  it("shows 'Heute wichtig / Stand' with the API date above the greeting and the hint below the subline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-01T09:00:00Z"));
    mockToday(response(simulation, 10, "2026-11-30"));
    open();
    await rows();

    const kicker = screen.getByText("Heute wichtig / Stand: 30.11.2026");
    const greeting = screen.getByRole("heading", { level: 1 });
    expect(kicker.compareDocumentPosition(greeting) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const subline = screen.getByText(/^10 offene Fälle\./);
    const hint = screen.getByText("Wählen Sie einen Vorgang aus oder öffnen Sie die Liste aller Fälle.");
    expect(subline.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("does not show the hint when there are no open cases", async () => {
    mockToday(response([], 0));
    open();
    await screen.findByText("Heute wichtig / Stand: 18.11.2026");
    expect(screen.queryByText(/Wählen Sie einen Vorgang aus/)).toBeNull();
  });

  it("shows the layers icon on 'weitere Vorgänge' and the folder icon on 'Unterlagen hinzufügen'", async () => {
    const layers = render(
      <LayersIcon size={PAGE_LAYERS_ICON_SIZE} className="text-brand" />,
    ).container.innerHTML;
    const folder = render(
      <FolderIcon size={PAGE_FOLDER_ICON_SIZE} className="text-brand" />,
    ).container.innerHTML;
    cleanup();

    mockToday(response(simulation));
    open();
    await rows();

    const more = screen.getByTestId("weitere-vorgaenge");
    expect(more.querySelector("svg")?.outerHTML).toBe(layers);

    const upload = screen.getByRole("region", { name: "Unterlagen hinzufügen" });
    expect(upload.querySelector("svg")?.outerHTML).toBe(folder);
    // Drawn sizes of p. 1: about 31 x 26 and 30 x 20 px.
    expect(more.querySelector("svg")?.getAttribute("width")).toBe("32");
    expect(upload.querySelector("svg")?.getAttribute("width")).toBe("31");
  });
});

describe("invalid API answer", () => {
  const HTML = "<!doctype html><html><head><title>Case Flow</title></head><body><div id=\"root\"></div></body></html>";

  it.each([
    ["an HTML page", HTML],
    ["an object without items", { today: "2026-11-18", timezone: "Europe/Berlin", total_open_cases: 3 }],
    ["an object without a count", { today: "2026-11-18", timezone: "Europe/Berlin", items: [] }],
    ["an empty answer", ""],
  ])("shows the German error state for %s, never 'undefined'", async (_, data) => {
    vi.mocked(api.get)
      .mockResolvedValueOnce({ data })
      .mockResolvedValueOnce({ data: response(simulation) });
    open();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Heute wichtig konnte nicht geladen werden.");
    expect(document.body.textContent).not.toContain("undefined");
    expect(document.body.textContent).not.toContain("NaN");

    await userEvent.click(within(alert).getByRole("button", { name: "Erneut versuchen" }));
    expect(rowTitles(await rows())[0]).toBe("Nordwerk · Kaufpreisforderung");
  });

  it("accepts a valid answer and rejects items without a known classification", () => {
    expect(isDashboardTodayData(response(simulation))).toBe(true);
    expect(isDashboardTodayData(response([], 0))).toBe(true);
    expect(isDashboardTodayData(HTML)).toBe(false);
    expect(isDashboardTodayData(null)).toBe(false);
    expect(isDashboardTodayData({ ...response(simulation), today: "morgen" })).toBe(false);
    expect(
      isDashboardTodayData(response([{ ...simulation[0], classification: "Dringend" as RankingClass }])),
    ).toBe(false);
  });
});

describe("deciding deadline (step 25, part 2)", () => {
  const antwortfrist = {
    due_date: "2026-11-19", deadline_type: "Antwortfrist",
    preparation_start: "2026-11-16", status: "confirmed" as const,
  };

  it("shows date, type and preparation start of the deciding deadline", async () => {
    mockToday(response([
      { ...simulation[0], deadline: antwortfrist },
      { ...simulation[1], deadline: null },
      simulation[2],
    ]));
    open();

    const [first, second, third] = await rows();
    const line = within(first).getByTestId("ranking-deadline");
    expect(line.textContent).toBe("Antwortfrist · 19.11.2026 · Vorbereitung ab Mo., 16.11.2026");
    expect(within(first).queryByText("unbestätigt")).toBeNull();
    // No open deadline (null) or an older API (field missing): no line.
    expect(within(second).queryByTestId("ranking-deadline")).toBeNull();
    expect(within(third).queryByTestId("ranking-deadline")).toBeNull();
  });

  it("marks a suggested deadline as unbestätigt", async () => {
    mockToday(response([{ ...simulation[0], deadline: { ...antwortfrist, status: "suggested" } }]));
    open();

    const [first] = await rows();
    const line = within(first).getByTestId("ranking-deadline");
    expect(within(line).getByText("unbestätigt").className).toContain("bg-warning-soft");
    expect(line.getAttribute("title")).toBe(
      "Antwortfrist · 19.11.2026 · Vorbereitung ab Mo., 16.11.2026 · unbestätigt",
    );
  });

  it("rejects a malformed deadline", () => {
    expect(isDashboardTodayData(response([{ ...simulation[0], deadline: antwortfrist }]))).toBe(true);
    expect(
      isDashboardTodayData(response([{ ...simulation[0], deadline: { ...antwortfrist, status: "done" as never } }])),
    ).toBe(false);
    expect(
      isDashboardTodayData(response([{ ...simulation[0], deadline: { ...antwortfrist, due_date: "morgen" } }])),
    ).toBe(false);
  });
});

describe("greeting and API dates", () => {
  it("greets by time of day", () => {
    expect(greetingFor(7)).toBe("Guten Morgen.");
    expect(greetingFor(11)).toBe("Guten Tag.");
    expect(greetingFor(18)).toBe("Guten Abend.");
  });

  it("formats API dates as DD.MM.YYYY without time-zone shift", () => {
    expect(formatApiDate("2026-11-19")).toBe("19.11.2026");
    expect(formatApiDate("2026-02-30")).toBe("2026-02-30");
    expect(formatApiDate("19.11.2026")).toBe("19.11.2026");
    expect(daysBetween("2026-11-18", "2026-11-19")).toBe(1);
    expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2);
    expect(daysBetween("2026-11-18", "kaputt")).toBeNull();
  });
});
