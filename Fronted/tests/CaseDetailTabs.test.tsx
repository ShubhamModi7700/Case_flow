import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import App from "../src/App";
import { api } from "../src/api";

// Routing and header tests for the case view. They render the real App route
// table and use literal URLs only.

const auth = vi.hoisted(() => ({ role: "User" }));

// services/ai.ts uses the default export, CaseDetail the named one.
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

vi.mock("../src/components/case-detail/OverviewTab", () => ({
  default: () => <div>Übersicht-Inhalt</div>,
}));
vi.mock("../src/components/case-detail/SachverhaltTab", () => ({
  default: () => <div>Sachverhalt-Inhalt</div>,
}));
vi.mock("../src/components/case-detail/RisksTab", () => ({
  default: ({ caseId, canEdit }: { caseId: number; canEdit: boolean }) => (
    <div>Risiken-Inhalt {caseId} {canEdit ? "bearbeitbar" : "nur-lesen"}</div>
  ),
}));
vi.mock("../src/components/case-detail/TodoTab", () => ({
  default: ({ caseId, tasks, canEdit, onOpenAI, onTaskCreated, refreshHistory, deadlinePrefill, onDeadlinePrefillDone }: {
    caseId: number;
    tasks: { id: number; title: string }[];
    canEdit: boolean;
    onOpenAI: () => void;
    onTaskCreated: (task: unknown) => void;
    refreshHistory: () => Promise<void>;
    deadlinePrefill?: { item_key: string } | null;
    onDeadlinePrefillDone?: () => void;
  }) => (
    <div>
      <p>Was-ist-zu-tun-Inhalt {caseId} {canEdit ? "bearbeitbar" : "nur-lesen"}</p>
      {deadlinePrefill && (
        <p>
          Vorbelegt: {deadlinePrefill.item_key}
          <button type="button" onClick={onDeadlinePrefillDone}>Vorbelegung beenden</button>
        </p>
      )}
      <ul aria-label="Aufgaben im Tab">
        {tasks.map((task) => <li key={task.id}>{task.title}</li>)}
      </ul>
      <button type="button" onClick={onOpenAI}>
        Zu den KI-Vorschlägen
      </button>
      <button
        type="button"
        onClick={() => {
          onTaskCreated({ id: 99, title: "Neue Aufgabe", status: "Open" });
          void refreshHistory();
        }}
      >
        Aufgabe anlegen
      </button>
    </div>
  ),
}));
vi.mock("../src/components/case-detail/TimelineTab", () => ({
  default: () => <div>Verlauf-Inhalt</div>,
}));
vi.mock("../src/components/case-detail/assistant/CaseAssistant", () => ({
  default: () => <div>KI-Chat-Inhalt</div>,
}));
vi.mock("../src/components/case-detail/DraftReviewTab", () => ({
  default: ({ caseItem, documents, canEdit, onDocumentsChanged }: {
    caseItem: { id: number };
    documents: { file_name: string }[];
    canEdit: boolean;
    onDocumentsChanged: () => Promise<void>;
  }) => (
    <div>
      <p>
        Schriftsatz-Inhalt {caseItem.id} {canEdit ? "bearbeitbar" : "nur-lesen"}{" "}
        {documents.map((document) => document.file_name).join(",")}
      </p>
      <button type="button" onClick={() => void onDocumentsChanged()}>
        Dokumente neu laden
      </button>
    </div>
  ),
}));
vi.mock("../src/components/case-detail/DraftCreateTab", () => ({
  default: ({ caseItem, documents, documentsNote, canEdit, onDocumentsChanged }: {
    caseItem: { id: number };
    documents: { file_name: string }[];
    documentsNote: ReactNode;
    canEdit: boolean;
    onDocumentsChanged: () => Promise<void>;
  }) => (
    <div>
      <p>
        Entwurf-Inhalt {caseItem.id} {canEdit ? "bearbeitbar" : "nur-lesen"}{" "}
        {documents.map((document) => document.file_name).join(",")}
      </p>
      {documentsNote && <div data-testid="entwurf-dokumente-hinweis">{documentsNote}</div>}
      <button type="button" onClick={() => void onDocumentsChanged()}>
        Entwurfsdokumente neu laden
      </button>
    </div>
  ),
}));
vi.mock("../src/components/case-detail/KITab", () => ({
  default: ({ onCreateDeadline }: { onCreateDeadline?: (prefill: unknown) => void }) => (
    <div>
      <p>KI-Vorschläge-Inhalt</p>
      <button
        type="button"
        onClick={() => onCreateDeadline?.({ suggestion_id: 4, item_key: "u0", deadline_type: "Antwortfrist" })}
      >
        Als Frist anlegen
      </button>
    </div>
  ),
}));

const CASE = {
  id: 1, title: "Lieferstreit", company: "Muster GmbH", department: null,
  status: "In Progress", risk: "Medium", user_can_edit: true,
};
const DOCUMENT = {
  id: 5, case_id: 1, file_name: "kaufvertrag.pdf", content_type: "application/pdf",
  file_size: 2048, description: null, uploaded_by: null, uploaded_at: "2026-11-20T10:00:00Z",
  processing_status: "Ready", processing_error: null, embedding_status: "Ready",
  chunk_count: 3, processed_at: null,
};

let responses: Record<string, unknown>;

function open(path: string) {
  window.history.replaceState(null, "", path);
  render(<App />);
}

function path() {
  return window.location.pathname;
}

function tabBar() {
  return within(screen.getByRole("navigation", { name: "Fallbereiche" }));
}

beforeEach(() => {
  auth.role = "User";
  responses = {
    "/cases/1": CASE,
    "/cases/1/tasks": [],
    "/cases/1/documents": [DOCUMENT],
    "/cases/1/timeline": [],
    "/cases/1/ai-suggestions": [],
    "/cases/1/management-summaries": [],
    "/cases/1/analysis-status": { case_status: null, finished_at: null, documents: [] },
    "/cases/": [], // case list, reached by history.back() in the redirect tests
  };
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    if (!(url in responses)) throw new Error(`unexpected GET ${url}`);
    return { data: responses[url] };
  });
});
afterEach(cleanup);

describe("case tab in the URL", () => {
  it("opens the documents tab from /cases/1/dokumente", async () => {
    open("/cases/1/dokumente");
    expect(await screen.findByText("kaufvertrag.pdf")).toBeTruthy();
    expect(screen.queryByText("Übersicht-Inhalt")).toBeNull();
    expect(path()).toBe("/cases/1/dokumente");
  });

  it("shows the Dokumente tab in the p. 8 layout with the upload link inside it", async () => {
    responses["/cases/1/documents"] = [{ ...DOCUMENT, is_new_incoming: true, description: "Vertrag" }];
    open("/cases/1/dokumente");
    expect(await screen.findByRole("heading", { level: 2, name: "Dokumente der Fallakte" })).toBeTruthy();
    expect(screen.getByText("1 Dokument")).toBeTruthy();
    expect(screen.getByText("Neuer Eingang")).toBeTruthy();
    expect(screen.getByText("Hochgeladen am 20.11.2026 · Vertrag")).toBeTruthy();
    const uploads = screen.getAllByRole("link", { name: "+ Dokumente hinzufügen" });
    expect(uploads).toHaveLength(1);
    expect(uploads[0].getAttribute("href")).toBe("/documents?case_id=1&upload=1");
    expect(tabBar().getByRole("button", { name: "Dokumente" }).getAttribute("aria-current")).toBe("page");
    expect(path()).toBe("/cases/1/dokumente");
  });

  it("opens the Sachverhalt tab from /cases/1/sachverhalt", async () => {
    open("/cases/1/sachverhalt");
    expect(await screen.findByText("Sachverhalt-Inhalt")).toBeTruthy();
    expect(screen.queryByText("Übersicht-Inhalt")).toBeNull();
    expect(path()).toBe("/cases/1/sachverhalt");
    expect(tabBar().getByRole("button", { name: "Sachverhalt" }).getAttribute("aria-current")).toBe("page");
  });

  it("opens Sachverhalt from the tab bar", async () => {
    open("/cases/1");
    await screen.findByText("Übersicht-Inhalt");
    await userEvent.click(tabBar().getByRole("button", { name: "Sachverhalt" }));
    expect(path()).toBe("/cases/1/sachverhalt");
    expect(await screen.findByText("Sachverhalt-Inhalt")).toBeTruthy();
  });

  it("opens the Risiken tab from /cases/1/risiken with the case and edit right", async () => {
    open("/cases/1/risiken");
    expect(await screen.findByText("Risiken-Inhalt 1 bearbeitbar")).toBeTruthy();
    expect(screen.queryByText("Übersicht-Inhalt")).toBeNull();
    expect(path()).toBe("/cases/1/risiken");
    expect(
      tabBar().getByRole("button", { name: "Risiken & Widersprüche" }).getAttribute("aria-current"),
    ).toBe("page");
  });

  it("passes the missing edit right to the Risiken tab", async () => {
    responses["/cases/1"] = { ...CASE, user_can_edit: false };
    open("/cases/1/risiken");
    expect(await screen.findByText("Risiken-Inhalt 1 nur-lesen")).toBeTruthy();
  });

  it("opens Risiken & Widersprüche from the tab bar", async () => {
    open("/cases/1");
    await screen.findByText("Übersicht-Inhalt");
    await userEvent.click(tabBar().getByRole("button", { name: "Risiken & Widersprüche" }));
    expect(path()).toBe("/cases/1/risiken");
    expect(await screen.findByText(/Risiken-Inhalt/)).toBeTruthy();
  });

  it("changes the URL when a tab is clicked, without reloading the case", async () => {
    open("/cases/1");
    await screen.findByText("Übersicht-Inhalt");
    // Case, tasks, documents, timeline, the two lists for the pending count
    // and the status of the automatic analysis.
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(7));

    await userEvent.click(tabBar().getByRole("button", { name: "Dokumente" }));

    expect(path()).toBe("/cases/1/dokumente");
    expect(await screen.findByText("kaufvertrag.pdf")).toBeTruthy();
    expect(screen.queryByText("Übersicht-Inhalt")).toBeNull();
    expect(api.get).toHaveBeenCalledTimes(7);
  });

  it("redirects an unknown tab name to the overview, replacing the history entry", async () => {
    window.history.replaceState(null, "", "/cases");
    window.history.pushState(null, "", "/cases/1/unbekannt");
    render(<App />);

    expect(await screen.findByText("Übersicht-Inhalt")).toBeTruthy();
    expect(path()).toBe("/cases/1/falluebersicht");

    act(() => window.history.back());
    await waitFor(() => expect(path()).toBe("/cases"));
  });

  it("shows the overview at /cases/1 without changing the URL", async () => {
    open("/cases/1");
    expect(await screen.findByText("Übersicht-Inhalt")).toBeTruthy();
    expect(path()).toBe("/cases/1");
  });

  it("moves between tabs with browser back and forward", async () => {
    open("/cases/1");
    await screen.findByText("Übersicht-Inhalt");
    await userEvent.click(tabBar().getByRole("button", { name: "Dokumente" }));
    await screen.findByText("kaufvertrag.pdf");
    await userEvent.click(tabBar().getByRole("button", { name: "Was ist zu tun?" }));
    expect(path()).toBe("/cases/1/was-ist-zu-tun");
    expect(await screen.findByText(/Was-ist-zu-tun-Inhalt/)).toBeTruthy();

    act(() => window.history.back());
    expect(await screen.findByText("kaufvertrag.pdf")).toBeTruthy();
    expect(path()).toBe("/cases/1/dokumente");

    act(() => window.history.forward());
    expect(await screen.findByText(/Was-ist-zu-tun-Inhalt/)).toBeTruthy();
    expect(path()).toBe("/cases/1/was-ist-zu-tun");

    act(() => window.history.go(-2));
    expect(await screen.findByText("Übersicht-Inhalt")).toBeTruthy();
    expect(path()).toBe("/cases/1");
    expect(api.get).toHaveBeenCalledTimes(7);
  });

  it("opens the AI review from the recommendation in Was ist zu tun?", async () => {
    open("/cases/1/was-ist-zu-tun");
    await userEvent.click(await screen.findByRole("button", { name: "Zu den KI-Vorschlägen" }));
    expect(path()).toBe("/cases/1/ki-pruefung");
    expect(await screen.findByText("KI-Vorschläge-Inhalt")).toBeTruthy();
  });

  it("\"Als Frist anlegen\" in KI-Prüfung opens Was ist zu tun? with the add form prefilled", async () => {
    open("/cases/1/ki-pruefung");
    await userEvent.click(await screen.findByRole("button", { name: "Als Frist anlegen" }));
    expect(path()).toBe("/cases/1/was-ist-zu-tun");
    expect(await screen.findByText("Vorbelegt: u0")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Vorbelegung beenden" }));
    expect(screen.queryByText(/Vorbelegt:/)).toBeNull();
  });
});

describe("tab bar", () => {
  it("shows the simulation tabs that have content, in simulation order", async () => {
    open("/cases/1");
    await screen.findByText("Übersicht-Inhalt");
    const labels = tabBar().getAllByRole("button").map((button) => button.textContent);
    expect(labels).toEqual([
      "Fallübersicht", "Sachverhalt", "Was ist zu tun?", "Risiken & Widersprüche", "Dokumente",
      "Schriftsatz prüfen", "Entwurf erstellen", "KI-Chat",
    ]);
    expect(tabBar().getByRole("button", { name: "Fallübersicht" }).getAttribute("aria-current")).toBe("page");
  });

  it("opens Schriftsatz prüfen at /cases/1/schriftsatz-pruefen with the case, its documents and edit right", async () => {
    open("/cases/1/schriftsatz-pruefen");
    expect(await screen.findByText("Schriftsatz-Inhalt 1 bearbeitbar kaufvertrag.pdf")).toBeTruthy();
    expect(path()).toBe("/cases/1/schriftsatz-pruefen");
    expect(tabBar().getByRole("button", { name: "Schriftsatz prüfen" }).getAttribute("aria-current")).toBe("page");
  });

  it("passes read-only to Schriftsatz prüfen without edit rights", async () => {
    responses["/cases/1"] = { ...CASE, user_can_edit: false };
    open("/cases/1/schriftsatz-pruefen");
    expect(await screen.findByText("Schriftsatz-Inhalt 1 nur-lesen kaufvertrag.pdf")).toBeTruthy();
  });

  it("reloads only the documents for Schriftsatz prüfen and keeps the tab mounted", async () => {
    open("/cases/1/schriftsatz-pruefen");
    await screen.findByText(/Schriftsatz-Inhalt 1/);
    responses["/cases/1/documents"] = [{ ...DOCUMENT, file_name: "entwurf.docx", document_role: "draft" }];
    const before = vi.mocked(api.get).mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "Dokumente neu laden" }));
    expect(await screen.findByText("Schriftsatz-Inhalt 1 bearbeitbar entwurf.docx")).toBeTruthy();
    expect(vi.mocked(api.get).mock.calls.slice(before).map(([url]) => url)).toEqual(["/cases/1/documents"]);
  });

  it("opens Entwurf erstellen at /cases/1/entwurf-erstellen with the case, its documents and edit right", async () => {
    open("/cases/1/entwurf-erstellen");
    expect(await screen.findByText("Entwurf-Inhalt 1 bearbeitbar kaufvertrag.pdf")).toBeTruthy();
    expect(path()).toBe("/cases/1/entwurf-erstellen");
    expect(tabBar().getByRole("button", { name: "Entwurf erstellen" }).getAttribute("aria-current")).toBe("page");
    expect(screen.queryByTestId("entwurf-dokumente-hinweis")).toBeNull();
  });

  it("passes read-only to Entwurf erstellen without edit rights", async () => {
    responses["/cases/1"] = { ...CASE, user_can_edit: false };
    open("/cases/1/entwurf-erstellen");
    expect(await screen.findByText("Entwurf-Inhalt 1 nur-lesen kaufvertrag.pdf")).toBeTruthy();
  });

  it("keeps Entwurf erstellen open with the documents note when the documents fail to load", async () => {
    const original = vi.mocked(api.get).getMockImplementation()!;
    vi.mocked(api.get).mockImplementation(async (url: string, ...rest: unknown[]) => {
      if (url === "/cases/1/documents") throw new Error("down");
      return original(url, ...rest);
    });
    open("/cases/1/entwurf-erstellen");
    expect(await screen.findByText(/Entwurf-Inhalt 1 bearbeitbar/)).toBeTruthy();
    expect(screen.getByTestId("entwurf-dokumente-hinweis").textContent).toContain("Dokumente");
  });

  it("reloads only the documents for Entwurf erstellen and keeps the tab mounted", async () => {
    open("/cases/1/entwurf-erstellen");
    await screen.findByText(/Entwurf-Inhalt 1/);
    responses["/cases/1/documents"] = [
      DOCUMENT,
      { ...DOCUMENT, id: 6, file_name: "KI-Entwurf.docx", document_role: "draft" },
    ];
    const before = vi.mocked(api.get).mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "Entwurfsdokumente neu laden" }));
    expect(await screen.findByText("Entwurf-Inhalt 1 bearbeitbar kaufvertrag.pdf,KI-Entwurf.docx")).toBeTruthy();
    expect(vi.mocked(api.get).mock.calls.slice(before).map(([url]) => url)).toEqual(["/cases/1/documents"]);
  });

  it("opens Entwurf erstellen from the tab bar, between Schriftsatz prüfen and KI-Chat", async () => {
    open("/cases/1");
    await screen.findByText("Übersicht-Inhalt");
    await userEvent.click(tabBar().getByRole("button", { name: "Entwurf erstellen" }));
    expect(path()).toBe("/cases/1/entwurf-erstellen");
    expect(await screen.findByText(/Entwurf-Inhalt 1/)).toBeTruthy();
  });

  it("opens KI-Chat from the tab bar at /cases/1/ki-chat", async () => {
    open("/cases/1");
    await screen.findByText("Übersicht-Inhalt");
    await userEvent.click(tabBar().getByRole("button", { name: "Schriftsatz prüfen" }));
    expect(path()).toBe("/cases/1/schriftsatz-pruefen");
    await userEvent.click(tabBar().getByRole("button", { name: "KI-Chat" }));
    expect(path()).toBe("/cases/1/ki-chat");
    expect(await screen.findByText("KI-Chat-Inhalt")).toBeTruthy();
  });

  it("opens Was ist zu tun? at /cases/1/was-ist-zu-tun with the case's tasks and edit right", async () => {
    responses["/cases/1/tasks"] = [
      { id: 4, case_id: 1, title: "Mandant anrufen", status: "Open" },
      { id: 5, case_id: 1, title: "Akte prüfen", status: "Completed" },
    ];
    open("/cases/1/was-ist-zu-tun");
    expect(await screen.findByText("Was-ist-zu-tun-Inhalt 1 bearbeitbar")).toBeTruthy();
    expect(path()).toBe("/cases/1/was-ist-zu-tun");
    expect(tabBar().getByRole("button", { name: "Was ist zu tun?" }).getAttribute("aria-current")).toBe("page");
    const tasks = within(screen.getByRole("list", { name: "Aufgaben im Tab" }));
    expect(tasks.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Mandant anrufen", "Akte prüfen"]);
  });

  it("passes the missing edit right to Was ist zu tun?", async () => {
    responses["/cases/1"] = { ...CASE, user_can_edit: false };
    open("/cases/1/was-ist-zu-tun");
    expect(await screen.findByText("Was-ist-zu-tun-Inhalt 1 nur-lesen")).toBeTruthy();
  });

  it("adds a task created in Was ist zu tun? to the case and reloads the timeline", async () => {
    open("/cases/1/was-ist-zu-tun");
    await screen.findByText(/Was-ist-zu-tun-Inhalt/);
    const timelineCalls = () => vi.mocked(api.get).mock.calls.filter(([url]) => url === "/cases/1/timeline").length;
    expect(timelineCalls()).toBe(1);

    await userEvent.click(screen.getByRole("button", { name: "Aufgabe anlegen" }));
    const tasks = within(screen.getByRole("list", { name: "Aufgaben im Tab" }));
    expect(tasks.getByText("Neue Aufgabe")).toBeTruthy();
    await waitFor(() => expect(timelineCalls()).toBe(2));
  });
});

describe("former URL names", () => {
  it.each([
    ["uebersicht", "/cases/1/falluebersicht", "Übersicht-Inhalt"],
    ["handlungsempfehlung", "/cases/1/was-ist-zu-tun", "Was-ist-zu-tun-Inhalt 1 bearbeitbar"],
    ["aufgaben", "/cases/1/was-ist-zu-tun", "Was-ist-zu-tun-Inhalt 1 bearbeitbar"],
    ["verlauf", "/cases/1/aktivitaeten", "Verlauf-Inhalt"],
    ["ki-vorschlaege", "/cases/1/ki-pruefung", "KI-Vorschläge-Inhalt"],
    ["ki-assistent", "/cases/1/ki-chat", "KI-Chat-Inhalt"],
  ])("/cases/1/%s redirects to %s, replacing the history entry", async (former, target, content) => {
    window.history.replaceState(null, "", "/cases");
    window.history.pushState(null, "", `/cases/1/${former}`);
    render(<App />);

    expect(await screen.findByText(content)).toBeTruthy();
    expect(path()).toBe(target);

    act(() => window.history.back());
    await waitFor(() => expect(path()).toBe("/cases"));
  });
});

describe("case header", () => {
  it("shows breadcrumb, case number, company · title and status", async () => {
    open("/cases/1");
    const heading = await screen.findByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Muster GmbH · Lieferstreit");

    const breadcrumb = within(screen.getByRole("navigation", { name: "Brotkrumenpfad" }));
    expect(breadcrumb.getByRole("link", { name: "Meine Fälle" }).getAttribute("href")).toBe("/cases");
    expect(breadcrumb.getByText("CF-0001")).toBeTruthy();
    expect(screen.getByText("In Bearbeitung")).toBeTruthy();
  });

  it("cuts a long case title to two lines with the full title in its title attribute", async () => {
    const longTitle =
      "Kaufpreisforderung aus Liefervertrag über Druckmaschinen samt Wartung, Abbau, Ablöserechnung und behaupteter Teilzahlung";
    responses["/cases/1"] = { ...CASE, title: longTitle };
    open("/cases/1");
    const heading = await screen.findByRole("heading", { level: 1 });
    expect(heading.textContent).toBe(`Muster GmbH · ${longTitle}`);
    expect(heading.className).toContain("line-clamp-2");
    expect(heading.getAttribute("title")).toBe(`Muster GmbH · ${longTitle}`);
    // The title block may shrink, so the clamp works.
    expect((heading.parentElement as HTMLElement).className).toContain("min-w-0");
  });

  // CF-0007: the actions shared the row with the title and squeezed it to
  // half the width. They sit on the breadcrumb line now.
  it("puts the actions on the breadcrumb line, so the title has the full width", async () => {
    auth.role = "Manager";
    open("/cases/1");
    const heading = await screen.findByRole("heading", { level: 1 });
    const breadcrumb = screen.getByRole("navigation", { name: "Brotkrumenpfad" });
    const breadcrumbRow = breadcrumb.parentElement as HTMLElement;
    expect(breadcrumbRow.className).toContain("justify-between");

    const actions = [
      screen.getByRole("link", { name: /^KI-Vorschläge prüfen/ }),
      screen.getByRole("button", { name: "Fall bearbeiten" }),
      screen.getByRole("button", { name: "Fall löschen" }),
    ];
    for (const action of actions) {
      expect(breadcrumbRow.contains(action)).toBe(true);
      expect(breadcrumb.contains(action)).toBe(false);
    }
    // Nothing else shares the title row except the status badge.
    expect(breadcrumbRow.contains(heading)).toBe(false);
    const titleRow = heading.parentElement as HTMLElement;
    expect(within(titleRow).queryAllByRole("button")).toHaveLength(0);
    expect(within(titleRow).queryAllByRole("link")).toHaveLength(0);
    expect(heading.closest("header")!.querySelector("[class*='basis-[28rem]']")).toBeNull();
    expect(heading.className).toContain("line-clamp-2");
  });

  it("spreads the tabs over the width and sets the active one in semibold", async () => {
    open("/cases/1/dokumente");
    await screen.findByRole("heading", { level: 1 });
    expect(screen.getByRole("navigation", { name: "Fallbereiche" }).className).toContain("xl:justify-between");
    for (const tab of tabBar().getAllByRole("button")) {
      if (tab.getAttribute("aria-current") === "page") {
        expect(tab.textContent).toBe("Dokumente");
        expect(tab.className).toContain("font-semibold");
      } else {
        expect(tab.className).not.toContain("font-semibold");
      }
    }
  });

  it("shows the number of pending AI items and opens the review", async () => {
    responses["/cases/1/ai-suggestions"] = [
      { id: 1, status: "Pending" },
      { id: 2, status: "Approved" },
    ];
    responses["/cases/1/management-summaries"] = [{ id: 3, status: "Pending" }];
    open("/cases/1/dokumente");

    const badge = await screen.findByRole("link", { name: "KI-Vorschläge prüfen (2 offen)" });
    expect(within(badge).getByText("2")).toBeTruthy();

    await userEvent.click(badge);
    expect(path()).toBe("/cases/1/ki-pruefung");
    expect(await screen.findByText("KI-Vorschläge-Inhalt")).toBeTruthy();
    for (const tab of tabBar().getAllByRole("button")) {
      expect(tab.getAttribute("aria-current")).toBeNull();
    }

    await userEvent.click(screen.getByRole("link", { name: "Schließen" }));
    expect(path()).toBe("/cases/1/dokumente");
  });

  it("shows the automatic analysis in the header and its state per document in Dokumente", async () => {
    responses["/cases/1/analysis-status"] = {
      case_status: "running",
      finished_at: null,
      documents: [{ document_id: DOCUMENT.id, status: "pending" }],
    };
    open("/cases/1/dokumente");

    expect(await screen.findByText("Automatische Analyse läuft")).toBeTruthy();
    expect(await screen.findByText("Analyse ausstehend")).toBeTruthy();
  });

  it("shows no analysis chip for a case without automatic analysis", async () => {
    open("/cases/1/dokumente");
    await screen.findByText("kaufvertrag.pdf");
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/cases/1/analysis-status"));
    expect(screen.queryByText(/Automatische (Fall)?[Aa]nalyse/)).toBeNull();
    expect(screen.queryByText(/^Analyse /)).toBeNull();
  });

  it("keeps the page usable when the analysis status cannot be loaded", async () => {
    delete responses["/cases/1/analysis-status"];
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    open("/cases/1/dokumente");
    expect(await screen.findByText("kaufvertrag.pdf")).toBeTruthy();
    await waitFor(() => expect(consoleError).toHaveBeenCalled());
    expect(screen.queryByText(/Automatische (Fall)?[Aa]nalyse/)).toBeNull();
    consoleError.mockRestore();
  });

  it("keeps the review reachable without a count when nothing is pending", async () => {
    open("/cases/1");
    await screen.findByText("Übersicht-Inhalt");
    const badge = await screen.findByRole("link", { name: "KI-Vorschläge prüfen" });
    expect(badge.getAttribute("href")).toBe("/cases/1/ki-pruefung");
  });

  it("keeps the page usable when the pending count cannot be loaded", async () => {
    delete responses["/cases/1/ai-suggestions"];
    vi.spyOn(console, "error").mockImplementation(() => {});
    open("/cases/1");
    expect(await screen.findByText("Übersicht-Inhalt")).toBeTruthy();
    expect(screen.getByRole("link", { name: "KI-Vorschläge prüfen" })).toBeTruthy();
  });

  // 3 December: Verlauf is reached through the Fallübersicht tile only
  // (tested in CaseDetailLoadFailures.test.tsx, which renders the real tile).
  it("has no Verlauf link in the header", async () => {
    auth.role = "Manager";
    open("/cases/1/was-ist-zu-tun");
    await screen.findByText(/Was-ist-zu-tun-Inhalt/);
    expect(screen.queryByRole("link", { name: "Verlauf anzeigen" })).toBeNull();
    const header = screen.getByRole("heading", { level: 1 }).closest("header") as HTMLElement;
    for (const link of within(header).getAllByRole("link")) {
      expect(link.getAttribute("href")).not.toContain("aktivitaeten");
    }
    expect(within(header).getByRole("link", { name: /^KI-Vorschläge prüfen/ })).toBeTruthy();
  });

  it("keeps the Verlauf URL and closes back to the tab the user came from", async () => {
    window.history.replaceState({ usr: { from: "todo" }, key: "t", idx: 0 }, "", "/cases/1/aktivitaeten");
    render(<App />);
    expect(await screen.findByText("Verlauf-Inhalt")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Verlauf" })).toBeTruthy();

    await userEvent.click(screen.getByRole("link", { name: "Schließen" }));
    expect(path()).toBe("/cases/1/was-ist-zu-tun");
  });

  it("closes a directly opened Verlauf to the Fallübersicht", async () => {
    open("/cases/1/aktivitaeten");
    expect(await screen.findByText("Verlauf-Inhalt")).toBeTruthy();
    await userEvent.click(screen.getByRole("link", { name: "Schließen" }));
    expect(path()).toBe("/cases/1/falluebersicht");
  });

  it.each([
    ["Manager", true, true, true],
    ["User", true, true, false],
    ["User", false, false, false],
    ["Shareholder", false, false, false],
  ])("role %s with user_can_edit=%s: edit %s, delete %s", async (role, canEdit, edit, del) => {
    auth.role = role;
    responses["/cases/1"] = { ...CASE, user_can_edit: canEdit };
    open("/cases/1");
    await screen.findByRole("heading", { level: 1 });
    expect(Boolean(screen.queryByRole("button", { name: "Fall bearbeiten" }))).toBe(edit);
    expect(Boolean(screen.queryByRole("button", { name: "Fall löschen" }))).toBe(del);
  });
});

describe("case page alignment", () => {
  // p. 4: the case page starts 29 px after the sidebar like every other page
  // and runs to 29 px before the right edge, up to the shared maximum page
  // width (--spacing-page-max). The only element between main and the page is
  // the left-aligned max-width wrapper; nothing else limits or centres it.
  it.each(["/cases/1", "/cases/1/dokumente", "/cases/1/ki-chat"])(
    "%s sits left next to the sidebar, capped only by the shared page width",
    async (url) => {
      open(url);
      const heading = await screen.findByRole("heading", { level: 1 });
      const root = heading.closest("header")?.parentElement;
      const main = screen.getByRole("main");
      const wrapper = root?.parentElement;
      expect(wrapper?.parentElement).toBe(main);
      expect(wrapper?.className).toBe("max-w-page-max");
      expect(root?.className).not.toMatch(/\bmax-w-/);
      expect(root?.className).toContain("xl:px-page-gutter");
      expect(root?.className).not.toContain("xl:pl-page-gutter");
      for (let element = heading as HTMLElement | null; element && element !== wrapper; element = element.parentElement) {
        expect(element.className).not.toMatch(/\bmx-auto\b|\bmax-w-/);
      }
    },
  );
});
