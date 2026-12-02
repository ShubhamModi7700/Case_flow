import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import { api } from "../src/api";
import Users from "../src/pages/Users";
import { expectNoDeveloperText } from "./developerText";

// Einstellungen · Benutzer: a failed load can be retried, and the page text
// is German (docs/plan.md, "Case page: load failures", other pages).

vi.mock("../src/api", () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));
vi.mock("../src/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, role: "Manager", full_name: "Maria Muster" } }),
}));

const USERS = [
  { id: 1, full_name: "Maria Muster", email: "maria@example.org", role: "Manager", is_active: true },
  { id: 2, full_name: "Ben Beispiel", email: "ben@example.org", role: "User", is_active: true },
];

function axiosError(status?: number, detail?: string) {
  return Object.assign(
    new Error(status ? `Request failed with status code ${status}` : "Network Error"),
    { isAxiosError: true, response: status ? { status, data: detail ? { detail } : {} } : undefined },
  );
}

beforeEach(() => {
  vi.mocked(api.get).mockReset().mockResolvedValue({ data: USERS });
  vi.mocked(api.patch).mockReset().mockResolvedValue({ data: {} });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function open(): void {
  render(
    <MemoryRouter initialEntries={["/users"]}>
      <Users />
    </MemoryRouter>,
  );
}

describe("Benutzer: failed load", () => {
  it("shows a German note with Erneut versuchen and no empty table", async () => {
    vi.mocked(api.get).mockRejectedValueOnce(axiosError(500, "Internal Server Error"));
    open();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Die Benutzer konnten nicht geladen werden.");
    expect(within(alert).getByRole("button", { name: "Erneut versuchen" })).toBeTruthy();
    expectNoDeveloperText(alert);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("loads only the user list again with Erneut versuchen", async () => {
    vi.mocked(api.get).mockRejectedValueOnce(axiosError());
    open();
    const alert = await screen.findByRole("alert");
    const before = vi.mocked(api.get).mock.calls.length;

    await userEvent.click(within(alert).getByRole("button", { name: "Erneut versuchen" }));

    expect(await screen.findByText("Ben Beispiel")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(vi.mocked(api.get).mock.calls.slice(before)).toEqual([["/users/"]]);
  });

  it("keeps the note when the retry fails too", async () => {
    vi.mocked(api.get).mockRejectedValue(axiosError(503));
    open();
    const alert = await screen.findByRole("alert");

    await userEvent.click(within(alert).getByRole("button", { name: "Erneut versuchen" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Die Benutzer konnten nicht geladen werden.",
    );
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("asks to sign in again on 401", async () => {
    vi.mocked(api.get).mockRejectedValueOnce(axiosError(401, "Not authenticated"));
    open();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Ihre Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.",
    );
  });
});

describe("Benutzer: German texts", () => {
  it("has no English text on the page", async () => {
    open();
    await screen.findByText("Ben Beispiel");

    expect(
      screen.getByText(
        "Legen Sie individuelle Zugänge an und verwalten Sie Berechtigungen. Nur Manager können diese Seite verwenden.",
      ),
    ).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Passwort zurücksetzen" })).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(
      /Create individual|manage access|Reset password|minimum|characters/,
    );
  });

  it("asks for the new password in German", async () => {
    const prompt = vi.spyOn(window, "prompt").mockReturnValue(null);
    open();
    await screen.findByText("Ben Beispiel");

    const row = screen.getByText("Ben Beispiel").closest("tr") as HTMLElement;
    await userEvent.click(within(row).getByRole("button", { name: "Passwort zurücksetzen" }));

    expect(prompt).toHaveBeenCalledWith(
      "Neues Passwort eingeben für Ben Beispiel (mindestens 8 Zeichen):",
    );
  });
});
