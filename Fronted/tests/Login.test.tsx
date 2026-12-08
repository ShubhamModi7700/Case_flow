import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import Login from "../src/pages/Login";

// Anmelden: after too many failed attempts POST /auth/login answers 429 with
// a fixed German text (backend services/login_throttle.py, step 31); the page
// shows it instead of "E-Mail oder Passwort nicht korrekt.".

const LIMIT_TEXT =
  "Zu viele Anmeldeversuche. Bitte in 15 Minuten erneut versuchen.";
const WRONG_TEXT = "E-Mail oder Passwort nicht korrekt.";

const auth = vi.hoisted(() => ({ login: vi.fn() }));
vi.mock("../src/AuthContext", () => ({
  useAuth: () => ({ user: null, loading: false, login: auth.login, logout: vi.fn() }),
}));

function axiosError(status: number, detail: unknown) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data: { detail } },
  });
}

beforeEach(() => {
  auth.login.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function submitWith(error: unknown) {
  auth.login.mockRejectedValue(error);
  render(
    <MemoryRouter>
      <Login />
    </MemoryRouter>,
  );
  const user = userEvent.setup();
  const [email, password] = [
    document.querySelector<HTMLInputElement>('input[type="email"]')!,
    document.querySelector<HTMLInputElement>('input[type="password"]')!,
  ];
  await user.type(email, "anna@example.test");
  await user.type(password, "falsch");
  await user.click(screen.getByRole("button", { name: "Anmelden" }));
}

describe("Login", () => {
  it("shows the limit text on 429", async () => {
    await submitWith(axiosError(429, LIMIT_TEXT));

    expect(await screen.findByText(LIMIT_TEXT)).toBeTruthy();
    expect(screen.queryByText(WRONG_TEXT)).toBeNull();
  });

  it("shows the limit text on 429 also without a backend text", async () => {
    await submitWith(axiosError(429, undefined));

    expect(await screen.findByText(LIMIT_TEXT)).toBeTruthy();
  });

  it("keeps the old text on 401", async () => {
    await submitWith(axiosError(401, "E-Mail-Adresse oder Passwort ist falsch"));

    expect(await screen.findByText(WRONG_TEXT)).toBeTruthy();
    expect(screen.queryByText(LIMIT_TEXT)).toBeNull();
  });

  it("uses the same text as the backend", async () => {
    const { TOO_MANY_LOGIN_ATTEMPTS } = await import("../src/utils/userFacingErrors");

    expect(TOO_MANY_LOGIN_ATTEMPTS).toBe(LIMIT_TEXT);
  });
});
