import { expect } from "vitest";

// Text a user must never see in a message: backend/route/server wording,
// status codes, IDs, raw exception or validation text, English defaults and
// raw stored state values.
export const DEVELOPER_TEXT =
  /Backend|Server|Route|Vercel|Supabase|Batch|Worker|Status(code)? \d|\b[45]\d\d\b|Error|Exception|Traceback|Embedding|#\d|\bdetail\b|not found|value error|required|minimum|characters|Input should|Request failed|Network/i;

export function expectNoDeveloperText(element: Element = document.body): void {
  expect(element.textContent ?? "").not.toMatch(DEVELOPER_TEXT);
}
