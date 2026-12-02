import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AxiosError, AxiosHeaders } from "axios";
import { MemoryRouter } from "react-router-dom";
import DocumentsTab from "../src/components/case-detail/DocumentsTab";
import DocumentsPage from "../src/pages/DocumentsPage";
import { api } from "../src/api";
import type { DocumentItem } from "../src/types";
import { expectNoDeveloperText } from "./developerText";

vi.mock("../src/api", () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("../src/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, role: "Manager", full_name: "Erika Muster" } }),
}));

const OPEN = "Verarbeitungswarnungen anzeigen";
const CLOSE = "Verarbeitungswarnungen ausblenden";
const WARNINGS = Array.from({ length: 5 }, (_, i) => `Anhang anlage_${i + 1}.xyz: Format .xyz wird nicht indexiert.`);

function documentItem(id: number, status: string, error: string | null = null): DocumentItem {
  return {
    id, case_id: 7, file_name: `dokument-${id}.eml`, content_type: "message/rfc822", file_size: 2048,
    description: null, uploaded_by: "Erika Muster", uploaded_at: "2026-11-20T10:00:00Z",
    processing_status: status, processing_error: error, embedding_status: "Ready",
    chunk_count: 3, processed_at: null,
  };
}

const DOCUMENTS = [
  documentItem(1, "Ready"),
  documentItem(2, "Failed", "Datei konnte nicht gelesen werden."),
  documentItem(3, "Partial", "Anhang anlage_1.xyz … Die vollständige Liste ist unter „Verarbeitungswarnungen“ des Dokuments abrufbar."),
];

let warningsResponse: () => Promise<unknown>;

function warningCalls(): unknown[][] {
  return vi.mocked(api.get).mock.calls.filter(([url]) => String(url).includes("/processing-warnings"));
}

function serverError(): AxiosError {
  const headers = new AxiosHeaders();
  return new AxiosError("Request failed", "ERR_BAD_RESPONSE", { headers }, null, {
    status: 500, statusText: "Internal Server Error", headers, config: { headers }, data: {},
  });
}

beforeEach(() => {
  warningsResponse = async () => ({
    data: { document_id: 3, processing_status: "Partial", total: WARNINGS.length, warnings: WARNINGS },
  });
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    if (url.endsWith("/processing-warnings")) return warningsResponse();
    if (url === "/documents") return { data: DOCUMENTS };
    return { data: [] };
  });
});
afterEach(cleanup);

function renderTab(): void {
  render(
    <MemoryRouter>
      <DocumentsTab caseId={7} documents={DOCUMENTS} reload={async () => {}} canEdit isManager />
    </MemoryRouter>,
  );
}

describe("Verarbeitungswarnungen (Befund 3.10)", () => {
  it("is shown only for Partial documents", () => {
    renderTab();

    const buttons = screen.getAllByRole("button", { name: OPEN });
    expect(buttons).toHaveLength(1);
    const partialRow = screen.getByText("dokument-3.eml").closest("article")!;
    expect(within(partialRow).getByRole("button", { name: OPEN })).toBe(buttons[0]);
  });

  it("does not request the list before it is opened", async () => {
    renderTab();
    expect(screen.getByRole("button", { name: OPEN })).toBeTruthy();
    expect(warningCalls()).toHaveLength(0);
  });

  it("loads and shows every warning on its own line when opened, only once", async () => {
    renderTab();

    await userEvent.click(screen.getByRole("button", { name: OPEN }));

    expect(await screen.findByText("5 Warnungen")).toBeTruthy();
    const items = screen.getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(WARNINGS);
    expect(warningCalls()).toEqual([["/documents/3/processing-warnings"]]);

    await userEvent.click(screen.getByRole("button", { name: CLOSE }));
    expect(screen.queryByText("5 Warnungen")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: OPEN }));
    expect(screen.getByText("5 Warnungen")).toBeTruthy();
    expect(warningCalls()).toHaveLength(1);
  });

  it("shows a loading message while the list is loading", async () => {
    let resolve: (value: unknown) => void = () => {};
    warningsResponse = () => new Promise((r) => { resolve = r; });
    renderTab();

    await userEvent.click(screen.getByRole("button", { name: OPEN }));

    expect(screen.getByRole("status").textContent).toBe("Verarbeitungswarnungen werden geladen …");
    resolve({ data: { document_id: 3, processing_status: "Partial", total: 1, warnings: ["Nur eine"] } });
    expect(await screen.findByText("1 Warnung")).toBeTruthy();
  });

  it("shows a German error message and can retry", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    warningsResponse = async () => { throw serverError(); };
    renderTab();

    await userEvent.click(screen.getByRole("button", { name: OPEN }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Die Verarbeitungswarnungen konnten nicht geladen werden.");

    warningsResponse = async () => ({
      data: { document_id: 3, processing_status: "Partial", total: 5, warnings: WARNINGS },
    });
    await userEvent.click(within(alert).getByRole("button", { name: "Erneut versuchen" }));
    expect(await screen.findByText("5 Warnungen")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(warningCalls()).toHaveLength(2);
    consoleError.mockRestore();
  });

  it("does not show the backend detail of a failed load", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const headers = new AxiosHeaders();
    warningsResponse = async () => {
      throw new AxiosError("Request failed", "ERR_BAD_REQUEST", { headers }, null, {
        status: 404, statusText: "Not Found", headers, config: { headers },
        data: { detail: "Dokument nicht gefunden: /documents/3/processing-warnings" },
      });
    };
    renderTab();

    await userEvent.click(screen.getByRole("button", { name: OPEN }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Die Verarbeitungswarnungen konnten nicht geladen werden.Erneut versuchen");
    expectNoDeveloperText(alert);
    consoleError.mockRestore();
  });

  it("works on the Dokumente page and loads only after opening", async () => {
    render(
      <MemoryRouter initialEntries={["/documents"]}>
        <DocumentsPage />
      </MemoryRouter>,
    );

    const button = await screen.findByRole("button", { name: OPEN });
    expect(screen.getAllByRole("button", { name: OPEN })).toHaveLength(1);
    expect(warningCalls()).toHaveLength(0);

    await userEvent.click(button);

    expect(await screen.findByText("5 Warnungen")).toBeTruthy();
    await waitFor(() => expect(warningCalls()).toEqual([["/documents/3/processing-warnings"]]));
  });
});
