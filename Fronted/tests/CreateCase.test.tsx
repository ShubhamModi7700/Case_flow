import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import { api } from "../src/api";
import CreateCase from "../src/pages/CreateCase";
import { expectNoDeveloperText } from "./developerText";

// Fall anlegen: a failed POST /cases/ shows German texts only, never the
// route, a status code or the raw backend / Pydantic detail
// (docs/plan.md, "Case page: load failures", other pages).

vi.mock("../src/api", () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock("../src/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, role: "User", full_name: "Erika Muster" } }),
}));

function axiosError(status?: number, detail?: unknown) {
  return Object.assign(
    new Error(status ? `Request failed with status code ${status}` : "Network Error"),
    {
      isAxiosError: true,
      response: status ? { status, data: detail === undefined ? {} : { detail } } : undefined,
    },
  );
}

beforeEach(() => {
  vi.mocked(api.get).mockReset().mockResolvedValue({ data: [] });
  vi.mocked(api.post).mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function submitWith(error: unknown): Promise<HTMLElement> {
  vi.mocked(api.post).mockRejectedValue(error);
  const { container } = render(
    <MemoryRouter initialEntries={["/cases/new"]}>
      <Routes>
        <Route path="/cases/new" element={<CreateCase />} />
      </Routes>
    </MemoryRouter>,
  );
  const title = container.querySelector<HTMLInputElement>('input[name="title"]')!;
  await userEvent.type(title, "Kaufpreisforderung");
  await userEvent.click(screen.getByRole("button", { name: "Fall anlegen" }));
  return screen.findByText(/./, { selector: "div.bg-red-50" });
}

const FAILED = "Der Fall konnte nicht angelegt werden. Bitte versuchen Sie es erneut.";

describe("Fall anlegen: error texts", () => {
  it("shows no route text for 405", async () => {
    const box = await submitWith(axiosError(405, "Method Not Allowed"));
    expect(box.textContent).toBe(FAILED);
    expect(box.textContent).not.toMatch(/Vercel|API-Route|Weiterleitung/);
    expectNoDeveloperText(box);
  });

  it("shows no status code for a server error", async () => {
    const box = await submitWith(axiosError(500, "Internal Server Error"));
    expect(box.textContent).toBe(FAILED);
    expectNoDeveloperText(box);
  });

  it("does not show a raw string detail", async () => {
    const box = await submitWith(
      axiosError(400, "(psycopg.errors.UniqueViolation) duplicate key value violates unique constraint"),
    );
    expect(box.textContent).toBe(FAILED);
    expectNoDeveloperText(box);
  });

  it("names no backend when there is no answer", async () => {
    const box = await submitWith(axiosError());
    expect(box.textContent).toBe(
      "Keine Verbindung. Bitte prüfen Sie Ihre Internetverbindung und versuchen Sie es erneut.",
    );
    expectNoDeveloperText(box);
  });

  it("asks to sign in again on 401", async () => {
    const box = await submitWith(axiosError(401, "Not authenticated"));
    expect(box.textContent).toBe("Ihre Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.");
  });

  it("shows the backend's fixed German 403 text, and a German text for any other 403", async () => {
    let box = await submitWith(axiosError(403, "Nur Administratoren dürfen Fälle zuweisen"));
    expect(box.textContent).toBe("Nur Administratoren dürfen Fälle zuweisen");
    cleanup();

    box = await submitWith(axiosError(403, "Forbidden"));
    expect(box.textContent).toBe("Sie haben keine Berechtigung, diesen Fall anzulegen.");
    expectNoDeveloperText(box);
  });

  it("names the form fields of a 422 in German instead of the Pydantic texts", async () => {
    const box = await submitWith(axiosError(422, [
      { type: "missing", loc: ["body", "title"], msg: "Value error, title is required" },
      { type: "float_parsing", loc: ["body", "financial_amount"], msg: "Input should be a valid number" },
      { type: "value_error", loc: ["body", "access", 0, "user_id"], msg: "Field required" },
    ]));
    expect(box.textContent).toBe(
      "Bitte prüfen Sie folgende Angaben: Titel, Finanzieller Betrag, Zugriffsrechte.",
    );
    expectNoDeveloperText(box);
  });

  it("shows the backend's fixed German year text of a 422", async () => {
    const box = await submitWith(axiosError(422, [{
      type: "value_error", loc: ["body", "primary_deadline"],
      msg: "Value error, Bitte das vollständige vierstellige Jahr eingeben (z. B. 2026 statt 0026).",
    }]));
    expect(box.textContent).toBe(
      "Bitte prüfen Sie folgende Angaben: Hauptfrist. Bitte das vollständige vierstellige Jahr eingeben (z. B. 2026 statt 0026).",
    );
    expectNoDeveloperText(box);
  });

  it("asks to check the input for a 422 without a known field", async () => {
    const box = await submitWith(axiosError(422, [{ loc: ["query", "x"], msg: "Extra inputs are not permitted" }]));
    expect(box.textContent).toBe("Bitte prüfen Sie Ihre Angaben.");
  });
});
