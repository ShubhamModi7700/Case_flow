import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import DocumentsPage from "../src/pages/DocumentsPage";
import { api } from "../src/api";
import { confirmDocumentCaseRoute, suggestDocumentCase } from "../src/services/ai";
import { uploadDirectFile } from "../src/utils/directUpload";

vi.mock("../src/api", () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("../src/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, role: "Manager", full_name: "Erika Muster" } }),
}));
vi.mock("../src/utils/directUpload", () => ({ uploadDirectFile: vi.fn() }));
vi.mock("../src/services/ai", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/ai")>();
  return {
    ...original,
    confirmDocumentCaseRoute: vi.fn(),
    processDocument: vi.fn(),
    suggestDocumentCase: vi.fn(),
  };
});

let failedReportShouldFail = false;

beforeEach(() => {
  failedReportShouldFail = false;
  vi.mocked(api.get).mockReset().mockImplementation(async () => ({ data: [] }));
  vi.mocked(api.post).mockReset().mockImplementation(async (url: string) => {
    if (url === "/documents/batches") {
      return { data: { id: "batch-1", items: [{ id: "item-1", filename: "vertrag.pdf" }] } };
    }
    if (url === "/documents/batches/items/item-1/failed" && failedReportShouldFail) {
      throw new Error("Netzwerkfehler beim Melden");
    }
    return { data: {} };
  });
  vi.mocked(uploadDirectFile).mockReset();
  vi.mocked(suggestDocumentCase).mockReset();
  vi.mocked(confirmDocumentCaseRoute).mockReset();
});
afterEach(cleanup);

async function uploadOneFile(): Promise<void> {
  const { container } = render(
    <MemoryRouter initialEntries={["/documents?upload=1"]}>
      <DocumentsPage />
    </MemoryRouter>,
  );
  await screen.findByText("Dokumente hochladen");
  const input = container.querySelector<HTMLInputElement>('input[type="file"][multiple]')!;
  await userEvent.upload(input, new File(["%PDF-1.4"], "vertrag.pdf", { type: "application/pdf" }));
  await userEvent.click(screen.getByRole("button", { name: "Alle hochladen (1)" }));
}

describe("Dokumente: sichtbare Fehler (Befund 4.7)", () => {
  it("tells the user when an upload failure could not be saved on the server", async () => {
    failedReportShouldFail = true;
    vi.mocked(uploadDirectFile).mockRejectedValue(new Error("Speicher nicht erreichbar"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await uploadOneFile();

    expect(
      await screen.findByText(/Bei 1 Datei\(en\) konnte der Fehlerstatus nicht gespeichert werden/),
    ).toBeTruthy();
    expect(screen.getByText(/1 Dokument\(e\) fehlgeschlagen/)).toBeTruthy();
    expect(api.post).toHaveBeenCalledWith(
      // A German text, never the raw Error.message.
      "/documents/batches/items/item-1/failed",
      { message: "Upload fehlgeschlagen. Bitte versuchen Sie es erneut." },
    );
    expect(consoleError).toHaveBeenCalledWith(
      "Could not persist upload failure:",
      expect.objectContaining({ file: "vertrag.pdf", batchItemId: "item-1", caseId: null }),
    );
    consoleError.mockRestore();
  });

  it("does not show the hint when the upload failure was saved", async () => {
    vi.mocked(uploadDirectFile).mockRejectedValue(new Error("Speicher nicht erreichbar"));

    await uploadOneFile();

    expect(await screen.findByText(/1 Dokument\(e\) fehlgeschlagen/)).toBeTruthy();
    expect(screen.queryByText(/konnte der Fehlerstatus nicht gespeichert werden/)).toBeNull();
  });

  it("shows a German hint when the new case could not be added to the search index", async () => {
    vi.mocked(uploadDirectFile).mockResolvedValue({
      id: 5, case_id: null, file_name: "vertrag.pdf", content_type: "application/pdf",
      file_size: 8, description: null, uploaded_by: null, uploaded_at: "2026-11-20T10:00:00Z",
      processing_status: "Pending", processing_error: null, embedding_status: "Pending",
      chunk_count: 0, processed_at: null,
    });
    vi.mocked(suggestDocumentCase).mockResolvedValue({
      document_id: 5, decision: "new_case", suggested_case_id: null, confidence: 0.9,
      reason: "Kein passender Fall vorhanden.",
      new_case: { title: "Kündigung Liefervertrag", category: "Contract" },
      candidates: [],
    } as unknown as Awaited<ReturnType<typeof suggestDocumentCase>>);
    vi.mocked(confirmDocumentCaseRoute).mockResolvedValue({
      document_id: 5, case_id: 9, action: "created_new",
      message: "Der bestätigte Fall wurde angelegt und das Dokument zugeordnet.",
      case_search_index_update_failed: true,
    });

    await uploadOneFile();
    await userEvent.click(await screen.findByRole("button", { name: "Neuen Fall erstellen" }));

    await waitFor(() => expect(confirmDocumentCaseRoute).toHaveBeenCalledOnce());
    expect(await screen.findByText(/Der Suchindex des Falls konnte nicht aktualisiert werden/)).toBeTruthy();
  });
});
