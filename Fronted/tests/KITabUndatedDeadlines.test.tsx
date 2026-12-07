import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import KITab from "../src/components/case-detail/KITab";
import { getCaseAISuggestions, getManagementSummaries, getUndatedDeadlines } from "../src/services/ai";
import type { CaseItem, DocumentItem, UndatedDeadline } from "../src/types";

// Follow-up to step 25, part 3: relative deadlines ("binnen 14 Tagen nach
// Zugang") and items the code check did not put into the deadline list are
// shown in KI-Prüfung with their quote. Managers with edit rights turn one
// into a deadline; the add form opens prefilled and the date is entered.

vi.mock("../src/services/ai", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/ai")>();
  return {
    ...original,
    getCaseAISuggestions: vi.fn(),
    getManagementSummaries: vi.fn(),
    getUndatedDeadlines: vi.fn(),
  };
});

const CASE = { id: 12, title: "Lieferstreit", status: "In Progress", risk: "Medium" } as unknown as CaseItem;
const DOCUMENTS: DocumentItem[] = [];

const RELATIVE: UndatedDeadline = {
  suggestion_id: 4, item_key: "u0", document_id: 11, file_name: "mahnung.pdf", kind: "relative",
  deadline_type: "Antwortfrist", description: "Stellung nehmen",
  source_quote: "Bitte nehmen Sie innerhalb von 14 Tagen nach Zugang dieses Schreibens Stellung.",
  quote_found: true, source_page: 2, trigger_event: "Zugang dieses Schreibens", reason: null,
  ai_due_date: null, created_deadline_id: null,
};
const DROPPED: UndatedDeadline = {
  suggestion_id: 4, item_key: "u1", document_id: 11, file_name: "mahnung.pdf", kind: "dropped",
  deadline_type: "Gerichtsfrist", description: "Berufung begründen",
  source_quote: "Die Berufung ist bis 28.02.2027 zu begründen.", quote_found: false, source_page: null,
  trigger_event: null,
  reason: "Frist „Gerichtsfrist am 28.02.2027“ nicht übernommen: Das Zitat steht nicht wörtlich im analysierten Dokument.",
  ai_due_date: "2027-02-28", created_deadline_id: null,
};
const CREATED: UndatedDeadline = {
  ...RELATIVE, item_key: "u2", deadline_type: "Zahlungsfrist", description: "Zahlen",
  source_quote: "Die Zahlung ist binnen eines Monats fällig.", trigger_event: null, created_deadline_id: 30,
};

function renderTab({ isManager = true, canEdit = true } = {}) {
  const onCreateDeadline = vi.fn();
  render(
    <KITab caseItem={CASE} documents={DOCUMENTS} canEdit={canEdit} isManager={isManager}
      onCaseChanged={vi.fn().mockResolvedValue(undefined)} onCreateDeadline={onCreateDeadline} />,
  );
  return { onCreateDeadline };
}

async function box() {
  return within(await screen.findByRole("region", { name: "Fristen ohne festes Datum" }));
}

beforeEach(() => {
  vi.mocked(getManagementSummaries).mockReset().mockResolvedValue([]);
  vi.mocked(getCaseAISuggestions).mockReset().mockResolvedValue([]);
  vi.mocked(getUndatedDeadlines).mockReset().mockResolvedValue([RELATIVE, DROPPED, CREATED]);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("KI-Prüfung: Fristen ohne festes Datum", () => {
  it("lists each item with its quote, trigger event or reason", async () => {
    renderTab();
    const section = await box();

    expect(section.getByText("Fristen ohne festes Datum – bitte prüfen")).toBeTruthy();
    expect(getUndatedDeadlines).toHaveBeenCalledWith(12);
    const items = section.getAllByRole("listitem");
    expect(items).toHaveLength(3);

    const relative = within(items[0]);
    expect(relative.getByText("Antwortfrist – Stellung nehmen")).toBeTruthy();
    expect(relative.getByText("mahnung.pdf, S. 2")).toBeTruthy();
    expect(relative.getByText("Fristbeginn: Zugang dieses Schreibens")).toBeTruthy();
    expect(relative.getByText("„Bitte nehmen Sie innerhalb von 14 Tagen nach Zugang dieses Schreibens Stellung.“")).toBeTruthy();
    expect(relative.queryByText("nicht im Dokument gefunden")).toBeNull();

    const dropped = within(items[1]);
    expect(dropped.getByText(DROPPED.reason!)).toBeTruthy();
    expect(dropped.getByText("nicht im Dokument gefunden")).toBeTruthy();
    expect(dropped.getByText(/Die Berufung ist bis 28\.02\.2027 zu begründen\./)).toBeTruthy();
    expect(dropped.queryByText(/Fristbeginn/)).toBeNull();
  });

  it("marks a created item and offers no button for it", async () => {
    renderTab();
    const items = (await box()).getAllByRole("listitem");

    const created = within(items[2]);
    expect(created.getByText("Als Frist angelegt")).toBeTruthy();
    expect(created.queryByRole("button")).toBeNull();
  });

  it("passes type, description and passage on to the add form; no date", async () => {
    const { onCreateDeadline } = renderTab();
    const items = (await box()).getAllByRole("listitem");

    fireEvent.click(within(items[0]).getByRole("button", { name: "Als Frist anlegen" }));
    expect(onCreateDeadline).toHaveBeenCalledWith({
      suggestion_id: 4, item_key: "u0", deadline_type: "Antwortfrist", description: "Stellung nehmen",
      file_name: "mahnung.pdf", source_page: 2,
      source_quote: "Bitte nehmen Sie innerhalb von 14 Tagen nach Zugang dieses Schreibens Stellung.",
      quote_found: true,
    });

    fireEvent.click(within(items[1]).getByRole("button", { name: "Als Frist anlegen" }));
    expect(onCreateDeadline).toHaveBeenLastCalledWith(expect.objectContaining({ item_key: "u1", quote_found: false }));
  });

  it.each([
    { isManager: false, canEdit: true },
    { isManager: true, canEdit: false },
  ])("shows the items without the button to others (%o)", async (rights) => {
    renderTab(rights);
    const section = await box();

    expect(section.getAllByRole("listitem")).toHaveLength(3);
    expect(section.queryByRole("button", { name: "Als Frist anlegen" })).toBeNull();
  });

  it("shows no box when there are no such items", async () => {
    vi.mocked(getUndatedDeadlines).mockResolvedValue([]);
    renderTab();

    await screen.findByText("Dokumentanalyse");
    await Promise.resolve();
    expect(screen.queryByRole("region", { name: "Fristen ohne festes Datum" })).toBeNull();
  });

  it("says so when the items cannot be loaded", async () => {
    vi.mocked(getUndatedDeadlines).mockRejectedValue(new Error("offline"));
    renderTab();

    expect(await screen.findByText("Die Fristen ohne festes Datum konnten nicht geladen werden.")).toBeTruthy();
    expect(screen.getByText("Dokumentanalyse")).toBeTruthy();
  });
});
