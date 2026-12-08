import axios from "axios";

// Texts for failed requests that a user may read: German, no status code, no
// route, no raw backend or exception text (those go to the console only).
// A backend `detail` is shown only when it is one of the fixed German
// sentences the caller lists (exact match).

export const SESSION_EXPIRED =
  "Ihre Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.";

export const CONNECTION_FAILED =
  "Keine Verbindung. Bitte prüfen Sie Ihre Internetverbindung und versuchen Sie es erneut.";

// POST /auth/login answers 429 with this text after too many failed attempts
// (backend: services/login_throttle.py, TOO_MANY_ATTEMPTS).
export const TOO_MANY_LOGIN_ATTEMPTS =
  "Zu viele Anmeldeversuche. Bitte in 15 Minuten erneut versuchen.";

/** HTTP status of an axios error; null for no response or another error. */
export function httpStatus(error: unknown): number | null {
  if (!axios.isAxiosError(error)) return null;
  return error.response?.status ?? null;
}

/** true for an axios error without any answer (network, timeout, CORS). */
export function isNoResponse(error: unknown): boolean {
  return axios.isAxiosError(error) && !error.response;
}

/** The string detail of the answer, only if it is one of `allowed`. */
export function allowedBackendText(
  error: unknown,
  allowed: ReadonlySet<string>,
): string | null {
  if (!axios.isAxiosError(error)) return null;
  const detail = error.response?.data?.detail;
  if (typeof detail !== "string") return null;
  const text = detail.trim();
  return allowed.has(text) ? text : null;
}
