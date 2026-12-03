import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type InitialEntry, MemoryRouter } from "react-router-dom";

import { api } from "../src/api";
import DraftReviewTab, {
  DRAFT_NOTICE,
  PREFILL_FROM_DRAFT,
  RUN_ERROR,
  findQuote,
  splitAtQuote,
} from "../src/components/case-detail/DraftReviewTab";
import type { AssistantSource } from "../src/services/ai";
import type { DraftGeneration } from "../src/services/draftCreate";
import { LocationProbe, probedNavigation, probedState, probedUrl } from "./locationProbe";
import type { DraftReview, DraftReviewPoint } from "../src/services/draftReview";
import type { CaseItem, DocumentItem } from "../src/types";

// Schriftsatz prüfen (UX simulation V5.2, p. 9). services/*.ts use the default
// export of ../src/api.
vi.mock("../src/api", () => {
  const api = { get: vi.fn(), post: vi.fn() };
  return { api, default: api };
});

const LATEST = "/cases/1/draft-reviews/latest";
const RUN = "/cases/1/draft-reviews";
const APPROVED_SUMMARY = "/cases/1/management-summaries/latest-approved";
const SUGGESTIONS = "/cases/1/ai-suggestions";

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
  doc(11, "Entwurf_Stellungnahme.docx"),
  doc(12, "Schreiben.pdf", { processing_status: "Partial" }),
  doc(13, "Tabelle.xlsx"),
  doc(14, "Neu.docx", { processing_status: "Extracting", embedding_status: "Pending" }),
  doc(15, "Kaputt.pdf", { processing_status: "Failed", embedding_status: "Failed" }),
  doc(16, "Wartet.docx", { processing_status: "Uploaded", embedding_status: "Pending" }),
  doc(17, "Ohne_Index.pdf", { embedding_status: "Pending" }),
  doc(18, "Alt_Entwurf.docx", { document_role: "draft" }),
];

function source(source_id: string, filename: string, page_number: number | null, extra: Partial<AssistantSource> = {}): AssistantSource {
  return {
    source_id, chunk_id: 10, document_id: 5, filename, document_date: null, sender: null,
    page_number, sheet_name: null, email_section: null, is_attachment: false,
    parent_filename: null, root_email_filename: null, attachment_depth: 0, ...extra,
  };
}

function point(extra: Partial<DraftReviewPoint> = {}): DraftReviewPoint {
  return {
    kind: "contradiction", title: "Mögliches Teilanerkenntnis",
    explanation: "Zahlung wird als feststehend dargestellt.", impact: "Hoch",
    draft_passage_id: "E3", draft_quote: "„Die Teilzahlung von 150.000 € wurde geleistet.“",
    supporting_source_ids: [], contradicting_source_ids: ["S1"], ...extra,
  };
}

const POINTS: DraftReviewPoint[] = [
  point(),
  point({
    kind: "missing_evidence", title: "Vertragsbestimmung fehlt",
    explanation: "Regelung zur Zahlungszuordnung fehlt.", impact: "Mittel",
    draft_passage_id: "E5", draft_quote: null,
    supporting_source_ids: ["S2"], contradicting_source_ids: ["S3", "S9"],
  }),
  point({
    kind: "wording_risk", title: "Unklare Formulierung", explanation: "Begriff mehrdeutig.",
    impact: "Unklar", draft_passage_id: "E1", draft_quote: "Wir nehmen Bezug",
    contradicting_source_ids: [],
  }),
];

function review(extra: Partial<DraftReview> = {}): DraftReview {
  return {
    id: 3, case_id: 1, document_id: 11, document_filename: "Entwurf_Stellungnahme.docx",
    created_at: "2026-12-02T09:30:00Z", created_by: 7, prompt_version: "draft-review-v1",
    strategy: "Teilzahlung bestreiten, Aufrechnung vorbehalten.", additional_instructions: null,
    draft_incomplete: false, draft_text_uncertain: false,
    points: POINTS,
    passages: [
      { passage_id: "E1", paragraph: 1, page_number: null, text: "Wir nehmen Bezug auf Ihr Schreiben vom 16. November 2026." },
      { passage_id: "E2", paragraph: 2, page_number: null, text: "Stellungnahme zum Schreiben" },
      { passage_id: "E3", paragraph: 3, page_number: null, text: "Unsere Mandantin hält fest: „Die Teilzahlung von 150.000 € wurde geleistet.“ Weitere Zahlungen folgen." },
      { passage_id: "E5", paragraph: 5, page_number: null, text: "Die Zuordnung der Zahlung ergibt sich aus dem Vertrag." },
    ],
    sources: [
      source("S1", "Kontoauszug.pdf", 2),
      source("S2", "Kaufvertrag.pdf", 4),
      source("S3", "Aktenvermerk.docx", null, { source_unavailable: true, unavailable_reason: "reprocessed" }),
    ],
    unsupported_points: 0,
    freshness: { status: "current", reasons: [] },
    ...extra,
  };
}

let responses: Record<string, unknown>;

beforeEach(() => {
  responses = { [LATEST]: null, [APPROVED_SUMMARY]: null, [SUGGESTIONS]: [] };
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
  vi.restoreAllMocks();
});

function renderTab({
  canEdit = true,
  documents = DOCUMENTS,
  caseItem = CASE,
  onDocumentsChanged = vi.fn(),
  entries,
}: {
  canEdit?: boolean;
  documents?: DocumentItem[];
  caseItem?: CaseItem;
  onDocumentsChanged?: () => void;
  /** Router history; the last entry is the current URL. */
  entries?: InitialEntry[];
} = {}) {
  render(
    <MemoryRouter initialEntries={entries}>
      <DraftReviewTab
        caseItem={caseItem}
        documents={documents}
        canEdit={canEdit}
        onDocumentsChanged={onDocumentsChanged}
      />
      {entries && <LocationProbe />}
    </MemoryRouter>,
  );
  return { onDocumentsChanged };
}

function getUrls(): string[] {
  return vi.mocked(api.get).mock.calls.map(([url]) => url as string);
}

function panel() {
  return within(screen.getByRole("region", { name: "Prüfung starten" }));
}

function excerpt() {
  return within(screen.getByRole("region", { name: "Auszug aus dem Entwurf" }));
}

function pointButtons() {
  return within(screen.getByRole("list", { name: "Prüfpunkte" })).getAllByRole("button");
}

async function openResult(extra: Partial<DraftReview> = {}, options: Parameters<typeof renderTab>[0] = {}) {
  responses[LATEST] = review(extra);
  renderTab(options);
  await screen.findByText("KI-Prüfung · nicht bestätigt");
}

describe("states", () => {
  it("shows the heading, the p. 9 subline and loading", () => {
    vi.mocked(api.get).mockImplementation(() => new Promise(() => undefined));
    renderTab();
    expect(screen.getByRole("heading", { level: 2, name: "Schriftsatz prüfen" })).toBeTruthy();
    expect(screen.getByText("Second Review · gegen Fallakte und vorgegebene Strategie")).toBeTruthy();
    expect(screen.getByText("Schriftsatzprüfung wird geladen …")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Prüfung starten" })).toBeNull();
  });

  it("shows a load error and loads again on retry", async () => {
    responses[LATEST] = new Error("offline");
    renderTab();
    expect(await screen.findByText("Die Schriftsatzprüfung konnte nicht geladen werden.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Prüfung starten" })).toBeNull();
    responses[LATEST] = review();
    await userEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    expect(await screen.findByText("KI-Prüfung · nicht bestätigt")).toBeTruthy();
    expect(getUrls().filter((url) => url === LATEST)).toHaveLength(2);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("shows the start panel to editors when no review exists", async () => {
    renderTab();
    expect(await screen.findByRole("region", { name: "Prüfung starten" })).toBeTruthy();
    expect(screen.queryByText("Noch keine Prüfung vorhanden.")).toBeNull();
  });

  it("shows viewers only a text, no start panel, and reads only the latest review", async () => {
    renderTab({ canEdit: false });
    expect(await screen.findByText("Noch keine Prüfung vorhanden.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Prüfung starten" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Prüfung starten" })).toBeNull();
    expect(getUrls()).toEqual([LATEST]);
  });

  it("shows viewers a stored review without a way to start a new one", async () => {
    await openResult({}, { canEdit: false });
    expect(pointButtons()).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "Neue Prüfung" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Prüfung starten" })).toBeNull();
    expect(getUrls()).toEqual([LATEST]);
  });

  it("shows a result without points", async () => {
    await openResult({ points: [], passages: [] });
    expect(screen.getByRole("heading", { name: "0 Punkte zur Prüfung" })).toBeTruthy();
    expect(screen.getByText("Die KI-Prüfung hat keine Prüfpunkte ergeben.")).toBeTruthy();
    expect(excerpt().getByRole("heading", { name: "Entwurf_Stellungnahme.docx" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Prüfpunkte" })).toBeNull();
  });
});

describe("requests on opening", () => {
  it("never sends a POST and reads the latest review once", async () => {
    renderTab();
    await screen.findByRole("region", { name: "Prüfung starten" });
    await waitFor(() => expect(getUrls()).toContain(SUGGESTIONS));
    expect(api.post).not.toHaveBeenCalled();
    expect(getUrls().filter((url) => url === LATEST)).toHaveLength(1);
    // Editors also read the approved recommendation (read only) for the prefill.
    expect(new Set(getUrls())).toEqual(new Set([LATEST, APPROVED_SUMMARY, SUGGESTIONS]));
  });

  it("sends no POST with a stored review either", async () => {
    await openResult();
    expect(api.post).not.toHaveBeenCalled();
    expect(getUrls()).toEqual([LATEST]);
  });
});

describe("start panel", () => {
  it("lists only DOCX and PDF documents and disables those not ready, with their status", async () => {
    renderTab();
    await screen.findByRole("region", { name: "Prüfung starten" });
    const select = await panel().findByRole("combobox", { name: "Entwurf (DOCX oder PDF)" });
    const options = within(select).getAllByRole("option") as HTMLOptionElement[];
    const byText = (start: string) => options.find((option) => option.textContent?.startsWith(start))!;

    expect(options.some((option) => option.textContent?.includes("Tabelle.xlsx"))).toBe(false);
    expect(byText("Entwurf_Stellungnahme.docx").disabled).toBe(false);
    expect(byText("Schreiben.pdf").disabled).toBe(false);
    expect(byText("Schreiben.pdf").textContent).toBe("Schreiben.pdf – Teilweise verarbeitet");
    expect(byText("Neu.docx").disabled).toBe(true);
    expect(byText("Neu.docx").textContent).toBe("Neu.docx – In Verarbeitung");
    expect(byText("Kaputt.pdf").disabled).toBe(true);
    expect(byText("Kaputt.pdf").textContent).toBe("Kaputt.pdf – Verarbeitung fehlgeschlagen");
    expect(byText("Wartet.docx").textContent).toBe("Wartet.docx – Wartet auf Verarbeitung");
    expect(byText("Wartet.docx").disabled).toBe(true);
    expect(byText("Ohne_Index.pdf").disabled).toBe(true);
    expect(byText("Ohne_Index.pdf").textContent).toBe("Ohne_Index.pdf – Indexierung nicht abgeschlossen");
    expect(byText("Alt_Entwurf.docx").textContent).toBe("Alt_Entwurf.docx (Entwurf)");
    expect(byText("Alt_Entwurf.docx").disabled).toBe(false);
  });

  it("says when the case has no DOCX or PDF document", async () => {
    renderTab({ documents: [doc(13, "Tabelle.xlsx")] });
    expect(await screen.findByText("In dieser Fallakte liegt kein DOCX- oder PDF-Dokument.")).toBeTruthy();
    expect(panel().getByRole("button", { name: "Prüfung starten" }).hasAttribute("disabled")).toBe(true);
  });

  it("states that the chosen document becomes a draft and links to the upload", async () => {
    renderTab();
    await screen.findByRole("region", { name: "Prüfung starten" });
    expect(panel().getByText(DRAFT_NOTICE)).toBeTruthy();
    expect(DRAFT_NOTICE).toContain("nicht mehr als Beleg");
    // The tab is called KI-Chat since the phase 3 cleanup.
    expect(panel().getByText(/Sachverhalt, Risiken, KI-Chat und Zusammenfassungen/)).toBeTruthy();
    expect(DRAFT_NOTICE).not.toContain("KI-Assistent");
    expect(panel().getByRole("link", { name: "Entwurf hochladen" }).getAttribute("href")).toBe(
      "/documents?case_id=1&upload=1",
    );
  });

  it("prefills the strategy with the approved summary's action", async () => {
    responses[APPROVED_SUMMARY] = { next_required_action: "KI-Vorschlag: Teilzahlung bestreiten.", action_justification: "x" };
    responses[SUGGESTIONS] = [{ status: "Approved", suggested_next_action: "Anderes", created_at: "2026-11-01T00:00:00Z" }];
    renderTab({ caseItem: { ...CASE, next_action: "Fallaktion" } });
    const strategy = await screen.findByRole("textbox", { name: "Strategie (Pflichtfeld)" });
    await waitFor(() => expect((strategy as HTMLTextAreaElement).value).toBe("Teilzahlung bestreiten."));
    expect(screen.getByText("Vorbelegt mit der Empfehlung aus der Fallübersicht. Bitte prüfen und anpassen.")).toBeTruthy();
  });

  it("prefills from the latest approved suggestion when no summary is approved", async () => {
    responses[SUGGESTIONS] = [
      { status: "Pending", suggested_next_action: "Offen", created_at: "2026-11-05T00:00:00Z" },
      { status: "Approved", suggested_next_action: "Zahlungsnachweis anfordern", created_at: "2026-11-01T00:00:00Z" },
    ];
    renderTab();
    const strategy = await screen.findByRole("textbox", { name: "Strategie (Pflichtfeld)" });
    await waitFor(() => expect((strategy as HTMLTextAreaElement).value).toBe("Zahlungsnachweis anfordern"));
  });

  it("prefills from the case's next action without approved content", async () => {
    renderTab({ caseItem: { ...CASE, next_action: "Mandant anrufen" } });
    const strategy = await screen.findByRole("textbox", { name: "Strategie (Pflichtfeld)" });
    await waitFor(() => expect((strategy as HTMLTextAreaElement).value).toBe("Mandant anrufen"));
  });

  it("leaves the field empty and usable when the recommendation cannot be loaded", async () => {
    responses[SUGGESTIONS] = new Error("offline");
    renderTab();
    const strategy = await screen.findByRole("textbox", { name: "Strategie (Pflichtfeld)" });
    await waitFor(() => expect(getUrls()).toContain(SUGGESTIONS));
    expect((strategy as HTMLTextAreaElement).value).toBe("");
    expect(screen.queryByText(/Vorbelegt/)).toBeNull();
  });

  it("never replaces typed text with the prefill", async () => {
    let resolveSummary: (value: unknown) => void = () => undefined;
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === APPROVED_SUMMARY) return new Promise((resolve) => { resolveSummary = resolve; });
      return Promise.resolve({ data: responses[url] });
    });
    renderTab();
    const strategy = await screen.findByRole("textbox", { name: "Strategie (Pflichtfeld)" });
    await userEvent.type(strategy, "Eigene Strategie");
    resolveSummary({ data: { next_required_action: "Freigegeben" } });
    await waitFor(() => expect(getUrls()).toContain(SUGGESTIONS));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((strategy as HTMLTextAreaElement).value).toBe("Eigene Strategie");
  });

  it("keeps the button disabled without a document or a strategy", async () => {
    renderTab();
    await screen.findByRole("region", { name: "Prüfung starten" });
    const button = await panel().findByRole("button", { name: "Prüfung starten" });
    const strategy = panel().getByRole("textbox", { name: "Strategie (Pflichtfeld)" });
    expect(button.hasAttribute("disabled")).toBe(true);
    await userEvent.type(strategy, "Bestreiten");
    expect(button.hasAttribute("disabled")).toBe(true);
    await userEvent.selectOptions(panel().getByRole("combobox"), "11");
    expect(button.hasAttribute("disabled")).toBe(false);
    await userEvent.clear(strategy);
    await userEvent.type(strategy, " x ");
    expect(button.hasAttribute("disabled")).toBe(true);
    await userEvent.click(button);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("sends the trimmed payload with null notes and shows the result", async () => {
    vi.mocked(api.post).mockResolvedValue({ data: review() });
    const { onDocumentsChanged } = renderTab();
    await screen.findByRole("region", { name: "Prüfung starten" });
    await userEvent.selectOptions(panel().getByRole("combobox"), "12");
    await userEvent.type(panel().getByRole("textbox", { name: "Strategie (Pflichtfeld)" }), "  Teilzahlung bestreiten  ");
    await userEvent.type(panel().getByRole("textbox", { name: "Hinweise (optional)" }), "   ");
    await userEvent.click(panel().getByRole("button", { name: "Prüfung starten" }));

    expect(api.post).toHaveBeenCalledTimes(1);
    const [url, payload] = vi.mocked(api.post).mock.calls[0];
    expect(url).toBe(RUN);
    expect(payload).toEqual({ document_id: 12, strategy: "Teilzahlung bestreiten", additional_instructions: null });
    expect(await screen.findByText("KI-Prüfung · nicht bestätigt")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Prüfung starten" })).toBeNull();
    expect(onDocumentsChanged).toHaveBeenCalledTimes(1);
    expect(getUrls().filter((item) => item === LATEST)).toHaveLength(1);
  });

  it("sends the trimmed notes when given", async () => {
    vi.mocked(api.post).mockResolvedValue({ data: review() });
    renderTab();
    await screen.findByRole("region", { name: "Prüfung starten" });
    await userEvent.selectOptions(panel().getByRole("combobox"), "11");
    await userEvent.type(panel().getByRole("textbox", { name: "Strategie (Pflichtfeld)" }), "Bestreiten");
    await userEvent.type(panel().getByRole("textbox", { name: "Hinweise (optional)" }), " Ton sachlich ");
    await userEvent.click(panel().getByRole("button", { name: "Prüfung starten" }));
    expect(vi.mocked(api.post).mock.calls[0][1]).toEqual({
      document_id: 11, strategy: "Bestreiten", additional_instructions: "Ton sachlich",
    });
  });

  it("shows the running state and disables the button", async () => {
    vi.mocked(api.post).mockImplementation(() => new Promise(() => undefined));
    renderTab();
    await screen.findByRole("region", { name: "Prüfung starten" });
    await userEvent.selectOptions(panel().getByRole("combobox"), "11");
    await userEvent.type(panel().getByRole("textbox", { name: "Strategie (Pflichtfeld)" }), "Bestreiten");
    await userEvent.click(panel().getByRole("button", { name: "Prüfung starten" }));
    expect(panel().getByRole("status").textContent).toBe("KI-Prüfung läuft … Das kann einige Minuten dauern.");
    expect(panel().getByRole("button", { name: "Prüfung starten" }).hasAttribute("disabled")).toBe(true);
    await userEvent.click(panel().getByRole("button", { name: "Prüfung starten" }));
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  async function failWith(status: number, detail: unknown) {
    vi.mocked(api.post).mockRejectedValue({ response: { status, data: { detail } } });
    const { onDocumentsChanged } = renderTab();
    await screen.findByRole("region", { name: "Prüfung starten" });
    await userEvent.selectOptions(panel().getByRole("combobox"), "11");
    await userEvent.type(panel().getByRole("textbox", { name: "Strategie (Pflichtfeld)" }), "Bestreiten");
    await userEvent.click(panel().getByRole("button", { name: "Prüfung starten" }));
    const alert = await panel().findByRole("alert");
    expect(onDocumentsChanged).not.toHaveBeenCalled();
    return alert.textContent;
  }

  it("shows a fixed text on a failed run, never the API detail", async () => {
    expect(await failWith(502, "OpenAI timeout: secret stack")).toBe(RUN_ERROR);
    expect(screen.queryByText(/secret stack/)).toBeNull();
    expect(screen.getByRole("region", { name: "Prüfung starten" })).toBeTruthy();
  });

  it("shows the fixed text for an unknown 422 detail", async () => {
    expect(await failWith(422, [{ msg: "String should have at least 2 characters" }])).toBe(RUN_ERROR);
  });

  it("shows the backend's own fixed message for a draft that is too long", async () => {
    expect(await failWith(422, "Der Entwurf ist zu lang für die Prüfung.")).toBe("Der Entwurf ist zu lang für die Prüfung.");
  });

  it("opens the panel for a new review from a stored one and closes it again", async () => {
    await openResult();
    expect(screen.queryByRole("region", { name: "Prüfung starten" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Neue Prüfung" }));
    expect(screen.getByRole("region", { name: "Prüfung starten" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Prüfpunkte" })).toBeTruthy();
    await userEvent.click(panel().getByRole("button", { name: "Abbrechen" }));
    expect(screen.queryByRole("region", { name: "Prüfung starten" })).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
  });
});

describe("result", () => {
  it("shows the label, the date, the strategy and no outdated note for a current review", async () => {
    await openResult();
    expect(screen.getByText("Aktuell · erstellt am 02.12.2026, 10:30")).toBeTruthy();
    const strategy = screen.getByText("Strategie: Teilzahlung bestreiten, Aufrechnung vorbehalten.");
    expect(strategy.getAttribute("title")).toBe("Teilzahlung bestreiten, Aufrechnung vorbehalten.");
    expect(strategy.className).toContain("line-clamp-1");
    expect(screen.queryByText(/Veraltet/)).toBeNull();
    expect(document.querySelector('[aria-label="Hinweise zur Prüfung"]')).toBeNull();
  });

  it("shows Veraltet with each reason", async () => {
    await openResult({
      freshness: { status: "outdated", reasons: ["draft_reprocessed", "draft_deleted", "case_documents_changed"] },
    });
    expect(screen.getByText("Veraltet · erstellt am 02.12.2026, 10:30")).toBeTruthy();
    expect(screen.getByText("Der Entwurf wurde seitdem neu verarbeitet.")).toBeTruthy();
    expect(screen.getByText("Der Entwurf wurde gelöscht oder aus dem Fall entfernt.")).toBeTruthy();
    expect(screen.getByText("Die Dokumente der Fallakte haben sich seitdem geändert.")).toBeTruthy();
  });

  it("notes a Partial draft, uncertain text and hidden points", async () => {
    await openResult({ draft_incomplete: true, draft_text_uncertain: true, unsupported_points: 2 });
    expect(screen.getByText("Der Entwurf war nur teilweise verarbeitet. Geprüft wurde nur der lesbare Inhalt.")).toBeTruthy();
    expect(
      screen.getByText("Der Text des Entwurfs ließ sich an einzelnen Stellen nicht exakt zusammensetzen. Absatzangaben können abweichen."),
    ).toBeTruthy();
    expect(screen.getByText("2 KI-Punkte ohne gültige Fundstelle wurden ausgeblendet.")).toBeTruthy();
  });

  it("lays out the excerpt and the points side by side as on p. 9", async () => {
    await openResult();
    const grid = document.querySelector("[data-draft-review-grid]")!;
    expect(grid.className).toContain("lg:grid-cols-[minmax(0,3fr)_minmax(0,4fr)]");
    expect(grid.children[0].getAttribute("aria-label")).toBe("Auszug aus dem Entwurf");
    expect(grid.children[1].getAttribute("aria-label")).toBe("3 Punkte zur Prüfung");
    expect(screen.getByRole("heading", { name: "3 Punkte zur Prüfung" })).toBeTruthy();
  });

  it("uses the singular for one point", async () => {
    await openResult({ points: [POINTS[0]] });
    expect(screen.getByRole("heading", { name: "1 Punkt zur Prüfung" })).toBeTruthy();
  });

  it("shows icon, title, explanation and impact badge per point, clamped with full titles", async () => {
    await openResult();
    const [first, second, third] = pointButtons();

    expect(within(first).getByRole("img", { name: "Widerspruch" })).toBeTruthy();
    expect(within(second).getByRole("img", { name: "Fehlender Beleg" })).toBeTruthy();
    expect(within(third).getByRole("img", { name: "Formulierungsrisiko" })).toBeTruthy();
    expect(within(first).getByRole("img").querySelector("svg")?.getAttribute("class")).toContain("text-danger");
    expect(within(second).getByRole("img").querySelector("svg")?.getAttribute("class")).toContain("text-brand");

    const title = within(first).getByText("Mögliches Teilanerkenntnis");
    expect(title.getAttribute("title")).toBe("Mögliches Teilanerkenntnis");
    expect(title.className).toContain("line-clamp-1");
    const explanation = within(first).getByText("Zahlung wird als feststehend dargestellt.");
    expect(explanation.getAttribute("title")).toBe("Zahlung wird als feststehend dargestellt.");
    expect(explanation.className).toContain("line-clamp-1");

    expect(within(first).getByText("Hoch").className).toContain("bg-danger-soft");
    expect(within(second).getByText("Mittel").className).toContain("bg-warning-soft");
    expect(third.querySelector("[data-impact]")).toBeNull();
    expect(screen.queryByRole("button", { name: /Zu Entwurf erstellen/ })).toBeNull();
  });

  it("shows the source line with the draft position, Beleg, Gegenbeleg and the 3.9 note", async () => {
    await openResult();
    const [first, second] = pointButtons();
    const firstLine = first.querySelector("[data-source-line]")!;
    expect(firstLine.getAttribute("title")).toBe("Entwurf, Abs. 3 · Gegenbeleg: Kontoauszug.pdf, S. 2");
    expect(firstLine.textContent).toContain("Fundstelle");
    expect(firstLine.className).toContain("line-clamp-1");

    const secondLine = second.querySelector("[data-source-line]")!;
    // S9 is not a stored source and is skipped.
    expect(secondLine.getAttribute("title")).toBe(
      "Entwurf, Abs. 5 · Beleg: Kaufvertrag.pdf, S. 4 · Gegenbeleg: Quelle nicht mehr verfügbar – Dokument wurde neu verarbeitet (Aktenvermerk.docx)",
    );
    const unavailable = within(second as HTMLElement).getByText(/Quelle nicht mehr verfügbar/);
    expect(unavailable.className).toContain("text-amber-800");
  });

  it("shows the first point's passage, the passage before it and the highlighted quote", async () => {
    await openResult();
    expect(pointButtons()[0].getAttribute("aria-pressed")).toBe("true");
    const heading = excerpt().getByRole("heading", { name: "Entwurf_Stellungnahme.docx" });
    expect(heading.getAttribute("title")).toBe("Entwurf_Stellungnahme.docx");
    expect(heading.className).toContain("line-clamp-1");
    expect(excerpt().getByText("Auszug · Absatz 3")).toBeTruthy();

    const region = screen.getByRole("region", { name: "Auszug aus dem Entwurf" });
    const previous = region.querySelector("[data-previous-passage]")!;
    expect(previous.textContent).toBe("Stellungnahme zum Schreiben");
    expect(previous.getAttribute("title")).toBe("Stellungnahme zum Schreiben");
    const cited = region.querySelector("[data-cited-passage]")!;
    expect(cited.getAttribute("title")).toBe(review().passages[2].text);
    expect(cited.className).toContain("line-clamp-8");
    const mark = cited.querySelector("mark")!;
    expect(mark.textContent).toBe("„Die Teilzahlung von 150.000 € wurde geleistet.“");
    expect(mark.className).toContain("bg-danger-soft");
  });

  it("switches the excerpt when another point is clicked; no highlight without a quote", async () => {
    await openResult();
    await userEvent.click(pointButtons()[1]);
    expect(pointButtons()[1].getAttribute("aria-pressed")).toBe("true");
    expect(pointButtons()[0].getAttribute("aria-pressed")).toBe("false");
    expect(excerpt().getByText("Auszug · Absatz 5")).toBeTruthy();
    const region = screen.getByRole("region", { name: "Auszug aus dem Entwurf" });
    expect(region.querySelector("[data-cited-passage]")!.textContent).toBe(
      "Die Zuordnung der Zahlung ergibt sich aus dem Vertrag.",
    );
    expect(region.querySelector("mark")).toBeNull();
    // Abs. 4 is not stored: Abs. 3 is not shown as the passage before Abs. 5.
    expect(region.querySelector("[data-previous-passage]")).toBeNull();

    await userEvent.click(pointButtons()[2]);
    expect(excerpt().getByText("Auszug · Absatz 1")).toBeTruthy();
    expect(region.querySelector("[data-previous-passage]")).toBeNull();
    expect(region.querySelector("mark")!.textContent).toBe("Wir nehmen Bezug");
  });

  it("shows pages for a PDF draft", async () => {
    await openResult({
      document_filename: "Entwurf.pdf",
      points: [point({ draft_passage_id: "E2", draft_quote: "Teilzahlung", contradicting_source_ids: [] })],
      passages: [
        { passage_id: "E1", paragraph: null, page_number: 1, text: "Seite eins" },
        { passage_id: "E2", paragraph: null, page_number: 2, text: "Die Teilzahlung erfolgte." },
      ],
    });
    expect(excerpt().getByText("Auszug · Seite 2")).toBeTruthy();
    expect(pointButtons()[0].querySelector("[data-source-line]")!.getAttribute("title")).toBe("Entwurf, S. 2");
    const region = screen.getByRole("region", { name: "Auszug aus dem Entwurf" });
    expect(region.querySelector("[data-previous-passage]")!.textContent).toBe("Seite eins");
  });

  it("shows a quote it cannot place as a separate red box", async () => {
    await openResult({ points: [point({ draft_quote: "Nicht im Text" })] });
    const region = screen.getByRole("region", { name: "Auszug aus dem Entwurf" });
    expect(region.querySelector("mark")).toBeNull();
    expect(within(region).getByText("„Nicht im Text“").className).toContain("bg-danger-soft");
  });
});

describe("quote placement", () => {
  it("finds a quote exactly or with other quote characters and whitespace", () => {
    expect(findQuote("Er sagte: „Ja“.", "„Ja“")).toEqual({ start: 10, end: 14 });
    const text = "Die  Zahlung\nwurde „geleistet“.";
    const range = findQuote(text, 'Zahlung wurde "geleistet"')!;
    expect(text.slice(range.start, range.end)).toBe("Zahlung\nwurde „geleistet“");
    expect(findQuote(text, null)).toBeNull();
    expect(findQuote(text, "   ")).toBeNull();
    expect(findQuote(text, "fehlt")).toBeNull();
  });

  it("cuts the text well before a late quote at a word boundary", () => {
    const lead = "Wort ".repeat(100);
    const text = `${lead}ZITAT danach`;
    const parts = splitAtQuote(text, findQuote(text, "ZITAT")!);
    expect(parts.quote).toBe("ZITAT");
    expect(parts.after).toBe(" danach");
    expect(parts.before.startsWith("… Wort")).toBe(true);
    expect(parts.before.length).toBeLessThan(100);
    const short = splitAtQuote("Kurz ZITAT", findQuote("Kurz ZITAT", "ZITAT")!);
    expect(short.before).toBe("Kurz ");
  });
});

// --------------------------------------- loop with Entwurf erstellen (session 4)

const GENERATION_LATEST = "/cases/1/draft-generations/latest";
const REVIEW_URL = "/cases/1/schriftsatz-pruefen";
const GENERATION_STRATEGY = "Forderung bestreiten, keine Anerkenntnisse.";

function generationFor(documentId: number, strategy = GENERATION_STRATEGY): DraftGeneration {
  return {
    id: 4, case_id: 1, document_id: documentId, document_filename: "KI-Entwurf.docx",
    document_processing_status: "Ready", embedding_status: "Ready",
    created_at: "2026-12-03T08:30:00Z", created_by: 7, prompt_version: "draft-generation-v1",
    settings: {
      document_type: "Stellungnahme", recipient: "Gegenseite", strategy,
      tone: "Sachlich und bestimmt", additional_instructions: null,
    },
    title: "Stellungnahme", sections: [], open_issues: [], needs_source_count: 0, sources: [],
    freshness: { status: "current", reasons: [] },
  };
}

function fromDraft(id: string): InitialEntry[] {
  return [`${REVIEW_URL}?entwurf=${id}`];
}

function picker(): HTMLSelectElement {
  return panel().getByRole("combobox", { name: "Entwurf (DOCX oder PDF)" }) as HTMLSelectElement;
}

function strategyField(): HTMLTextAreaElement {
  return panel().getByRole("textbox", { name: "Strategie (Pflichtfeld)" }) as HTMLTextAreaElement;
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function findPanel(): Promise<void> {
  await screen.findByRole("region", { name: "Prüfung starten" });
}

describe("opened from Entwurf erstellen (?entwurf)", () => {
  it("opens the panel, preselects the draft and prefills the generation's strategy", async () => {
    responses[GENERATION_LATEST] = generationFor(11);
    responses[APPROVED_SUMMARY] = { next_required_action: "Empfehlung aus der Übersicht", action_justification: "x" };
    renderTab({ entries: fromDraft("11") });
    await findPanel();
    expect(picker().value).toBe("11");
    await waitFor(() => expect(strategyField().value).toBe(GENERATION_STRATEGY));
    expect(panel().getByText(PREFILL_FROM_DRAFT)).toBeTruthy();
    expect((panel().getByRole("button", { name: "Prüfung starten" }) as HTMLButtonElement).disabled).toBe(false);
    expect(getUrls().filter((url) => url === GENERATION_LATEST)).toHaveLength(1);
    await waitFor(() => expect(probedUrl()).toBe(REVIEW_URL));
    expect(api.post).not.toHaveBeenCalled();
  });

  it("opens the panel over a stored review; Abbrechen closes it and a later Neue Prüfung starts empty", async () => {
    responses[LATEST] = review();
    responses[GENERATION_LATEST] = generationFor(11);
    renderTab({ entries: fromDraft("11") });
    await findPanel();
    expect(screen.getByText("KI-Prüfung · nicht bestätigt")).toBeTruthy();
    expect(picker().value).toBe("11");
    await waitFor(() => expect(strategyField().value).toBe(GENERATION_STRATEGY));

    await userEvent.click(panel().getByRole("button", { name: "Abbrechen" }));
    await settle();
    expect(screen.queryByRole("region", { name: "Prüfung starten" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Neue Prüfung" }));
    expect(picker().value).toBe("");
    await settle();
    expect(strategyField().value).toBe("");
    expect(screen.queryByText(PREFILL_FROM_DRAFT)).toBeNull();
    expect(getUrls().filter((url) => url === GENERATION_LATEST)).toHaveLength(1);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("opens the panel without a selection when the draft is not processed yet", async () => {
    responses[GENERATION_LATEST] = generationFor(14);
    renderTab({ entries: fromDraft("14") });
    await findPanel();
    expect(picker().value).toBe("");
    const option = within(picker()).getByRole("option", { name: /^Neu\.docx/ }) as HTMLOptionElement;
    expect(option.disabled).toBe(true);
    expect(option.textContent).toBe("Neu.docx – In Verarbeitung");
    await waitFor(() => expect(strategyField().value).toBe(GENERATION_STRATEGY));
    expect((panel().getByRole("button", { name: "Prüfung starten" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    ["the latest draft is another document", generationFor(18)],
    ["no draft was generated", null],
    ["the draft cannot be loaded", new Error("offline")],
  ])("falls back to the normal prefill when %s", async (_label, value) => {
    responses[GENERATION_LATEST] = value;
    responses[APPROVED_SUMMARY] = { next_required_action: "Teilzahlung bestreiten.", action_justification: "x" };
    renderTab({ entries: fromDraft("11") });
    await findPanel();
    expect(picker().value).toBe("11");
    await waitFor(() => expect(strategyField().value).toBe("Teilzahlung bestreiten."));
    expect(panel().getByText("Vorbelegt mit der Empfehlung aus der Fallübersicht. Bitte prüfen und anpassen.")).toBeTruthy();
    expect(panel().queryByText(PREFILL_FROM_DRAFT)).toBeNull();
  });

  it("never replaces typed text with the generation's strategy", async () => {
    let resolveGeneration: (value: unknown) => void = () => undefined;
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === GENERATION_LATEST) return new Promise((resolve) => { resolveGeneration = resolve; });
      return Promise.resolve({ data: responses[url] });
    });
    renderTab({ entries: fromDraft("11") });
    await findPanel();
    await userEvent.type(strategyField(), "Eigene Strategie");
    resolveGeneration({ data: generationFor(11) });
    await settle();
    // The generation was read, and its strategy still did not replace the text.
    expect(getUrls()).toContain(GENERATION_LATEST);
    expect(strategyField().value).toBe("Eigene Strategie");
    expect(screen.queryByText(PREFILL_FROM_DRAFT)).toBeNull();
  });

  it.each([
    ["an id not in this case", "99"],
    ["a document that is no DOCX or PDF", "13"],
    ["a value that is not a number", "abc"],
    ["zero", "0"],
    ["an empty value", ""],
  ])("ignores %s but removes it from the URL", async (_label, id) => {
    responses[LATEST] = review();
    renderTab({ entries: fromDraft(id) });
    await screen.findByText("KI-Prüfung · nicht bestätigt");
    await waitFor(() => expect(probedUrl()).toBe(REVIEW_URL));
    await settle();
    expect(screen.queryByRole("region", { name: "Prüfung starten" })).toBeNull();
    expect(getUrls()).not.toContain(GENERATION_LATEST);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("ignores an unknown id without a stored review: the panel starts without a selection", async () => {
    renderTab({ entries: fromDraft("99") });
    await findPanel();
    expect(picker().value).toBe("");
    await waitFor(() => expect(probedUrl()).toBe(REVIEW_URL));
    expect(getUrls()).not.toContain(GENERATION_LATEST);
  });

  it.each([
    ["with a stored review", true],
    ["without a review", false],
  ])("changes nothing for viewers %s, but removes the parameter", async (_label, withReview) => {
    if (withReview) responses[LATEST] = review();
    responses[GENERATION_LATEST] = generationFor(11);
    renderTab({ canEdit: false, entries: fromDraft("11") });
    await screen.findByText(withReview ? "KI-Prüfung · nicht bestätigt" : "Noch keine Prüfung vorhanden.");
    await waitFor(() => expect(probedUrl()).toBe(REVIEW_URL));
    await settle();
    expect(screen.queryByRole("region", { name: "Prüfung starten" })).toBeNull();
    expect(getUrls()).toEqual([LATEST]);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("removes the parameter with replace, keeping other parameters and the router state", async () => {
    responses[GENERATION_LATEST] = generationFor(11);
    renderTab({
      entries: [
        "/cases/1/dokumente",
        { pathname: REVIEW_URL, search: "?ansicht=kurz&entwurf=11", state: { from: "documents" } },
      ],
    });
    await findPanel();
    await waitFor(() => expect(probedUrl()).toBe(`${REVIEW_URL}?ansicht=kurz`));
    expect(probedNavigation()).toBe("REPLACE");
    expect(probedState()).toBe(JSON.stringify({ from: "documents" }));
    expect(picker().value).toBe("11");
    // No new history entry: one step back is the page before.
    await userEvent.click(screen.getByTestId("probe-back"));
    await waitFor(() => expect(probedUrl()).toBe("/cases/1/dokumente"));
  });
});

describe("Zu Entwurf erstellen", () => {
  it("links editors from a stored review to Entwurf erstellen with the review id", async () => {
    await openResult();
    const link = screen.getByRole("link", { name: "Zu Entwurf erstellen" });
    expect(link.getAttribute("href")).toBe("/cases/1/entwurf-erstellen?aus_pruefung=3");
    expect(api.post).not.toHaveBeenCalled();
  });

  it("is shown to editors with a review only: not to viewers, nor without a review", async () => {
    await openResult();
    expect(screen.getByRole("link", { name: "Zu Entwurf erstellen" })).toBeTruthy();
    cleanup();
    await openResult({}, { canEdit: false });
    expect(screen.queryByRole("link", { name: "Zu Entwurf erstellen" })).toBeNull();
    cleanup();
    responses[LATEST] = null;
    renderTab();
    await findPanel();
    expect(screen.queryByRole("link", { name: "Zu Entwurf erstellen" })).toBeNull();
  });
});
