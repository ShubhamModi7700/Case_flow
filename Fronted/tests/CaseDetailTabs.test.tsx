import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import App from "../src/App";
import { api } from "../src/api";

// Routing tests for the case tabs. They render the real App route table and
// use literal URLs only, so they also run against the code before the change.

vi.mock("../src/api", () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock("../src/AuthContext", () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => children,
  useAuth: () => ({
    user: { id: 7, email: "test@example.org", full_name: "Test", role: "User" },
    loading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock("../src/components/case-detail/OverviewTab", () => ({
  default: () => <div>Übersicht-Inhalt</div>,
}));
vi.mock("../src/components/case-detail/RecommendedActionTab", () => ({
  default: ({ onOpenAI }: { onOpenAI: () => void }) => (
    <div>
      Handlungsempfehlung-Inhalt
      <button type="button" onClick={onOpenAI}>
        Zu den KI-Vorschlägen
      </button>
    </div>
  ),
}));
vi.mock("../src/components/case-detail/assistant/CaseAssistant", () => ({
  default: () => <div>KI-Assistent-Inhalt</div>,
}));
vi.mock("../src/components/case-detail/KITab", () => ({
  default: () => <div>KI-Vorschläge-Inhalt</div>,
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
const RESPONSES: Record<string, unknown> = {
  "/cases/1": CASE,
  "/cases/1/tasks": [],
  "/cases/1/documents": [DOCUMENT],
  "/cases/1/timeline": [],
  "/cases/": [], // case list, reached by history.back() in the redirect test
};

function open(path: string) {
  window.history.replaceState(null, "", path);
  render(<App />);
}

function path() {
  return window.location.pathname;
}

beforeEach(() => {
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    if (!(url in RESPONSES)) throw new Error(`unexpected GET ${url}`);
    return { data: RESPONSES[url] };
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

  it("changes the URL when a tab is clicked, without reloading the case", async () => {
    open("/cases/1");
    await screen.findByText("Übersicht-Inhalt");
    expect(api.get).toHaveBeenCalledTimes(4);

    await userEvent.click(screen.getByRole("button", { name: "Dokumente (1)" }));

    expect(path()).toBe("/cases/1/dokumente");
    expect(await screen.findByText("kaufvertrag.pdf")).toBeTruthy();
    expect(screen.queryByText("Übersicht-Inhalt")).toBeNull();
    expect(api.get).toHaveBeenCalledTimes(4);
  });

  it("redirects an unknown tab name to the overview, replacing the history entry", async () => {
    window.history.replaceState(null, "", "/cases");
    window.history.pushState(null, "", "/cases/1/unbekannt");
    render(<App />);

    expect(await screen.findByText("Übersicht-Inhalt")).toBeTruthy();
    expect(path()).toBe("/cases/1/uebersicht");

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
    await userEvent.click(screen.getByRole("button", { name: "Dokumente (1)" }));
    await screen.findByText("kaufvertrag.pdf");
    await userEvent.click(screen.getByRole("button", { name: "Aufgaben (0)" }));
    expect(path()).toBe("/cases/1/aufgaben");
    expect(await screen.findByText("Aufgabenübersicht")).toBeTruthy();

    act(() => window.history.back());
    expect(await screen.findByText("kaufvertrag.pdf")).toBeTruthy();
    expect(path()).toBe("/cases/1/dokumente");

    act(() => window.history.forward());
    expect(await screen.findByText("Aufgabenübersicht")).toBeTruthy();
    expect(path()).toBe("/cases/1/aufgaben");

    act(() => window.history.go(-2));
    expect(await screen.findByText("Übersicht-Inhalt")).toBeTruthy();
    expect(path()).toBe("/cases/1");
    expect(api.get).toHaveBeenCalledTimes(4);
  });

  it("navigates to the KI-Vorschläge tab from the recommended-action tab", async () => {
    open("/cases/1/handlungsempfehlung");
    await userEvent.click(await screen.findByRole("button", { name: "Zu den KI-Vorschlägen" }));
    expect(path()).toBe("/cases/1/ki-vorschlaege");
    expect(await screen.findByText("KI-Vorschläge-Inhalt")).toBeTruthy();
  });
});
