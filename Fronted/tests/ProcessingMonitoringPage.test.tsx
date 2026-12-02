import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";

import { api } from "../src/api";
import ProcessingMonitoringPage, {
  formatDuration,
  formatRate,
  isProcessingMonitoringData,
} from "../src/pages/ProcessingMonitoringPage";
import Users from "../src/pages/Users";
import type { UserRole } from "../src/types";
import type { DocumentProcessingMonitoring } from "../src/types/monitoring";
import { expectNoDeveloperText } from "./developerText";

// Einstellungen / Dokumentverarbeitung on GET /monitoring/document-processing
// (docs/plan.md, "Monitoring of document processing"). API mocked.

const auth = vi.hoisted(() => ({ role: "Manager" as UserRole }));

vi.mock("../src/api", () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));
vi.mock("../src/AuthContext", () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => children,
  useAuth: () => ({
    user: { id: 1, email: "m@example.org", full_name: "Maria Muster", role: auth.role },
    loading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

const ENDPOINT = "/monitoring/document-processing";
const NBSP = " ";

function report(overrides: Partial<DocumentProcessingMonitoring> = {}): DocumentProcessingMonitoring {
  return {
    generated_at: "2026-12-01T09:15:00+00:00",
    documents_by_status: {
      Uploaded: 2, Extracting: 1, Chunking: 0, Embedding: 0, Ready: 140, Partial: 7, Failed: 4,
    },
    jobs_by_status: { Pending: 3, Running: 1, Ready: 147, Failed: 4 },
    rates: [
      { days: 7, uploaded: 42, finished: 40, in_progress: 2, partial: 5, failed: 1, partial_rate: 0.125, failed_rate: 0.025 },
      { days: 30, uploaded: 90, finished: 88, in_progress: 2, partial: 7, failed: 4, partial_rate: 0.08, failed_rate: 0.046 },
    ],
    stuck_jobs: {
      waiting_threshold_minutes: 30,
      lease_minutes: 30,
      total: 3,
      items: [
        { job_id: 51, document_id: 812, case_id: 3, reason: "lease_expired", status: "Running", attempts: 2, since: "2026-12-01T08:00:00+00:00", minutes: 75 },
        { job_id: 52, document_id: 813, case_id: null, reason: "waiting", status: "Pending", attempts: 0, since: "2026-12-01T08:30:00+00:00", minutes: 45 },
      ],
    },
    turnaround: { days: 30, count: 128, median_seconds: 252, p90_seconds: 3900 },
    ...overrides,
  };
}

function mockReport(data: unknown) {
  vi.mocked(api.get).mockResolvedValue({ data });
}

function monitoringCalls() {
  return vi.mocked(api.get).mock.calls.filter(([url]) => url === ENDPOINT);
}

function open(path = "/einstellungen/verarbeitung") {
  render(
    <MemoryRouter initialEntries={[path]}>
      {path === "/users" ? <Users /> : <ProcessingMonitoringPage />}
    </MemoryRouter>,
  );
}

async function loaded() {
  return screen.findByText(/^Stand: /);
}

function region(name: string | RegExp) {
  return within(screen.getByRole("region", { name }));
}

function tile(section: string, label: string) {
  const item = region(section).getByText(label).closest("li");
  return item?.textContent?.replace(label, "");
}

beforeEach(() => {
  auth.role = "Manager";
  vi.mocked(api.get).mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Dokumentverarbeitung: numbers from the report", () => {
  it("shows the heading, the time of the report and the settings sections", async () => {
    mockReport(report());
    open();
    expect((await loaded()).textContent).toBe("Stand: 01.12.2026, 10:15");
    expect(screen.getByRole("heading", { level: 1, name: "Dokumentverarbeitung" })).toBeTruthy();
    const nav = within(screen.getByRole("navigation", { name: "Einstellungen" }));
    expect(nav.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["Benutzer", "/users"],
      ["Dokumentverarbeitung", "/einstellungen/verarbeitung"],
    ]);
    expect(nav.getByRole("link", { name: "Dokumentverarbeitung" }).getAttribute("aria-current")).toBe("page");
    expect(api.get).toHaveBeenCalledWith(ENDPOINT);
  });

  it("shows documents and jobs per status as tiles", async () => {
    mockReport(report());
    open();
    await loaded();
    expect(tile("Dokumente nach Status", "Wartet auf Verarbeitung")).toBe("2");
    expect(tile("Dokumente nach Status", "Text wird gelesen")).toBe("1");
    expect(tile("Dokumente nach Status", "Verarbeitet")).toBe("140");
    expect(tile("Dokumente nach Status", "Teilweise verarbeitet")).toBe("7");
    expect(tile("Dokumente nach Status", "Fehlgeschlagen")).toBe("4");
    expect(tile("Aufträge nach Status", "Wartend")).toBe("3");
    expect(tile("Aufträge nach Status", "In Verarbeitung")).toBe("1");
    expect(tile("Aufträge nach Status", "Erledigt")).toBe("147");
    expect(tile("Aufträge nach Status", "Fehlgeschlagen")).toBe("4");
  });

  it("keeps an unknown status visible under its own name", async () => {
    mockReport(report({ jobs_by_status: { Pending: 0, Running: 0, Ready: 0, Failed: 0, Paused: 2 } }));
    open();
    await loaded();
    expect(tile("Aufträge nach Status", "Paused")).toBe("2");
  });

  it("shows the Partial and Failed rates for 7 and 30 days with the note on the current status", async () => {
    mockReport(report());
    open();
    await loaded();
    const week = region("Letzte 7 Tage");
    expect(week.getByText("Teilweise verarbeitet").nextElementSibling?.textContent).toBe(`12,5${NBSP}%`);
    expect(week.getByText("Fehlgeschlagen").nextElementSibling?.textContent).toBe(`2,5${NBSP}%`);
    expect(week.getByText(/von 40 abgeschlossenen Dokumenten/).textContent).toBe(
      "5 teilweise, 1 fehlgeschlagen von 40 abgeschlossenen Dokumenten · 42 hochgeladen, 2 noch in Verarbeitung",
    );
    const month = region("Letzte 30 Tage");
    expect(month.getByText("Teilweise verarbeitet").nextElementSibling?.textContent).toBe(`8${NBSP}%`);
    expect(month.getByText("Fehlgeschlagen").nextElementSibling?.textContent).toBe(`4,6${NBSP}%`);
    expect(region("Quoten").getByText(/Grundlage ist der aktuelle Status der Dokumente/)).toBeTruthy();
  });

  it("shows the turnaround as median and 90th percentile with the note on the queue wait", async () => {
    mockReport(report());
    open();
    await loaded();
    const turnaround = region("Durchlaufzeit ab Upload (letzte 30 Tage)");
    expect(turnaround.getByText("Median").nextElementSibling?.textContent).toBe("4 Min. 12 Sek.");
    expect(turnaround.getByText("90. Perzentil").nextElementSibling?.textContent).toBe("1 Std. 5 Min.");
    expect(turnaround.getByText("aus 128 Dokumenten")).toBeTruthy();
    expect(turnaround.getByText(/Enthält die Wartezeit in der Warteschlange/)).toBeTruthy();
  });

  it("shows – for rates and turnaround when no document is finished", async () => {
    mockReport(report({
      rates: [
        { days: 7, uploaded: 2, finished: 0, in_progress: 2, partial: 0, failed: 0, partial_rate: null, failed_rate: null },
        { days: 30, uploaded: 0, finished: 0, in_progress: 0, partial: 0, failed: 0, partial_rate: null, failed_rate: null },
      ],
      turnaround: { days: 30, count: 0, median_seconds: null, p90_seconds: null },
    }));
    open();
    await loaded();
    for (const window of ["Letzte 7 Tage", "Letzte 30 Tage"]) {
      expect(region(window).getByText("Teilweise verarbeitet").nextElementSibling?.textContent).toBe("–");
      expect(region(window).getByText("Fehlgeschlagen").nextElementSibling?.textContent).toBe("–");
    }
    const turnaround = region(/^Durchlaufzeit/);
    expect(turnaround.getByText("Median").nextElementSibling?.textContent).toBe("–");
    expect(turnaround.getByText("90. Perzentil").nextElementSibling?.textContent).toBe("–");
    expect(document.body.textContent).not.toMatch(/NaN|null|undefined/);
  });
});

describe("Dokumentverarbeitung: stuck jobs", () => {
  it("lists each stuck job with reason, case number, attempts and minutes, without job or document IDs", async () => {
    mockReport(report());
    open();
    await loaded();
    const stuck = region("Hängende Aufträge (3)");
    const items = stuck.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0].querySelector("p")?.textContent).toBe("Sperre abgelaufen · Fall CF-0003");
    expect(items[0].textContent).toContain("2 Versuche · seit 75 Min.");
    expect(items[1].querySelector("p")?.textContent).toBe("Wartet zu lange");
    expect(items[1].textContent).toContain("0 Versuche · seit 45 Min.");
    expect(stuck.getByText(/Wartend länger als 30 Min\. oder Sperre \(30 Min\.\) abgelaufen/)).toBeTruthy();
    for (const item of items) {
      expect(item.innerHTML).not.toMatch(/#\d|Auftrag #|Dokument #|\b51\b|\b812\b|\b813\b/);
    }
    expectNoDeveloperText(stuck.getByRole("list"));
  });

  it("links a job with a case to the case's Dokumente tab and one without to the Dokumente page", async () => {
    mockReport(report());
    open();
    await loaded();
    const stuck = region("Hängende Aufträge (3)");
    const withCase = stuck.getByRole("link", { name: "Zur Fallakte" });
    expect(withCase.getAttribute("href")).toBe("/cases/3/dokumente");
    const withoutCase = stuck.getByRole("link", { name: "Zu den Dokumenten" });
    expect(withoutCase.getAttribute("href")).toBe("/documents");
  });

  it("does not speak of a Worker in the note", async () => {
    mockReport(report());
    open();
    await loaded();
    expect(
      region("Hängende Aufträge (3)").getByText(/bis die Verarbeitung ihn wieder aufnimmt\./),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Worker/);
  });

  it("says how many stuck jobs are not listed", async () => {
    mockReport(report());
    open();
    await loaded();
    expect(region("Hängende Aufträge (3)").getByText("1 weitere nicht angezeigt.")).toBeTruthy();
  });

  it("says so when no job is stuck", async () => {
    mockReport(report({ stuck_jobs: { waiting_threshold_minutes: 30, lease_minutes: 30, total: 0, items: [] } }));
    open();
    await loaded();
    const stuck = region("Hängende Aufträge (0)");
    expect(stuck.getByText("Keine hängenden Aufträge.")).toBeTruthy();
    expect(stuck.queryByRole("link")).toBeNull();
  });

  it("offers no retry or other action", async () => {
    mockReport(report());
    open();
    await loaded();
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Aktualisieren"]);
  });
});

describe("Dokumentverarbeitung: Aktualisieren, no polling", () => {
  it("loads once and again only on Aktualisieren", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockReport(report());
    open();
    await loaded();
    expect(monitoringCalls()).toHaveLength(1);

    await act(async () => {
      vi.advanceTimersByTime(60 * 60_000);
    });
    expect(monitoringCalls()).toHaveLength(1);

    mockReport(report({ generated_at: "2026-12-01T10:00:00+00:00" }));
    await userEvent.click(screen.getByRole("button", { name: "Aktualisieren" }));
    expect(await screen.findByText("Stand: 01.12.2026, 11:00")).toBeTruthy();
    expect(monitoringCalls()).toHaveLength(2);
  });
});

describe("Dokumentverarbeitung: errors", () => {
  it("shows a German message with Erneut versuchen on an API error, and reloads", async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error("Network Error"));
    open();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Die Dokumentverarbeitung konnte nicht geladen werden.");

    mockReport(report());
    await userEvent.click(within(alert).getByRole("button", { name: "Erneut versuchen" }));
    expect(await loaded()).toBeTruthy();
    expect(monitoringCalls()).toHaveLength(2);
  });

  it("keeps the numbers shown when a refresh fails, with a note, and clears it after a retry", async () => {
    mockReport(report());
    open();
    await loaded();

    vi.mocked(api.get).mockRejectedValueOnce(new Error("Network Error"));
    await userEvent.click(screen.getByRole("button", { name: "Aktualisieren" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "Die Zahlen konnten nicht aktualisiert werden. Angezeigt wird der Stand vom 01.12.2026, 10:15.",
    );
    expectNoDeveloperText(alert);
    // The page and the numbers already shown stay.
    expect(screen.getByRole("heading", { level: 1, name: "Dokumentverarbeitung" })).toBeTruthy();
    expect(screen.getByText("Stand: 01.12.2026, 10:15")).toBeTruthy();
    expect(tile("Dokumente nach Status", "Verarbeitet")).toBe("140");
    expect(screen.queryByText("Die Dokumentverarbeitung konnte nicht geladen werden.")).toBeNull();

    mockReport(report({ generated_at: "2026-12-01T10:00:00+00:00" }));
    await userEvent.click(within(alert).getByRole("button", { name: "Erneut versuchen" }));
    expect(await screen.findByText("Stand: 01.12.2026, 11:00")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(monitoringCalls()).toHaveLength(3);
  });

  it("keeps the numbers when a refresh returns something that is not a report", async () => {
    mockReport(report());
    open();
    await loaded();

    mockReport("<!doctype html><html></html>");
    await userEvent.click(screen.getByRole("button", { name: "Aktualisieren" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Die Zahlen konnten nicht aktualisiert werden.",
    );
    expect(tile("Dokumente nach Status", "Verarbeitet")).toBe("140");
  });

  it("treats an answer that is not a report (e.g. an HTML page) as an error", async () => {
    mockReport("<!doctype html><html></html>");
    open();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Die Dokumentverarbeitung konnte nicht geladen werden.",
    );
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
  });
});

describe("Dokumentverarbeitung: managers only", () => {
  it.each<UserRole>(["User", "Viewer", "Shareholder"])(
    "shows the role %s the manager-access state and loads nothing",
    async (role) => {
      auth.role = role;
      mockReport(report());
      open();
      expect(await screen.findByText("Managerzugriff ist erforderlich.")).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Dokumentverarbeitung" })).toBeNull();
      expect(screen.queryByRole("navigation", { name: "Einstellungen" })).toBeNull();
      expect(api.get).not.toHaveBeenCalled();
    },
  );
});

describe("Einstellungen / Benutzer still works", () => {
  it("shows the user list under /users with the settings sections", async () => {
    vi.mocked(api.get).mockResolvedValue({
      data: [{ id: 2, full_name: "Ben Beispiel", email: "ben@example.org", role: "User", is_active: true }],
    });
    open("/users");
    expect(await screen.findByText("Ben Beispiel")).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith("/users/");
    const nav = within(screen.getByRole("navigation", { name: "Einstellungen" }));
    expect(nav.getByRole("link", { name: "Benutzer" }).getAttribute("aria-current")).toBe("page");
    expect(nav.getByRole("link", { name: "Dokumentverarbeitung" }).getAttribute("href")).toBe(
      "/einstellungen/verarbeitung",
    );
  });
});

describe("Dokumentverarbeitung: helpers", () => {
  it("formats rates and durations", () => {
    expect(formatRate(null)).toBe("–");
    expect(formatRate(0)).toBe(`0${NBSP}%`);
    expect(formatRate(1)).toBe(`100${NBSP}%`);
    expect(formatDuration(null)).toBe("–");
    expect(formatDuration(45)).toBe("45 Sek.");
    expect(formatDuration(120)).toBe("2 Min.");
    expect(formatDuration(7200)).toBe("2 Std.");
  });

  it("accepts the report and rejects other shapes", () => {
    expect(isProcessingMonitoringData(report())).toBe(true);
    expect(isProcessingMonitoringData(null)).toBe(false);
    expect(isProcessingMonitoringData({ ...report(), rates: [{ days: 7 }] })).toBe(false);
    expect(isProcessingMonitoringData({ ...report(), stuck_jobs: { total: 1, items: [] } })).toBe(false);
  });
});
