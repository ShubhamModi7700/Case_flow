import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { api } from "../src/api";
import SachverhaltTab from "../src/components/case-detail/SachverhaltTab";
import type { AssistantCaseIntelligenceResponse, AssistantSource } from "../src/services/ai";
import type { CaseItem, TaskItem } from "../src/types";

// Sachverhalt & Chronologie (UX simulation V5.2, p. 5). services/ai.ts uses
// the default export of ../src/api.
vi.mock("../src/api", () => {
  const api = { get: vi.fn(), post: vi.fn() };
  return { api, default: api };
});

const LATEST = "/cases/1/assistant/intelligence/latest";
const RUN = "/cases/1/assistant/intelligence";

function caseItem(extra: Partial<CaseItem> = {}): CaseItem {
  return {
    id: 1, title: "Kaufpreisforderung", company: "Nordwerk GmbH", department: null,
    category: "Contract", external_contact: "Dr. Weber (Gegenseite)", responsible_person: "Anna Kern",
    status: "In Progress", risk: "Medium", risk_reason: null, suggested_risk: null,
    suggested_risk_reason: null, risk_is_manual: false, management_summary: null,
    financial_amount: 48250.5, description: null, next_action: null,
    primary_deadline: "2026-12-10", follow_up_date: null, is_archived: false,
    created_at: "2026-11-01T10:00:00Z", updated_at: "2026-11-01T10:00:00Z",
    access: [], user_can_edit: true, ...extra,
  };
}

function task(title: string, due_date: string | null, extra: Partial<TaskItem> = {}): TaskItem {
  return {
    id: 4, case_id: 1, title, description: null, category: null, responsible_person: null,
    due_date, priority: "Medium", status: "Open", created_at: "2026-11-01T10:00:00Z", ...extra,
  };
}

function source(source_id: string, filename: string, page_number: number | null, extra: Partial<AssistantSource> = {}): AssistantSource {
  return {
    source_id, chunk_id: 10, document_id: 5, filename, document_date: null, sender: null,
    page_number, sheet_name: null, email_section: null, is_attachment: false,
    parent_filename: null, root_email_filename: null, attachment_depth: 0, ...extra,
  };
}

function snapshot(status: "current" | "outdated" = "current"): AssistantCaseIntelligenceResponse {
  return {
    intelligence: {
      executive_summary: [
        { text: "Nordwerk verlangt den Restkaufpreis.", source_ids: ["S1"] },
        { text: "Die Mängelrüge ist streitig.", source_ids: ["S2"] },
      ],
      key_facts: [], documented_obligations: [], key_entities: [], evidence_map: [],
      contradictions: [], information_gaps: [], unresolved_issues: [],
      key_events: [
        { date: "03.11.2026", event: "Kaufvertrag geschlossen", significance: "Kaufpreis 48.250,50 EUR vereinbart.", source_ids: ["S1", "S2"] },
        { date: null, event: "Mängelrüge erhoben", significance: null, source_ids: ["S3"] },
        { date: "20.11.2026", event: "Mahnung versandt", significance: null, source_ids: [] },
      ],
    },
    work_status: { primary_deadline: null, primary_deadline_is_overdue: false, follow_up_date: null, next_action: null, open_tasks: [], open_decisions: [], note: "" },
    sources: [
      source("S1", "kaufvertrag.pdf", 2),
      source("S2", "anlage.docx", null),
      source("S3", "ruege.pdf", null, { source_unavailable: true, unavailable_reason: "reprocessed" }),
    ],
    freshness: { snapshot_id: 3, status, generated_at: "2026-11-28T09:15:00Z", generated_by: 7, can_refresh: true },
  };
}

let latest: AssistantCaseIntelligenceResponse | null;

beforeEach(() => {
  latest = snapshot();
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    if (url !== LATEST) throw new Error(`unexpected GET ${url}`);
    return { data: latest };
  });
  vi.mocked(api.post).mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderTab(extra: Partial<CaseItem> = {}, tasks: TaskItem[] = [], canEdit = true) {
  render(<SachverhaltTab caseItem={caseItem(extra)} tasks={tasks} canEdit={canEdit} />);
}

function card(name: string) {
  return within(screen.getByRole("region", { name }));
}

describe("Sachverhalt: chronology from the stored snapshot", () => {
  it("shows heading, events with date, title, explanation and sources", async () => {
    renderTab();
    expect(screen.getByRole("heading", { name: "Sachverhalt & Chronologie" })).toBeTruthy();
    const chronology = card("Chronologie");
    expect(chronology.getByText("Relevante Ereignisse mit Quellen")).toBeTruthy();

    expect(await chronology.findByText("Kaufvertrag geschlossen")).toBeTruthy();
    expect(chronology.getByText("03.11.2026")).toBeTruthy();
    expect(chronology.getByText("Kaufpreis 48.250,50 EUR vereinbart.")).toBeTruthy();
    expect(chronology.getByText("kaufvertrag.pdf, S. 2")).toBeTruthy();
    expect(chronology.getByText("anlage.docx")).toBeTruthy();

    expect(chronology.getByText("Datum nicht eindeutig belegt")).toBeTruthy();
    expect(chronology.getByText("Ohne Quellenangabe")).toBeTruthy();
  });

  it("shows the unavailable-source note without page (audit 3.9)", async () => {
    renderTab();
    const note = await screen.findByText(
      "Quelle nicht mehr verfügbar – Dokument wurde neu verarbeitet (ruege.pdf)",
    );
    expect(note).toBeTruthy();
    expect(screen.queryByText(/ruege\.pdf, S\./)).toBeNull();
  });

  // CF-0007: dates stored as ISO were shown as "2026-07-30".
  it("shows ISO event dates as dd.mm.yyyy and leaves other date texts unchanged", async () => {
    latest = snapshot();
    latest.intelligence.key_events = [
      { date: "2026-07-30", event: "Lieferung erfolgt", significance: null, source_ids: [] },
      { date: "Anfang Juli 2026", event: "Gespräch geführt", significance: null, source_ids: [] },
      { date: "03.11.2026", event: "Kaufvertrag geschlossen", significance: null, source_ids: [] },
      { date: "2026-02-30", event: "Ungültiges Datum", significance: null, source_ids: [] },
    ];
    renderTab();
    const chronology = card("Chronologie");
    await chronology.findByText("Lieferung erfolgt");
    expect(chronology.getByText("30.07.2026")).toBeTruthy();
    expect(chronology.queryByText("2026-07-30")).toBeNull();
    expect(chronology.getByText("Anfang Juli 2026")).toBeTruthy();
    expect(chronology.getByText("03.11.2026")).toBeTruthy();
    expect(chronology.getByText("2026-02-30")).toBeTruthy();
  });

  it("shows the sources of an event as one plain line with the full list in title", async () => {
    renderTab();
    await screen.findByText("Kaufvertrag geschlossen");
    const lists = card("Chronologie").getAllByRole("list", { name: "Quellen" });
    const first = lists[0];
    expect(first.className).toContain("line-clamp-1");
    expect(first.getAttribute("title")).toBe("kaufvertrag.pdf, S. 2 · anlage.docx");
    const items = within(first).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["kaufvertrag.pdf, S. 2", "anlage.docx"]);
    items.forEach((item) => {
      expect(item.className).not.toContain("bg-surface-muted");
      expect(item.className).not.toContain("rounded-nav");
    });
    expect(items[1].className).toContain("[&+li]:before:content-['·']");
    // The 3.9 note stays, in the title too.
    expect(lists[1].getAttribute("title")).toBe(
      "Quelle nicht mehr verfügbar – Dokument wurde neu verarbeitet (ruege.pdf)",
    );
  });

  it("shows the KI-Zusammenfassung as one paragraph", async () => {
    renderTab();
    const summary = within(await screen.findByRole("region", { name: "KI-Zusammenfassung" }));
    expect(
      summary.getByText("Nordwerk verlangt den Restkaufpreis. Die Mängelrüge ist streitig."),
    ).toBeTruthy();
  });

  it("keeps the KI-Zusammenfassung at a readable line length", async () => {
    renderTab();
    const summary = within(await screen.findByRole("region", { name: "KI-Zusammenfassung" }));
    expect(
      summary.getByText("Nordwerk verlangt den Restkaufpreis. Die Mängelrüge ist streitig.").className,
    ).toContain("max-w-reading");
  });

  it("only reads the stored snapshot when opened", async () => {
    renderTab();
    await screen.findByText("Kaufvertrag geschlossen");
    expect(api.get).toHaveBeenCalledWith(LATEST);
    expect(api.post).not.toHaveBeenCalled();
  });
});

describe("Sachverhalt: label and freshness", () => {
  it("labels the content as unconfirmed AI analysis and shows Aktuell", async () => {
    renderTab();
    expect(await screen.findByText("KI-Analyse · nicht bestätigt")).toBeTruthy();
    expect(screen.getByText("Aktuell · erstellt am 28.11.2026, 10:15")).toBeTruthy();
    expect(screen.queryByText(/Veraltet/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Analyse/ })).toBeNull();
  });

  it("shows Veraltet when the case changed since", async () => {
    latest = snapshot("outdated");
    renderTab();
    expect(await screen.findByText("Veraltet · erstellt am 28.11.2026, 10:15")).toBeTruthy();
    expect(screen.getByText("Falldaten, Dokumente oder Aufgaben haben sich seitdem geändert.")).toBeTruthy();
  });

  it("refreshes an outdated analysis on click with refresh=true", async () => {
    latest = snapshot("outdated");
    vi.mocked(api.post).mockResolvedValue({ data: snapshot() });
    renderTab();
    const button = await screen.findByRole("button", { name: "Analyse aktualisieren" });
    latest = snapshot("current");
    await userEvent.click(button);

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.post).mock.calls[0][0]).toBe(RUN);
    expect(vi.mocked(api.post).mock.calls[0][2]).toMatchObject({ params: { refresh: true } });
    expect(await screen.findByText(/^Aktuell/)).toBeTruthy();
  });
});

describe("Sachverhalt: empty state and start button", () => {
  it("shows the empty state without a snapshot", async () => {
    latest = null;
    renderTab();
    expect(await screen.findByText("Für diesen Fall liegt noch keine KI-Analyse vor.")).toBeTruthy();
    expect(screen.queryByText("KI-Analyse · nicht bestätigt")).toBeNull();
    expect(screen.getByRole("button", { name: "KI-Analyse starten" })).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("shows no start button to users who cannot edit", async () => {
    latest = null;
    renderTab({}, [], false);
    await screen.findByText("Für diesen Fall liegt noch keine KI-Analyse vor.");
    expect(screen.queryByRole("button", { name: "KI-Analyse starten" })).toBeNull();
    latest = snapshot("outdated");
    cleanup();
    renderTab({}, [], false);
    await screen.findByText(/^Veraltet/);
    expect(screen.queryByRole("button", { name: "Analyse aktualisieren" })).toBeNull();
  });

  it("starts the analysis only on click, disabled with progress text while it runs", async () => {
    latest = null;
    let finish: (value: unknown) => void = () => {};
    vi.mocked(api.post).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    renderTab();
    const button = await screen.findByRole("button", { name: "KI-Analyse starten" });

    await userEvent.click(button);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.post).mock.calls[0][2]).toMatchObject({ params: { refresh: false } });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("KI-Analyse läuft … Das kann einige Minuten dauern.");
    await userEvent.click(button);
    expect(api.post).toHaveBeenCalledTimes(1);

    latest = snapshot();
    finish({ data: snapshot() });
    expect(await screen.findByText("Kaufvertrag geschlossen")).toBeTruthy();
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "KI-Analyse starten" })).toBeNull();
  });

  it("shows a German error and no server detail when the analysis fails", async () => {
    latest = null;
    vi.mocked(api.post).mockRejectedValue({ response: { data: { detail: "Die Fall-Intelligence konnte nicht erstellt werden: RuntimeError secret" } } });
    renderTab();
    await userEvent.click(await screen.findByRole("button", { name: "KI-Analyse starten" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Die KI-Analyse konnte nicht erstellt werden. Bitte versuchen Sie es später erneut.",
    );
    expect(screen.queryByText(/secret/)).toBeNull();
    expect((screen.getByRole("button", { name: "KI-Analyse starten" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("says when the stored analysis has no events", async () => {
    latest = snapshot();
    latest.intelligence.key_events = [];
    renderTab();
    expect(await screen.findByText("Die gespeicherte KI-Analyse enthält keine Ereignisse.")).toBeTruthy();
  });

  it("shows a load error with Erneut versuchen", async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error("offline"));
    renderTab();
    expect(await screen.findByText("Die KI-Analyse konnte nicht geladen werden.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    expect(await screen.findByText("Kaufvertrag geschlossen")).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
  });
});

describe("Sachverhalt: Fallangaben from the case fields", () => {
  it("shows Beteiligte, Forderung and Nächster Termin", async () => {
    renderTab({}, [task("Klageerwiderung prüfen", "2026-12-04")]);
    const facts = card("Fallangaben");
    expect(facts.getByText("Beteiligte")).toBeTruthy();
    // One line, as "Nordwerk / Erwerber" on p. 5.
    expect(facts.getByText("Nordwerk GmbH / Dr. Weber (Gegenseite)")).toBeTruthy();
    expect(facts.getByText("Forderung")).toBeTruthy();
    expect(facts.getByText(/48\.250,50\s€/)).toBeTruthy();
    expect(facts.getByText("Nächster Termin")).toBeTruthy();
    expect(facts.getByText("04.12.2026 · Klageerwiderung prüfen")).toBeTruthy();
    expect(facts.getByText("Hauptfrist: 10.12.2026")).toBeTruthy();
    await screen.findByText("Kaufvertrag geschlossen");
  });

  it("shows only rows with data", async () => {
    renderTab({ external_contact: null, financial_amount: null, primary_deadline: null });
    const facts = card("Fallangaben");
    expect(facts.getByText("Beteiligte")).toBeTruthy();
    expect(facts.queryByText("Forderung")).toBeNull();
    expect(facts.queryByText("Nächster Termin")).toBeNull();
    await screen.findByText("Kaufvertrag geschlossen");
  });

  it("shows no Nächster Termin for a completed case", async () => {
    renderTab({ status: "Completed" });
    expect(card("Fallangaben").queryByText("Nächster Termin")).toBeNull();
    await screen.findByText("Kaufvertrag geschlossen");
  });

  it("says so when no case field is filled, also without a snapshot", async () => {
    latest = null;
    renderTab({ company: null, external_contact: "  ", financial_amount: null, primary_deadline: null });
    await screen.findByText("Für diesen Fall liegt noch keine KI-Analyse vor.");
    const facts = card("Fallangaben");
    expect(facts.getByText("Keine Fallangaben hinterlegt")).toBeTruthy();
    expect(facts.queryByText("Beteiligte")).toBeNull();
    await waitFor(() => expect(api.post).not.toHaveBeenCalled());
  });
});

// Visual pass against docs/simulation/p05.png: sizes, timeline and the line
// limits of the image; the full text stays in a title attribute.
describe("Sachverhalt compared with p. 5", () => {
  const LONG_EVENT =
    "Kaufvertrag über die Lieferung von 400 Maschinen samt Wartung, Schulung und Ersatzteilversorgung für fünf Jahre geschlossen";
  const LONG_SIGNIFICANCE =
    "Der Vertrag legt Kaufpreis, Teilzahlungen, Zahlungsziele, Verzugszinsen und ein Rücktrittsrecht bei Lieferverzug fest und verweist auf die AGB.";

  it("shows the heading in the case-title size", () => {
    renderTab();
    const heading = screen.getByRole("heading", { level: 2, name: "Sachverhalt & Chronologie" });
    expect(heading.className).toContain("text-page-title");
    expect(heading.className).not.toContain("text-2xl");
  });

  it("shows card titles at 20 px", async () => {
    renderTab();
    await screen.findByText("Kaufvertrag geschlossen");
    for (const name of ["Chronologie", "KI-Zusammenfassung", "Fallangaben"]) {
      expect(screen.getByRole("heading", { level: 3, name }).className).toContain("text-[20px]");
    }
  });

  it("cuts event title and explanation to one line each, with the full text in title", async () => {
    latest = snapshot();
    latest.intelligence.key_events[0] = {
      date: "03.11.2026", event: LONG_EVENT, significance: LONG_SIGNIFICANCE, source_ids: ["S1"],
    };
    renderTab();
    const title = await screen.findByText(LONG_EVENT);
    expect(title.className).toContain("line-clamp-1");
    expect(title.getAttribute("title")).toBe(LONG_EVENT);
    const explanation = screen.getByText(LONG_SIGNIFICANCE);
    expect(explanation.className).toContain("line-clamp-1");
    expect(explanation.getAttribute("title")).toBe(LONG_SIGNIFICANCE);
  });

  it("shows the date in brand blue on a timeline with one decorative dot per event", async () => {
    renderTab();
    await screen.findByText("Kaufvertrag geschlossen");
    expect(screen.getByText("03.11.2026").className).toContain("text-brand");
    const events = screen.getByRole("list", { name: "Ereignisse" });
    expect(events.className).toContain("before:bg-brand");
    const dots = events.querySelectorAll("[data-timeline-dot]");
    expect(dots).toHaveLength(3);
    dots.forEach((dot) => expect(dot.getAttribute("aria-hidden")).toBe("true"));
  });

  it("cuts the summary to three lines, with the full summary in title", async () => {
    latest = snapshot();
    latest.intelligence.executive_summary = [
      { text: "Nordwerk macht 395.000 € aus einem Kaufvertrag geltend.", source_ids: [] },
      { text: "Die Gegenseite beruft sich auf eine Teilzahlung von 150.000 €, die bisher keinem Bankbeleg zugeordnet ist.", source_ids: [] },
      { text: "Die Zuordnung zum Vertrag ist offen; eine Stellungnahme ist bis 19.11.2026 fällig.", source_ids: [] },
    ];
    const full = latest.intelligence.executive_summary.map((s) => s.text).join(" ");
    renderTab();
    const summary = await screen.findByText(full);
    expect(summary.className).toContain("line-clamp-3");
    expect(summary.className).toContain("text-base");
    expect(summary.getAttribute("title")).toBe(full);
  });

  it("shows Fallangaben as label left, value right, with a line under the last row", async () => {
    renderTab();
    await screen.findByText("Kaufvertrag geschlossen");
    const facts = screen.getByRole("region", { name: "Fallangaben" });
    const label = within(facts).getByText("Forderung");
    const row = label.parentElement!;
    expect(row.className).toContain("justify-between");
    const value = row.querySelector("dd")!;
    expect(value.className).toContain("text-right");
    expect(value.className).toContain("font-semibold");
    expect(facts.querySelector("dl")!.className).toContain("border-b");
  });

  it("shows whole amounts without cents and keeps cents when present", async () => {
    renderTab({ financial_amount: 395000 });
    expect(card("Fallangaben").getByText(/^395\.000\s€$/)).toBeTruthy();
    cleanup();
    renderTab({ financial_amount: 48250.5 });
    expect(card("Fallangaben").getByText(/^48\.250,50\s€$/)).toBeTruthy();
    await screen.findByText("Kaufvertrag geschlossen");
  });

  it("uses columns of about 1.57 : 1 and lets Fallangaben fill the right column", async () => {
    renderTab();
    await screen.findByText("Kaufvertrag geschlossen");
    const facts = screen.getByRole("region", { name: "Fallangaben" });
    expect(facts.className).toContain("flex-1");
    const column = facts.parentElement!;
    expect(column.className).toContain("flex-col");
    expect(column.parentElement!.className).toContain("lg:grid-cols-[minmax(0,11fr)_minmax(0,7fr)]");
  });
});
