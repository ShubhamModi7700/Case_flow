import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import EditCaseModal from "../src/components/case-detail/EditCaseModal";
import type { CaseItem } from "../src/types";

// Since step 25 the Hauptfrist is the earliest confirmed deadline of the
// deadline list; the case form shows it but no longer edits or sends it.

vi.mock("../src/api", () => {
  const api = { get: vi.fn(async () => ({ data: [] })), post: vi.fn(), patch: vi.fn(), delete: vi.fn() };
  return { api, default: api };
});

vi.mock("../src/AuthContext", () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => children,
  useAuth: () => ({
    user: { id: 1, email: "m@example.org", full_name: "Maria Manager", role: "Manager" },
    loading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

const CASE = {
  id: 1, title: "Lieferstreit", company: "Muster GmbH", department: null, category: "Contract",
  external_contact: null, responsible_person: "Maria Manager", status: "In Progress", risk: "Medium",
  risk_reason: null, management_summary: null, financial_amount: null, description: null,
  next_action: "Mandant anrufen", primary_deadline: "2026-12-20", follow_up_date: null,
  is_archived: false, access: [], user_can_edit: true,
  created_at: "2026-11-01T10:00:00Z", updated_at: "2026-11-01T10:00:00Z",
} as unknown as CaseItem;

afterEach(() => {
  cleanup();
});

describe("EditCaseModal: Hauptfrist", () => {
  it("shows the Hauptfrist read-only and does not send it", async () => {
    const onSave = vi.fn(async () => {});
    render(<EditCaseModal caseItem={CASE} saving={false} error="" onCancel={vi.fn()} onSave={onSave} />);

    expect(screen.getByText("20.12.2026")).toBeTruthy();
    expect(screen.getByText("Fristen werden unter „Was ist zu tun?“ verwaltet.")).toBeTruthy();
    expect(screen.queryByLabelText("Hauptfrist")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Änderungen speichern" }));
    expect(onSave).toHaveBeenCalledTimes(1);
    const [[values]] = onSave.mock.calls as unknown as [[Record<string, unknown>]];
    expect(values.next_action).toBe("Mandant anrufen");
    expect("primary_deadline" in values).toBe(false);
  });

  it("says when there is no confirmed deadline", () => {
    render(
      <EditCaseModal
        caseItem={{ ...CASE, primary_deadline: null }}
        saving={false}
        error=""
        onCancel={vi.fn()}
        onSave={vi.fn(async () => {})}
      />,
    );
    expect(screen.getByText("Keine bestätigte Frist")).toBeTruthy();
  });
});
