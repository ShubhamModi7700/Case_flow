import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { api } from "../src/api";
import DeadlineList from "../src/components/case-detail/DeadlineList";
import type { CaseDeadline } from "../src/types";
import { formatApiWeekdayDate } from "../src/utils/apiDate";

// "Fristen" in Was ist zu tun? (step 25, part 1): every deadline of the case
// with type, preparation start and source; "unbestätigt" for suggested ones;
// Bestätigen / Bearbeiten / Erledigt / Verwerfen for Managers only.

vi.mock("../src/api", () => {
  const api = { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() };
  return { api, default: api };
});

const TODAY = "2026-11-20";

function deadline(id: number, extra: Partial<CaseDeadline> = {}): CaseDeadline {
  return {
    id, case_id: 1, due_date: "2026-11-27", deadline_type: "Antwortfrist", description: null,
    preparation_lead_days: 3, preparation_start: "2026-11-24", status: "confirmed",
    source_document_id: null, source_file_name: null, source_page: null, source_passage: null,
    source_suggestion_id: null, created_by_name: "Maria Manager", created_at: "2026-11-18T09:00:00Z",
    confirmed_by_name: "Maria Manager", confirmed_at: "2026-11-18T09:00:00Z",
    closed_by_name: null, closed_at: null, ...extra,
  };
}

const SUGGESTED = deadline(1, {
  due_date: "2026-11-23", deadline_type: "Zahlungsfrist", description: "Rate 3 zahlen",
  preparation_start: "2026-11-18", status: "suggested", source_document_id: 5,
  source_file_name: "mahnung.pdf", source_page: 2, source_passage: "spätestens bis 23.11.2026",
  source_suggestion_id: 9, created_by_name: null, confirmed_by_name: null, confirmed_at: null,
});
const CONFIRMED = deadline(2, { description: "Stellungnahme" });
const LEGACY = deadline(3, {
  due_date: "2026-11-10", deadline_type: "Sonstige", description: "Bisherige Hauptfrist",
  preparation_start: "2026-11-05", created_by_name: null, confirmed_by_name: null,
});
const DONE = deadline(4, {
  due_date: "2026-11-12", status: "done", closed_by_name: "Maria Manager", closed_at: "2026-11-12T10:00:00Z",
});
const REJECTED = deadline(5, {
  due_date: "2026-11-02", status: "rejected", closed_by_name: "Maria Manager", closed_at: "2026-11-03T10:00:00Z",
});

let rows: CaseDeadline[];

beforeEach(() => {
  rows = [LEGACY, SUGGESTED, CONFIRMED, DONE, REJECTED];
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    if (url !== "/cases/1/deadlines") throw new Error(`GET ${url}`);
    return { data: rows };
  });
  vi.mocked(api.post).mockReset().mockResolvedValue({ data: {} });
  vi.mocked(api.patch).mockReset().mockResolvedValue({ data: {} });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderList({ canChange = true } = {}) {
  const onChanged = vi.fn();
  render(<DeadlineList caseId={1} today={TODAY} canChange={canChange} onChanged={onChanged} />);
  return { onChanged };
}

async function card(title: string) {
  return within(await screen.findByRole("article", { name: title }));
}

describe("formatApiWeekdayDate", () => {
  it("names the German weekday without a time-zone shift", () => {
    expect(formatApiWeekdayDate("2026-11-16")).toBe("Mo., 16.11.2026");
    expect(formatApiWeekdayDate("2026-11-22")).toBe("So., 22.11.2026");
    expect(formatApiWeekdayDate("kein Datum")).toBe("kein Datum");
  });
});

describe("Fristen", () => {
  it("lists open deadlines by the API order and hides closed ones behind a toggle", async () => {
    renderList();
    const open = within(await screen.findByRole("list", { name: "Offene Fristen" }));
    expect(open.getAllByRole("article").map((article) => article.querySelector("h3")?.textContent)).toEqual([
      "10.11.2026 · Sonstige",
      "23.11.2026 · Zahlungsfrist",
      "27.11.2026 · Antwortfrist",
    ]);
    expect(screen.getByRole("heading", { name: "Fristen (3)" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Erledigte und verworfene Fristen" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Erledigte und verworfene Fristen (2)" }));
    const closed = within(screen.getByRole("list", { name: "Erledigte und verworfene Fristen" }));
    expect(closed.getByText("Erledigt", { selector: "span.inline-block" })).toBeTruthy();
    expect(closed.getByText("Verworfen", { selector: "span.inline-block" })).toBeTruthy();
    expect(closed.getByText("Erledigt von Maria Manager am 12.11.2026")).toBeTruthy();
    expect(closed.queryByRole("button")).toBeNull();
  });

  it("marks only suggested deadlines as unbestätigt and shows type, preparation start and source", async () => {
    renderList();
    const suggested = await card("23.11.2026 · Zahlungsfrist");
    expect(suggested.getByText("unbestätigt")).toBeTruthy();
    expect(suggested.getByText("Rate 3 zahlen")).toBeTruthy();
    expect(suggested.getByText("Vorbereitung ab Mi., 18.11.2026 (3 Arbeitstage)")).toBeTruthy();
    expect(suggested.getByText("mahnung.pdf, S. 2 · „spätestens bis 23.11.2026“")).toBeTruthy();
    expect(suggested.getByText("Aus einem Dokument erkannt – noch nicht bestätigt")).toBeTruthy();

    const confirmed = await card("27.11.2026 · Antwortfrist");
    expect(confirmed.queryByText("unbestätigt")).toBeNull();
    expect(confirmed.getByText("Von Hand erfasst von Maria Manager")).toBeTruthy();
    expect(confirmed.getByText("Bestätigt von Maria Manager am 18.11.2026")).toBeTruthy();

    const legacy = await card("10.11.2026 · Sonstige");
    expect(legacy.getByText("Aus bisheriger Hauptfrist übernommen")).toBeTruthy();
    expect(legacy.getByText("überfällig seit 10.11.2026")).toBeTruthy();
    expect(confirmed.queryByText(/überfällig/)).toBeNull();
  });

  it("gives Managers Bestätigen only on suggested deadlines and calls the endpoints", async () => {
    const { onChanged } = renderList();
    const suggested = await card("23.11.2026 · Zahlungsfrist");
    const confirmed = await card("27.11.2026 · Antwortfrist");
    expect(confirmed.queryByRole("button", { name: "Bestätigen" })).toBeNull();

    await userEvent.click(suggested.getByRole("button", { name: "Bestätigen" }));
    expect(api.post).toHaveBeenCalledWith("/deadlines/1/confirm");
    expect(onChanged).toHaveBeenCalledTimes(1);

    await userEvent.click(confirmed.getByRole("button", { name: "Als erledigt markieren" }));
    expect(api.post).toHaveBeenCalledWith("/deadlines/2/done");
    expect(onChanged).toHaveBeenCalledTimes(2);
    // Reloaded after each change.
    expect(vi.mocked(api.get).mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("asks before rejecting a deadline", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    renderList();
    const confirmed = await card("27.11.2026 · Antwortfrist");
    await userEvent.click(confirmed.getByRole("button", { name: "Verwerfen" }));
    expect(confirm).toHaveBeenCalledWith("Möchten Sie die Frist „Antwortfrist am 27.11.2026“ wirklich verwerfen?");
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(confirmed.getByRole("button", { name: "Verwerfen" }));
    expect(api.post).toHaveBeenCalledWith("/deadlines/2/reject");
  });

  it("edits a deadline; a new type clears the lead so the type default applies", async () => {
    renderList();
    const confirmed = await card("27.11.2026 · Antwortfrist");
    await userEvent.click(confirmed.getByRole("button", { name: "Bearbeiten" }));
    const form = within(screen.getByRole("form", { name: "Frist bearbeiten" }));
    expect((form.getByLabelText("Vorbereitung (Arbeitstage vorher)") as HTMLInputElement).value).toBe("3");

    await userEvent.selectOptions(form.getByLabelText("Art"), "Gerichtsfrist");
    expect((form.getByLabelText("Vorbereitung (Arbeitstage vorher)") as HTMLInputElement).value).toBe("");
    await userEvent.clear(form.getByLabelText("Beschreibung"));
    await userEvent.type(form.getByLabelText("Beschreibung"), "Klageerwiderung");
    await userEvent.click(form.getByRole("button", { name: "Änderungen speichern" }));

    expect(api.patch).toHaveBeenCalledWith("/deadlines/2", {
      due_date: "2026-11-27",
      deadline_type: "Gerichtsfrist",
      description: "Klageerwiderung",
      preparation_lead_days: null,
    });
  });

  it("adds a deadline as a Manager", async () => {
    const { onChanged } = renderList();
    await userEvent.click(await screen.findByRole("button", { name: "+ Frist hinzufügen" }));
    const form = within(screen.getByRole("form", { name: "Neue Frist" }));
    await userEvent.type(form.getByLabelText("Datum"), "2026-12-04");
    await userEvent.selectOptions(form.getByLabelText("Art"), "Vertragsfrist");
    await userEvent.type(form.getByLabelText("Vorbereitung (Arbeitstage vorher)"), "5");
    await userEvent.click(form.getByRole("button", { name: "Frist speichern" }));

    expect(api.post).toHaveBeenCalledWith("/cases/1/deadlines", {
      due_date: "2026-12-04",
      deadline_type: "Vertragsfrist",
      description: null,
      preparation_lead_days: 5,
    });
    expect(onChanged).toHaveBeenCalled();
    expect(screen.queryByRole("form", { name: "Neue Frist" })).toBeNull();
  });

  it("shows the API message when a change fails", async () => {
    vi.mocked(api.post).mockRejectedValueOnce({
      response: { data: { detail: "Diese Frist wurde bereits bearbeitet." } },
    });
    const { onChanged } = renderList();
    const suggested = await card("23.11.2026 · Zahlungsfrist");
    await userEvent.click(suggested.getByRole("button", { name: "Bestätigen" }));
    expect((await suggested.findByRole("alert")).textContent).toBe("Diese Frist wurde bereits bearbeitet.");
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("shows no buttons and no add form to others", async () => {
    renderList({ canChange: false });
    const open = within(await screen.findByRole("list", { name: "Offene Fristen" }));
    expect(open.getByText("unbestätigt")).toBeTruthy();
    expect(open.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("button", { name: "+ Frist hinzufügen" })).toBeNull();
    expect(screen.getByText("Nur Manager können Fristen bestätigen oder ändern.")).toBeTruthy();
  });

  it("says when there are no open deadlines and retries after a load error", async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error("offline"));
    rows = [];
    renderList();
    expect(await screen.findByText("Die Fristen konnten nicht geladen werden.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    expect(await screen.findByText("Keine offenen Fristen.")).toBeTruthy();
  });
});
