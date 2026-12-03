import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import DocumentsPage from "../src/pages/DocumentsPage";
import { api } from "../src/api";
import { confirmDocumentCaseRoute, suggestDocumentCase } from "../src/services/ai";
import { uploadDirectFile } from "../src/utils/directUpload";
import type { DocumentItem } from "../src/types";
import { expectNoDeveloperText } from "./developerText";

// Dokumente page in the V5.2 design (docs/plan.md, section "Dokumente page"):
// layout of Alle Vorgänge (p. 3), quick-filter chips with counts, filters in
// the URL, every function of the former page, German error texts.

vi.mock("../src/api", () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

let role = "Manager";
vi.mock("../src/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, role, full_name: "Erika Muster" } }),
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

function doc(id: number, changes: Partial<DocumentItem> = {}): DocumentItem {
  return {
    id, case_id: 7, file_name: `dokument-${id}.pdf`, content_type: "application/pdf",
    file_size: 2048, description: null, uploaded_by: "Erika Muster",
    uploaded_at: "2026-11-16T10:00:00Z", processing_status: "Ready", processing_error: null,
    embedding_status: "Ready", chunk_count: 3, processed_at: null, document_role: "evidence",
    ...changes,
  };
}

// Status groups: ready 2, partial 1, pending 2, failed 2. scan.pdf (Ready,
// embedding pending) matched no filter before; kaputt.pdf (Partial, embedding
// failed) was counted as partial and as failed.
const DOCUMENTS: DocumentItem[] = [
  doc(1, { file_name: "vertrag.pdf", description: "Kaufvertrag unterschrieben" }),
  doc(2, { file_name: "schriftsatz-entwurf.docx", document_role: "draft" }),
  doc(3, { file_name: "mail.eml", case_id: null, processing_status: "Partial" }),
  doc(4, { file_name: "scan.pdf", case_id: null, embedding_status: "Pending" }),
  doc(5, { file_name: "kaputt.pdf", case_id: 8, processing_status: "Partial", embedding_status: "Failed", processing_error: "OCR teilweise fehlgeschlagen" }),
  doc(6, { file_name: "neu.pdf", case_id: 8, processing_status: "Uploaded", embedding_status: "Pending" }),
  doc(7, { file_name: "tabelle.xlsx", processing_status: "Failed", embedding_status: "Pending" }),
];

const CASES = [
  { id: 7, title: "Kaufpreisforderung", company: "Nordwerk", is_archived: false },
  { id: 8, title: "Liefervertrag", company: "Komet", is_archived: false },
];

const BATCHES = [
  {
    id: "batch-1", created_at: "2026-11-20T10:00:00Z", case_id: null, total: 2, counts: {},
    items: [
      { id: "item-a", filename: "fehlt.pdf", document_id: null, status: "Failed", error: "Upload abgebrochen" },
      { id: "item-b", filename: "kaputt-upload.pdf", document_id: 5, status: "Failed", error: null },
    ],
  },
];

let documents: DocumentItem[];
let documentsError: unknown;

function axiosError(status: number | undefined, detail?: unknown) {
  return Object.assign(new Error("Request failed"), {
    isAxiosError: true,
    response: status === undefined ? undefined : { status, data: detail === undefined ? {} : { detail } },
  });
}

beforeEach(() => {
  role = "Manager";
  documents = DOCUMENTS;
  documentsError = null;
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    if (url === "/documents") {
      if (documentsError) throw documentsError;
      return { data: documents };
    }
    if (url === "/cases/") return { data: CASES };
    if (url === "/documents/batches") return { data: BATCHES };
    return { data: [] };
  });
  vi.mocked(api.post).mockReset().mockResolvedValue({ data: {} });
  vi.mocked(api.patch).mockReset().mockResolvedValue({ data: {} });
  vi.mocked(api.delete).mockReset().mockResolvedValue({ data: {} });
  vi.mocked(uploadDirectFile).mockReset();
  vi.mocked(suggestDocumentCase).mockReset();
  vi.mocked(confirmDocumentCaseRoute).mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.search}</output>;
}

async function renderPage(url = "/documents") {
  const view = render(
    <MemoryRouter initialEntries={[url]}>
      <DocumentsPage />
      <LocationProbe />
    </MemoryRouter>,
  );
  if (!documentsError) await screen.findByRole("table");
  return view;
}

function currentSearch(): URLSearchParams {
  return new URLSearchParams(screen.getByTestId("location").textContent ?? "");
}

function row(fileName: string): HTMLElement {
  const cell = within(screen.getByRole("table")).getByText(fileName);
  return cell.closest("tr") as HTMLElement;
}

function visibleFileNames(): string[] {
  return Array.from(
    screen.getByRole("table").querySelectorAll("tr[data-document-row] td:first-child span[title]"),
  ).map((element) => element.textContent ?? "");
}

describe("Dokumente page: layout", () => {
  it("has the kicker, the heading, tokens and no old elements", async () => {
    const { container } = await renderPage();

    expect(screen.getByText("Dokumente / Gesamtübersicht")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Alle 7 Dokumente");
    expect(screen.queryByText(/^Case Flow$/i)).toBeNull();
    expect(screen.queryByText("Alle Dokumente")).toBeNull();
    expect(screen.queryByText("Verarbeitung ausstehend")).toBeNull();
    expect(container.innerHTML).not.toMatch(/slate-|violet-/);

    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain("xl:px-page-gutter");
    expect(root.className).toContain("p-8");

    const upload = screen.getByRole("button", { name: "+ Dokumente hochladen" });
    expect(upload.className).toContain("bg-brand");
    expect(upload.className).toContain("rounded-control");
  });

  it("shows compact rows: file name, case link, status chip, date, size, actions", async () => {
    await renderPage();

    const headers = within(screen.getByRole("table")).getAllByRole("columnheader").map((th) => th.textContent);
    expect(headers).toEqual(["Dokument", "Fall", "Status", "Datum", "Größe", "Aktionen"]);

    const first = row("vertrag.pdf");
    const name = within(first).getByText("vertrag.pdf");
    expect(name.getAttribute("title")).toBe("vertrag.pdf");
    expect(name.className).toContain("truncate");

    const subline = within(first).getByText("Kaufvertrag unterschrieben · Hochgeladen von Erika Muster");
    expect(subline.getAttribute("title")).toBe("Kaufvertrag unterschrieben · Hochgeladen von Erika Muster");
    expect(subline.className).toContain("truncate");

    const caseLink = within(first).getByRole("link", { name: "CF-0007 · Kaufpreisforderung" });
    expect(caseLink.getAttribute("href")).toBe("/cases/7");
    expect(caseLink.getAttribute("title")).toBe("CF-0007 · Kaufpreisforderung");
    expect(caseLink.className).toContain("truncate");

    const chip = within(first).getByText("Bereit");
    expect(chip.getAttribute("title")).toBe("Verarbeitung: Verarbeitet · Indexierung: Abgeschlossen · 3 Textabschnitte");
    expect(within(first).getByText("16.11.2026")).toBeTruthy();
    expect(within(first).getByText("2,0 KB")).toBeTruthy();
    for (const action of ["Öffnen", "Herunterladen", "Details", "Löschen"]) {
      expect(within(first).getByRole("button", { name: action })).toBeTruthy();
    }

    expect(within(row("mail.eml")).getByText("Ohne Fall")).toBeTruthy();
    expect(within(row("mail.eml")).queryByRole("link")).toBeNull();
  });

  it("shows the status chip of every group", async () => {
    await renderPage();
    expect(within(row("mail.eml")).getByText("Teilweise verarbeitet")).toBeTruthy();
    expect(within(row("scan.pdf")).getByText("Ausstehend")).toBeTruthy();
    expect(within(row("neu.pdf")).getByText("Ausstehend")).toBeTruthy();
    expect(within(row("kaputt.pdf")).getByText("Fehler")).toBeTruthy();
    expect(within(row("tabelle.xlsx")).getByText("Fehler")).toBeTruthy();
  });

  it("labels drafts with Entwurf and nothing else", async () => {
    await renderPage();
    expect(within(row("schriftsatz-entwurf.docx")).getByText("Entwurf")).toBeTruthy();
    expect(within(screen.getByRole("table")).getAllByText("Entwurf")).toHaveLength(1);
  });
});

describe("Dokumente page: quick filters and URL parameters", () => {
  it("shows the chips with counts in which every document is in one group", async () => {
    await renderPage();
    const group = screen.getByRole("group", { name: "Status" });
    const labels = within(group).getAllByRole("button").map((button) => button.textContent);
    expect(labels).toEqual([
      "Alle (7)", "Bereit (2)", "Teilweise verarbeitet (1)", "Ausstehend (2)", "Fehler (2)",
    ]);
    expect(within(group).getByRole("button", { name: "Alle (7)" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("filters by chip and writes ?status=", async () => {
    await renderPage();
    const group = screen.getByRole("group", { name: "Status" });

    await userEvent.click(within(group).getByRole("button", { name: "Ausstehend (2)" }));
    expect(visibleFileNames()).toEqual(["scan.pdf", "neu.pdf"]);
    expect(currentSearch().get("status")).toBe("pending");
    expect(within(group).getByRole("button", { name: "Ausstehend (2)" }).getAttribute("aria-pressed")).toBe("true");

    await userEvent.click(within(group).getByRole("button", { name: "Teilweise verarbeitet (1)" }));
    expect(visibleFileNames()).toEqual(["mail.eml"]);

    await userEvent.click(within(group).getByRole("button", { name: "Alle (7)" }));
    expect(visibleFileNames()).toHaveLength(7);
    expect(currentSearch().get("status")).toBeNull();
  });

  it("reads ?status=, ?search= and ?case_id= on load", async () => {
    await renderPage("/documents?status=failed");
    expect(visibleFileNames()).toEqual(["kaputt.pdf", "tabelle.xlsx"]);
    cleanup();

    await renderPage("/documents?search=mail");
    expect(visibleFileNames()).toEqual(["mail.eml"]);
    expect((screen.getByRole("searchbox", { name: "Dokumente suchen" }) as HTMLInputElement).value).toBe("mail");
    cleanup();

    await renderPage("/documents?case_id=7");
    expect(visibleFileNames()).toEqual(["vertrag.pdf", "schriftsatz-entwurf.docx", "tabelle.xlsx"]);
    expect((screen.getByRole("combobox", { name: "Fall filtern" }) as HTMLSelectElement).value).toBe("7");
    cleanup();

    await renderPage("/documents?case_id=none");
    expect(visibleFileNames()).toEqual(["mail.eml", "scan.pdf"]);
  });

  it("writes the search and the case filter to the URL and resets them", async () => {
    await renderPage();

    await userEvent.type(screen.getByRole("searchbox", { name: "Dokumente suchen" }), "vertrag");
    expect(currentSearch().get("search")).toBe("vertrag");
    expect(visibleFileNames()).toEqual(["vertrag.pdf"]);

    await userEvent.clear(screen.getByRole("searchbox", { name: "Dokumente suchen" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Fall filtern" }), "8");
    expect(currentSearch().get("case_id")).toBe("8");
    expect(visibleFileNames()).toEqual(["kaputt.pdf", "neu.pdf"]);

    await userEvent.click(screen.getByRole("button", { name: "Zurücksetzen" }));
    expect(currentSearch().toString()).toBe("");
    expect(visibleFileNames()).toHaveLength(7);
    expect(screen.queryByRole("button", { name: "Zurücksetzen" })).toBeNull();
  });

  it("keeps filtering by a case that is not in the case list", async () => {
    await renderPage("/documents?case_id=8");
    expect(visibleFileNames()).toEqual(["kaputt.pdf", "neu.pdf"]);
    cleanup();

    documents = [...DOCUMENTS, doc(9, { file_name: "archiv.pdf", case_id: 42 })];
    await renderPage("/documents?case_id=42");
    expect(visibleFileNames()).toEqual(["archiv.pdf"]);
    expect((screen.getByRole("combobox", { name: "Fall filtern" }) as HTMLSelectElement).value).toBe("42");
  });
});

describe("Dokumente page: preserved functions", () => {
  it("opens the preview in a new window", async () => {
    const replace = vi.fn();
    const fakeWindow = { opener: {}, location: { replace }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(fakeWindow as unknown as Window);
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:vorschau"), revokeObjectURL: vi.fn() });
    await renderPage();
    vi.mocked(api.get).mockImplementationOnce(async () => ({
      data: new Blob(["%PDF"]), headers: { "content-type": "application/pdf" },
    }));

    await userEvent.click(within(row("vertrag.pdf")).getByRole("button", { name: "Öffnen" }));

    await waitFor(() => expect(replace).toHaveBeenCalledWith("blob:vorschau"));
    expect(api.get).toHaveBeenCalledWith("/documents/1/preview", { responseType: "blob" });
    expect(fakeWindow.opener).toBeNull();
  });

  it("asks to allow pop-ups when the preview window is blocked", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    await renderPage();

    await userEvent.click(within(row("vertrag.pdf")).getByRole("button", { name: "Öffnen" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Bitte erlauben Sie Pop-ups für Case Flow.");
  });

  it("downloads through the signed link and reports a failed download", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await renderPage();
    vi.mocked(api.get).mockImplementationOnce(async () => ({
      data: { download_url: "https://storage.example/vertrag.pdf?sig=1", file_name: "vertrag.pdf", expires_in: 60 },
    }));

    await userEvent.click(within(row("vertrag.pdf")).getByRole("button", { name: "Herunterladen" }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(api.get).toHaveBeenCalledWith("/documents/1/download");

    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(api.get).mockImplementationOnce(async () => { throw axiosError(500); });
    await userEvent.click(within(row("vertrag.pdf")).getByRole("button", { name: "Herunterladen" }));
    expect((await screen.findByRole("alert")).textContent).toContain("„vertrag.pdf“ konnte nicht heruntergeladen werden.");
  });

  it("deletes after confirmation and reloads; a cancelled delete does nothing", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await renderPage();

    await userEvent.click(within(row("vertrag.pdf")).getByRole("button", { name: "Löschen" }));
    expect(api.delete).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    const loadsBefore = vi.mocked(api.get).mock.calls.filter(([url]) => url === "/documents").length;
    await userEvent.click(within(row("vertrag.pdf")).getByRole("button", { name: "Löschen" }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith("/documents/1"));
    await waitFor(() =>
      expect(vi.mocked(api.get).mock.calls.filter(([url]) => url === "/documents").length).toBe(loadsBefore + 1),
    );
  });

  it("offers delete to managers only", async () => {
    role = "User";
    await renderPage();
    expect(within(screen.getByRole("table")).queryAllByRole("button", { name: "Löschen" })).toHaveLength(0);
    expect(screen.getByRole("button", { name: "+ Dokumente hochladen" })).toBeTruthy();
  });

  it("assigns a case in the details row", async () => {
    await renderPage();
    const details = within(row("vertrag.pdf")).getByRole("button", { name: "Details" });
    expect(details.getAttribute("aria-expanded")).toBe("false");

    await userEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Verknüpfter Fall" }), "8");

    await waitFor(() => expect(api.patch).toHaveBeenCalledWith("/documents/1/case", { case_id: 8 }));

    await userEvent.click(details);
    expect(screen.queryByRole("combobox", { name: "Verknüpfter Fall" })).toBeNull();
  });

  it("runs the KI routing from the details row and confirms the suggested case", async () => {
    vi.mocked(suggestDocumentCase).mockResolvedValue({
      document_id: 3, decision: "existing_case", suggested_case_id: 7, confidence: 0.82,
      reason: "Gleiche Parteien und Vertragsnummer.", new_case: null,
      candidates: [{ case_id: 7, title: "Kaufpreisforderung", similarity: 0.91 }],
    } as unknown as Awaited<ReturnType<typeof suggestDocumentCase>>);
    vi.mocked(confirmDocumentCaseRoute).mockResolvedValue({
      document_id: 3, case_id: 7, action: "assigned_existing",
      message: "Das Dokument wurde dem Fall zugeordnet.",
    } as unknown as Awaited<ReturnType<typeof confirmDocumentCaseRoute>>);
    await renderPage();

    await userEvent.click(within(row("mail.eml")).getByRole("button", { name: "Details" }));
    await userEvent.click(screen.getByRole("button", { name: "Zuordnung prüfen" }));

    expect(await screen.findByText("Bestehender Fall vorgeschlagen")).toBeTruthy();
    expect(screen.getByText("KI-Sicherheit 82 %")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Diesem Fall zuordnen" }));

    await waitFor(() =>
      expect(confirmDocumentCaseRoute).toHaveBeenCalledWith(3, { action: "assign_existing", case_id: 7 }),
    );
    expect(await screen.findByText(/Das Dokument wurde dem Fall zugeordnet\./)).toBeTruthy();
  });

  it("shows and hides the routing history in the details row", async () => {
    await renderPage();
    vi.mocked(api.get).mockImplementationOnce(async () => ({
      data: [{
        id: "e1", event_type: "suggestion", decision: "existing_case", suggested_case_id: 7,
        assigned_case_id: 7, confidence: 0.7, reason: "Gleiche Vertragsnummer.", details: null,
        created_at: "2026-11-20T10:00:00Z",
      }],
    }));

    await userEvent.click(within(row("vertrag.pdf")).getByRole("button", { name: "Details" }));
    await userEvent.click(screen.getByRole("button", { name: "KI-Zuordnungsverlauf" }));

    expect(await screen.findByText("KI-Vorschlag · Bestehender Fall")).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith("/documents/1/case-routing-history");
    await userEvent.click(screen.getByRole("button", { name: "Verlauf schließen" }));
    expect(screen.queryByRole("region", { name: "Fallzuordnungsverlauf" })).toBeNull();
  });

  it("shows the full processing error in the details row", async () => {
    await renderPage();
    await userEvent.click(within(row("kaputt.pdf")).getByRole("button", { name: "Details" }));
    expect(screen.getByText("OCR teilweise fehlgeschlagen")).toBeTruthy();
  });

  it("keeps the failed-uploads box with retry and re-select", async () => {
    await renderPage();
    const box = screen.getByRole("heading", { name: "Fehlgeschlagene Uploads" }).closest("section") as HTMLElement;
    expect(within(box).getByText("fehlt.pdf")).toBeTruthy();
    // A stored text that is not one of the fixed German texts is replaced.
    expect(within(box).queryByText("Upload abgebrochen")).toBeNull();
    expect(within(box).getByText("Der Upload ist fehlgeschlagen.")).toBeTruthy();
    expect(within(box).getByText("Die Datei konnte nicht verarbeitet werden.")).toBeTruthy();

    await userEvent.click(within(box).getByRole("button", { name: "Verarbeitung wiederholen" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/documents/batches/items/item-b/retry"));
    expect(await screen.findByText("Verarbeitung von kaputt-upload.pdf erneut eingeplant.")).toBeTruthy();

    vi.mocked(uploadDirectFile).mockResolvedValue({});
    const input = box.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["%PDF"], "fehlt.pdf", { type: "application/pdf" });
    await userEvent.upload(input, file);
    await waitFor(() =>
      expect(uploadDirectFile).toHaveBeenCalledWith(file, { batchItemId: "item-a", caseId: null }),
    );
  });

  it("locks the upload to the linked case and filters the list to it", async () => {
    await renderPage("/documents?upload=1&case_id=7");

    expect(screen.getByRole("heading", { name: "Dokumente hochladen" })).toBeTruthy();
    const select = screen.getByRole("combobox", { name: "Mit Fall verknüpfen (optional)" }) as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    expect(select.value).toBe("7");
    expect(screen.getByText(/Die Fallauswahl ist hier gesperrt/)).toBeTruthy();
    expect(visibleFileNames()).toEqual(["vertrag.pdf", "schriftsatz-entwurf.docx", "tabelle.xlsx"]);
  });

  it("pages through long lists", async () => {
    documents = Array.from({ length: 30 }, (_, index) => doc(index + 1));
    await renderPage();

    expect(screen.getByText("1–25 von 30")).toBeTruthy();
    expect(screen.getByText("Seite 1 / 2")).toBeTruthy();
    expect(visibleFileNames()).toHaveLength(25);

    await userEvent.click(screen.getByRole("button", { name: "Weiter" }));
    expect(screen.getByText("Seite 2 / 2")).toBeTruthy();
    expect(visibleFileNames()).toHaveLength(5);

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Dokumente pro Seite" }), "50");
    expect(visibleFileNames()).toHaveLength(30);
  });

  it("shows the Verarbeitungswarnungen toggle on Partial rows only", async () => {
    await renderPage();
    expect(within(row("mail.eml")).getByRole("button", { name: "Verarbeitungswarnungen anzeigen" })).toBeTruthy();
    expect(within(row("kaputt.pdf")).getByRole("button", { name: "Verarbeitungswarnungen anzeigen" })).toBeTruthy();
    expect(within(row("vertrag.pdf")).queryByRole("button", { name: "Verarbeitungswarnungen anzeigen" })).toBeNull();
  });

  it("gives viewers no upload, assignment, routing or delete", async () => {
    role = "Viewer";
    await renderPage();

    expect(screen.queryByRole("button", { name: "+ Dokumente hochladen" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Fehlgeschlagene Uploads" })).toBeNull();
    expect(within(screen.getByRole("table")).queryAllByRole("button", { name: "Löschen" })).toHaveLength(0);

    await userEvent.click(within(row("mail.eml")).getByRole("button", { name: "Details" }));
    expect((screen.getByRole("combobox", { name: "Verknüpfter Fall" }) as HTMLSelectElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Zuordnung prüfen" })).toBeNull();
    expect(within(row("mail.eml")).getByRole("button", { name: "Öffnen" })).toBeTruthy();
  });
});

describe("Dokumente page: no developer text in statuses and stored errors", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("shows German status labels instead of the stored values", async () => {
    await renderPage();
    const chip = within(row("kaputt.pdf")).getByText("Fehler");
    const line = "Verarbeitung: Teilweise verarbeitet · Indexierung: Fehlgeschlagen · 3 Textabschnitte";
    expect(chip.getAttribute("title")).toBe(line);

    await userEvent.click(within(row("kaputt.pdf")).getByRole("button", { name: "Details" }));
    expect(screen.getByText(line)).toBeTruthy();
    expect(screen.getByRole("table").innerHTML).not.toMatch(/Embedding|Failed|Pending|Uploaded/);
  });

  it("replaces a technical failure text of a failed document", async () => {
    documents = [
      doc(1, {
        file_name: "kaputt.pdf", processing_status: "Failed", embedding_status: "Failed",
        processing_error: "OperationalError: server closed the connection unexpectedly",
      }),
      doc(2, {
        file_name: "leer.docx", processing_status: "Failed", embedding_status: "Failed",
        processing_error: "Das DOCX-Dokument enthält keinen extrahierbaren Text.",
      }),
    ];
    await renderPage();

    const table = within(screen.getByRole("table"));
    await userEvent.click(within(row("kaputt.pdf")).getByRole("button", { name: "Details" }));
    expect(table.getByText("Die Datei konnte nicht verarbeitet werden.")).toBeTruthy();
    expect(screen.queryByText(/OperationalError/)).toBeNull();

    await userEvent.click(within(row("leer.docx")).getByRole("button", { name: "Details" }));
    expect(table.getByText("Das DOCX-Dokument enthält keinen extrahierbaren Text.")).toBeTruthy();
    expectNoDeveloperText(screen.getByRole("table"));
  });

  it("shows no technical job error in the failed-uploads box", async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url === "/documents") return { data: documents };
      if (url === "/cases/") return { data: CASES };
      if (url === "/documents/batches") {
        return {
          data: [{
            id: "batch-2", created_at: "2026-11-20T10:00:00Z", case_id: null, total: 3, counts: {},
            items: [
              { id: "i1", filename: "job.pdf", document_id: 5, status: "Failed",
                error: "RuntimeError: OpenAI API Fehler: Error code: 500 - {'error': 'server_error'}" },
              { id: "i2", filename: "halb.pdf", document_id: null, status: "Failed",
                error: "Upload nicht abgeschlossen; Datei erneut auswählen" },
              { id: "i3", filename: "teil.pdf", document_id: 3, status: "Partial",
                error: "Seite 2: OCR fehlgeschlagen (Error code: 500)" },
            ],
          }],
        };
      }
      return { data: [] };
    });
    await renderPage();

    const box = screen.getByRole("heading", { name: "Fehlgeschlagene Uploads" }).closest("section") as HTMLElement;
    expect(within(box).getByText("Die Datei konnte nicht verarbeitet werden.")).toBeTruthy();
    expect(within(box).getByText("Upload nicht abgeschlossen; Datei erneut auswählen")).toBeTruthy();
    expect(within(box).getByText("Teilweise verarbeitet")).toBeTruthy();
    expectNoDeveloperText(box);
  });

  it("shows the routing history with German decisions and case numbers, without IDs or scores", async () => {
    await renderPage();
    vi.mocked(api.get).mockImplementationOnce(async () => ({
      data: [
        {
          id: "e1", event_type: "suggestion", decision: "uncertain", suggested_case_id: null,
          assigned_case_id: null, confidence: 0.4, reason: "Mehrere Fälle möglich.",
          details: { candidates: [{ case_id: 8, title: "Liefervertrag", similarity: 0.873 }] },
          created_at: "2026-11-20T10:00:00Z",
        },
        {
          id: "e2", event_type: "correction", decision: "manual_reassignment", suggested_case_id: null,
          assigned_case_id: 7, confidence: null, reason: null,
          details: { previous_case_id: 8 }, created_at: "2026-11-21T10:00:00Z",
        },
      ],
    }));

    await userEvent.click(within(row("vertrag.pdf")).getByRole("button", { name: "Details" }));
    await userEvent.click(screen.getByRole("button", { name: "KI-Zuordnungsverlauf" }));

    const history = await screen.findByRole("region", { name: "Fallzuordnungsverlauf" });
    expect(await within(history).findByText("KI-Vorschlag · Unklar")).toBeTruthy();
    expect(within(history).getByText("Manuelle Korrektur")).toBeTruthy();
    expect(within(history).getByText("Zugeordneter Fall: CF-0007 · Kaufpreisforderung")).toBeTruthy();
    expect(within(history).getByText("Vorheriger Fall: CF-0008 · Liefervertrag")).toBeTruthy();
    expect(within(history).getByText("CF-0008 — Liefervertrag")).toBeTruthy();
    expect(history.textContent).not.toMatch(/uncertain|manual_reassignment|0\.873|0,873/);
    expectNoDeveloperText(history);
  });

  it("lists the compared cases of a suggestion by case number, without the raw score", async () => {
    vi.mocked(suggestDocumentCase).mockResolvedValue({
      document_id: 3, decision: "existing_case", suggested_case_id: 7, confidence: 0.82,
      reason: "Gleiche Parteien.", new_case: null,
      candidates: [{ case_id: 7, title: "Kaufpreisforderung", similarity: 0.91 }],
    } as unknown as Awaited<ReturnType<typeof suggestDocumentCase>>);
    await renderPage();

    await userEvent.click(within(row("mail.eml")).getByRole("button", { name: "Details" }));
    await userEvent.click(screen.getByRole("button", { name: "Zuordnung prüfen" }));

    const heading = await screen.findByRole("heading", { name: "Verglichene Fälle" });
    const list = heading.parentElement as HTMLElement;
    expect(within(list).getByText("CF-0007 — Kaufpreisforderung")).toBeTruthy();
    expect(list.textContent).not.toMatch(/0\.910|#7|Vektorsuche/);
  });
});

describe("Dokumente page: error states in German", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("shows a German load error with retry and no technical text", async () => {
    documentsError = axiosError(500, "Internal Server Error");
    const { container } = await renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Die Dokumente konnten nicht geladen werden.");
    expect(container.textContent).not.toMatch(/Server returned|500|Internal Server Error/);
    expect(screen.queryByText("Keine Dokumente gefunden.")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Dokumente");

    documentsError = null;
    await userEvent.click(within(alert).getByRole("button", { name: "Erneut versuchen" }));
    expect(await screen.findByRole("table")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // 3 December: "Alle (0)" and "Fehler (0)" read as "no documents" while the
  // list only failed to load.
  const CHIP_LABELS = ["Alle", "Bereit", "Teilweise verarbeitet", "Ausstehend", "Fehler"];

  function chips(): HTMLButtonElement[] {
    return within(screen.getByRole("group", { name: "Status" })).getAllByRole("button") as HTMLButtonElement[];
  }

  function filterControls(): HTMLInputElement[] {
    return [
      screen.getByRole("searchbox", { name: "Dokumente suchen" }),
      screen.getByRole("combobox", { name: "Fall filtern" }),
    ] as HTMLInputElement[];
  }

  it("shows the chips without counts and disables the filters after a failed load, until a retry succeeds", async () => {
    documentsError = axiosError(500);
    await renderPage("/documents?search=vertrag&status=failed");
    const alert = await screen.findByRole("alert");

    expect(chips().map((chip) => chip.textContent)).toEqual(CHIP_LABELS);
    expect(document.body.textContent).not.toMatch(/\(\d+\)/);
    for (const chip of chips()) expect(chip.disabled).toBe(true);
    for (const control of filterControls()) expect(control.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Zurücksetzen" }) as HTMLButtonElement).disabled).toBe(true);

    await userEvent.click(screen.getByRole("button", { name: "Alle" }));
    expect(currentSearch().get("status")).toBe("failed");

    documentsError = null;
    await userEvent.click(within(alert).getByRole("button", { name: "Erneut versuchen" }));
    await screen.findByText(`von ${DOCUMENTS.length} Dokumenten`, { exact: false });
    expect(screen.getByRole("button", { name: `Alle (${DOCUMENTS.length})` })).toBeTruthy();
    for (const chip of chips()) expect(chip.disabled).toBe(false);
    for (const control of filterControls()) expect(control.disabled).toBe(false);
  });

  it("shows no counts and disables the filters while the list is still loading", async () => {
    let resolveDocuments!: (value: { data: DocumentItem[] }) => void;
    const base = vi.mocked(api.get).getMockImplementation()!;
    vi.mocked(api.get).mockImplementation(async (url: string) =>
      url === "/documents"
        ? new Promise((resolve) => { resolveDocuments = resolve; })
        : base(url),
    );
    render(
      <MemoryRouter initialEntries={["/documents"]}>
        <DocumentsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Dokumente werden geladen...")).toBeTruthy();
    expect(chips().map((chip) => chip.textContent)).toEqual(CHIP_LABELS);
    for (const chip of chips()) expect(chip.disabled).toBe(true);
    for (const control of filterControls()) expect(control.disabled).toBe(true);

    await act(async () => resolveDocuments({ data: DOCUMENTS }));
    await screen.findByRole("table");
    expect(screen.getByRole("button", { name: `Alle (${DOCUMENTS.length})` })).toBeTruthy();
    for (const chip of chips()) expect(chip.disabled).toBe(false);
  });

  it("shows the load error without a server text when there is no answer", async () => {
    documentsError = axiosError(undefined);
    await renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Die Dokumente konnten nicht geladen werden.");
    expectNoDeveloperText(alert);
  });

  it("does not show FastAPI's English detail", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(api.delete).mockRejectedValue(axiosError(404, "Not Found"));
    await renderPage();

    await userEvent.click(within(row("vertrag.pdf")).getByRole("button", { name: "Löschen" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Das Dokument oder der Fall wurde nicht gefunden. Bitte laden Sie die Seite neu.",
    );
    expectNoDeveloperText(alert);
  });

  it("does not show validation details or a status code", async () => {
    vi.mocked(api.patch).mockRejectedValue(
      axiosError(422, [{ msg: "Input should be a valid integer", loc: ["body", "case_id"] }]),
    );
    await renderPage();

    await userEvent.click(within(row("vertrag.pdf")).getByRole("button", { name: "Details" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Verknüpfter Fall" }), { target: { value: "8" } });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Die Dokumentzuordnung konnte nicht geändert werden. Bitte versuchen Sie es erneut.");
  });

  it("does not show a backend text that is not one of the fixed German messages", async () => {
    vi.mocked(api.post).mockImplementation(async (url: string) => {
      if (url.endsWith("/retry")) throw axiosError(409, "Datei wurde noch nicht in Supabase gespeichert");
      return { data: {} };
    });
    await renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Verarbeitung wiederholen" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Erneute Verarbeitung fehlgeschlagen. Bitte versuchen Sie es erneut.");
    expectNoDeveloperText(alert);
  });

  it("says that there is no connection when an action gets no answer", async () => {
    vi.mocked(api.patch).mockRejectedValue(axiosError(undefined));
    await renderPage();

    await userEvent.click(within(row("vertrag.pdf")).getByRole("button", { name: "Details" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Verknüpfter Fall" }), { target: { value: "8" } });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Keine Verbindung. Bitte prüfen Sie Ihre Internetverbindung und versuchen Sie es erneut.",
    );
    expectNoDeveloperText(alert);
  });

  it("asks to sign in again on 401 without the old wording", async () => {
    vi.mocked(api.patch).mockRejectedValue(axiosError(401, "Not authenticated"));
    await renderPage();

    await userEvent.click(within(row("vertrag.pdf")).getByRole("button", { name: "Details" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Verknüpfter Fall" }), { target: { value: "8" } });

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Ihre Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.",
    );
  });

  it("shows the backend's own fixed German message for a 409", async () => {
    const busy =
      "Das Dokument wird bereits verarbeitet. Bitte warten Sie, bis die laufende Verarbeitung abgeschlossen ist.";
    vi.mocked(api.post).mockImplementation(async (url: string) => {
      if (url.endsWith("/retry")) throw axiosError(409, busy);
      return { data: {} };
    });
    await renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Verarbeitung wiederholen" }));

    expect((await screen.findByRole("alert")).textContent).toBe(busy);
  });
});
