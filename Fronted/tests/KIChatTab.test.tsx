import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

import { api } from "../src/api";
import CaseAssistant from "../src/components/case-detail/assistant/CaseAssistant";

// Phase 3 cleanup: the tab "KI-Assistent" is now "KI-Chat". Schriftsatzvorbereitung
// and Fallbericht are gone, and so are the old header, its intro sentence and
// the button row. The chat box is the tab's content, under a short notice.

vi.mock("../src/api", () => {
  const api = { get: vi.fn(), post: vi.fn(), delete: vi.fn() };
  return { api, default: api };
});

const NOTICE =
  "Antworten stammen nur aus den für Sie freigegebenen Falldokumenten und sind keine rechtliche Prüfung.";

beforeEach(() => {
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    if (url === "/cases/3/assistant/conversations") return { data: [] };
    throw new Error(`unexpected GET ${url}`);
  });
  vi.mocked(api.post).mockReset();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("KI-Chat tab", () => {
  it("shows no Schriftsatzvorbereitung, no Fallbericht and no button row", async () => {
    render(<CaseAssistant caseId={3} />);
    await screen.findByText("Wie kann ich Ihnen helfen?");

    for (const name of ["Fallbericht erstellen", "Kurzbericht", "Detailbericht", "Schriftsatzvorbereitung", "KI-Chat"]) {
      expect(screen.queryByRole("button", { name: new RegExp(name) })).toBeNull();
    }
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByText(/Fallbericht/)).toBeNull();
    expect(screen.queryByText(/Schriftsatzvorbereitung|Beweispaket|Gliederung/)).toBeNull();
    expect(screen.queryByRole("heading", { name: "KI-Assistent" })).toBeNull();
    expect(screen.queryByText(/Fragen Sie Case Flow zu diesem Vorgang/)).toBeNull();
    expect(document.body.textContent).not.toContain("KI-Assistent");
    // Neither the report nor the brief functions send anything.
    expect(api.post).not.toHaveBeenCalled();
  });

  it("shows the notice and the chat box as the content", async () => {
    render(<CaseAssistant caseId={3} />);
    await screen.findByText("Wie kann ich Ihnen helfen?");

    expect(screen.getByText(NOTICE)).toBeTruthy();
    const chat = screen.getByRole("region", { name: "KI-Chat" });
    expect(within(chat).getByRole("heading", { name: "KI-Chat" })).toBeTruthy();
    expect(within(chat).getByRole("textbox", { name: "Nachricht an Case Flow" })).toBeTruthy();
    expect(within(chat).getByRole("button", { name: "Neues Gespräch" })).toBeTruthy();
    expect(within(chat).getByRole("button", { name: /Senden/ })).toBeTruthy();
    // Nothing else is rendered beside the notice and the chat box.
    const root = chat.parentElement!;
    expect([...root.children].map((element) => element.tagName)).toEqual(["P", "SECTION"]);
  });
});
