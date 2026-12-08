import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { api } from "../src/api";
import TodoTab from "../src/components/case-detail/TodoTab";
import type { AISuggestion, CaseAISummary, DocumentItem, ManagementFactSource, TaskItem } from "../src/types";

// Was ist zu tun? (UX simulation V5.2, p. 6): numbered list of the approved
// recommendation and the open tasks, each with badge, reasoning and QUELLE;
// task actions; KI-Prüfung link; empty and error states.

vi.mock("../src/api", () => {
  const api = { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() };
  return { api, default: api };
});

const TODAY = "2026-11-20";
const NOTE_A = "Quelle nicht mehr verfügbar – Dokument wurde neu verarbeitet (vertrag.pdf)";
const TASK_SOURCE = "Aufgabe im Fall – ohne Dokumentquelle";

function documentItem(id: number, file_name: string): DocumentItem {
  return {
    id, case_id: 1, file_name, content_type: "application/pdf", file_size: 100,
    description: null, uploaded_by: null, uploaded_at: "2026-11-01T10:00:00Z",
    processing_status: "Ready", processing_error: null, embedding_status: "Ready",
    chunk_count: 3, processed_at: null,
  };
}
const DOCUMENTS = [documentItem(1, "vertrag.pdf"), documentItem(2, "rechnung.pdf")];

const SOURCE_A: ManagementFactSource = {
  fact_index: 0, document_id: 1, chunk_id: 10, file_name: "vertrag.pdf", page_number: null,
  document_date: null, sender: null, email_section: null, source_unavailable: true, unavailable_reason: "reprocessed",
};
const SOURCE_B: ManagementFactSource = {
  fact_index: 1, document_id: 2, chunk_id: 30, file_name: "rechnung.pdf", page_number: 3,
  document_date: "2026-11-16", sender: null, email_section: null, source_unavailable: false, unavailable_reason: null,
};

function summary(extra: Partial<CaseAISummary> = {}): CaseAISummary {
  return {
    id: 3, case_id: 1, short_case_summary: null,
    document_facts: ["Lieferung vereinbart.", "Rechnung über 12.000 EUR."],
    // The same chunk cited for two facts appears once under QUELLE.
    document_fact_sources: [SOURCE_A, SOURCE_B, { ...SOURCE_B, fact_index: 0 }],
    interpretation: "Lieferverzug ist belegt.", responsible_role: "Partnerin",
    action_justification: "Zahlung steht aus.", uncertainty_notes: ["Zugang des Schreibens unklar."],
    latest_development: null, next_required_action: "Stellungnahme vorbereiten",
    suggested_risk: null, risk_comment: null,
    suggested_status: null, status_reason: null, relevant_document_ids: [1, 2],
    relevant_chunk_ids: [30], unavailable_chunk_ids: [10], status: "Approved",
    created_at: "2026-11-16T10:00:00Z", reviewed_at: "2026-11-16T11:00:00Z", ...extra,
  };
}

function suggestion(extra: Partial<AISuggestion>): AISuggestion {
  return {
    id: 1, document_id: 1, current_case_id: 1, suggested_case_id: 1, case_match_confidence: null,
    suggested_summary: null, suggested_latest_development: null, suggested_deadline: null,
    deadline_source: null, suggested_next_action: null, suggested_risk: null, suggested_risk_reason: null,
    relevant_chunk_ids: [], relevant_document_ids: [], status: "Approved",
    created_at: "2026-11-10T10:00:00Z", reviewed_at: null, ...extra,
  };
}

function task(id: number, title: string, extra: Partial<TaskItem> = {}): TaskItem {
  return {
    id, case_id: 1, title, description: null, category: null, responsible_person: null,
    due_date: null, priority: "Medium", status: "Open", created_at: "2026-11-01T10:00:00Z", ...extra,
  };
}

const TASKS: TaskItem[] = [
  task(1, "Akte archivieren vorbereiten", { priority: "Low", due_date: "2026-11-25" }),
  task(2, "Stellungnahme entwerfen", { priority: "High", due_date: "2026-12-05", description: "Frist der Gegenseite beachten." }),
  task(3, "Mandant informieren", { priority: "High", due_date: "2026-11-19", responsible_person: "Anna Kern", category: "Kommunikation" }),
  task(4, "Gutachten anfordern", { priority: "Medium" }),
  task(5, "Zeugen benennen", { priority: "Medium", due_date: "2026-11-30" }),
  task(6, "Vollmacht ablegen", { priority: "High", created_at: "2026-11-10T10:00:00Z" }),
  task(7, "Fristenkalender prüfen", { priority: "High", created_at: "2026-11-12T10:00:00Z" }),
  task(8, "Klage zugestellt prüfen", { priority: "High", status: "Completed" }),
];

let responses: Record<string, unknown>;
let failing: Set<string>;

beforeEach(() => {
  responses = {
    "/dashboard/today": { today: TODAY, timezone: "Europe/Berlin", total_open_cases: 1, items: [] },
    "/cases/1/management-summaries/latest-approved": summary(),
    "/cases/1/ai-suggestions": [],
    "/cases/1/management-summaries": [summary()],
    "/cases/1/deadlines": [],
    "/cases/1/undated-deadlines": [],
  };
  failing = new Set();
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    if (failing.has(url) || !(url in responses)) throw new Error(`GET ${url}`);
    return { data: responses[url] };
  });
  vi.mocked(api.post).mockReset();
  vi.mocked(api.patch).mockReset();
  vi.mocked(api.delete).mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Holds the tasks the way CaseDetail does. */
function Harness({ initial, canEdit, onOpenAI, refreshHistory, isManager }: {
  initial: TaskItem[];
  canEdit: boolean;
  onOpenAI: () => void;
  refreshHistory: () => Promise<void>;
  isManager?: boolean;
}) {
  const [tasks, setTasks] = useState(initial);
  return (
    <TodoTab
      caseId={1}
      documents={DOCUMENTS}
      tasks={tasks}
      canEdit={canEdit}
      onTaskCreated={(created) => setTasks((current) => [created, ...current])}
      onTaskUpdated={(updated) => setTasks((current) => current.map((t) => (t.id === updated.id ? updated : t)))}
      onTaskDeleted={(id) => setTasks((current) => current.filter((t) => t.id !== id))}
      refreshHistory={refreshHistory}
      onOpenAI={onOpenAI}
      isManager={isManager}
    />
  );
}

function renderTab({ tasks = TASKS, canEdit = true, isManager = false } = {}) {
  const onOpenAI = vi.fn();
  const refreshHistory = vi.fn(async () => {});
  render(
    <Harness
      initial={tasks}
      canEdit={canEdit}
      onOpenAI={onOpenAI}
      refreshHistory={refreshHistory}
      isManager={isManager}
    />,
  );
  return { onOpenAI, refreshHistory };
}

function list() {
  return within(screen.getByRole("list", { name: "Empfehlungen und Aufgaben" }));
}

/** Number and title of each item in the numbered list. */
function listedItems(): string[] {
  return list().getAllByRole("article").map((article) => {
    const number = article.querySelector("p.tabular-nums")?.textContent ?? "";
    return `${number} ${article.querySelector("h3")?.textContent}`;
  });
}

async function item(title: string) {
  return within(await screen.findByRole("article", { name: title }));
}

describe("Was ist zu tun?: numbered list", () => {
  it("shows heading and subline", () => {
    renderTab();
    expect(screen.getByRole("heading", { level: 2, name: "Was ist zu tun?" })).toBeTruthy();
    expect(screen.getByText("Priorisierte Empfehlungen · jeweils mit Begründung und Fundstelle")).toBeTruthy();
  });

  it("shows the approved recommendation as 01 with badge, reasoning and sources", async () => {
    renderTab();
    const card = await item("Stellungnahme vorbereiten");
    expect(card.getByText("01")).toBeTruthy();
    expect(card.getByText("Case-Flow-Empfehlung · freigegeben")).toBeTruthy();
    expect(card.getByText("Freigegeben")).toBeTruthy();
    expect(card.getByText("Zahlung steht aus.")).toBeTruthy();
    expect(card.getByText("Quelle")).toBeTruthy();
    const sources = within(card.getByRole("list", { name: "Quellen" }));
    expect(sources.getAllByRole("listitem").map((li) => li.textContent)).toEqual([NOTE_A, "rechnung.pdf, S. 3"]);
  });

  it("shows each open task with its priority badge, description, due date and no document source", async () => {
    renderTab();
    const high = await item("Stellungnahme entwerfen");
    expect(high.getByText("Hoch")).toBeTruthy();
    expect(high.getByText("Frist der Gegenseite beachten.")).toBeTruthy();
    expect(high.getByText("fällig am 05.12.2026")).toBeTruthy();
    expect(high.getByText(TASK_SOURCE)).toBeTruthy();

    const medium = await item("Gutachten anfordern");
    expect(medium.getByText("Mittel")).toBeTruthy();
    expect(medium.getByText("Ohne Fälligkeitsdatum")).toBeTruthy();
    expect(medium.getByText(TASK_SOURCE)).toBeTruthy();

    const low = await item("Akte archivieren vorbereiten");
    expect(low.getByText("Niedrig")).toBeTruthy();

    const overdue = await item("Mandant informieren");
    expect(overdue.getByText("überfällig seit 19.11.2026")).toBeTruthy();
    expect(overdue.getByText("Verantwortlich: Anna Kern")).toBeTruthy();
    expect(overdue.getByText("Bereich: Kommunikation")).toBeTruthy();
  });

  it("orders the recommendation first, then tasks by priority, due date (none last) and newest first", async () => {
    renderTab();
    await screen.findByRole("article", { name: "Stellungnahme vorbereiten" });
    expect(listedItems()).toEqual([
      "01 Stellungnahme vorbereiten",
      "02 Mandant informieren",
      "03 Stellungnahme entwerfen",
      "04 Fristenkalender prüfen",
      "05 Vollmacht ablegen",
      "06 Zeugen benennen",
      "07 Gutachten anfordern",
      "08 Akte archivieren vorbereiten",
    ]);
  });

  it("numbers the tasks from 01 when there is no approved recommendation", async () => {
    responses["/cases/1/management-summaries/latest-approved"] = null;
    responses["/cases/1/management-summaries"] = [];
    renderTab({ tasks: [TASKS[0], TASKS[1]] });
    expect(await screen.findByText("Keine freigegebene Empfehlung")).toBeTruthy();
    expect(listedItems()).toEqual(["01 Stellungnahme entwerfen", "02 Akte archivieren vorbereiten"]);
  });

  it("opens the summary details with Einordnung, Unsicherheit and the facts with 'Dokument öffnen'", async () => {
    renderTab();
    const card = await item("Stellungnahme vorbereiten");
    const toggle = card.getByRole("button", { name: "Details zur Empfehlung anzeigen" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Lieferverzug ist belegt.")).toBeNull();

    await userEvent.click(toggle);
    expect(card.getByRole("region", { name: "Einordnung" }).textContent).toContain("Lieferverzug ist belegt.");
    expect(card.getByRole("region", { name: "Unsicherheit / noch zu prüfen" }).textContent).toContain("Zugang des Schreibens unklar.");
    expect(card.getByRole("region", { name: "Verantwortlich" }).textContent).toContain("Partnerin");
    const facts = within(card.getByRole("region", { name: "Bestätigte Fakten aus den Dokumenten" }));
    expect(facts.getByText("Lieferung vereinbart.")).toBeTruthy();
    expect(facts.getAllByRole("button", { name: "Dokument öffnen" })).toHaveLength(2);
  });

  it("points to the deadline list instead of the summary's former Offene Frist", async () => {
    // An older summary may still carry the value; it is not shown.
    responses["/cases/1/management-summaries/latest-approved"] = {
      ...summary(), open_deadline: "2026-12-01", deadline_comment: "Klageerwiderung",
    };
    renderTab();
    const card = await item("Stellungnahme vorbereiten");
    await userEvent.click(card.getByRole("button", { name: "Details zur Empfehlung anzeigen" }));

    const deadline = card.getByRole("region", { name: "Frist" });
    expect(deadline.textContent).toBe("FristFristen: siehe Fristenliste unter „Was ist zu tun?“");
    expect(deadline.textContent).not.toContain("01.12.2026");
    expect(card.queryByText("Klageerwiderung")).toBeNull();
  });
});

describe("Was ist zu tun?: approved recommendation only", () => {
  it("never shows a pending or rejected recommendation, and says one waits for review", async () => {
    responses["/cases/1/management-summaries/latest-approved"] = null;
    responses["/cases/1/management-summaries"] = [
      summary({ id: 9, status: "Pending", next_required_action: "ENTWURF Mahnung", action_justification: "ENTWURF Begründung" }),
    ];
    responses["/cases/1/ai-suggestions"] = [
      suggestion({ id: 1, status: "Pending", suggested_next_action: "ENTWURF Klage einreichen" }),
      suggestion({ id: 2, status: "Rejected", suggested_next_action: "ABGELEHNT Vergleich" }),
    ];
    renderTab({ tasks: [] });

    const box = within(await screen.findByRole("region", { name: "Keine freigegebene Empfehlung" }));
    expect(box.getByText("Ein KI-Vorschlag wartet auf Prüfung")).toBeTruthy();
    expect(screen.queryByText("Case-Flow-Empfehlung · freigegeben")).toBeNull();
    expect(screen.queryByText("Freigegeben")).toBeNull();
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("ENTWURF");
    expect(text).not.toContain("ABGELEHNT");
  });

  it("says no draft waits when nothing is pending", async () => {
    responses["/cases/1/management-summaries/latest-approved"] = null;
    responses["/cases/1/management-summaries"] = [];
    renderTab({ tasks: [] });
    await screen.findByRole("region", { name: "Keine freigegebene Empfehlung" });
    expect(screen.queryByText("Ein KI-Vorschlag wartet auf Prüfung")).toBeNull();
  });

  it("falls back to the latest approved suggestion, with its analysed document as source and no reasoning", async () => {
    responses["/cases/1/management-summaries/latest-approved"] = null;
    responses["/cases/1/management-summaries"] = [];
    responses["/cases/1/ai-suggestions"] = [
      suggestion({ id: 1, document_id: 1, suggested_next_action: "Alte Maßnahme", created_at: "2026-11-10T10:00:00Z" }),
      suggestion({ id: 2, document_id: 2, suggested_next_action: "Rechnung prüfen", created_at: "2026-11-15T10:00:00Z" }),
      suggestion({ id: 3, status: "Pending", suggested_next_action: "ENTWURF neu", created_at: "2026-11-18T10:00:00Z" }),
    ];
    renderTab({ tasks: [] });

    const card = await item("Rechnung prüfen");
    expect(card.getByText("01")).toBeTruthy();
    expect(card.getByText("Freigegeben")).toBeTruthy();
    expect(card.getByText("rechnung.pdf · ohne Seitenangabe")).toBeTruthy();
    expect(card.queryByRole("button", { name: "Details zur Empfehlung anzeigen" })).toBeNull();
    expect(card.queryByText("Zahlung steht aus.")).toBeNull();
    expect(screen.queryByText("Alte Maßnahme")).toBeNull();
    expect(screen.queryByText("ENTWURF neu")).toBeNull();
  });

  it("opens KI-Prüfung from the note", async () => {
    responses["/cases/1/management-summaries/latest-approved"] = null;
    responses["/cases/1/management-summaries"] = [];
    const { onOpenAI } = renderTab({ tasks: [] });
    await userEvent.click(await screen.findByRole("button", { name: "KI-Vorschläge prüfen" }));
    expect(onOpenAI).toHaveBeenCalledTimes(1);
  });
});

describe("Was ist zu tun?: task actions", () => {
  it("creates a task with the form and lists it", async () => {
    const created = task(50, "Akteneinsicht beantragen", { priority: "High", created_at: "2026-11-20T10:00:00Z" });
    vi.mocked(api.post).mockResolvedValue({ data: created });
    const { refreshHistory } = renderTab();

    const form = within(screen.getByRole("region", { name: "Neue Aufgabe" }));
    await userEvent.type(form.getByLabelText("Titel"), "Akteneinsicht beantragen");
    await userEvent.selectOptions(form.getByLabelText("Priorität"), "High");
    await userEvent.click(form.getByRole("button", { name: "Aufgabe hinzufügen" }));

    expect(api.post).toHaveBeenCalledWith("/cases/1/tasks", expect.objectContaining({
      title: "Akteneinsicht beantragen", priority: "High", due_date: null, status: "Open",
    }));
    expect(await list().findByRole("article", { name: "Akteneinsicht beantragen" })).toBeTruthy();
    // High, no due date, newest: after the dated High tasks, before older undated ones.
    expect(listedItems()[3]).toBe("04 Akteneinsicht beantragen");
    expect(refreshHistory).toHaveBeenCalled();
  });

  it("edits a task inline", async () => {
    vi.mocked(api.patch).mockImplementation(async (_url: string, body?: unknown) => ({
      data: { ...TASKS[3], ...(body as object) },
    }));
    const { refreshHistory } = renderTab();
    const card = await item("Gutachten anfordern");
    await userEvent.click(card.getByRole("button", { name: "Bearbeiten" }));

    const form = within(card.getByRole("form", { name: "Aufgabe bearbeiten" }));
    const title = form.getByLabelText("Titel");
    await userEvent.clear(title);
    await userEvent.type(title, "Gutachten beauftragen");
    await userEvent.click(form.getByRole("button", { name: "Änderungen speichern" }));

    expect(api.patch).toHaveBeenCalledWith("/tasks/4", expect.objectContaining({ title: "Gutachten beauftragen" }));
    expect(await screen.findByRole("article", { name: "Gutachten beauftragen" })).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Aufgabe bearbeiten" })).toBeNull();
    expect(refreshHistory).toHaveBeenCalled();
  });

  it("completes a task, which moves to the completed section", async () => {
    vi.mocked(api.patch).mockResolvedValue({ data: { ...TASKS[4], status: "Completed" } });
    const { refreshHistory } = renderTab();
    const card = await item("Zeugen benennen");
    await userEvent.click(card.getByRole("button", { name: "Als erledigt markieren" }));

    expect(api.patch).toHaveBeenCalledWith("/tasks/5/complete");
    await waitFor(() => expect(list().queryByRole("article", { name: "Zeugen benennen" })).toBeNull());
    const completed = within(screen.getByRole("region", { name: "Erledigte Aufgaben" }));
    await userEvent.click(completed.getByRole("button", { name: "Erledigte Aufgaben (2)" }));
    expect(completed.getByRole("article", { name: "Zeugen benennen" })).toBeTruthy();
    expect(refreshHistory).toHaveBeenCalled();
  });

  it("deletes a task after confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(api.delete).mockResolvedValue({ data: null });
    const { refreshHistory } = renderTab();
    const card = await item("Akte archivieren vorbereiten");
    await userEvent.click(card.getByRole("button", { name: "Löschen" }));

    expect(confirm).toHaveBeenCalledWith("Möchten Sie die Aufgabe „Akte archivieren vorbereiten“ wirklich löschen?");
    expect(api.delete).toHaveBeenCalledWith("/tasks/1");
    await waitFor(() => expect(screen.queryByRole("article", { name: "Akte archivieren vorbereiten" })).toBeNull());
    expect(refreshHistory).toHaveBeenCalled();
  });

  it("keeps the task when deletion is cancelled", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    renderTab();
    const card = await item("Akte archivieren vorbereiten");
    await userEvent.click(card.getByRole("button", { name: "Löschen" }));
    expect(api.delete).not.toHaveBeenCalled();
    expect(screen.getByRole("article", { name: "Akte archivieren vorbereiten" })).toBeTruthy();
  });

  it("shows the API message when an action fails", async () => {
    vi.mocked(api.patch).mockRejectedValue({ response: { data: { detail: "Keine Bearbeitungsberechtigung" } } });
    renderTab();
    const card = await item("Zeugen benennen");
    await userEvent.click(card.getByRole("button", { name: "Als erledigt markieren" }));
    expect((await card.findByRole("alert")).textContent).toBe("Keine Bearbeitungsberechtigung");
    expect(list().getByRole("article", { name: "Zeugen benennen" })).toBeTruthy();
  });

  it("keeps completed tasks collapsed, with Bearbeiten and Löschen", async () => {
    renderTab();
    await screen.findByRole("article", { name: "Stellungnahme vorbereiten" });
    const completed = within(screen.getByRole("region", { name: "Erledigte Aufgaben" }));
    const toggle = completed.getByRole("button", { name: "Erledigte Aufgaben (1)" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("article", { name: "Klage zugestellt prüfen" })).toBeNull();

    await userEvent.click(toggle);
    const card = within(completed.getByRole("article", { name: "Klage zugestellt prüfen" }));
    expect(card.getByText("Erledigt")).toBeTruthy();
    expect(card.getByRole("button", { name: "Bearbeiten" })).toBeTruthy();
    expect(card.getByRole("button", { name: "Löschen" })).toBeTruthy();
    expect(card.queryByRole("button", { name: "Als erledigt markieren" })).toBeNull();
  });

  it("offers no task actions and no form without edit rights", async () => {
    renderTab({ canEdit: false });
    await screen.findByRole("article", { name: "Stellungnahme vorbereiten" });
    expect(screen.getByText("Nur-Lese-Zugriff: Aufgaben können nicht geändert werden.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Neue Aufgabe" })).toBeNull();
    for (const name of ["Bearbeiten", "Als erledigt markieren", "Löschen"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });
});

describe("Was ist zu tun?: dates and states", () => {
  it("marks overdue against the API date, not the browser clock", async () => {
    responses["/dashboard/today"] = { today: "2030-01-02", timezone: "Europe/Berlin", total_open_cases: 1, items: [] };
    renderTab({ tasks: [
      task(1, "Zukunft laut Browser", { due_date: "2030-01-01" }),
      task(2, "Vergangenheit laut Browser", { due_date: "2020-01-03" }),
    ] });
    expect(await (await item("Zukunft laut Browser")).findByText("überfällig seit 01.01.2030")).toBeTruthy();
    expect((await item("Vergangenheit laut Browser")).getByText("überfällig seit 03.01.2020")).toBeTruthy();

    cleanup();
    responses["/dashboard/today"] = { today: "2020-01-02", timezone: "Europe/Berlin", total_open_cases: 1, items: [] };
    renderTab({ tasks: [
      task(1, "Vorgestern laut API", { due_date: "2019-12-31" }),
      task(2, "Morgen laut API", { due_date: "2020-01-03" }),
    ] });
    // Once the API date is applied, only the earlier task is overdue,
    // although the browser clock would mark both.
    expect(await (await item("Vorgestern laut API")).findByText("überfällig seit 31.12.2019")).toBeTruthy();
    const card = await item("Morgen laut API");
    expect(card.getByText("fällig am 03.01.2020")).toBeTruthy();
    expect(card.queryByText(/überfällig/)).toBeNull();
  });

  it("marks nothing overdue when the API date is unavailable", async () => {
    failing.add("/dashboard/today");
    renderTab({ tasks: [task(3, "Mandant informieren", { due_date: "2020-01-01" })] });
    const card = await item("Mandant informieren");
    await waitFor(() => expect(console.error).toHaveBeenCalled());
    expect(card.getByText("fällig am 01.01.2020")).toBeTruthy();
  });

  it("shows the empty state without a list", async () => {
    responses["/cases/1/management-summaries/latest-approved"] = null;
    responses["/cases/1/management-summaries"] = [];
    renderTab({ tasks: [] });
    expect(await screen.findByText("Keine freigegebene Empfehlung")).toBeTruthy();
    expect(screen.getByText("Keine offenen Aufgaben.")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Empfehlungen und Aufgaben" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Erledigte Aufgaben" })).toBeNull();
  });

  it("keeps the tasks visible when the recommendation fails to load, and retries", async () => {
    failing.add("/cases/1/management-summaries/latest-approved");
    renderTab({ tasks: [TASKS[1]] });
    expect(await screen.findByText("Die Empfehlung konnte nicht geladen werden.")).toBeTruthy();
    expect(listedItems()).toEqual(["01 Stellungnahme entwerfen"]);

    failing.clear();
    await userEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    expect(await screen.findByRole("article", { name: "Stellungnahme vorbereiten" })).toBeTruthy();
    expect(listedItems()).toEqual(["01 Stellungnahme vorbereiten", "02 Stellungnahme entwerfen"]);
  });

  it("shows the deadlines of the case above the list, unconfirmed ones marked", async () => {
    responses["/cases/1/deadlines"] = [{
      id: 4, case_id: 1, due_date: "2026-11-27", deadline_type: "Antwortfrist", description: "Stellungnahme",
      preparation_lead_days: 3, preparation_start: "2026-11-24", status: "suggested",
      source_document_id: 2, source_file_name: "rechnung.pdf", source_page: 2, source_passage: "bis zum 27.11.2026",
      source_suggestion_id: 9, created_by_name: null, created_at: "2026-11-18T09:00:00Z",
      confirmed_by_name: null, confirmed_at: null, closed_by_name: null, closed_at: null,
    }];
    renderTab({ isManager: true });
    const deadlines = within(await screen.findByRole("list", { name: "Offene Fristen" }));
    expect(deadlines.getByRole("article", { name: "27.11.2026 · Antwortfrist" })).toBeTruthy();
    expect(deadlines.getByText("unbestätigt")).toBeTruthy();
    expect(deadlines.getByRole("button", { name: "Bestätigen" })).toBeTruthy();
    // Its own section, before the numbered list, not one of its items.
    expect(list().queryByRole("article", { name: "27.11.2026 · Antwortfrist" })).toBeNull();
    const region = screen.getByRole("region", { name: "Fristen" });
    const numbered = screen.getByRole("list", { name: "Empfehlungen und Aufgaben" });
    expect(region.compareDocumentPosition(numbered) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("gives deadline buttons to Managers only", async () => {
    responses["/cases/1/deadlines"] = [{
      id: 4, case_id: 1, due_date: "2026-11-27", deadline_type: "Sonstige", description: null,
      preparation_lead_days: 3, preparation_start: "2026-11-24", status: "confirmed",
      source_document_id: null, source_file_name: null, source_page: null, source_passage: null,
      source_suggestion_id: null, created_by_name: "Anna Kern", created_at: "2026-11-18T09:00:00Z",
      confirmed_by_name: "Anna Kern", confirmed_at: "2026-11-18T09:00:00Z", closed_by_name: null, closed_at: null,
    }];
    renderTab({ canEdit: true, isManager: false });
    const deadlines = within(await screen.findByRole("list", { name: "Offene Fristen" }));
    expect(deadlines.queryByRole("button")).toBeNull();
    expect(screen.getByText("Nur Manager können Fristen bestätigen oder ändern.")).toBeTruthy();
  });

  it("labels the priority field of the task form in German", () => {
    renderTab();
    const form = within(screen.getByRole("region", { name: "Neue Aufgabe" }));
    expect(form.getByLabelText("Priorität")).toBeTruthy();
    expect(form.queryByText("Priority")).toBeNull();
  });
});

// Visual pass against docs/simulation/p06.png: sizes, badge position and the
// line limits of the image; the full text stays in a title attribute or in
// "Details zur Empfehlung".
describe("Was ist zu tun? compared with p. 6", () => {
  const LONG_ACTION =
    "Stellungnahme zur behaupteten Teilzahlung vorbereiten, Bankbelege anfordern und den Mandanten vor Ablauf der Antwortfrist informieren";
  const LONG_REASON =
    "Die Gegenseite macht eine Teilzahlung von 150.000 EUR geltend, die bisher keinem Bankbeleg zugeordnet werden konnte. Antworttermin: 19.11.2026.";
  const LONG_DESCRIPTION =
    "Zahlungszweck, Betrag und Buchungstag mit dem Vertrag abgleichen und Abweichungen für die Stellungnahme in einer Liste festhalten.";

  it("shows the heading in the case-title size and a muted 16 px subline", () => {
    renderTab();
    const heading = screen.getByRole("heading", { level: 2, name: "Was ist zu tun?" });
    expect(heading.className).toContain("text-page-title");
    expect(heading.className).not.toContain("text-2xl");
    const subline = screen.getByText("Priorisierte Empfehlungen · jeweils mit Begründung und Fundstelle");
    expect(subline.className).toContain("text-base");
    expect(subline.className).toContain("text-muted");
  });

  it("cuts the recommendation title and reasoning to one line, with the full text in title", async () => {
    responses["/cases/1/management-summaries/latest-approved"] = summary({
      next_required_action: LONG_ACTION,
      action_justification: LONG_REASON,
    });
    renderTab();
    const card = await item(LONG_ACTION);
    const title = card.getByRole("heading", { level: 3 });
    expect(title.className).toContain("line-clamp-1");
    expect(title.getAttribute("title")).toBe(LONG_ACTION);
    const reason = card.getByText(LONG_REASON);
    expect(reason.className).toContain("line-clamp-1");
    expect(reason.className).not.toContain("line-clamp-2");
    expect(reason.getAttribute("title")).toBe(LONG_REASON);
  });

  it("still shows the full reasoning in Details zur Empfehlung", async () => {
    responses["/cases/1/management-summaries/latest-approved"] = summary({ action_justification: LONG_REASON });
    renderTab();
    const card = await item("Stellungnahme vorbereiten");
    await userEvent.click(card.getByRole("button", { name: "Details zur Empfehlung anzeigen" }));
    const shown = card.getAllByText(LONG_REASON);
    expect(shown.some((element) => !element.className.includes("line-clamp"))).toBe(true);
  });

  it("cuts a task title and description to one line, with the full text in title", async () => {
    renderTab({ tasks: [task(9, LONG_ACTION, { priority: "High", description: LONG_DESCRIPTION })] });
    const card = await item(LONG_ACTION);
    const title = card.getByRole("heading", { level: 3 });
    expect(title.className).toContain("line-clamp-1");
    expect(title.getAttribute("title")).toBe(LONG_ACTION);
    const description = card.getByText(LONG_DESCRIPTION);
    expect(description.className).toContain("line-clamp-1");
    expect(description.getAttribute("title")).toBe(LONG_DESCRIPTION);
    expect(description.className).toContain("text-[15px]");
  });

  it("puts the badge at the right of the title, in the shared 28 px badge shape", async () => {
    renderTab();
    const card = await item("Stellungnahme entwerfen");
    const badge = card.getByText("Hoch");
    expect(badge.className).toContain("rounded-nav");
    expect(badge.className).toContain("text-sm");
    expect(badge.className).toContain("py-1");
    expect(badge.className).not.toContain("rounded-full");
    const title = card.getByRole("heading", { level: 3 });
    expect(title.contains(badge)).toBe(false);
    const badges = badge.closest("[data-badges]")!;
    expect(badges.className).toContain("shrink-0");
    expect(badges.parentElement!.className).toContain("justify-between");
  });

  it("shows the sources as plain text after a regular-weight QUELLE", async () => {
    renderTab();
    const card = await item("Stellungnahme vorbereiten");
    const label = card.getByText("Quelle");
    expect(label.className).toContain("font-normal");
    expect(label.parentElement!.className).toContain("text-[13px]");
    const sources = within(card.getByRole("list", { name: "Quellen" })).getAllByRole("listitem");
    sources.forEach((source) => {
      expect(source.className).not.toContain("bg-surface-muted");
      expect(source.className).not.toContain("rounded-nav");
    });
    expect(sources[1].className).toContain("[&+li]:before:content-['·']");
  });

  // CF-0007: several chunks of one document page were listed several times.
  it("shows each document and page once, on one line, with the full list in title", async () => {
    const repeated = summary({
      document_fact_sources: [
        { ...SOURCE_B, chunk_id: 31 },
        SOURCE_B,
        { ...SOURCE_B, chunk_id: 32, fact_index: 0 },
        { ...SOURCE_B, chunk_id: 33, page_number: 4 },
        SOURCE_A,
        { ...SOURCE_A, chunk_id: 11 },
        { ...SOURCE_B, chunk_id: 34, page_number: null },
      ],
    });
    responses["/cases/1/management-summaries/latest-approved"] = repeated;
    responses["/cases/1/management-summaries"] = [repeated];
    renderTab();
    const card = await item("Stellungnahme vorbereiten");
    const list = card.getByRole("list", { name: "Quellen" });
    const expected = ["rechnung.pdf, S. 3", "rechnung.pdf, S. 4", NOTE_A, "rechnung.pdf"];
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(expected);
    expect(list.getAttribute("title")).toBe(expected.join(" · "));
    expect(list.className).toContain("line-clamp-1");
    expect(list.className).not.toContain("flex-wrap");
  });

  it("uses the tighter spacing and padding of p. 6", async () => {
    renderTab();
    const card = await item("Stellungnahme vorbereiten");
    expect(screen.getByRole("list", { name: "Empfehlungen und Aufgaben" }).className).toContain("space-y-2.5");
    const article = screen.getByRole("article", { name: "Stellungnahme vorbereiten" });
    expect(article.className).toContain("py-4");
    expect(article.className).not.toContain("p-6");
    expect(card.getByText("01").className).toContain("text-lg");
  });
});
