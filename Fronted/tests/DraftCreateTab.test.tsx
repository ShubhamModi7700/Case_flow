import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type InitialEntry, MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";

import { api } from "../src/api";
import DraftCreateTab, {
  AUDIT_FAILED,
  BASIS_BEFORE_RUN,
  GENERATION_FAILED,
  POLL_INTERVAL_MS,
  POLL_MAX_READS,
  PREFILL_FROM_REVIEW,
} from "../src/components/case-detail/DraftCreateTab";
import type { AssistantSource } from "../src/services/ai";
import type { DraftGeneration } from "../src/services/draftCreate";
import type { DraftReview } from "../src/services/draftReview";
import { LocationProbe, probedNavigation, probedState, probedUrl } from "./locationProbe";
import type { CaseItem, DocumentItem } from "../src/types";

// Entwurf erstellen (UX simulation V5.2, p. 10). services/*.ts use the default
// export of ../src/api.
vi.mock("../src/api", () => {
  const api = { get: vi.fn(), post: vi.fn() };
  return { api, default: api };
});

const LATEST = "/cases/1/draft-generations/latest";
const RUN = "/cases/1/draft-generations";
const APPROVED_SUMMARY = "/cases/1/management-summaries/latest-approved";
const SUGGESTIONS = "/cases/1/ai-suggestions";
const INTELLIGENCE = "/cases/1/assistant/intelligence/latest";
const DOWNLOAD = "/documents/21/download";

const CASE = {
  id: 1, title: "Kaufpreisforderung", company: "Nordwerk", next_action: null,
  updated_at: "2026-12-01T10:00:00Z", user_can_edit: true,
} as unknown as CaseItem;

function doc(id: number, file_name: string, extra: Partial<DocumentItem> = {}): DocumentItem {
  return {
    id, case_id: 1, file_name, content_type: "application/octet-stream", file_size: 1000,
    description: null, uploaded_by: null, uploaded_at: "2026-11-20T10:00:00Z",
    processing_status: "Ready", processing_error: null, embedding_status: "Ready",
    chunk_count: 3, processed_at: null, document_role: "evidence", ...extra,
  };
}

const DOCUMENTS = [
  doc(11, "Kaufvertrag.pdf"),
  doc(12, "Schreiben.pdf"),
  doc(13, "Kontoauszug.pdf"),
  doc(18, "Alt_Entwurf.docx", { document_role: "draft" }),
];

function source(source_id: string, document_id: number, filename: string, page_number: number | null, extra: Partial<AssistantSource> = {}): AssistantSource {
  return {
    source_id, chunk_id: 10, document_id, filename, document_date: null, sender: null,
    page_number, sheet_name: null, email_section: null, is_attachment: false,
    parent_filename: null, root_email_filename: null, attachment_depth: 0, ...extra,
  };
}

function generation(extra: Partial<DraftGeneration> = {}): DraftGeneration {
  return {
    id: 4, case_id: 1, document_id: 21, document_filename: "KI-Entwurf_Stellungnahme_2026-12-03_0930.docx",
    document_processing_status: "Ready", embedding_status: "Ready",
    created_at: "2026-12-03T08:30:00Z", created_by: 7, prompt_version: "draft-generation-v1",
    settings: {
      document_type: "Stellungnahme", recipient: "Gegenseite", strategy: "Forderung bestreiten",
      tone: "Sachlich und bestimmt", additional_instructions: "Keine Anerkenntnisse formulieren.",
    },
    title: "Stellungnahme zur Kaufpreisforderung",
    sections: [
      {
        heading: "Sachverhalt",
        paragraphs: [
          { kind: "fact", text: "Der Vertrag regelt die Zahlung [S1].", source_ids: ["S1"], needs_source: false },
          { kind: "fact", text: "Am 16.11.2026 schrieb die Gegenseite [S3] [S2].", source_ids: ["S3", "S2"], needs_source: false },
          { kind: "fact", text: "Eine Zahlung ist behauptet.", source_ids: [], needs_source: true },
        ],
      },
      {
        heading: "Rechtliche Würdigung",
        paragraphs: [
          { kind: "argument", text: "Die Forderung ist nicht fällig [S4].", source_ids: ["S4", "S1"], needs_source: false },
        ],
      },
    ],
    open_issues: ["Zahlungsbehauptung und Zuordnung prüfen", "Zugang des Schreibens klären"],
    needs_source_count: 1,
    sources: [
      source("S1", 11, "Kaufvertrag.pdf", 4),
      source("S2", 12, "Schreiben.pdf", null, { document_date: "2026-11-16" }),
      source("S3", 12, "Schreiben.pdf", 2),
      source("S4", 13, "Kontoauszug.pdf", 1),
      source("S5", 14, "Nie_zitiert.pdf", 1),
    ],
    freshness: { status: "current", reasons: [] },
    ...extra,
  };
}

function snapshot(extra: Record<string, unknown> = {}, freshness: "current" | "outdated" = "current") {
  return {
    intelligence: {
      executive_summary: [], key_facts: [], documented_obligations: [], key_events: [], key_entities: [],
      evidence_map: [],
      contradictions: [{ text: "Zahlungsbehauptung widerspricht Kontoauszug", source_ids: [] }],
      information_gaps: ["Analyseumfang: 3 von 3 Dokumenten", "Zuordnung der Zahlung fehlt"],
      unresolved_issues: ["Zugang des Schreibens"],
      ...extra,
    },
    work_status: null,
    sources: [],
    freshness: { snapshot_id: 1, status: freshness, generated_at: "2026-12-01T10:00:00Z", generated_by: 7, can_refresh: true },
  };
}

let responses: Record<string, unknown>;

beforeEach(() => {
  responses = {
    [LATEST]: null, [APPROVED_SUMMARY]: null, [SUGGESTIONS]: [], [INTELLIGENCE]: snapshot(),
    [DOWNLOAD]: { download_url: "https://storage.example/entwurf.docx", file_name: "x.docx", expires_in: 60 },
  };
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    if (!(url in responses)) throw new Error(`unexpected GET ${url}`);
    const value = responses[url];
    if (value instanceof Error) throw value;
    return { data: value };
  });
  vi.mocked(api.post).mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type TabProps = {
  canEdit?: boolean;
  documents?: DocumentItem[];
  documentsNote?: ReactNode;
  caseItem?: CaseItem;
  onDocumentsChanged?: () => void;
  /** Router history; the last entry is the current URL. */
  entries?: InitialEntry[];
};

function tree({
  canEdit = true,
  documents = DOCUMENTS,
  documentsNote = null,
  caseItem = CASE,
  onDocumentsChanged = vi.fn(),
  entries,
}: TabProps) {
  return (
    <MemoryRouter initialEntries={entries}>
      <DraftCreateTab
        caseItem={caseItem}
        documents={documents}
        documentsNote={documentsNote}
        canEdit={canEdit}
        onDocumentsChanged={onDocumentsChanged}
      />
      {entries && <LocationProbe />}
    </MemoryRouter>
  );
}

function renderTab(props: TabProps = {}) {
  const onDocumentsChanged = props.onDocumentsChanged ?? vi.fn();
  const view = render(tree({ ...props, onDocumentsChanged }));
  return {
    onDocumentsChanged,
    rerender: (next: TabProps) => view.rerender(tree({ ...props, onDocumentsChanged, ...next })),
    unmount: view.unmount,
  };
}

function getUrls(): string[] {
  return vi.mocked(api.get).mock.calls.map(([url]) => url as string);
}

function form() {
  return within(screen.getByRole("region", { name: "Vorgaben für den Entwurf" }));
}

function basis() {
  return within(screen.getByRole("region", { name: "Grundlage für den Entwurf" }));
}

function result() {
  return within(screen.getByRole("region", { name: "KI-Entwurf" }));
}

async function openForm(props: TabProps = {}) {
  const rendered = renderTab(props);
  await screen.findByRole("region", { name: "Vorgaben für den Entwurf" });
  return rendered;
}

async function openResult(extra: Partial<DraftGeneration> = {}, props: TabProps = {}) {
  responses[LATEST] = generation(extra);
  const rendered = renderTab(props);
  await screen.findByRole("region", { name: "KI-Entwurf" });
  return rendered;
}

function createButton() {
  return basis().getByRole("button", { name: "Entwurf erstellen" });
}

async function typeStrategy(text = "Forderung bestreiten") {
  const strategy = form().getByRole("textbox", { name: "Strategie (Pflichtfeld)" });
  await userEvent.clear(strategy);
  await userEvent.type(strategy, text);
}

// ------------------------------------------------------------------ states

describe("loading and states", () => {
  it("shows the heading, the subline and the loading state", async () => {
    let resolve: (value: unknown) => void = () => undefined;
    vi.mocked(api.get).mockImplementation((url: string) =>
      url === LATEST ? new Promise((r) => { resolve = r; }) : Promise.resolve({ data: responses[url] }),
    );
    renderTab();
    expect(screen.getByRole("heading", { name: "Entwurf erstellen" })).toBeTruthy();
    expect(screen.getByText("Vorgaben und Quellen vor Generierung festlegen")).toBeTruthy();
    expect(screen.getByText("Entwurf wird geladen …")).toBeTruthy();
    resolve({ data: null });
    await screen.findByRole("region", { name: "Vorgaben für den Entwurf" });
  });

  it("shows a load error and retries", async () => {
    responses[LATEST] = new Error("offline");
    renderTab();
    expect(await screen.findByText("Der Entwurf konnte nicht geladen werden.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Vorgaben für den Entwurf" })).toBeNull();
    responses[LATEST] = null;
    await userEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    await screen.findByRole("region", { name: "Vorgaben für den Entwurf" });
    expect(getUrls().filter((url) => url === LATEST)).toHaveLength(2);
  });

  it("shows the form for editors when no draft exists", async () => {
    await openForm();
    expect(screen.getByRole("region", { name: "Grundlage für den Entwurf" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "KI-Entwurf" })).toBeNull();
    expect(basis().queryByRole("button", { name: "Abbrechen" })).toBeNull();
  });

  it("shows viewers only the empty note when no draft exists", async () => {
    renderTab({ canEdit: false });
    expect(await screen.findByText("Noch kein Entwurf vorhanden.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Vorgaben für den Entwurf" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Grundlage für den Entwurf" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Entwurf erstellen" })).toBeNull();
  });

  it("shows viewers the latest draft read-only", async () => {
    await openResult({}, { canEdit: false });
    expect(screen.queryByRole("button", { name: "Neuen Entwurf erstellen" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Entwurf erstellen" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Vorgaben für den Entwurf" })).toBeNull();
    expect(screen.getByRole("region", { name: "Grundlage für den Entwurf" })).toBeTruthy();
  });
});

describe("requests on opening", () => {
  it("sends no POST and only the read GETs for editors", async () => {
    await openForm();
    await waitFor(() => expect(getUrls()).toContain(INTELLIGENCE));
    expect(api.post).not.toHaveBeenCalled();
    expect(new Set(getUrls())).toEqual(new Set([LATEST, APPROVED_SUMMARY, SUGGESTIONS, INTELLIGENCE]));
  });

  it("sends only the latest GET for viewers", async () => {
    renderTab({ canEdit: false });
    await screen.findByText("Noch kein Entwurf vorhanden.");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getUrls()).toEqual([LATEST]);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("sends no POST and no prefill or Risiken GET when a draft is shown", async () => {
    await openResult();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getUrls()).toEqual([LATEST]);
    expect(api.post).not.toHaveBeenCalled();
  });
});

// -------------------------------------------------------------------- form

describe("Vorgaben form", () => {
  it("offers the fixed Dokumenttyp, Adressat and Ton values with defaults", async () => {
    await openForm();
    const type = form().getByRole("combobox", { name: "Dokumenttyp" }) as HTMLSelectElement;
    const recipient = form().getByRole("combobox", { name: "Adressat" }) as HTMLSelectElement;
    const tone = form().getByRole("combobox", { name: "Ton" }) as HTMLSelectElement;
    const texts = (select: HTMLSelectElement) => [...select.options].map((option) => option.text);
    expect(texts(type)).toEqual(["Stellungnahme", "Schreiben an Gegenseite", "Klageerwiderung", "Schriftsatz", "Andere …"]);
    expect(texts(recipient)).toEqual(["Gegenseite", "Gericht", "Mandant", "Behörde", "Andere …"]);
    expect(texts(tone)).toEqual(["Sachlich und bestimmt", "Sachlich und verbindlich", "Deeskalierend", "Nachdrücklich"]);
    expect(type.selectedOptions[0].text).toBe("Stellungnahme");
    expect(recipient.selectedOptions[0].text).toBe("Gegenseite");
    expect(tone.value).toBe("Sachlich und bestimmt");
    expect(form().getByRole("textbox", { name: "Zusätzliche Vorgabe (optional)" })).toBeTruthy();
    expect(form().queryByRole("textbox", { name: "Dokumenttyp (Andere)" })).toBeNull();
  });

  it("asks for free text with Andere … and keeps the button disabled until it is filled", async () => {
    await openForm();
    await typeStrategy();
    expect((createButton() as HTMLButtonElement).disabled).toBe(false);
    await userEvent.selectOptions(form().getByRole("combobox", { name: "Dokumenttyp" }), "Andere …");
    const other = form().getByRole("textbox", { name: "Dokumenttyp (Andere)" }) as HTMLInputElement;
    expect(other.required).toBe(true);
    expect(other.maxLength).toBe(200);
    expect((createButton() as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(other, "   ");
    expect((createButton() as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(other, "Mahnung");
    expect((createButton() as HTMLButtonElement).disabled).toBe(false);
    await userEvent.selectOptions(form().getByRole("combobox", { name: "Adressat" }), "Andere …");
    expect((createButton() as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(form().getByRole("textbox", { name: "Adressat (Andere)" }), "Versicherung");
    expect((createButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps the button disabled without a strategy of at least two characters", async () => {
    await openForm();
    await waitFor(() => expect(getUrls()).toContain(SUGGESTIONS));
    expect((createButton() as HTMLButtonElement).disabled).toBe(true);
    await typeStrategy("x");
    expect((createButton() as HTMLButtonElement).disabled).toBe(true);
    await typeStrategy("  x  ");
    expect((createButton() as HTMLButtonElement).disabled).toBe(true);
    await typeStrategy("xy");
    expect((createButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it("sends the trimmed settings with null for an empty additional instruction", async () => {
    vi.mocked(api.post).mockResolvedValue({ data: generation() });
    await openForm();
    await typeStrategy("  Forderung bestreiten  ");
    await userEvent.selectOptions(form().getByRole("combobox", { name: "Ton" }), "Deeskalierend");
    await userEvent.type(form().getByRole("textbox", { name: "Zusätzliche Vorgabe (optional)" }), "   ");
    await userEvent.click(createButton());
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.post).mock.calls[0][0]).toBe(RUN);
    expect(vi.mocked(api.post).mock.calls[0][1]).toEqual({
      document_type: "Stellungnahme",
      recipient: "Gegenseite",
      strategy: "Forderung bestreiten",
      tone: "Deeskalierend",
      additional_instructions: null,
    });
    expect(vi.mocked(api.post).mock.calls[0][2]).toEqual({ timeout: 300_000 });
  });

  it("sends the Andere … texts and the additional instruction, never the Risiken points", async () => {
    vi.mocked(api.post).mockResolvedValue({ data: generation() });
    await openForm();
    await screen.findByText("Zahlungsbehauptung widerspricht Kontoauszug");
    await userEvent.selectOptions(form().getByRole("combobox", { name: "Dokumenttyp" }), "Andere …");
    await userEvent.type(form().getByRole("textbox", { name: "Dokumenttyp (Andere)" }), " Mahnung ");
    await userEvent.selectOptions(form().getByRole("combobox", { name: "Adressat" }), "Andere …");
    await userEvent.type(form().getByRole("textbox", { name: "Adressat (Andere)" }), "Versicherung");
    await typeStrategy();
    await userEvent.type(form().getByRole("textbox", { name: "Zusätzliche Vorgabe (optional)" }), " Kurz halten. ");
    await userEvent.click(createButton());
    const payload = vi.mocked(api.post).mock.calls[0][1];
    expect(payload).toEqual({
      document_type: "Mahnung",
      recipient: "Versicherung",
      strategy: "Forderung bestreiten",
      tone: "Sachlich und bestimmt",
      additional_instructions: "Kurz halten.",
    });
    expect(JSON.stringify(payload)).not.toContain("Zahlungsbehauptung");
  });
});

describe("strategy prefill (shared with Schriftsatz prüfen)", () => {
  it("prefills with the approved summary's action", async () => {
    responses[APPROVED_SUMMARY] = { next_required_action: "KI-Vorschlag: Teilzahlung bestreiten.", action_justification: "x" };
    responses[SUGGESTIONS] = [{ status: "Approved", suggested_next_action: "Anderes", created_at: "2026-11-01T00:00:00Z" }];
    await openForm({ caseItem: { ...CASE, next_action: "Fallaktion" } });
    const strategy = form().getByRole("textbox", { name: "Strategie (Pflichtfeld)" }) as HTMLTextAreaElement;
    await waitFor(() => expect(strategy.value).toBe("Teilzahlung bestreiten."));
    expect(screen.getByText("Vorbelegt mit der Empfehlung aus der Fallübersicht. Bitte prüfen und anpassen.")).toBeTruthy();
  });

  it("prefills from the latest approved suggestion when no summary is approved", async () => {
    responses[SUGGESTIONS] = [
      { status: "Pending", suggested_next_action: "Offen", created_at: "2026-11-05T00:00:00Z" },
      { status: "Approved", suggested_next_action: "Zahlungsnachweis anfordern", created_at: "2026-11-01T00:00:00Z" },
    ];
    await openForm();
    const strategy = form().getByRole("textbox", { name: "Strategie (Pflichtfeld)" }) as HTMLTextAreaElement;
    await waitFor(() => expect(strategy.value).toBe("Zahlungsnachweis anfordern"));
  });

  it("prefills from the case's next action without approved content", async () => {
    await openForm({ caseItem: { ...CASE, next_action: "Mandant anrufen" } });
    const strategy = form().getByRole("textbox", { name: "Strategie (Pflichtfeld)" }) as HTMLTextAreaElement;
    await waitFor(() => expect(strategy.value).toBe("Mandant anrufen"));
  });

  it("leaves the field empty when the recommendation cannot be loaded", async () => {
    responses[SUGGESTIONS] = new Error("offline");
    await openForm();
    await waitFor(() => expect(getUrls()).toContain(SUGGESTIONS));
    const strategy = form().getByRole("textbox", { name: "Strategie (Pflichtfeld)" }) as HTMLTextAreaElement;
    expect(strategy.value).toBe("");
    expect(screen.queryByText(/Vorbelegt/)).toBeNull();
  });

  it("never replaces typed text with the prefill", async () => {
    let resolveSummary: (value: unknown) => void = () => undefined;
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === APPROVED_SUMMARY) return new Promise((resolve) => { resolveSummary = resolve; });
      return Promise.resolve({ data: responses[url] });
    });
    await openForm();
    const strategy = form().getByRole("textbox", { name: "Strategie (Pflichtfeld)" }) as HTMLTextAreaElement;
    await userEvent.type(strategy, "Eigene Strategie");
    resolveSummary({ data: { next_required_action: "Freigegeben" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(strategy.value).toBe("Eigene Strategie");
  });
});

// --------------------------------------------------------------------- run

describe("running a generation", () => {
  it("disables the form while running and shows the result afterwards", async () => {
    let resolvePost: (value: unknown) => void = () => undefined;
    vi.mocked(api.post).mockImplementation(() => new Promise((resolve) => { resolvePost = resolve; }));
    const { onDocumentsChanged } = await openForm();
    await typeStrategy();
    await userEvent.click(createButton());
    expect(screen.getByRole("status").textContent).toBe("KI-Entwurf wird erstellt … Das kann einige Minuten dauern.");
    expect((createButton() as HTMLButtonElement).disabled).toBe(true);
    expect((form().getByRole("combobox", { name: "Dokumenttyp" }) as HTMLSelectElement).disabled).toBe(true);
    expect((form().getByRole("textbox", { name: "Strategie (Pflichtfeld)" }) as HTMLTextAreaElement).disabled).toBe(true);
    await act(async () => resolvePost({ data: generation() }));
    expect(await screen.findByRole("region", { name: "KI-Entwurf" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Vorgaben für den Entwurf" })).toBeNull();
    expect(onDocumentsChanged).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it.each([
    [502, GENERATION_FAILED],
    [500, AUDIT_FAILED],
  ])("shows the backend's fixed %s text", async (status, detail) => {
    vi.mocked(api.post).mockRejectedValue({ response: { status, data: { detail } } });
    await openForm();
    await typeStrategy();
    await userEvent.click(createButton());
    expect((await screen.findByRole("alert")).textContent).toBe(detail);
    expect((createButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it.each([
    ["an exception text", { response: { status: 502, data: { detail: "OpenAI error: secret stack" } } }],
    ["a 422 list", { response: { status: 422, data: { detail: [{ msg: "value error" }] } } }],
    ["a 403", { response: { status: 403, data: { detail: "Keine Berechtigung" } } }],
    ["a network error", new Error("Network Error")],
  ])("shows the fixed text instead of %s", async (_label, error) => {
    vi.mocked(api.post).mockRejectedValue(error);
    await openForm();
    await typeStrategy();
    await userEvent.click(createButton());
    expect((await screen.findByRole("alert")).textContent).toBe(GENERATION_FAILED);
    expect(screen.queryByText(/secret|value error|Network/)).toBeNull();
  });

  it("opens a new form from the result and cancels back without a request", async () => {
    await openResult();
    await userEvent.click(result().getByRole("button", { name: "Neuen Entwurf erstellen" }));
    expect(await screen.findByRole("region", { name: "Vorgaben für den Entwurf" })).toBeTruthy();
    expect(basis().getByText(BASIS_BEFORE_RUN)).toBeTruthy();
    await userEvent.click(basis().getByRole("button", { name: "Abbrechen" }));
    expect(await screen.findByRole("region", { name: "KI-Entwurf" })).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------ result

describe("result card", () => {
  it("shows the label, file name, settings and status", async () => {
    await openResult();
    expect(result().getByText("KI-Entwurf · nicht bestätigt")).toBeTruthy();
    expect(result().getByText(/^Aktuell · erstellt am 03\.12\.2026, 09:30$/)).toBeTruthy();
    const name = result().getByRole("heading", { name: "KI-Entwurf_Stellungnahme_2026-12-03_0930.docx" });
    expect(name.getAttribute("title")).toBe("KI-Entwurf_Stellungnahme_2026-12-03_0930.docx");
    expect(result().getByText("Stellungnahme zur Kaufpreisforderung")).toBeTruthy();
    const settings = within(document.querySelector<HTMLElement>('dl[aria-label="Verwendete Vorgaben"]')!);
    for (const text of ["Stellungnahme", "Gegenseite", "Sachlich und bestimmt", "Forderung bestreiten", "Keine Anerkenntnisse formulieren."]) {
      expect(settings.getByText(text)).toBeTruthy();
    }
    expect(document.querySelector("[data-processing-status]")?.textContent).toBe("Verarbeitet");
    expect(result().getByText("1 Absatz ohne Fundstelle")).toBeTruthy();
    expect(result().getByText("Im Dokument mit „[Fundstelle fehlt – prüfen]“ markiert.")).toBeTruthy();
    const issues = within(result().getByRole("list", { name: "Offene Punkte" })).getAllByRole("listitem");
    expect(issues.map((item) => item.textContent)).toEqual([
      "Zahlungsbehauptung und Zuordnung prüfen", "Zugang des Schreibens klären",
    ]);
  });

  it("leaves out an empty additional instruction and counts missing sources in the plural", async () => {
    await openResult({
      settings: { ...generation().settings, additional_instructions: null },
      needs_source_count: 3, open_issues: [],
    });
    expect(result().queryByText("Zusätzliche Vorgabe")).toBeNull();
    expect(result().getByText("3 Absätze ohne Fundstelle")).toBeTruthy();
    expect(result().getByText("Keine offenen Punkte.")).toBeTruthy();
  });

  it("shows no hint when no paragraph lacks a source", async () => {
    await openResult({ needs_source_count: 0 });
    expect(result().getByText("0 Absätze ohne Fundstelle")).toBeTruthy();
    expect(result().queryByText(/Fundstelle fehlt/)).toBeNull();
  });

  it("shows Veraltet with one line per reason", async () => {
    await openResult({ freshness: { status: "outdated", reasons: ["case_documents_changed", "document_deleted"] }, document_id: null, document_processing_status: null, embedding_status: null });
    expect(result().getByText(/^Veraltet · erstellt am/)).toBeTruthy();
    expect(result().getByText("Die Dokumente der Fallakte haben sich seitdem geändert.")).toBeTruthy();
    expect(result().getByText("Das Entwurfsdokument wurde gelöscht oder aus dem Fall entfernt.")).toBeTruthy();
    expect(document.querySelector("[data-processing-status]")?.textContent).toBe("Dokument gelöscht");
    expect(result().queryByRole("button", { name: "Herunterladen (DOCX)" })).toBeNull();
  });

  it("downloads the DOCX through the existing download endpoint", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await openResult();
    await userEvent.click(result().getByRole("button", { name: "Herunterladen (DOCX)" }));
    await waitFor(() => expect(getUrls()).toContain(DOWNLOAD));
    expect(click).toHaveBeenCalledTimes(1);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("shows a download error in the card", async () => {
    responses[DOWNLOAD] = new Error("offline");
    await openResult();
    await userEvent.click(result().getByRole("button", { name: "Herunterladen (DOCX)" }));
    expect((await result().findByRole("alert")).textContent).toBe(
      "„KI-Entwurf_Stellungnahme_2026-12-03_0930.docx“ konnte nicht heruntergeladen werden.",
    );
  });

  it("prefers the live document status over the stored one", async () => {
    await openResult(
      { document_processing_status: "Ready", embedding_status: "Ready" },
      { documents: [...DOCUMENTS, doc(21, "KI-Entwurf.docx", { processing_status: "Failed", embedding_status: "Failed", document_role: "draft" })] },
    );
    expect(document.querySelector("[data-processing-status]")?.textContent).toBe("Verarbeitung fehlgeschlagen");
  });
});

// ----------------------------------------------------------------- polling

describe("polling the document status", () => {
  const PENDING = { document_processing_status: "Uploaded", embedding_status: "Pending" };

  function useIntervalTimers() {
    // Only the interval is faked; promises and setTimeout stay real.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  }

  /**
   * Like openResult, but inside act: the GET, the render and its effects
   * (which start the interval) are flushed before act returns. findByRole
   * alone resolves once the card is in the DOM; React runs the effects in a
   * separate Scheduler task, which can come after the test has already
   * advanced the fake clock (flaky "got 0 times").
   */
  async function openPolledResult(extra: Partial<DraftGeneration>, props: TabProps = {}) {
    responses[LATEST] = generation(extra);
    let rendered!: ReturnType<typeof renderTab>;
    await act(async () => {
      rendered = renderTab(props);
    });
    expect(screen.getByRole("region", { name: "KI-Entwurf" })).toBeTruthy();
    return rendered;
  }

  it("re-reads only the document list every 5 s while the draft is not processed", async () => {
    useIntervalTimers();
    const { onDocumentsChanged } = await openPolledResult(PENDING);
    expect(vi.getTimerCount()).toBe(1);
    expect(document.querySelector("[data-processing-status]")?.textContent).toBe("Wartet auf Verarbeitung");
    expect(onDocumentsChanged).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS));
    expect(onDocumentsChanged).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS * 2));
    expect(onDocumentsChanged).toHaveBeenCalledTimes(3);
    expect(getUrls()).toEqual([LATEST]);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("stops once the document list shows the draft processed", async () => {
    useIntervalTimers();
    const { onDocumentsChanged, rerender } = await openPolledResult(PENDING);
    expect(vi.getTimerCount()).toBe(1);
    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS));
    expect(onDocumentsChanged).toHaveBeenCalledTimes(1);
    rerender({ documents: [...DOCUMENTS, doc(21, "KI-Entwurf.docx", { document_role: "draft" })] });
    expect(document.querySelector("[data-processing-status]")?.textContent).toBe("Verarbeitet");
    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS * 5));
    expect(onDocumentsChanged).toHaveBeenCalledTimes(1);
  });

  it("stops when processing failed", async () => {
    useIntervalTimers();
    const { onDocumentsChanged, rerender } = await openPolledResult(PENDING);
    expect(vi.getTimerCount()).toBe(1);
    rerender({ documents: [doc(21, "KI-Entwurf.docx", { processing_status: "Failed", embedding_status: "Failed" })] });
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS * 5));
    expect(onDocumentsChanged).not.toHaveBeenCalled();
  });

  it("stops after 3 minutes and offers Status aktualisieren, which re-reads once", async () => {
    useIntervalTimers();
    const { onDocumentsChanged } = await openPolledResult(PENDING);
    expect(vi.getTimerCount()).toBe(1);
    expect(result().queryByRole("button", { name: "Status aktualisieren" })).toBeNull();
    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS * POLL_MAX_READS));
    expect(POLL_INTERVAL_MS * POLL_MAX_READS).toBe(180_000);
    expect(onDocumentsChanged).toHaveBeenCalledTimes(POLL_MAX_READS);
    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS * 10));
    expect(onDocumentsChanged).toHaveBeenCalledTimes(POLL_MAX_READS);
    await userEvent.click(result().getByRole("button", { name: "Status aktualisieren" }));
    expect(onDocumentsChanged).toHaveBeenCalledTimes(POLL_MAX_READS + 1);
    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS * 10));
    expect(onDocumentsChanged).toHaveBeenCalledTimes(POLL_MAX_READS + 1);
  });

  it("stops on unmount", async () => {
    useIntervalTimers();
    const { onDocumentsChanged, unmount } = await openPolledResult(PENDING);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS * 5));
    expect(onDocumentsChanged).not.toHaveBeenCalled();
  });

  it.each([
    ["processed", {}],
    ["deleted", { document_id: null, document_processing_status: null, embedding_status: null }],
  ])("does not poll when the draft is %s", async (_label, extra) => {
    useIntervalTimers();
    const { onDocumentsChanged } = await openPolledResult(extra);
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS * 5));
    expect(onDocumentsChanged).not.toHaveBeenCalled();
  });

  it("starts polling after a run that returns an unprocessed draft", async () => {
    useIntervalTimers();
    let resolvePost: (value: unknown) => void = () => undefined;
    vi.mocked(api.post).mockImplementation(() => new Promise((resolve) => { resolvePost = resolve; }));
    const { onDocumentsChanged } = await openForm();
    await typeStrategy();
    await userEvent.click(createButton());
    expect(vi.getTimerCount()).toBe(0);
    // Inside act: the result and its effects (the interval) are flushed.
    await act(async () => resolvePost({ data: generation(PENDING) }));
    expect(screen.getByRole("region", { name: "KI-Entwurf" })).toBeTruthy();
    expect(vi.getTimerCount()).toBe(1);
    expect(onDocumentsChanged).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS));
    expect(onDocumentsChanged).toHaveBeenCalledTimes(2);
  });
});

// --------------------------------------------------------- Grundlage card

describe("Grundlage card", () => {
  it("counts the evidence documents only, with the static rows and the review link", async () => {
    await openForm();
    expect(basis().getByRole("heading", { name: "Grundlage für den Entwurf" })).toBeTruthy();
    expect(basis().getByText("Fallakte mit 3 Dokumenten")).toBeTruthy();
    expect(basis().getByText("Fundstellen werden im Entwurf eingebunden.")).toBeTruthy();
    expect(basis().getByText("Belege aus der Fallakte")).toBeTruthy();
    expect(basis().getByText(BASIS_BEFORE_RUN)).toBeTruthy();
    expect(basis().getByText("Prüfung vor Freigabe")).toBeTruthy();
    expect(basis().getByText("Anschließender Second Review erforderlich.")).toBeTruthy();
    const link = basis().getByRole("link", { name: "Zur Schriftsatzprüfung" });
    expect(link.getAttribute("href")).toBe("/cases/1/schriftsatz-pruefen");
  });

  it("uses the singular and counts zero documents", async () => {
    await openForm({ documents: [doc(11, "Kaufvertrag.pdf")] });
    expect(basis().getByText("Fallakte mit 1 Dokument")).toBeTruthy();
    cleanup();
    await openForm({ documents: [doc(18, "Alt_Entwurf.docx", { document_role: "draft" })] });
    expect(basis().getByText("Fallakte mit 0 Dokumenten")).toBeTruthy();
  });

  it("shows the page's documents note instead of the count", async () => {
    await openForm({ documents: [], documentsNote: <p>Die Dokumente konnten nicht geladen werden.</p> });
    expect(basis().getByText("Die Dokumente konnten nicht geladen werden.")).toBeTruthy();
    expect(basis().queryByText(/^Fallakte mit/)).toBeNull();
  });

  it("shows the open points of the Risiken snapshot before a run", async () => {
    await openForm();
    // contradiction + one gap (the analysis note is not counted) + one open question
    expect(await basis().findByText("3 offene Prüfpunkte aus Risiken & Widersprüche")).toBeTruthy();
    expect(basis().getByText("Zahlungsbehauptung widerspricht Kontoauszug")).toBeTruthy();
    expect(basis().getByText("Nur zur Information; wird nicht an die KI übergeben.")).toBeTruthy();
    expect(basis().queryByText("Veraltet")).toBeNull();
  });

  it("marks an outdated snapshot and uses the singular", async () => {
    responses[INTELLIGENCE] = snapshot({ contradictions: [], information_gaps: [], unresolved_issues: ["Zugang klären"] }, "outdated");
    await openForm();
    expect(await basis().findByText(/^1 offener Prüfpunkt aus Risiken & Widersprüche/)).toBeTruthy();
    expect(basis().getByText("Veraltet")).toBeTruthy();
    expect(basis().getByText("Zugang klären")).toBeTruthy();
  });

  it.each([
    ["no snapshot", null, "Keine gespeicherte Risikoanalyse."],
    ["no open points", snapshot({ contradictions: [], information_gaps: [], unresolved_issues: [] }), "Keine offenen Prüfpunkte."],
    ["a load error", new Error("offline"), "Die Risikoanalyse konnte nicht geladen werden."],
  ])("handles %s", async (_label, value, text) => {
    responses[INTELLIGENCE] = value;
    await openForm();
    expect(await basis().findByText(text)).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("shows the cited documents of the draft after a run, up to two with + n weitere", async () => {
    await openResult();
    // S1 Kaufvertrag (doc 11), S3 Schreiben (doc 12, first cited), S4 Kontoauszug (doc 13); S5 never cited.
    expect(basis().getByText("Zitierte Dokumente")).toBeTruthy();
    const line = document.querySelector("[data-cited-documents]")!;
    expect(line.textContent).toBe("Kaufvertrag.pdf, S. 4 · Schreiben.pdf, S. 2 · + 1 weitere");
    expect(basis().queryByText(BASIS_BEFORE_RUN)).toBeNull();
    expect(basis().getByText("2 offene Punkte im Entwurf")).toBeTruthy();
    expect(basis().getByText("Zahlungsbehauptung und Zuordnung prüfen")).toBeTruthy();
    expect(getUrls()).not.toContain(INTELLIGENCE);
    // The latest draft's document id (session 4).
    expect(basis().getByRole("link", { name: "Zur Schriftsatzprüfung" }).getAttribute("href")).toBe("/cases/1/schriftsatz-pruefen?entwurf=21");
    expect(basis().queryByRole("button", { name: "Entwurf erstellen" })).toBeNull();
  });

  it("shows a date for a cited source without a page", async () => {
    const base = generation();
    await openResult({
      sections: [{ heading: "", paragraphs: [{ kind: "fact", text: "x [S2]", source_ids: ["S2"], needs_source: false }] }],
      sources: base.sources,
      open_issues: ["Nur einer"],
    });
    expect(document.querySelector("[data-cited-documents]")?.textContent).toBe("Schreiben.pdf vom 16.11.2026");
    expect(basis().getByText("1 offener Punkt im Entwurf")).toBeTruthy();
  });

  it("says so when the draft cites no document", async () => {
    await openResult({
      sections: [{ heading: "", paragraphs: [{ kind: "argument", text: "Nur Argument", source_ids: [], needs_source: false }] }],
      open_issues: [],
    });
    expect(document.querySelector("[data-cited-documents]")?.textContent).toBe("Der Entwurf zitiert keine Dokumente der Fallakte.");
    expect(basis().getByText("Der Entwurf nennt keine offenen Punkte.")).toBeTruthy();
  });

  it("puts the cards side by side in the p. 10 grid", async () => {
    await openForm();
    const grid = document.querySelector("[data-draft-create-grid]")!;
    expect(grid.className).toContain("lg:grid-cols-2");
    expect([...grid.children].map((child) => child.getAttribute("aria-label"))).toEqual([
      "Vorgaben für den Entwurf", "Grundlage für den Entwurf",
    ]);
  });
});

// --------------------------------------- loop with Schriftsatz prüfen (session 4)

const REVIEW_LATEST = "/cases/1/draft-reviews/latest";
const CREATE_URL = "/cases/1/entwurf-erstellen";
const REVIEW_STRATEGY = "Teilzahlung bestreiten, Aufrechnung vorbehalten.";

function storedReview(extra: Partial<DraftReview> = {}): DraftReview {
  return {
    id: 3, case_id: 1, document_id: 21, document_filename: "KI-Entwurf.docx",
    created_at: "2026-12-03T09:30:00Z", created_by: 7, prompt_version: "draft-review-v1",
    strategy: REVIEW_STRATEGY, additional_instructions: "Nur ein Hinweis zur Prüfung",
    draft_incomplete: false, draft_text_uncertain: false,
    points: [{
      kind: "contradiction", title: "Mögliches Teilanerkenntnis", explanation: "Zahlung als feststehend dargestellt.",
      impact: "Hoch", draft_passage_id: "E1", draft_quote: null, supporting_source_ids: [], contradicting_source_ids: [],
    }],
    passages: [], sources: [], unsupported_points: 0,
    freshness: { status: "current", reasons: [] },
    ...extra,
  };
}

function fromReview(id: string): InitialEntry[] {
  return [`${CREATE_URL}?aus_pruefung=${id}`];
}

function strategyValue(): string {
  return (form().getByRole("textbox", { name: "Strategie (Pflichtfeld)" }) as HTMLTextAreaElement).value;
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("Zur Schriftsatzprüfung with the latest draft (?entwurf)", () => {
  it("links to the latest draft also from the form behind Neuen Entwurf erstellen", async () => {
    await openResult();
    await userEvent.click(result().getByRole("button", { name: "Neuen Entwurf erstellen" }));
    await screen.findByRole("region", { name: "Vorgaben für den Entwurf" });
    expect(basis().getByRole("link", { name: "Zur Schriftsatzprüfung" }).getAttribute("href")).toBe(
      "/cases/1/schriftsatz-pruefen?entwurf=21",
    );
  });

  it.each([
    ["the document link is gone", { document_id: null }],
    ["the document was deleted", { freshness: { status: "outdated" as const, reasons: ["document_deleted" as const] } }],
  ])("is a plain link when %s", async (_label, extra) => {
    await openResult();
    expect(basis().getByRole("link", { name: "Zur Schriftsatzprüfung" }).getAttribute("href")).toBe(
      "/cases/1/schriftsatz-pruefen?entwurf=21",
    );
    cleanup();
    await openResult(extra);
    expect(basis().getByRole("link", { name: "Zur Schriftsatzprüfung" }).getAttribute("href")).toBe(
      "/cases/1/schriftsatz-pruefen",
    );
  });

  it("gives viewers the same link", async () => {
    await openResult({}, { canEdit: false });
    expect(basis().getByRole("link", { name: "Zur Schriftsatzprüfung" }).getAttribute("href")).toBe(
      "/cases/1/schriftsatz-pruefen?entwurf=21",
    );
  });
});

describe("opened from Schriftsatz prüfen (?aus_pruefung)", () => {
  it("prefills the review's strategy and removes the parameter", async () => {
    responses[REVIEW_LATEST] = storedReview();
    responses[APPROVED_SUMMARY] = { next_required_action: "Empfehlung aus der Übersicht", action_justification: "x" };
    renderTab({ entries: fromReview("3") });
    await screen.findByRole("region", { name: "Vorgaben für den Entwurf" });
    await waitFor(() => expect(strategyValue()).toBe(REVIEW_STRATEGY));
    expect(form().getByText(PREFILL_FROM_REVIEW)).toBeTruthy();
    expect(getUrls().filter((url) => url === REVIEW_LATEST)).toHaveLength(1);
    await waitFor(() => expect(probedUrl()).toBe(CREATE_URL));
    expect(api.post).not.toHaveBeenCalled();
  });

  it("opens the form over a stored draft; Abbrechen closes it and a later new draft uses the normal prefill", async () => {
    responses[LATEST] = generation();
    responses[REVIEW_LATEST] = storedReview();
    renderTab({ entries: fromReview("3") });
    await screen.findByRole("region", { name: "Vorgaben für den Entwurf" });
    await waitFor(() => expect(strategyValue()).toBe(REVIEW_STRATEGY));
    expect(screen.queryByRole("region", { name: "KI-Entwurf" })).toBeNull();

    await userEvent.click(basis().getByRole("button", { name: "Abbrechen" }));
    await settle();
    expect(screen.queryByRole("region", { name: "Vorgaben für den Entwurf" })).toBeNull();
    expect(screen.getByRole("region", { name: "KI-Entwurf" })).toBeTruthy();

    await userEvent.click(result().getByRole("button", { name: "Neuen Entwurf erstellen" }));
    await screen.findByRole("region", { name: "Vorgaben für den Entwurf" });
    await settle();
    expect(strategyValue()).toBe("");
    expect(screen.queryByText(PREFILL_FROM_REVIEW)).toBeNull();
    expect(getUrls().filter((url) => url === REVIEW_LATEST)).toHaveLength(1);
    expect(api.post).not.toHaveBeenCalled();
  });

  it.each([
    ["another review is the latest", storedReview({ id: 5 })],
    ["the case has no review", null],
    ["the review cannot be loaded", new Error("offline")],
  ])("leaves a stored draft shown when %s", async (_label, value) => {
    responses[LATEST] = generation();
    responses[REVIEW_LATEST] = value;
    renderTab({ entries: fromReview("3") });
    await screen.findByRole("region", { name: "KI-Entwurf" });
    await waitFor(() => expect(getUrls()).toContain(REVIEW_LATEST));
    await settle();
    expect(screen.queryByRole("region", { name: "Vorgaben für den Entwurf" })).toBeNull();
    expect(probedUrl()).toBe(CREATE_URL);
  });

  it.each([
    ["another review is the latest", storedReview({ id: 5 })],
    ["the case has no review", null],
    ["the review cannot be loaded", new Error("offline")],
  ])("falls back to the normal prefill when %s", async (_label, value) => {
    responses[REVIEW_LATEST] = value;
    responses[APPROVED_SUMMARY] = { next_required_action: "Teilzahlung prüfen.", action_justification: "x" };
    renderTab({ entries: fromReview("3") });
    await screen.findByRole("region", { name: "Vorgaben für den Entwurf" });
    await waitFor(() => expect(strategyValue()).toBe("Teilzahlung prüfen."));
    expect(form().getByText("Vorbelegt mit der Empfehlung aus der Fallübersicht. Bitte prüfen und anpassen.")).toBeTruthy();
    expect(form().queryByText(PREFILL_FROM_REVIEW)).toBeNull();
  });

  it("never replaces typed text with the review's strategy", async () => {
    let resolveReview: (value: unknown) => void = () => undefined;
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === REVIEW_LATEST) return new Promise((resolve) => { resolveReview = resolve; });
      return Promise.resolve({ data: responses[url] });
    });
    renderTab({ entries: fromReview("3") });
    await screen.findByRole("region", { name: "Vorgaben für den Entwurf" });
    await typeStrategy("Eigene Strategie");
    resolveReview({ data: storedReview() });
    await settle();
    // The review was read, and its strategy still did not replace the text.
    expect(getUrls()).toContain(REVIEW_LATEST);
    expect(strategyValue()).toBe("Eigene Strategie");
    expect(screen.queryByText(PREFILL_FROM_REVIEW)).toBeNull();
  });

  it.each([
    ["a value that is not a number", "abc"],
    ["zero", "0"],
    ["an empty value", ""],
  ])("ignores %s without reading the review, but removes it", async (_label, id) => {
    responses[REVIEW_LATEST] = storedReview();
    renderTab({ entries: fromReview(id) });
    await screen.findByRole("region", { name: "Vorgaben für den Entwurf" });
    await waitFor(() => expect(probedUrl()).toBe(CREATE_URL));
    await settle();
    expect(getUrls()).not.toContain(REVIEW_LATEST);
  });

  it.each([
    ["with a stored draft", true],
    ["without a draft", false],
  ])("changes nothing for viewers %s, but removes the parameter", async (_label, withDraft) => {
    if (withDraft) responses[LATEST] = generation();
    responses[REVIEW_LATEST] = storedReview();
    renderTab({ canEdit: false, entries: fromReview("3") });
    if (withDraft) await screen.findByRole("region", { name: "KI-Entwurf" });
    else await screen.findByText("Noch kein Entwurf vorhanden.");
    await waitFor(() => expect(probedUrl()).toBe(CREATE_URL));
    await settle();
    expect(screen.queryByRole("region", { name: "Vorgaben für den Entwurf" })).toBeNull();
    expect(getUrls()).toEqual([LATEST]);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("removes the parameter with replace, keeping other parameters and the router state", async () => {
    responses[REVIEW_LATEST] = storedReview();
    renderTab({
      entries: [
        "/cases/1/schriftsatz-pruefen",
        { pathname: CREATE_URL, search: "?aus_pruefung=3&ansicht=kurz", state: { from: "draft_review" } },
      ],
    });
    await screen.findByRole("region", { name: "Vorgaben für den Entwurf" });
    await waitFor(() => expect(probedUrl()).toBe(`${CREATE_URL}?ansicht=kurz`));
    expect(probedNavigation()).toBe("REPLACE");
    expect(probedState()).toBe(JSON.stringify({ from: "draft_review" }));
    await waitFor(() => expect(strategyValue()).toBe(REVIEW_STRATEGY));
    // No new history entry: one step back is the page before.
    await userEvent.click(screen.getByTestId("probe-back"));
    await waitFor(() => expect(probedUrl()).toBe("/cases/1/schriftsatz-pruefen"));
  });

  it("sends only the form's settings; nothing else from the review reaches the AI", async () => {
    responses[REVIEW_LATEST] = storedReview();
    vi.mocked(api.post).mockResolvedValue({ data: generation() });
    renderTab({ entries: fromReview("3") });
    await screen.findByRole("region", { name: "Vorgaben für den Entwurf" });
    await waitFor(() => expect(strategyValue()).toBe(REVIEW_STRATEGY));
    await userEvent.click(createButton());
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.post).mock.calls[0][0]).toBe(RUN);
    const payload = vi.mocked(api.post).mock.calls[0][1];
    expect(payload).toEqual({
      document_type: "Stellungnahme",
      recipient: "Gegenseite",
      strategy: REVIEW_STRATEGY,
      tone: "Sachlich und bestimmt",
      additional_instructions: null,
    });
    const sent = JSON.stringify(payload);
    expect(sent).not.toContain("Teilanerkenntnis");
    expect(sent).not.toContain("Nur ein Hinweis zur Prüfung");
  });
});
