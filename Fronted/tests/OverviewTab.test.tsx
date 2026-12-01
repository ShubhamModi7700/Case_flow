import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import { api } from "../src/api";
import OverviewTab from "../src/components/case-detail/OverviewTab";
import { caseTabUrl } from "../src/components/case-detail/caseTabs";
import type {
  AISuggestion,
  CaseAISummary,
  CaseItem,
  DocumentItem,
  TaskItem,
  TimelineEvent,
} from "../src/types";

// Fallübersicht (UX simulation V5.2, p. 4). services/ai.ts uses the default
// export of ../src/api, OverviewTab the named one.
vi.mock("../src/api", () => {
  const api = { get: vi.fn(), post: vi.fn() };
  return { api, default: api };
});

function caseItem(extra: Partial<CaseItem> = {}): CaseItem {
  return {
    id: 1,
    title: "Kaufpreisforderung",
    company: "Nordwerk",
    department: null,
    category: "Contract",
    external_contact: null,
    responsible_person: "Anna Kern",
    status: "In Progress",
    risk: "Medium",
    risk_reason: null,
    suggested_risk: null,
    suggested_risk_reason: null,
    risk_is_manual: false,
    management_summary: null,
    financial_amount: null,
    description: null,
    next_action: null,
    primary_deadline: null,
    follow_up_date: null,
    is_archived: false,
    created_at: "2026-11-01T10:00:00Z",
    updated_at: "2026-11-01T10:00:00Z",
    access: [],
    user_can_edit: true,
    ...extra,
  };
}

function task(id: number, title: string, due_date: string | null, extra: Partial<TaskItem> = {}): TaskItem {
  return {
    id, case_id: 1, title, description: null, category: null, responsible_person: null,
    due_date, priority: "Medium", status: "Open", created_at: "2026-11-01T10:00:00Z", ...extra,
  };
}

function summary(extra: Partial<CaseAISummary> = {}): CaseAISummary {
  return {
    id: 3, case_id: 1, short_case_summary: null, document_facts: [], document_fact_sources: [],
    interpretation: null, responsible_role: null, action_justification: null, uncertainty_notes: [],
    latest_development: null, next_required_action: null, open_deadline: null, deadline_comment: null,
    suggested_risk: null, risk_comment: null, suggested_status: null, status_reason: null,
    relevant_document_ids: [], relevant_chunk_ids: [], status: "Approved",
    created_at: "2026-11-16T10:00:00Z", reviewed_at: "2026-11-16T11:00:00Z", ...extra,
  };
}

function suggestion(id: number, status: string, extra: Partial<AISuggestion> = {}): AISuggestion {
  return {
    id, document_id: 5, current_case_id: 1, suggested_case_id: 1, case_match_confidence: null,
    suggested_summary: null, suggested_latest_development: null, suggested_deadline: null,
    deadline_source: null, suggested_next_action: null, suggested_risk: null,
    suggested_risk_reason: null, relevant_chunk_ids: [], relevant_document_ids: [], status,
    created_at: `2026-11-${String(10 + id).padStart(2, "0")}T10:00:00Z`, reviewed_at: null, ...extra,
  };
}

const DOCUMENT = { id: 5, case_id: 1, file_name: "kaufvertrag.pdf" } as DocumentItem;
const EVENT = { id: "h1", case_id: 1, title: "Fall angelegt" } as TimelineEvent;

let responses: Record<string, unknown>;
let serverDateFails: boolean;

beforeEach(() => {
  serverDateFails = false;
  responses = {
    "/dashboard/today": { today: "2026-11-20", timezone: "Europe/Berlin", total_open_cases: 1, items: [] },
    "/cases/1/management-summaries/latest-approved": null,
    "/cases/1/ai-suggestions": [],
  };
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    if (url === "/dashboard/today" && serverDateFails) throw new Error("offline");
    if (!(url in responses)) throw new Error(`unexpected GET ${url}`);
    return { data: responses[url] };
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function renderOverview(
  props: {
    caseItem?: CaseItem;
    tasks?: TaskItem[];
    documents?: DocumentItem[];
    timeline?: TimelineEvent[];
    canEdit?: boolean;
    onEditCase?: () => void;
  } = {},
) {
  return render(
    <MemoryRouter>
      <OverviewTab
        caseItem={props.caseItem ?? caseItem()}
        tasks={props.tasks ?? []}
        documents={props.documents ?? []}
        timeline={props.timeline ?? []}
        canEdit={props.canEdit ?? true}
        isManager={false}
        onEditCase={props.onEditCase ?? vi.fn()}
        onRiskConfirmed={vi.fn()}
      />
    </MemoryRouter>,
  );
}

/** Waits until both the server date and the AI requests have settled. */
async function settled() {
  await waitFor(() => expect(vi.mocked(api.get).mock.calls.length).toBeGreaterThanOrEqual(3));
  await Promise.all(vi.mocked(api.get).mock.results.map((r) => Promise.resolve(r.value).catch(() => {})));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function glance() {
  return within(screen.getByRole("region", { name: "Fall auf einen Blick" }));
}

function recommendation() {
  return within(screen.getByRole("region", { name: "Empfehlung" }));
}

describe("Fall auf einen Blick", () => {
  it("shows status, risk and the earliest date with its label, plus the main deadline", async () => {
    renderOverview({
      caseItem: caseItem({ primary_deadline: "2026-11-30", follow_up_date: "2026-11-27", risk: "High" }),
      tasks: [task(1, "Stellungnahme", "2026-11-25"), task(2, "Erledigt", "2026-11-21", { status: "Completed" })],
    });
    await settled();
    expect(glance().getByText("In Bearbeitung")).toBeTruthy();
    expect(glance().getByText("Hoch")).toBeTruthy();
    expect(glance().getByText("25.11.2026 · Stellungnahme")).toBeTruthy();
    expect(glance().getByText(/Hauptfrist:\s*30\.11\.2026/)).toBeTruthy();
    expect(glance().getByText("Anna Kern")).toBeTruthy();
  });

  it("labels a follow-up date and a main deadline by their kind", async () => {
    renderOverview({ caseItem: caseItem({ primary_deadline: "2026-11-30", follow_up_date: "2026-11-27" }) });
    await settled();
    expect(glance().getByText("27.11.2026 · Wiedervorlage")).toBeTruthy();
    cleanup();

    renderOverview({ caseItem: caseItem({ primary_deadline: "2026-11-22", follow_up_date: "2026-11-27" }) });
    expect(glance().getByText("22.11.2026 · Frist")).toBeTruthy();
    expect(glance().queryByText(/Hauptfrist:/)).toBeNull();
  });

  it("shows the latest development from the approved management summary", async () => {
    responses["/cases/1/management-summaries/latest-approved"] = summary({
      latest_development: "16.11.2026: Schreiben der Gegenseite eingegangen.",
    });
    renderOverview();
    expect(await glance().findByText("Schreiben der Gegenseite eingegangen.")).toBeTruthy();
    expect(glance().getByText("16.11.2026 ·")).toBeTruthy();
  });
});

describe("recommendation", () => {
  it("shows an approved summary's action with reason and page-level sources", async () => {
    responses["/cases/1/management-summaries/latest-approved"] = summary({
      next_required_action: "Stellungnahme vorbereiten",
      action_justification: "Die Gegenseite behauptet eine Zahlung.",
      document_fact_sources: [{
        fact_index: 0, document_id: 5, chunk_id: 9, file_name: "kaufvertrag.pdf",
        page_number: 2, document_date: "2026-11-16", sender: null, email_section: null,
      }],
    });
    renderOverview();
    expect(await recommendation().findByText("Stellungnahme vorbereiten")).toBeTruthy();
    expect(recommendation().getByText("Case-Flow-Empfehlung · freigegeben")).toBeTruthy();

    await userEvent.click(recommendation().getByRole("button", { name: "Begründung anzeigen" }));
    expect(recommendation().getByText("Begründung der Maßnahme")).toBeTruthy();
    expect(recommendation().getAllByText("Die Gegenseite behauptet eine Zahlung.")).toHaveLength(2);

    await userEvent.click(recommendation().getByRole("button", { name: /Belege zum Fallkontext anzeigen/ }));
    expect(recommendation().queryByText("Begründung der Maßnahme")).toBeNull();
    expect(recommendation().getByText("kaufvertrag.pdf")).toBeTruthy();
    expect(recommendation().getByText(/Seite 2/)).toBeTruthy();

    await userEvent.click(recommendation().getByRole("button", { name: "Schließen" }));
    expect(recommendation().queryByText("kaufvertrag.pdf")).toBeNull();
  });

  it("links 'Zu den nächsten Schritten' and each next step to Was ist zu tun?", async () => {
    const todo = caseTabUrl(1, "todo");
    renderOverview({
      caseItem: caseItem({ next_action: "Akte prüfen" }),
      tasks: [task(1, "Vertrag abgleichen", "2026-11-26"), task(2, "Stellungnahme vorbereiten", "2026-11-24"),
        task(3, "Ohne Datum", null), task(4, "Anerkenntnis prüfen", "2026-11-28")],
    });
    await settled();
    expect(screen.getByRole("link", { name: "Zu den nächsten Schritten" }).getAttribute("href")).toBe(todo);

    const steps = within(screen.getByRole("region", { name: "Nächste Schritte" }));
    const links = steps.getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      expect.stringContaining("Stellungnahme vorbereiten"),
      expect.stringContaining("Vertrag abgleichen"),
      expect.stringContaining("Anerkenntnis prüfen"),
      "Alle 4 Aufgaben anzeigen",
    ]);
    for (const link of links) expect(link.getAttribute("href")).toBe(todo);
  });

  it("uses the latest approved suggestion and never a newer pending one", async () => {
    responses["/cases/1/ai-suggestions"] = [
      suggestion(1, "Approved", { suggested_next_action: "Vergleich prüfen" }),
      suggestion(2, "Pending", { suggested_next_action: "Klage einreichen" }),
    ];
    renderOverview();
    expect(await recommendation().findByText("Vergleich prüfen")).toBeTruthy();
    expect(recommendation().getByText("Case-Flow-Empfehlung · freigegeben")).toBeTruthy();
    expect(screen.queryByText("Klage einreichen")).toBeNull();
  });

  it("never shows a pending suggestion as the recommendation", async () => {
    responses["/cases/1/ai-suggestions"] = [
      suggestion(1, "Pending", { suggested_next_action: "Klage einreichen" }),
      suggestion(2, "Rejected", { suggested_next_action: "Mahnung senden" }),
    ];
    renderOverview();
    await settled();
    expect(screen.queryByText("Klage einreichen")).toBeNull();
    expect(screen.queryByText("Mahnung senden")).toBeNull();
    expect(screen.queryByText(/Case-Flow-Empfehlung/)).toBeNull();
    expect(recommendation().getByText("Keine freigegebene Empfehlung")).toBeTruthy();
    expect(recommendation().getByRole("link", { name: "KI-Vorschläge prüfen" }).getAttribute("href"))
      .toBe(caseTabUrl(1, "review"));
  });

  it("labels an action stored on the case as such, not as Case-Flow-Empfehlung", async () => {
    renderOverview({ caseItem: caseItem({ next_action: "Mandant anrufen" }) });
    await settled();
    expect(recommendation().getByText("Mandant anrufen")).toBeTruthy();
    expect(recommendation().getByText("Nächste Maßnahme (im Fall hinterlegt)")).toBeTruthy();
    expect(screen.queryByText(/Case-Flow-Empfehlung/)).toBeNull();
  });

  it("shows 'Fall abgeschlossen' for a completed case", async () => {
    renderOverview({ caseItem: caseItem({ status: "Completed", primary_deadline: "2026-11-01" }) });
    await settled();
    expect(recommendation().getByText("Fall abgeschlossen")).toBeTruthy();
    expect(glance().getByText("Keine offene Frist")).toBeTruthy();
    expect(screen.queryByText("Hauptfrist überfällig")).toBeNull();
  });
});

describe("risk reason", () => {
  it("marks an unconfirmed AI risk reason and never shows it as the case's reason", async () => {
    renderOverview({
      caseItem: caseItem({ suggested_risk: "High", suggested_risk_reason: "KI-Vorschlag: Zahlung strittig." }),
    });
    await settled();
    expect(screen.queryByText(/Zahlung strittig/)).toBeNull();

    await userEvent.click(glance().getByRole("button", { name: "Risikobegründung anzeigen" }));
    const label = glance().getByText("KI-Vorschlag · nicht bestätigt");
    const box = within(label.parentElement as HTMLElement);
    expect(box.getByText(/Zahlung strittig\./)).toBeTruthy();
    expect(box.getByText("Hoch")).toBeTruthy();
    expect(screen.getAllByText(/Zahlung strittig/)).toHaveLength(1);
  });

  it("shows the confirmed reason without a suggestion marker", async () => {
    renderOverview({
      caseItem: caseItem({
        risk: "High", risk_reason: "Hohe Forderung offen.",
        suggested_risk: "Low", suggested_risk_reason: "Alles geklärt.",
      }),
    });
    await settled();
    await userEvent.click(glance().getByRole("button", { name: "Risikobegründung anzeigen" }));
    expect(glance().getByText("Risikobegründung")).toBeTruthy();
    expect(glance().getAllByText("Hohe Forderung offen.").length).toBeGreaterThan(0);
    expect(screen.queryByText("KI-Vorschlag · nicht bestätigt")).toBeNull();
    expect(screen.queryByText("Alles geklärt.")).toBeNull();
  });
});

describe("overdue uses the server's Berlin date", () => {
  it("marks deadline and tasks before the server date, whatever the browser clock says", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2020-01-01T12:00:00Z"));
    renderOverview({
      caseItem: caseItem({ primary_deadline: "2026-11-19" }),
      tasks: [task(1, "Bankbeleg anfordern", "2026-11-18")],
    });
    expect(await screen.findByText("Hauptfrist überfällig")).toBeTruthy();
    expect(screen.getByText("1 Aufgabe(n) überfällig")).toBeTruthy();
    expect(glance().getByText("Aufgabe ist überfällig.")).toBeTruthy();
    expect(screen.getByText("überfällig seit 18.11.2026")).toBeTruthy();
  });

  it("does not mark a date that is past on the browser clock but not on the server", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-01T12:00:00Z"));
    responses["/dashboard/today"] = { today: "2026-11-18", timezone: "Europe/Berlin", total_open_cases: 1, items: [] };
    renderOverview({
      caseItem: caseItem({ primary_deadline: "2026-11-19" }),
      tasks: [task(1, "Bankbeleg anfordern", "2026-11-17")],
    });
    expect(await screen.findByText("1 Aufgabe(n) überfällig")).toBeTruthy();
    expect(screen.queryByText("Hauptfrist überfällig")).toBeNull();
    expect(screen.queryByText("Frist ist überfällig.")).toBeNull();
  });

  it("marks nothing overdue when the server date is not available", async () => {
    serverDateFails = true;
    renderOverview({
      caseItem: caseItem({ primary_deadline: "2020-01-01", next_action: "Akte prüfen" }),
      tasks: [task(1, "Bankbeleg anfordern", "2020-01-01")],
    });
    await settled();
    await waitFor(() => expect(console.error).toHaveBeenCalled());
    expect(screen.queryByText(/überfällig/)).toBeNull();
    expect(screen.queryByText("Offener Handlungsbedarf")).toBeNull();
    expect(glance().getByText("01.01.2020 · Frist")).toBeTruthy();
  });
});

describe("empty data and existing functions", () => {
  it("shows sensible empty states", async () => {
    renderOverview({ caseItem: caseItem({ responsible_person: null }) });
    await settled();
    expect(glance().getByText("Keine klare Frist")).toBeTruthy();
    expect(glance().getByText("Nicht zugewiesen")).toBeTruthy();
    expect(glance().getByText("Keine neue bestätigte Entwicklung")).toBeTruthy();
    expect(glance().queryByRole("button", { name: "Risikobegründung anzeigen" })).toBeNull();
    expect(recommendation().getByText("Keine freigegebene Empfehlung")).toBeTruthy();
    expect(screen.getByText("Keine offenen Aufgaben")).toBeTruthy();
    expect(screen.getByText("Noch keine bestätigte Zusammenfassung vorhanden.")).toBeTruthy();
    expect(screen.getByText("Verantwortung offen")).toBeTruthy();
    expect(screen.getByText("Nächste Maßnahme offen")).toBeTruthy();
    expect(screen.getByText("0 offene Aufgaben")).toBeTruthy();
    expect(screen.getByText("0 Aktenstücke")).toBeTruthy();
    expect(screen.getByText("0 Einträge")).toBeTruthy();
  });

  it("shows empty states when the AI requests fail", async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url === "/dashboard/today") return { data: responses[url] };
      throw new Error("offline");
    });
    renderOverview();
    await settled();
    expect(glance().getByText("Keine neue bestätigte Entwicklung")).toBeTruthy();
    expect(recommendation().getByText("Keine freigegebene Empfehlung")).toBeTruthy();
  });

  it("links the four tiles to their tabs, in the order of p. 4, with counts", async () => {
    renderOverview({ tasks: [task(1, "Stellungnahme", null)], documents: [DOCUMENT], timeline: [EVENT, EVENT] });
    await settled();
    const nav = screen.getByRole("navigation", { name: "Fallbereiche im Überblick" });
    const tiles = within(nav);
    expect(nav.className).toContain("md:grid-cols-4");
    expect(tiles.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      caseTabUrl(1, "facts"), caseTabUrl(1, "todo"), caseTabUrl(1, "documents"), caseTabUrl(1, "activity"),
    ]);
    expect(tiles.getByRole("link", { name: /Sachverhalt\s*Chronologie und Belege/ })).toBeTruthy();
    expect(tiles.getByRole("link", { name: /Was ist zu tun\?\s*1 offene Aufgabe/ })).toBeTruthy();
    expect(tiles.getByRole("link", { name: /Dokumente\s*1 Aktenstück$/ })).toBeTruthy();
    expect(tiles.getByRole("link", { name: /Verlauf\s*2 Einträge/ })).toBeTruthy();
  });

  it("counts documents as Aktenstücke", async () => {
    renderOverview({ documents: [DOCUMENT, { ...DOCUMENT, id: 6 }] });
    await settled();
    const tiles = within(screen.getByRole("navigation", { name: "Fallbereiche im Überblick" }));
    expect(tiles.getByText("2 Aktenstücke")).toBeTruthy();
    expect(tiles.queryByText(/Dokumente?$/, { selector: "span.text-sm" })).toBeNull();
  });

  it("shows the approved management summary as Kurzkontext", async () => {
    renderOverview({ caseItem: caseItem({ management_summary: "Streit um den Kaufpreis." }) });
    await settled();
    expect(screen.getByText("Streit um den Kaufpreis.")).toBeTruthy();
  });

  it("keeps the Kurzkontext at a readable line length inside its full-width card", async () => {
    renderOverview({ caseItem: caseItem({ management_summary: "Streit um den Kaufpreis." }) });
    await settled();
    const text = screen.getByText("Streit um den Kaufpreis.");
    expect(text.className).toContain("max-w-reading");
    // The card keeps its width; only the running text is limited.
    expect(text.closest("section")?.className).not.toMatch(/\bmax-w-/);
  });

  it("shows the heading 'Fallübersicht' at page-title size (p. 4)", async () => {
    renderOverview();
    await settled();
    expect(screen.getByRole("heading", { name: "Fallübersicht" }).className).toContain("text-page-title");
  });

  it("has no 'Fall bearbeiten' button of its own; the case header has it", async () => {
    renderOverview({ canEdit: true });
    await settled();
    expect(screen.getByRole("heading", { name: "Fallübersicht" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Fall bearbeiten" })).toBeNull();
  });
});

// Real data is long: each long text in "Fall auf einen Blick" is cut to two
// lines (ellipsis via line-clamp-2), with the full text in a title attribute.
describe("long texts in Fall auf einen Blick", () => {
  const LONG_TASK =
    "Stellungnahme zur behaupteten Teilzahlung vorbereiten, Bankbelege des Mandanten anfordern und mit dem Kaufvertrag sowie der Korrespondenz abgleichen";
  const LONG_REASON =
    "Die Gegenseite behauptet eine Teilzahlung, für die in der Akte kein Bankbeleg vorliegt. Zudem ist offen, ob die Geräte bereits abgebaut wurden, und die Frist zur Stellungnahme läuft in Kürze ab, sodass ein Anerkenntnis droht.";
  const LONG_DETAIL =
    "Schreiben der Gegenseite eingegangen. Darin wird eine Teilzahlung über 12.000 EUR behauptet, die Restforderung bestritten und eine Frist zur Stellungnahme bis zum 19.11.2026 gesetzt; ein Vergleichsangebot wird in Aussicht gestellt.";

  it("cuts the next date line to two lines with the full text in its title", async () => {
    renderOverview({ tasks: [task(1, LONG_TASK, "2026-11-25")] });
    await settled();
    const line = glance().getByText(`25.11.2026 · ${LONG_TASK}`);
    expect(line.className).toContain("line-clamp-2");
    expect(line.getAttribute("title")).toBe(`25.11.2026 · ${LONG_TASK}`);
  });

  it("cuts the risk headline to two lines with the full confirmed reason in its title", async () => {
    renderOverview({ caseItem: caseItem({ risk: "High", risk_reason: LONG_REASON }) });
    await settled();
    const headline = glance().getByText(
      "Die Gegenseite behauptet eine Teilzahlung, für die in der Akte kein Bankbeleg vorliegt.",
    );
    expect(headline.className).toContain("line-clamp-2");
    expect(headline.getAttribute("title")).toBe(LONG_REASON);
  });

  it("cuts the latest development to two lines each, with the full text in the title", async () => {
    responses["/cases/1/management-summaries/latest-approved"] = summary({
      latest_development: `16.11.2026: ${LONG_DETAIL}`,
    });
    renderOverview();
    const detail = await glance().findByText(LONG_DETAIL);
    expect(detail.className).toContain("line-clamp-2");
    expect(detail.className).not.toContain("line-clamp-3");
    expect(detail.getAttribute("title")).toBe(LONG_DETAIL);

    const headline = glance().getByText("16.11.2026 ·").parentElement as HTMLElement;
    expect(headline.textContent).toContain("Schreiben der Gegenseite eingegangen.");
    expect(headline.className).toContain("line-clamp-2");
    expect(headline.getAttribute("title")).toBe(`16.11.2026 · ${LONG_DETAIL}`);
  });

  // CF-0007: the 30 px recommendation had no limit and ran to eight lines.
  it("cuts the recommended action to two lines with the full text in its title", async () => {
    responses["/cases/1/management-summaries/latest-approved"] = summary({
      next_required_action: LONG_TASK,
    });
    renderOverview();
    const action = await recommendation().findByText(LONG_TASK);
    expect(action.className).toContain("text-[30px]");
    expect(action.className).toContain("line-clamp-2");
    expect(action.getAttribute("title")).toBe(LONG_TASK);
  });
});

describe("states and colours as on p. 4", () => {
  it("keeps the grey card border for a Hoch case with an overdue deadline", async () => {
    renderOverview({ caseItem: caseItem({ risk: "High", status: "Critical", primary_deadline: "2026-11-19" }) });
    expect(await screen.findByText("Hauptfrist überfällig")).toBeTruthy();
    const card = screen.getByRole("region", { name: "Fall auf einen Blick" });
    expect(card.className).toContain("border-line");
    expect(card.className).not.toContain("border-danger");
  });

  it.each([
    ["High", "Hoch", "text-danger", "bg-danger-soft"],
    ["Medium", "Mittel", "text-warning", "bg-warning-soft"],
    ["Low", "Niedrig", "text-ink-soft", "bg-surface-muted"],
  ] as const)("colours the risk %s as %s", async (risk, label, text, background) => {
    renderOverview({ caseItem: caseItem({ risk }) });
    await settled();
    const badge = glance().getByText(label);
    expect(badge.className).toContain(text);
    expect(badge.className).toContain(background);
  });

  it("shows the status as a blue badge", async () => {
    renderOverview();
    await settled();
    const badge = glance().getByText("In Bearbeitung");
    expect(badge.className).toContain("bg-brand-soft");
    expect(badge.className).toContain("text-brand");
  });

  it("gives recommendation and next steps the same height", async () => {
    renderOverview();
    await settled();
    const row = screen.getByRole("region", { name: "Empfehlung" }).parentElement as HTMLElement;
    expect(row.className).toContain("lg:grid-cols-[5fr_3fr]");
    expect(row.className).not.toContain("items-start");
  });
});
