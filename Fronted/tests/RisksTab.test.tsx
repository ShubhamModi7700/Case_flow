import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { api } from "../src/api";
import RisksTab, {
  ANALYSIS_NOTE_PREFIXES,
  isAnalysisNote,
  riskCountLine,
  riskItems,
} from "../src/components/case-detail/RisksTab";
import type {
  AssistantCaseIntelligence,
  AssistantCaseIntelligenceResponse,
  AssistantSource,
} from "../src/services/ai";

// Risiken & Widersprüche (UX simulation V5.2, p. 7). services/ai.ts uses the
// default export of ../src/api.
vi.mock("../src/api", () => {
  const api = { get: vi.fn(), post: vi.fn() };
  return { api, default: api };
});

const LATEST = "/cases/1/assistant/intelligence/latest";
const RUN = "/cases/1/assistant/intelligence";

const DOCUMENTED = "Belegte Tatsache";
const DOCUMENTED_LINE = "– In konkret benannter Quelle dokumentiert.";
const AI = "KI-Einschätzung";
const AI_LINE = "– Aus Quellenabgleich abgeleitet.";
const OPEN = "Offene Frage";
const OPEN_LINE = "– Weitere Prüfung oder Unterlagen nötig.";

function source(source_id: string, filename: string, page_number: number | null, extra: Partial<AssistantSource> = {}): AssistantSource {
  return {
    source_id, chunk_id: 10, document_id: 5, filename, document_date: null, sender: null,
    page_number, sheet_name: null, email_section: null, is_attachment: false,
    parent_filename: null, root_email_filename: null, attachment_depth: 0, ...extra,
  };
}

function intelligence(extra: Partial<AssistantCaseIntelligence> = {}): AssistantCaseIntelligence {
  return {
    executive_summary: [], key_facts: [], documented_obligations: [], key_events: [], key_entities: [],
    evidence_map: [], contradictions: [], information_gaps: [], unresolved_issues: [], ...extra,
  };
}

const FULL = intelligence({
  contradictions: [
    { text: "Liefertermin 14 Tage laut Vertrag, 30 Tage laut AGB.", source_ids: ["S1", "S2"] },
    { text: "Abnahmedatum weicht ab.", source_ids: ["S3"] },
  ],
  evidence_map: [
    { claim: "Mangel wurde rechtzeitig gerügt.", relevance: null, source_ids: ["S2"],
      evidence_status: "contradicted", evidence_reason: "Rügeschreiben datiert nach Fristablauf." },
    { claim: "Kaufpreis wurde gezahlt.", relevance: null, source_ids: ["S1"],
      evidence_status: "insufficient", evidence_reason: "Nur Rechnung vorhanden.",
      missing_proof: ["Kontoauszug", "Zahlungsbestätigung"] },
    { claim: "Vertrag wurde geschlossen.", relevance: null, source_ids: ["S1"], evidence_status: "direct" },
  ],
  information_gaps: [
    "Analyseumfang: 2 von 3 Dokumenten, 12 Textabschnitte, 1 Teilanalysen. Keine vollständige Rechtsprüfung.",
    "Nicht analysierte Dokumente: alt.pdf",
    "Unterschriebenes Abnahmeprotokoll fehlt.",
  ],
  unresolved_issues: ["Ist die Gewährleistungsfrist verlängert worden?"],
  // Topic grouping repeats the same evidence and is not used.
  issues: [{ title: "Lieferung", facts: [], party_claims: [], counterevidence: [
    { text: "Gegenbeleg aus Themengruppe", source_ids: ["S1"] }], gaps: ["Lücke aus Themengruppe"] }],
});

const SOURCES = [
  source("S1", "kaufvertrag.pdf", 2),
  source("S2", "agb.docx", null),
  source("S3", "abnahme.pdf", null, { source_unavailable: true, unavailable_reason: "reprocessed" }),
];

function snapshot(intel: AssistantCaseIntelligence = FULL, status: "current" | "outdated" = "current"): AssistantCaseIntelligenceResponse {
  return {
    intelligence: intel,
    work_status: { primary_deadline: null, primary_deadline_is_overdue: false, follow_up_date: null, next_action: null, open_tasks: [], open_decisions: [], note: "" },
    sources: SOURCES,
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

function renderTab(canEdit = true) {
  render(<RisksTab caseId={1} canEdit={canEdit} />);
}

async function riskCard(title: string) {
  return within(await screen.findByRole("article", { name: title }));
}

describe("Risiken: items from the stored snapshot", () => {
  it("shows heading, label, freshness and the count line of non-zero kinds", async () => {
    renderTab();
    expect(screen.getByRole("heading", { name: "Risiken & Widersprüche" })).toBeTruthy();
    expect(await screen.findByText("3 Widersprüche · 2 fehlende Belege · 1 offene Frage")).toBeTruthy();
    expect(screen.getByText("KI-Analyse · nicht bestätigt")).toBeTruthy();
    expect(screen.getByText(/Aktuell · erstellt am 28\.11\.2026, 10:15/)).toBeTruthy();
  });

  it("shows a contradiction with an available source as a documented fact", async () => {
    renderTab();
    const card = await riskCard("Liefertermin 14 Tage laut Vertrag, 30 Tage laut AGB.");
    expect(card.getByText("Widerspruch")).toBeTruthy();
    expect(card.getByText("kaufvertrag.pdf, S. 2")).toBeTruthy();
    expect(card.getByText("agb.docx")).toBeTruthy();
    expect(card.getByText(DOCUMENTED)).toBeTruthy();
    expect(card.getByText(DOCUMENTED_LINE)).toBeTruthy();
  });

  it("shows a contradiction whose only source is gone as an AI assessment with the 3.9 note", async () => {
    renderTab();
    const card = await riskCard("Abnahmedatum weicht ab.");
    expect(card.getByText("Widerspruch")).toBeTruthy();
    expect(card.getByText("Quelle nicht mehr verfügbar – Dokument wurde neu verarbeitet (abnahme.pdf)")).toBeTruthy();
    expect(card.queryByText(/S\. /)).toBeNull();
    expect(card.getByText(AI)).toBeTruthy();
    expect(card.getByText(AI_LINE)).toBeTruthy();
  });

  it("shows a contradicted evidence entry with its reason as an AI assessment", async () => {
    renderTab();
    const card = await riskCard("Mangel wurde rechtzeitig gerügt.");
    expect(card.getByText("Widerspruch")).toBeTruthy();
    expect(card.getByText("Rügeschreiben datiert nach Fristablauf.")).toBeTruthy();
    expect(card.getByText("agb.docx")).toBeTruthy();
    expect(card.getByText(AI)).toBeTruthy();
    expect(card.getByText(AI_LINE)).toBeTruthy();
  });

  it("shows insufficient evidence as a missing proof with what is missing", async () => {
    renderTab();
    const card = await riskCard("Kaufpreis wurde gezahlt.");
    expect(card.getByText("Fehlender Beleg")).toBeTruthy();
    expect(card.getByText("Nur Rechnung vorhanden.")).toBeTruthy();
    expect(card.getByText("Fehlt: Kontoauszug; Zahlungsbestätigung")).toBeTruthy();
    expect(card.getByText("kaufvertrag.pdf, S. 2")).toBeTruthy();
    expect(card.getByText(AI)).toBeTruthy();
  });

  it("shows an information gap as a missing proof labelled AI assessment, without source", async () => {
    renderTab();
    const card = await riskCard("Unterschriebenes Abnahmeprotokoll fehlt.");
    expect(card.getByText("Fehlender Beleg")).toBeTruthy();
    expect(card.getByText("Ohne Quellenangabe")).toBeTruthy();
    expect(card.getByText(AI)).toBeTruthy();
    expect(card.getByText(AI_LINE)).toBeTruthy();
    expect(card.queryByText(OPEN)).toBeNull();
    expect(card.queryByText(OPEN_LINE)).toBeNull();
  });

  it("shows an unresolved issue as an open question", async () => {
    renderTab();
    const card = await riskCard("Ist die Gewährleistungsfrist verlängert worden?");
    expect(card.getAllByText(OPEN)).toHaveLength(2); // kind and type label
    expect(card.getByText(OPEN_LINE)).toBeTruthy();
    expect(card.getByText("Ohne Quellenangabe")).toBeTruthy();
  });

  it("orders cards by kind and leaves out supported evidence and topic groups", async () => {
    renderTab();
    const list = within(await screen.findByRole("list", { name: "Risiken und Widersprüche" }));
    const titles = list.getAllByRole("article").map((article) => article.getAttribute("aria-labelledby"))
      .map((id) => document.getElementById(id!)!.textContent);
    expect(titles).toEqual([
      "Liefertermin 14 Tage laut Vertrag, 30 Tage laut AGB.",
      "Abnahmedatum weicht ab.",
      "Mangel wurde rechtzeitig gerügt.",
      "Kaufpreis wurde gezahlt.",
      "Unterschriebenes Abnahmeprotokoll fehlt.",
      "Ist die Gewährleistungsfrist verlängert worden?",
    ]);
    expect(screen.queryByText("Vertrag wurde geschlossen.")).toBeNull();
    expect(screen.queryByText("Gegenbeleg aus Themengruppe")).toBeNull();
    expect(screen.queryByText("Lücke aus Themengruppe")).toBeNull();
  });

  it("shows the analysis notes apart, without counting them", async () => {
    renderTab();
    const notes = within(await screen.findByRole("region", { name: "Hinweise zum Analyseumfang" }));
    expect(notes.getByText(/^Analyseumfang: 2 von 3 Dokumenten/)).toBeTruthy();
    expect(notes.getByText("Nicht analysierte Dokumente: alt.pdf")).toBeTruthy();
    expect(screen.queryByRole("article", { name: "Nicht analysierte Dokumente: alt.pdf" })).toBeNull();
  });

  it("shows no priority badge (no source in the analysis)", async () => {
    renderTab();
    await screen.findByRole("list", { name: "Risiken und Widersprüche" });
    expect(screen.queryByText("Hoch")).toBeNull();
    expect(screen.queryByText("Prüfen")).toBeNull();
  });
});

describe("Risiken: count line and mapping", () => {
  it("names only kinds with items, in singular and plural", () => {
    const one = riskItems(intelligence({
      contradictions: [{ text: "A", source_ids: ["S1"] }],
      information_gaps: ["B"],
      unresolved_issues: ["C"],
    }), new Map(SOURCES.map((s) => [s.source_id, s])));
    expect(riskCountLine(one)).toBe("1 Widerspruch · 1 fehlender Beleg · 1 offene Frage");

    const gapsOnly = riskItems(intelligence({ information_gaps: ["B", "D"] }), new Map());
    expect(riskCountLine(gapsOnly)).toBe("2 fehlende Belege");
    expect(riskCountLine([])).toBe("");
  });

  it("treats a contradiction without a known source as an AI assessment", () => {
    const [item] = riskItems(intelligence({ contradictions: [{ text: "A", source_ids: ["S9"] }] }), new Map());
    expect(item).toMatchObject({ kind: "contradiction", basis: "ai_assessment", sources: [] });
  });

  it.each([
    "Analyseumfang: 1 von 1 Dokumenten, 3 Textabschnitte, 1 Teilanalysen.",
    "Nicht analysierte Dokumente: a.pdf",
    "Unvollständig verarbeitete Dokumente (nur lesbare Inhalte analysiert): a.pdf – Warnung",
    "KI-Aussagen ohne gültige Quelle (nicht als belegt übernommen): X",
    "Semantische Themengruppierung nicht durchgeführt; ursprüngliche Befunde bleiben erhalten.",
    "Aus den freigegebenen Dokumenten konnte keine strukturierte Fall-Intelligence erzeugt werden.",
  ])("recognises the backend note %s", (note) => {
    expect(isAnalysisNote(note)).toBe(true);
    expect(riskItems(intelligence({ information_gaps: [note] }), new Map())).toEqual([]);
  });

  it("has one prefix per backend note and treats an ordinary gap as an item", () => {
    expect(ANALYSIS_NOTE_PREFIXES).toHaveLength(6);
    expect(isAnalysisNote("Zahlungsnachweis fehlt.")).toBe(false);
  });
});

describe("Risiken: empty states and loading", () => {
  it("opens with one GET and never starts an analysis", async () => {
    renderTab();
    await screen.findByRole("list", { name: "Risiken und Widersprüche" });
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledWith(LATEST);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("says that no analysis exists yet, without starting one", async () => {
    latest = null;
    renderTab();
    expect(await screen.findByText("Für diesen Fall liegt noch keine KI-Analyse vor.")).toBeTruthy();
    expect(screen.queryByText("KI-Analyse · nicht bestätigt")).toBeNull();
    await waitFor(() => expect(api.post).not.toHaveBeenCalled());
  });

  it("says that the stored analysis has no items, without a count line", async () => {
    latest = snapshot(intelligence({ information_gaps: ["Analyseumfang: 1 von 1 Dokumenten."] }));
    renderTab();
    expect(await screen.findByText(
      "Die gespeicherte KI-Analyse enthält keine Widersprüche, fehlenden Belege oder offenen Fragen.",
    )).toBeTruthy();
    expect(screen.queryByText(/Widerspruch ·|fehlender Beleg$|offene Frage$/)).toBeNull();
    expect(screen.getByRole("region", { name: "Hinweise zum Analyseumfang" })).toBeTruthy();
  });

  it("shows a load error with retry", async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error("Netzwerk"));
    renderTab();
    expect(await screen.findByText("Die KI-Analyse konnte nicht geladen werden.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    expect(await screen.findByText("3 Widersprüche · 2 fehlende Belege · 1 offene Frage")).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
  });
});

describe("Risiken: start button", () => {
  it("starts the first analysis on click and reads the snapshot again", async () => {
    latest = null;
    vi.mocked(api.post).mockImplementation(async () => {
      latest = snapshot();
      return { data: latest };
    });
    renderTab();
    await userEvent.click(await screen.findByRole("button", { name: "KI-Analyse starten" }));
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.post).mock.calls[0][0]).toBe(RUN);
    expect(vi.mocked(api.post).mock.calls[0][2]).toMatchObject({ params: { refresh: false } });
    expect(await screen.findByText("3 Widersprüche · 2 fehlende Belege · 1 offene Frage")).toBeTruthy();
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it("refreshes an outdated analysis with refresh=true", async () => {
    latest = snapshot(FULL, "outdated");
    vi.mocked(api.post).mockResolvedValue({ data: snapshot() });
    renderTab();
    expect(await screen.findByText(/Veraltet · erstellt am/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Analyse aktualisieren" }));
    expect(vi.mocked(api.post).mock.calls[0][2]).toMatchObject({ params: { refresh: true } });
  });

  it("has no button when the analysis is current", async () => {
    renderTab();
    await screen.findByRole("list", { name: "Risiken und Widersprüche" });
    expect(screen.queryByRole("button", { name: /KI-Analyse starten|Analyse aktualisieren/ })).toBeNull();
  });

  it("shows no button to users who cannot edit the case", async () => {
    latest = null;
    renderTab(false);
    await screen.findByText("Für diesen Fall liegt noch keine KI-Analyse vor.");
    expect(screen.queryByRole("button", { name: "KI-Analyse starten" })).toBeNull();
  });

  it("shows a fixed message when the analysis fails, not the API detail", async () => {
    latest = null;
    vi.mocked(api.post).mockRejectedValue({ response: { data: { detail: "RuntimeError geheim" } } });
    renderTab();
    await userEvent.click(await screen.findByRole("button", { name: "KI-Analyse starten" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(
      "Die KI-Analyse konnte nicht erstellt werden. Bitte versuchen Sie es später erneut.",
    )).toBeTruthy();
    expect(screen.queryByText(/geheim/)).toBeNull();
  });
});
