import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import App from "../src/App";
import { api } from "../src/api";

// Load failures on the case page. Only a failed GET /cases/:id blocks the
// page; failed tasks, documents or timeline only affect the views that need
// them, each with its own "Erneut versuchen". No technical text is shown.
// Before, any one failure replaced the page with "Die Falldetails konnten
// nicht geladen werden. Prüfen Sie die Backend-Routen und die ausgewählte
// Fall-ID."

const auth = vi.hoisted(() => ({ role: "User" }));

vi.mock("../src/api", () => {
  const api = { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() };
  return { api, default: api };
});

vi.mock("../src/AuthContext", () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => children,
  useAuth: () => ({
    user: { id: 7, email: "test@example.org", full_name: "Test", role: auth.role },
    loading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

// Overview, Sachverhalt and Dokumente are real; the others show their data.
vi.mock("../src/components/case-detail/TodoTab", () => ({
  default: ({ tasks }: { tasks: { id: number; title: string }[] }) => (
    <div>Was-ist-zu-tun-Inhalt: {tasks.map((task) => task.title).join(",")}</div>
  ),
}));
vi.mock("../src/components/case-detail/DraftReviewTab", () => ({
  default: ({ documents }: { documents: { file_name: string }[] }) => (
    <div>Schriftsatz-Inhalt: {documents.map((document) => document.file_name).join(",")}</div>
  ),
}));
vi.mock("../src/components/case-detail/KITab", () => ({
  default: ({ documents }: { documents: { file_name: string }[] }) => (
    <div>KI-Vorschläge-Inhalt: {documents.map((document) => document.file_name).join(",")}</div>
  ),
}));
vi.mock("../src/components/case-detail/TimelineTab", () => ({
  default: ({ events }: { events: { id: number; description: string }[] }) => (
    <div>Verlauf-Inhalt: {events.map((event) => event.description).join(",")}</div>
  ),
}));
vi.mock("../src/components/case-detail/RisksTab", () => ({
  default: () => <div>Risiken-Inhalt</div>,
}));
vi.mock("../src/components/case-detail/assistant/CaseAssistant", () => ({
  default: () => <div>KI-Assistent-Inhalt</div>,
}));

const CASE = {
  id: 1, title: "Lieferstreit", company: "Muster GmbH", department: null,
  status: "In Progress", risk: "Medium", user_can_edit: true,
  responsible_person: "Anna Kern", next_action: "Mandant anrufen",
  primary_deadline: "2026-12-20", follow_up_date: null,
};
const TASK = { id: 4, case_id: 1, title: "Akte prüfen", status: "Open", due_date: "2026-12-10" };
const DOCUMENT = {
  id: 5, case_id: 1, file_name: "kaufvertrag.pdf", content_type: "application/pdf",
  file_size: 2048, description: null, uploaded_by: null, uploaded_at: "2026-11-20T10:00:00Z",
  processing_status: "Ready", processing_error: null, embedding_status: "Ready",
  chunk_count: 3, processed_at: null,
};
const EVENT = { id: 9, case_id: 1, event_type: "note", description: "Notiz angelegt", created_at: "2026-11-20T10:00:00Z" };

const CASE_URL = "/cases/1";
const TASKS_URL = "/cases/1/tasks";
const DOCUMENTS_URL = "/cases/1/documents";
const TIMELINE_URL = "/cases/1/timeline";

// Anything a developer would recognise: routes, IDs, status codes, raw errors.
const DEVELOPER_TEXT =
  /Backend|Route|Fall-ID|Statuscode|Serverstatus|\b[45]\d\d\b|Error|Exception|not found|\/cases|detail/i;

function httpError(status: number) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data: { detail: `Route ${CASE_URL} failed` } },
  });
}

let responses: Record<string, unknown>;
let failing: Record<string, unknown>;

beforeEach(() => {
  auth.role = "User";
  responses = {
    [CASE_URL]: CASE,
    [TASKS_URL]: [TASK],
    [DOCUMENTS_URL]: [DOCUMENT],
    [TIMELINE_URL]: [EVENT],
    "/cases/1/ai-suggestions": [],
    "/cases/1/management-summaries": [],
    "/cases/1/management-summaries/latest-approved": null,
    "/cases/1/assistant/intelligence/latest": null,
    "/dashboard/today": { today: "2026-12-02", timezone: "Europe/Berlin", total_open_cases: 1, items: [] },
  };
  failing = {};
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    if (url in failing) throw failing[url];
    if (!(url in responses)) throw new Error(`unexpected GET ${url}`);
    return { data: responses[url] };
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function open(path: string) {
  window.history.replaceState(null, "", path);
  render(<App />);
}

function tabBar() {
  return screen.queryByRole("navigation", { name: "Fallbereiche" });
}

function expectNoDeveloperText() {
  expect(document.body.textContent).not.toMatch(DEVELOPER_TEXT);
}

function callsSince(before: number): string[] {
  return vi.mocked(api.get).mock.calls.slice(before).map(([url]) => url as string);
}

async function retry(note: HTMLElement, url: string, expected: string | RegExp) {
  delete failing[url];
  const before = vi.mocked(api.get).mock.calls.length;
  await userEvent.click(within(note).getByRole("button", { name: "Erneut versuchen" }));
  expect(await screen.findByText(expected)).toBeTruthy();
  expect(callsSince(before)).toEqual([url]);
}

function alertWith(text: string): HTMLElement {
  const note = screen
    .getAllByRole("alert")
    .find((element) => element.textContent?.includes(text));
  expect(note, `note "${text}"`).toBeTruthy();
  return note!;
}

describe("the case request blocks the page", () => {
  it("404: says the case does not exist, links back to Meine Fälle, no retry", async () => {
    failing[CASE_URL] = httpError(404);
    open("/cases/1");
    expect(await screen.findByText("Dieser Fall existiert nicht oder wurde gelöscht.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "← Zurück zu Meine Fälle" }).getAttribute("href")).toBe("/cases");
    expect(screen.queryByRole("button", { name: "Erneut versuchen" })).toBeNull();
    expect(tabBar()).toBeNull();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expectNoDeveloperText();
  });

  it("an ID that is not a number reads as not found", async () => {
    open("/cases/abc");
    expect(await screen.findByText("Dieser Fall existiert nicht oder wurde gelöscht.")).toBeTruthy();
    expectNoDeveloperText();
  });

  it.each([
    ["a server error", httpError(500)],
    ["no response", Object.assign(new Error("Network Error"), { isAxiosError: true })],
  ])("%s: says the case could not be loaded, with retry and the link back", async (_name, error) => {
    failing[CASE_URL] = error;
    open("/cases/1");
    expect(await screen.findByText("Der Fall konnte nicht geladen werden.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "← Zurück zu Meine Fälle" }).getAttribute("href")).toBe("/cases");
    expect(tabBar()).toBeNull();
    expectNoDeveloperText();
  });

  it("Erneut versuchen loads the case and shows header and tabs", async () => {
    failing[CASE_URL] = httpError(500);
    open("/cases/1");
    const button = await screen.findByRole("button", { name: "Erneut versuchen" });
    delete failing[CASE_URL];
    await userEvent.click(button);
    const heading = await screen.findByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Muster GmbH · Lieferstreit");
    expect(tabBar()).toBeTruthy();
    expect(screen.queryByText("Der Fall konnte nicht geladen werden.")).toBeNull();
  });
});

describe("tasks fail", () => {
  beforeEach(() => {
    failing[TASKS_URL] = httpError(500);
  });

  it("shows header and tabs; the overview says the tasks are missing instead of counting none", async () => {
    open("/cases/1");
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Muster GmbH · Lieferstreit");
    expect(tabBar()).toBeTruthy();
    expect(await screen.findByText("Die Aufgaben konnten nicht geladen werden.")).toBeTruthy();

    const steps = within(screen.getByRole("region", { name: "Nächste Schritte" }));
    expect(steps.getByText("Die Aufgaben konnten nicht geladen werden.")).toBeTruthy();
    expect(steps.queryByText("Keine offenen Aufgaben")).toBeNull();

    const tiles = within(screen.getByRole("navigation", { name: "Fallbereiche im Überblick" }));
    const todoTile = tiles.getByRole("link", { name: /Was ist zu tun\?/ });
    expect(todoTile.textContent).toContain("Nicht geladen");
    expect(document.body.textContent).not.toMatch(/0 offene Aufgaben/);
    // Case dates are still known; task dates are not.
    expect(screen.getByText("Termine aus Aufgaben nicht geladen")).toBeTruthy();
    // Documents and timeline are unaffected.
    expect(tiles.getByRole("link", { name: /Dokumente/ }).textContent).toContain("1 Aktenstück");
    expect(tiles.getByRole("link", { name: /Verlauf/ }).textContent).toContain("1 Eintrag");
    expectNoDeveloperText();
  });

  it("overview: Erneut versuchen reloads only the tasks", async () => {
    open("/cases/1");
    await screen.findByText("Die Aufgaben konnten nicht geladen werden.");
    await retry(alertWith("Die Aufgaben"), TASKS_URL, "Akte prüfen");
    expect(screen.queryByText("Die Aufgaben konnten nicht geladen werden.")).toBeNull();
    expect(screen.getByRole("link", { name: /Was ist zu tun\?/ }).textContent).toContain("1 offene Aufgabe");
  });

  it("Was ist zu tun? shows the note instead of the tab, and retry reloads only the tasks", async () => {
    open("/cases/1/was-ist-zu-tun");
    const note = await screen.findByRole("alert");
    expect(note.textContent).toContain("Die Aufgaben konnten nicht geladen werden.");
    expect(screen.queryByText(/Was-ist-zu-tun-Inhalt/)).toBeNull();
    expectNoDeveloperText();
    await retry(note, TASKS_URL, "Was-ist-zu-tun-Inhalt: Akte prüfen");
  });

  it("Sachverhalt marks the task dates as missing, with retry", async () => {
    open("/cases/1/sachverhalt");
    expect(await screen.findByText("Termine aus Aufgaben nicht geladen")).toBeTruthy();
    expectNoDeveloperText();
    await retry(alertWith("Die Aufgaben"), TASKS_URL, /Akte prüfen/);
    expect(screen.queryByText("Termine aus Aufgaben nicht geladen")).toBeNull();
  });

  it("tabs that do not need tasks are unaffected", async () => {
    open("/cases/1/dokumente");
    expect(await screen.findByText("kaufvertrag.pdf")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("documents fail", () => {
  beforeEach(() => {
    failing[DOCUMENTS_URL] = httpError(503);
  });

  it("the overview shows no document count but the note", async () => {
    open("/cases/1");
    await screen.findByRole("heading", { level: 1 });
    const tiles = within(await screen.findByRole("navigation", { name: "Fallbereiche im Überblick" }));
    expect(tiles.getByRole("link", { name: /Dokumente/ }).textContent).toContain("Nicht geladen");
    expect(document.body.textContent).not.toMatch(/0 Aktenstücke/);
    expect(tiles.getByRole("link", { name: /Was ist zu tun\?/ }).textContent).toContain("1 offene Aufgabe");
    expectNoDeveloperText();
    await retry(alertWith("Die Dokumente"), DOCUMENTS_URL, "1 Aktenstück");
  });

  it("Dokumente shows the note instead of an empty list; retry reloads only the documents", async () => {
    open("/cases/1/dokumente");
    const note = await screen.findByRole("alert");
    expect(note.textContent).toContain("Die Dokumente konnten nicht geladen werden.");
    expect(screen.queryByText("Dokumente der Fallakte")).toBeNull();
    expect(tabBar()).toBeTruthy();
    expectNoDeveloperText();
    await retry(note, DOCUMENTS_URL, "kaufvertrag.pdf");
  });

  it("Schriftsatz prüfen shows the note; retry reloads only the documents", async () => {
    open("/cases/1/schriftsatz-pruefen");
    const note = await screen.findByRole("alert");
    expect(note.textContent).toContain("Die Dokumente konnten nicht geladen werden.");
    expect(screen.queryByText(/Schriftsatz-Inhalt/)).toBeNull();
    expectNoDeveloperText();
    await retry(note, DOCUMENTS_URL, "Schriftsatz-Inhalt: kaufvertrag.pdf");
  });

  it("KI-Vorschläge prüfen shows the note; retry reloads only the documents", async () => {
    open("/cases/1/ki-pruefung");
    const note = await screen.findByRole("alert");
    expect(note.textContent).toContain("Die Dokumente konnten nicht geladen werden.");
    expectNoDeveloperText();
    await retry(note, DOCUMENTS_URL, "KI-Vorschläge-Inhalt: kaufvertrag.pdf");
  });

  it("Was ist zu tun? still shows the tasks", async () => {
    open("/cases/1/was-ist-zu-tun");
    expect(await screen.findByText("Was-ist-zu-tun-Inhalt: Akte prüfen")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a failed retry shows the note again", async () => {
    open("/cases/1/dokumente");
    const note = await screen.findByRole("alert");
    await userEvent.click(within(note).getByRole("button", { name: "Erneut versuchen" }));
    await waitFor(() =>
      expect(within(screen.getByRole("alert")).getByRole("button", { name: "Erneut versuchen" })).toBeTruthy(),
    );
    expect(screen.queryByText("kaufvertrag.pdf")).toBeNull();
    expectNoDeveloperText();
  });
});

describe("timeline fails", () => {
  beforeEach(() => {
    failing[TIMELINE_URL] = httpError(500);
  });

  it("the overview tile shows no count; retry reloads only the timeline", async () => {
    open("/cases/1");
    await screen.findByRole("heading", { level: 1 });
    const tiles = within(await screen.findByRole("navigation", { name: "Fallbereiche im Überblick" }));
    expect(tiles.getByRole("link", { name: /Verlauf/ }).textContent).toContain("Nicht geladen");
    expect(document.body.textContent).not.toMatch(/0 Einträge/);
    expectNoDeveloperText();
    await retry(alertWith("Der Verlauf"), TIMELINE_URL, "1 Eintrag");
  });

  it("the Verlauf view shows the note; retry reloads only the timeline", async () => {
    open("/cases/1/aktivitaeten");
    const note = await screen.findByRole("alert");
    expect(note.textContent).toContain("Der Verlauf konnte nicht geladen werden.");
    expectNoDeveloperText();
    await retry(note, TIMELINE_URL, "Verlauf-Inhalt: Notiz angelegt");
  });
});
