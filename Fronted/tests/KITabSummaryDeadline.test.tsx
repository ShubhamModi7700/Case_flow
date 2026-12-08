import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import KITab from "../src/components/case-detail/KITab";
import { approveManagementSummary, getCaseAISuggestions, getManagementSummaries } from "../src/services/ai";
import type { CaseAISummary, CaseItem } from "../src/types";

// The management summary has no "Offene Frist" of its own any more: deadlines
// are kept and confirmed in the deadline list under „Was ist zu tun?“
// (docs/plan.md, "Management summary without Offene Frist").

vi.mock("../src/services/ai", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/ai")>();
  return {
    ...original,
    getCaseAISuggestions: vi.fn(),
    getManagementSummaries: vi.fn(),
    getUndatedDeadlines: vi.fn(async () => []),
    approveManagementSummary: vi.fn(),
  };
});

const CASE = {
  id: 12, title: "Lieferstreit", status: "In Progress", risk: "Medium", primary_deadline: "2026-12-05",
} as unknown as CaseItem;

const LINE = "Fristen: siehe Fristenliste unter „Was ist zu tun?“";

/** An older summary: the API of an old backend may still send the value. */
function summary(status: string): CaseAISummary {
  return {
    id: 7, case_id: 12, short_case_summary: "Lieferstreit offen.", document_facts: [],
    document_fact_sources: [], interpretation: null, responsible_role: null,
    action_justification: null, uncertainty_notes: [], latest_development: null,
    next_required_action: "Stellungnahme vorbereiten",
    open_deadline: "2026-12-01", deadline_comment: "Klageerwiderung",
    suggested_risk: "Medium", risk_comment: null, suggested_status: "In Progress", status_reason: null,
    relevant_document_ids: [], relevant_chunk_ids: [], status,
    created_at: "2026-11-20T10:00:00Z", reviewed_at: null,
  } as CaseAISummary;
}

function renderTab(onOpenDeadlines = vi.fn()) {
  const view = render(
    <KITab caseItem={CASE} documents={[]} canEdit isManager onCaseChanged={vi.fn().mockResolvedValue(undefined)}
      onOpenDeadlines={onOpenDeadlines} />,
  );
  return { ...view, onOpenDeadlines };
}

beforeEach(() => {
  vi.mocked(getCaseAISuggestions).mockReset().mockResolvedValue([]);
  vi.mocked(getManagementSummaries).mockReset();
  vi.mocked(approveManagementSummary).mockReset().mockResolvedValue(undefined as never);
});
afterEach(cleanup);

describe("KI-Prüfung: Management-Zusammenfassung ohne eigene Frist", () => {
  it("shows no Offene Frist field and no deadline comparison on a pending summary", async () => {
    vi.mocked(getManagementSummaries).mockResolvedValue([summary("Pending")]);
    const { container } = renderTab();

    expect(await screen.findByText(LINE)).toBeTruthy();
    expect(screen.queryByText("Offene Frist")).toBeNull();
    expect(screen.queryByText("Frist")).toBeNull();
    expect(container.querySelector('input[type="date"]')).toBeNull();
    expect(document.body.textContent).not.toContain("01.12.2026");
    expect(document.body.textContent).not.toContain("05.12.2026");
    expect(document.body.textContent).not.toContain("Keine Frist erkannt");
  });

  it("opens the deadline list from the line", async () => {
    vi.mocked(getManagementSummaries).mockResolvedValue([summary("Pending")]);
    const { onOpenDeadlines } = renderTab();

    await screen.findByText(LINE);
    fireEvent.click(screen.getByRole("button", { name: "Zur Fristenliste" }));
    expect(onOpenDeadlines).toHaveBeenCalledTimes(1);
  });

  it("approves without sending a deadline", async () => {
    vi.mocked(getManagementSummaries).mockResolvedValue([summary("Pending")]);
    renderTab();

    fireEvent.click(await screen.findByRole("button", { name: "Bestätigen und in Fall übernehmen" }));

    await waitFor(() => expect(approveManagementSummary).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(approveManagementSummary).mock.calls[0][1];
    expect("open_deadline" in payload).toBe(false);
    expect("deadline_comment" in payload).toBe(false);
  });

  it("shows the line instead of the date on an approved summary", async () => {
    vi.mocked(getManagementSummaries).mockResolvedValue([summary("Approved")]);
    renderTab();

    expect(await screen.findByText(LINE)).toBeTruthy();
    expect(screen.queryByText("Offene Frist")).toBeNull();
    expect(document.body.textContent).not.toContain("01.12.2026");
  });
});
