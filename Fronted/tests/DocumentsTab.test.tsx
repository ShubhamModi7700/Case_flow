import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import DocumentsTab from "../src/components/case-detail/DocumentsTab";
import { api } from "../src/api";
import { analyzeDocument } from "../src/services/ai";
import type { DocumentAnalysisState, DocumentItem } from "../src/types";

// Dokumente der Fallakte (simulation p. 8). The "Neuer Eingang" window itself
// is computed and tested in the backend (tests/test_case_document_new_incoming.py);
// the tab only shows the flag it receives.

vi.mock("../src/api", () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock("../src/services/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/ai")>()),
  analyzeDocument: vi.fn(),
}));

function doc(id: number, changes: Partial<DocumentItem> = {}): DocumentItem {
  return {
    id, case_id: 7, file_name: `dokument-${id}.pdf`, content_type: "application/pdf",
    file_size: 2048, description: null, uploaded_by: "Erika Muster",
    uploaded_at: "2026-11-16T10:00:00Z", processing_status: "Ready", processing_error: null,
    embedding_status: "Ready", chunk_count: 3, processed_at: null,
    ...changes,
  };
}

let reload: ReturnType<typeof vi.fn<() => Promise<void>>>;

function renderTab(
  documents: DocumentItem[],
  { canEdit = true, isManager = true }: { canEdit?: boolean; isManager?: boolean } = {},
): void {
  render(
    <MemoryRouter>
      <DocumentsTab caseId={7} documents={documents} reload={reload} canEdit={canEdit} isManager={isManager} />
    </MemoryRouter>,
  );
}

function row(fileName: string): HTMLElement {
  return screen.getByRole("article", { name: fileName });
}

beforeEach(() => {
  reload = vi.fn<() => Promise<void>>(async () => {});
  vi.mocked(api.get).mockReset();
  vi.mocked(api.delete).mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Dokumente der Fallakte: layout", () => {
  it("shows the heading and the count, singular and plural", () => {
    renderTab([doc(1), doc(2)]);
    expect(screen.getByRole("heading", { level: 2, name: "Dokumente der Fallakte" })).toBeTruthy();
    expect(screen.getByText("2 Dokumente")).toBeTruthy();
    cleanup();
    renderTab([doc(1)]);
    expect(screen.getByText("1 Dokument")).toBeTruthy();
  });

  it("shows one row per document with title, tag and date · note", () => {
    renderTab([
      doc(1, { file_name: "zahlungsbeleg.pdf", description: "Behauptete Teilzahlung", is_new_incoming: true }),
      doc(2, { file_name: "kaufvertrag.pdf", is_new_incoming: false }),
    ]);
    expect(screen.getAllByRole("article")).toHaveLength(2);
    const first = row("zahlungsbeleg.pdf");
    expect(within(first).getByRole("heading", { level: 3 }).textContent).toBe("zahlungsbeleg.pdf");
    expect(within(first).getByText("Neuer Eingang")).toBeTruthy();
    expect(within(first).getByText("Hochgeladen am 16.11.2026 · Behauptete Teilzahlung")).toBeTruthy();
    expect(within(first).getByText("2,0 KB · Hochgeladen von Erika Muster · 3 Textabschnitte")).toBeTruthy();
  });

  it("shows file sizes with a German decimal comma", () => {
    renderTab([
      doc(1, { file_size: 73_011 }),
      doc(2, { file_size: 1_258_291 }),
      doc(3, { file_size: 512 }),
    ]);
    expect(within(row("dokument-1.pdf")).getByText(/^71,3 KB · /)).toBeTruthy();
    expect(within(row("dokument-2.pdf")).getByText(/^1,2 MB · /)).toBeTruthy();
    expect(within(row("dokument-3.pdf")).getByText(/^512 B · /)).toBeTruthy();
    expect(screen.queryByText(/\d\.\d (KB|MB)/)).toBeNull();
  });

  it("shows only the date when there is no description, and invents no note", () => {
    renderTab([doc(1, { description: null }), doc(2, { description: "   " })]);
    for (const name of ["dokument-1.pdf", "dokument-2.pdf"]) {
      expect(within(row(name)).getByText("Hochgeladen am 16.11.2026")).toBeTruthy();
    }
    expect(screen.queryByText(/Keine Beschreibung/)).toBeNull();
  });

  it("shows the upload date as a Berlin calendar date", () => {
    renderTab([
      doc(1, { uploaded_at: "2026-11-15T23:30:00Z" }), // 00:30 on 16.11. in Berlin
      doc(2, { uploaded_at: "2026-11-16T22:59:00Z" }), // 23:59 on 16.11. in Berlin
      doc(3, { uploaded_at: "2026-11-16T23:00:00Z" }), // 00:00 on 17.11. in Berlin
    ]);
    expect(within(row("dokument-1.pdf")).getByText("Hochgeladen am 16.11.2026")).toBeTruthy();
    expect(within(row("dokument-2.pdf")).getByText("Hochgeladen am 16.11.2026")).toBeTruthy();
    expect(within(row("dokument-3.pdf")).getByText("Hochgeladen am 17.11.2026")).toBeTruthy();
  });

  it("shows Neuer Eingang only when the server marks the document as new", () => {
    renderTab([
      doc(1, { is_new_incoming: true }),
      doc(2, { is_new_incoming: false }),
      doc(3),
    ]);
    expect(within(row("dokument-1.pdf")).queryByText("Neuer Eingang")).toBeTruthy();
    expect(within(row("dokument-2.pdf")).queryByText("Neuer Eingang")).toBeNull();
    expect(within(row("dokument-3.pdf")).queryByText("Neuer Eingang")).toBeNull();
    for (const tag of ["Kernbeleg", "Prüfpunkt", "Second Review"]) {
      expect(screen.queryByText(tag)).toBeNull();
    }
  });
});

describe("Dokumente der Fallakte: layout as on p. 8", () => {
  const LONG_NAME = `${"Schriftsatz_der_Gegenseite_mit_Anlagen_".repeat(5)}2026-11-16.pdf`;
  const LONG_NOTE = `${"Behauptete Teilzahlung über 150.000 € mit abweichendem Zahlungszweck ".repeat(4)}Ende`;

  it("shows the heading as large as the case title and the count in muted 15 px", () => {
    renderTab([doc(1), doc(2)]);
    expect(screen.getByRole("heading", { level: 2, name: "Dokumente der Fallakte" }).className)
      .toContain("text-page-title");
    const count = screen.getByText("2 Dokumente");
    expect(count.className).toContain("text-[15px]");
    expect(count.className).toContain("text-muted");
  });

  it("shows each document as its own card with a decorative document icon", () => {
    renderTab([doc(1), doc(2)]);
    const articles = screen.getAllByRole("article");
    const list = articles[0].parentElement!;
    expect(list.className).toContain("space-y-2");
    expect(list.className).not.toContain("divide-y");
    for (const article of articles) {
      expect(article.className).toContain("rounded-card");
      expect(article.className).toContain("border");
      const icon = article.querySelector("[data-document-icon]")!;
      expect(icon.getAttribute("aria-hidden")).toBe("true");
      expect(icon.querySelector("svg")).toBeTruthy();
    }
  });

  it("cuts a long file name to one line, with the full name in title", () => {
    renderTab([doc(1, { file_name: LONG_NAME })]);
    const heading = within(row(LONG_NAME)).getByRole("heading", { level: 3 });
    expect(heading.textContent).toBe(LONG_NAME);
    expect(heading.className).toContain("line-clamp-1");
    expect(heading.className).toContain("text-[17px]");
    expect(heading.className).toContain("font-normal");
    expect(heading.className).not.toContain("font-semibold");
    expect(heading.getAttribute("title")).toBe(LONG_NAME);
  });

  it("cuts the date · note line and the detail line to one line, with the full text in title", () => {
    renderTab([doc(1, { description: LONG_NOTE, uploaded_by: "Dr. Maximiliane Musterfrau-Beispielhausen" })]);
    const line = `Hochgeladen am 16.11.2026 · ${LONG_NOTE}`;
    const subline = within(row("dokument-1.pdf")).getByText(line);
    expect(subline.className).toContain("line-clamp-1");
    expect(subline.className).toContain("text-muted");
    expect(subline.getAttribute("title")).toBe(line);
    const details = "2,0 KB · Hochgeladen von Dr. Maximiliane Musterfrau-Beispielhausen · 3 Textabschnitte";
    const detailLine = within(row("dokument-1.pdf")).getByText(details);
    expect(detailLine.className).toContain("line-clamp-1");
    expect(detailLine.getAttribute("title")).toBe(details);
  });

  it("shows Neuer Eingang as a wide tag box at the right, above the actions, not beside the title", () => {
    renderTab([doc(1, { is_new_incoming: true, processing_status: "Partial" })]);
    const article = row("dokument-1.pdf");
    const tag = within(article).getByText("Neuer Eingang");
    expect(tag.hasAttribute("data-document-tag")).toBe(true);
    expect(tag.className).toContain("h-[41px]");
    expect(tag.parentElement!.className).toContain("xl:min-w-[276px]");
    const titleRow = within(article).getByRole("heading", { level: 3 }).parentElement!;
    expect(titleRow.contains(tag)).toBe(false);
    // The processing chip stays beside the title.
    expect(within(titleRow).getByText("Teilweise verarbeitet")).toBeTruthy();
    const open = within(article).getByRole("button", { name: "Öffnen" });
    expect(tag.compareDocumentPosition(open) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tag.parentElement!.contains(open)).toBe(true);
  });

  // CF-0007: the actions looked disabled (pale border, soft text) and
  // wrapped onto two rows next to the tag box.
  it("keeps Öffnen, Herunterladen and Löschen in one row with normal contrast", () => {
    renderTab([doc(1, { is_new_incoming: true })], { isManager: true });
    const article = row("dokument-1.pdf");
    const buttons = ["Öffnen", "Herunterladen", "Löschen"].map((name) =>
      within(article).getByRole("button", { name }),
    );
    const actionRow = buttons[0].parentElement!;
    expect(buttons.every((button) => button.parentElement === actionRow)).toBe(true);
    expect(actionRow.className).toContain("flex-nowrap");
    expect(actionRow.className).not.toContain("flex-wrap");
    expect(actionRow.parentElement!.className).not.toContain("xl:w-[276px]");
    for (const button of buttons) {
      expect(button.className).toContain("whitespace-nowrap");
      expect(button.className).toContain("font-semibold");
      expect(button.className).not.toContain("text-ink-soft");
      expect(button.className).not.toContain("border-line");
      expect(button.className).not.toContain("/30");
    }
    // Same style as the secondary button "Fall bearbeiten" in the case header.
    for (const button of buttons.slice(0, 2)) {
      expect(button.className).toContain("border-slate-300");
      expect(button.className).toContain("text-slate-700");
    }
    // Löschen as "Fall löschen".
    expect(buttons[2].className).toContain("border-red-300");
    expect(buttons[2].className).toContain("text-red-700");
  });

  it("shows no tag box for a document that is not new", () => {
    renderTab([doc(1, { is_new_incoming: false })]);
    expect(row("dokument-1.pdf").querySelector("[data-document-tag]")).toBeNull();
  });
});

describe("Dokumente der Fallakte: processing status", () => {
  const CHIPS = [
    "Wartet auf Verarbeitung", "In Verarbeitung", "Teilweise verarbeitet", "Verarbeitung fehlgeschlagen",
  ];

  function chipsIn(name: string): string[] {
    const texts = within(row(name)).queryAllByText(/./).map((element) => element.textContent ?? "");
    return texts.filter((text) => CHIPS.includes(text) || text === "Archiviert");
  }

  it("shows no status chip for a Ready document", () => {
    renderTab([doc(1)]);
    expect(chipsIn("dokument-1.pdf")).toEqual([]);
    expect(screen.queryByRole("button", { name: "Verarbeitungswarnungen anzeigen" })).toBeNull();
  });

  it("marks waiting and running documents", () => {
    renderTab([
      doc(1, { processing_status: "Uploaded", embedding_status: "Pending", chunk_count: 0 }),
      doc(2, { processing_status: "Extracting", embedding_status: "Processing" }),
      doc(3, { processing_status: "Chunking" }),
      doc(4, { processing_status: "Embedding" }),
    ]);
    expect(chipsIn("dokument-1.pdf")).toEqual(["Wartet auf Verarbeitung"]);
    expect(chipsIn("dokument-2.pdf")).toEqual(["In Verarbeitung"]);
    expect(chipsIn("dokument-3.pdf")).toEqual(["In Verarbeitung"]);
    expect(chipsIn("dokument-4.pdf")).toEqual(["In Verarbeitung"]);
    // While processing runs the embedding status is not repeated.
    expect(within(row("dokument-2.pdf")).queryByText(/Embedding:/)).toBeNull();
  });

  it("marks a Partial document with its error and the warnings disclosure", () => {
    renderTab([doc(1, { processing_status: "Partial", processing_error: "Anhang konnte nicht gelesen werden." })]);
    const partial = row("dokument-1.pdf");
    expect(chipsIn("dokument-1.pdf")).toEqual(["Teilweise verarbeitet"]);
    expect(within(partial).getByText("Anhang konnte nicht gelesen werden.")).toBeTruthy();
    expect(within(partial).getByRole("button", { name: "Verarbeitungswarnungen anzeigen" })).toBeTruthy();
  });

  it("marks a Failed document with the backend's fixed German error", () => {
    const fixed = "Die Datei ist beschädigt, verschlüsselt oder hat ein ungültiges Format und konnte nicht gelesen werden.";
    renderTab([doc(1, { processing_status: "Failed", processing_error: fixed, chunk_count: 0 })]);
    const failed = row("dokument-1.pdf");
    expect(chipsIn("dokument-1.pdf")).toEqual(["Verarbeitung fehlgeschlagen"]);
    expect(within(failed).getByText(fixed)).toBeTruthy();
    expect(within(failed).queryByRole("button", { name: "Verarbeitungswarnungen anzeigen" })).toBeNull();
  });

  it("replaces a technical error of a Failed document with a German text", () => {
    renderTab([doc(1, {
      processing_status: "Failed", chunk_count: 0,
      processing_error: "ReadTimeout: HTTPSConnectionPool(host='api.openai.com', port=443)",
    })]);
    const failed = row("dokument-1.pdf");
    expect(within(failed).getByText("Die Datei konnte nicht verarbeitet werden.")).toBeTruthy();
    expect(failed.textContent).not.toMatch(/ReadTimeout|openai|443/);
  });

  it("shows an unknown status as it is, and a missing indexing of a finished document in German", () => {
    renderTab([
      doc(1, { processing_status: "Archiviert" }),
      doc(2, { embedding_status: "Failed" }),
    ]);
    expect(chipsIn("dokument-1.pdf")).toEqual(["Archiviert"]);
    expect(within(row("dokument-2.pdf")).getByText(/Indexierung: Fehlgeschlagen/)).toBeTruthy();
    expect(row("dokument-2.pdf").textContent).not.toMatch(/Embedding|Failed/);
  });
});

describe("Dokumente der Fallakte: existing actions", () => {
  it("opens the preview in a new window", async () => {
    const replace = vi.fn();
    const previewWindow = { opener: {}, location: { replace }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(previewWindow as unknown as Window);
    URL.createObjectURL = vi.fn(() => "blob:vorschau");
    vi.mocked(api.get).mockResolvedValue({ data: new Blob(["x"]), headers: { "content-type": "application/pdf" } });
    renderTab([doc(1)]);

    await userEvent.click(within(row("dokument-1.pdf")).getByRole("button", { name: "Öffnen" }));

    await waitFor(() => expect(replace).toHaveBeenCalledWith("blob:vorschau"));
    expect(api.get).toHaveBeenCalledWith("/documents/1/preview", { responseType: "blob" });
    expect(previewWindow.opener).toBeNull();
  });

  it("asks to allow pop-ups when the preview window is blocked", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    renderTab([doc(1)]);
    await userEvent.click(screen.getByRole("button", { name: "Öffnen" }));
    expect(screen.getByRole("alert").textContent).toBe("Bitte erlauben Sie Pop-ups für Case Flow.");
    expect(api.get).not.toHaveBeenCalled();
  });

  it("downloads through the signed link", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.mocked(api.get).mockResolvedValue({
      data: { download_url: "https://storage.example/signed", file_name: "dokument-1.pdf", expires_in: 60 },
    });
    renderTab([doc(1)]);

    await userEvent.click(screen.getByRole("button", { name: "Herunterladen" }));

    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(api.get).toHaveBeenCalledWith("/documents/1/download");
    expect((click.mock.contexts[0] as HTMLAnchorElement).href).toBe("https://storage.example/signed");
  });

  it("shows an error when the download fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(api.get).mockRejectedValue(new Error("kaputt"));
    renderTab([doc(1)]);
    await userEvent.click(screen.getByRole("button", { name: "Herunterladen" }));
    expect((await screen.findByRole("alert")).textContent).toBe("„dokument-1.pdf“ konnte nicht heruntergeladen werden.");
  });

  it("deletes after confirmation and reloads the case", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(api.delete).mockResolvedValue({ data: null });
    renderTab([doc(1), doc(2)]);

    await userEvent.click(within(row("dokument-2.pdf")).getByRole("button", { name: "Löschen" }));

    expect(confirm.mock.calls[0][0]).toContain("Möchten Sie dieses Dokument wirklich dauerhaft löschen?");
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(api.delete).toHaveBeenCalledWith("/documents/2");
  });

  it("does not delete when the confirmation is cancelled", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    renderTab([doc(1)]);
    await userEvent.click(screen.getByRole("button", { name: "Löschen" }));
    expect(api.delete).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it("shows delete to managers only", () => {
    renderTab([doc(1)], { isManager: false });
    expect(screen.queryByRole("button", { name: "Löschen" })).toBeNull();
    expect(screen.getByRole("button", { name: "Öffnen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Herunterladen" })).toBeTruthy();
  });

  it("links to the upload with the case preselected, for editors only", () => {
    renderTab([doc(1)]);
    expect(screen.getByRole("link", { name: "+ Dokumente hinzufügen" }).getAttribute("href"))
      .toBe("/documents?case_id=7&upload=1");
    expect(screen.getByRole("link", { name: "In der Dokumentverwaltung öffnen" }).getAttribute("href"))
      .toBe("/documents?case_id=7");
    cleanup();
    renderTab([doc(1)], { canEdit: false });
    expect(screen.queryByRole("link", { name: "+ Dokumente hinzufügen" })).toBeNull();
    expect(screen.getByRole("link", { name: "In der Dokumentverwaltung öffnen" })).toBeTruthy();
  });
});

describe("Dokumente der Fallakte: empty state", () => {
  it("says that no documents are assigned and offers upload and the document list", () => {
    renderTab([]);
    expect(screen.getByText("Diesem Fall sind noch keine Dokumente zugeordnet.")).toBeTruthy();
    expect(screen.queryByText(/\d+ Dokument/)).toBeNull();
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.getByRole("link", { name: "+ Dokumente hinzufügen" }).getAttribute("href"))
      .toBe("/documents?case_id=7&upload=1");
    expect(screen.getByRole("link", { name: "In der Dokumentverwaltung öffnen" }).getAttribute("href"))
      .toBe("/documents?case_id=7");
  });

  it("offers no upload to viewers", () => {
    renderTab([], { canEdit: false });
    expect(screen.queryByRole("link", { name: "+ Dokumente hinzufügen" })).toBeNull();
  });
});

describe("Dokumente der Fallakte: automatic analysis", () => {
  let onAnalysisChanged: ReturnType<typeof vi.fn<() => Promise<void>>>;

  function renderWithStates(
    states: Record<number, DocumentAnalysisState>,
    { canEdit = true }: { canEdit?: boolean } = {},
  ): void {
    render(
      <MemoryRouter>
        <DocumentsTab
          caseId={7}
          documents={[doc(1), doc(2), doc(3), doc(4)]}
          reload={reload}
          canEdit={canEdit}
          isManager={false}
          analysisStates={states}
          onAnalysisChanged={onAnalysisChanged}
        />
      </MemoryRouter>,
    );
  }

  beforeEach(() => {
    onAnalysisChanged = vi.fn<() => Promise<void>>(async () => {});
    vi.mocked(analyzeDocument).mockReset();
  });

  it("shows pending, done and failed per document, and nothing without a state", () => {
    renderWithStates({ 1: "pending", 2: "done", 3: "failed" });
    expect(within(row("dokument-1.pdf")).getByText("Analyse ausstehend")).toBeTruthy();
    expect(within(row("dokument-2.pdf")).getByText("Analyse abgeschlossen")).toBeTruthy();
    expect(within(row("dokument-3.pdf")).getByText("Analyse fehlgeschlagen")).toBeTruthy();
    expect(within(row("dokument-4.pdf")).queryByText(/^Analyse /)).toBeNull();
    // Only the failed document offers a retry.
    const retries = screen.getAllByRole("button", { name: "Erneut analysieren" });
    expect(retries).toHaveLength(1);
    expect(row("dokument-3.pdf").contains(retries[0])).toBe(true);
  });

  it("retries a failed analysis with the existing endpoint and re-reads the states", async () => {
    let finish: () => void = () => {};
    vi.mocked(analyzeDocument).mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve({} as never);
      }),
    );
    renderWithStates({ 3: "failed" });

    await userEvent.click(screen.getByRole("button", { name: "Erneut analysieren" }));

    expect(analyzeDocument).toHaveBeenCalledWith(3);
    expect(screen.getByRole("button", { name: "Wird analysiert..." })).toHaveProperty("disabled", true);
    finish();
    await waitFor(() => expect(onAnalysisChanged).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it("shows a German error when the retry fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(analyzeDocument).mockRejectedValue(new Error("Request failed with status code 409"));
    renderWithStates({ 3: "failed" });

    await userEvent.click(screen.getByRole("button", { name: "Erneut analysieren" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Die Analyse konnte nicht erneut gestartet werden. Bitte versuchen Sie es später erneut.",
    );
    expect(onAnalysisChanged).toHaveBeenCalledTimes(1);
  });

  it("offers no retry without edit rights", () => {
    renderWithStates({ 3: "failed" }, { canEdit: false });
    expect(within(row("dokument-3.pdf")).getByText("Analyse fehlgeschlagen")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Erneut analysieren" })).toBeNull();
  });
});
