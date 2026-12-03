import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";

import type { AssistantSource } from "../../services/ai";
import {
  DRAFT_TONES,
  type DraftGeneration,
  type DraftGenerationOutdatedReason,
  type DraftTone,
  getLatestDraftGeneration,
  runDraftGeneration,
} from "../../services/draftCreate";
import { getLatestDraftReview } from "../../services/draftReview";
import type { CaseItem, DocumentItem } from "../../types";
import { useDocumentFileActions } from "../documents/useDocumentFileActions";
import { formatGeneratedAt, sourceText, sourcesByIdOf, useLatestCaseIntelligence } from "./caseIntelligenceParts";
import { caseTabUrl } from "./caseTabs";
import { formatBerlinDate, processingChip } from "./DocumentsTab";
import { riskItems } from "./RisksTab";
import { useOnceSearchParam } from "./useOnceSearchParam";
import { type PreferredStrategy, STRATEGY_MAX, useStrategyPrefill } from "./useStrategyPrefill";

// Entwurf erstellen (UX simulation V5.2, p. 10).
//
// Opening the tab only reads (GET …/draft-generations/latest; for editors
// with the form open also the strategy prefill and the Risiken snapshot). A
// draft is generated only when an editor clicks "Entwurf erstellen"; the
// backend stores it as a DOCX with the role "draft" (docs/plan.md, section
// "Entwurf erstellen tab"). Layout as on p. 10: Vorgaben (or the result) at
// the left, Grundlage at the right with the two buttons.
//
// The loop with Schriftsatz prüfen (docs/plan.md, "Loop (session 4)"):
// "Zur Schriftsatzprüfung" carries ?entwurf=<document_id> of the latest draft.
// ?aus_pruefung=<review_id> opens the form for editors and prefills the
// strategy of that review (GET …/draft-reviews/latest). Nothing else from
// the review is sent to the AI (Q1).

type LoadState = "loading" | "error" | "ready";

export const DOCUMENT_TYPES = ["Stellungnahme", "Schreiben an Gegenseite", "Klageerwiderung", "Schriftsatz"];
export const RECIPIENTS = ["Gegenseite", "Gericht", "Mandant", "Behörde"];
export const OTHER_LABEL = "Andere …";
const OTHER = "__other__";
const FREE_TEXT_MAX = 200;

/** Fixed texts of routes/draft_generation.py (502 and audit 500). */
export const GENERATION_FAILED = "Der Entwurf konnte nicht erstellt werden. Bitte später erneut versuchen.";
export const AUDIT_FAILED = "Die KI-Anfrage konnte nicht revisionssicher protokolliert werden.";
const SHOWN_RUN_DETAILS = [GENERATION_FAILED, AUDIT_FAILED];

export const BASIS_BEFORE_RUN = "Belege werden bei der Erstellung aus der Fallakte gesucht.";

export const OUTDATED_REASONS: Record<DraftGenerationOutdatedReason, string> = {
  document_deleted: "Das Entwurfsdokument wurde gelöscht oder aus dem Fall entfernt.",
  case_documents_changed: "Die Dokumente der Fallakte haben sich seitdem geändert.",
};

export const POLL_INTERVAL_MS = 5_000;
/** 3 minutes. */
export const POLL_MAX_READS = 36;

const BRAND_BUTTON =
  "rounded-xl bg-brand px-5 py-3 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60";
const SECONDARY_BUTTON =
  "whitespace-nowrap rounded-control border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60";
const LINK_BUTTON =
  "inline-flex items-center justify-center whitespace-nowrap rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50";
const FIELD =
  "mt-1 w-full rounded-control border border-line bg-surface px-3 py-2 text-[15px] font-semibold text-ink disabled:opacity-60";

// ------------------------------------------------------------------ helpers

/** Ready, or Partial with embeddings Ready: Schriftsatz prüfen can use it. */
function isProcessed(processing: string | null, embedding: string | null): boolean {
  return (processing === "Ready" || processing === "Partial") && embedding === "Ready";
}

export type DraftDocumentStatus = {
  deleted: boolean;
  processed: boolean;
  /** Processed, or failed: polling stops. */
  final: boolean;
  label: string;
};

/**
 * Status of the generated DOCX: the live entry of the case's document list,
 * otherwise the status the generation response read.
 */
export function draftDocumentStatus(generation: DraftGeneration, documents: DocumentItem[]): DraftDocumentStatus {
  const live =
    generation.document_id !== null ? documents.find((document) => document.id === generation.document_id) : undefined;
  const processing = live ? live.processing_status : generation.document_processing_status;
  const embedding = live ? live.embedding_status : generation.embedding_status;
  const deleted =
    generation.document_id === null ||
    processing === null ||
    (generation.freshness?.reasons ?? []).includes("document_deleted");
  if (deleted) return { deleted, processed: false, final: true, label: "Dokument gelöscht" };

  const processed = isProcessed(processing, embedding);
  let label: string;
  if (processed) {
    label = processing === "Partial" ? "Teilweise verarbeitet" : "Verarbeitet";
  } else if (processing === "Ready" || processing === "Partial") {
    label = embedding === "Failed" ? "Indexierung fehlgeschlagen" : "Indexierung nicht abgeschlossen";
  } else {
    label = processingChip(processing ?? "")?.label ?? String(processing);
  }
  const final = processed || processing === "Failed" || embedding === "Failed";
  return { deleted, processed, final, label };
}

/** One source per cited document, in the order of first citation. */
export function citedDocumentSources(generation: DraftGeneration): AssistantSource[] {
  const byId = new Map(generation.sources.map((source) => [source.source_id, source]));
  const seen = new Set<number>();
  const result: AssistantSource[] = [];
  for (const section of generation.sections) {
    for (const paragraph of section.paragraphs) {
      for (const id of paragraph.source_ids) {
        const source = byId.get(id);
        if (!source || seen.has(source.document_id)) continue;
        seen.add(source.document_id);
        result.push(source);
      }
    }
  }
  return result;
}

/** "Datei, S. n", "Datei vom TT.MM.JJJJ" or "Datei". */
function citedSourceText(source: AssistantSource): string {
  if (source.source_unavailable || (source.page_number !== null && source.page_number !== undefined)) {
    return sourceText(source);
  }
  const date = source.document_date ? formatBerlinDate(source.document_date) : null;
  return date ? `${source.filename} vom ${date}` : source.filename;
}

export function citedDocumentsLine(generation: DraftGeneration): string {
  const cited = citedDocumentSources(generation);
  if (cited.length === 0) return "Der Entwurf zitiert keine Dokumente der Fallakte.";
  const shown = cited.slice(0, 2).map(citedSourceText).join(" · ");
  return cited.length > 2 ? `${shown} · + ${cited.length - 2} weitere` : shown;
}

function documentCountText(count: number): string {
  return count === 1 ? "Fallakte mit 1 Dokument" : `Fallakte mit ${count} Dokumenten`;
}

function runErrorText(requestError: unknown): string {
  const detail = (requestError as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  return typeof detail === "string" && SHOWN_RUN_DETAILS.includes(detail) ? detail : GENERATION_FAILED;
}

/**
 * Re-reads the document list (GET only) every 5 s while `active`, at most
 * 3 minutes. `timedOut` is true once the limit is reached.
 */
function useDocumentPolling(active: boolean, reload: () => void | Promise<void>): boolean {
  const [timedOut, setTimedOut] = useState(false);
  const reloadRef = useRef(reload);
  useEffect(() => {
    reloadRef.current = reload;
  });
  useEffect(() => {
    if (!active) return;
    setTimedOut(false);
    let reads = 0;
    const timer = window.setInterval(() => {
      reads += 1;
      void reloadRef.current();
      if (reads >= POLL_MAX_READS) {
        window.clearInterval(timer);
        setTimedOut(true);
      }
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [active]);
  return active && timedOut;
}

// ------------------------------------------------------------ Grundlage card

function BasisRow({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="border-b border-line py-4 first:pt-0">
      <p className="text-[17px] font-semibold text-ink">{title}</p>
      <div className="mt-1 text-sm text-muted">{children}</div>
    </div>
  );
}

/** Open points of the stored Risiken snapshot. Shown only, never sent. */
function RiskPointsRow({ caseId }: { caseId: number }) {
  // Read only: runAnalysis is never called here.
  const { loadState, data, outdated } = useLatestCaseIntelligence(caseId);
  let content: ReactNode;
  if (loadState === "loading") {
    content = <p>Risikoanalyse wird geladen …</p>;
  } else if (loadState === "error") {
    content = <p>Die Risikoanalyse konnte nicht geladen werden.</p>;
  } else if (data === null) {
    content = <p>Keine gespeicherte Risikoanalyse.</p>;
  } else {
    const items = riskItems(data.intelligence, sourcesByIdOf(data));
    content = (
      <>
        <p>
          {items.length === 0
            ? "Keine offenen Prüfpunkte."
            : items.length === 1
              ? "1 offener Prüfpunkt aus Risiken & Widersprüche"
              : `${items.length} offene Prüfpunkte aus Risiken & Widersprüche`}
          {outdated && <span className="ml-2 font-semibold text-warning">Veraltet</span>}
        </p>
        {items[0] && (
          <p data-first-risk title={items[0].title} className="line-clamp-1 break-words">
            {items[0].title}
          </p>
        )}
      </>
    );
  }
  return (
    <BasisRow title="Vorgaben und offene Prüfpunkte">
      {content}
      <p className="mt-1 text-xs">Nur zur Information; wird nicht an die KI übergeben.</p>
    </BasisRow>
  );
}

function BasisCard({
  caseId,
  documents,
  documentsNote,
  generation,
  actions,
}: {
  caseId: number;
  documents: DocumentItem[];
  documentsNote: ReactNode;
  /** null: before a run (the form is shown). */
  generation: DraftGeneration | null;
  actions: ReactNode;
}) {
  const evidenceCount = documents.filter((document) => document.document_role !== "draft").length;
  const openIssues = generation?.open_issues ?? [];
  return (
    <section aria-label="Grundlage für den Entwurf" className="flex min-w-0 flex-col rounded-card border border-line bg-surface p-6">
      <h3 className="text-[20px] font-semibold text-ink">Grundlage für den Entwurf</h3>
      <div className="mt-5">
        {documentsNote ? (
          <div className="border-b border-line pb-4">{documentsNote}</div>
        ) : (
          <BasisRow title={documentCountText(evidenceCount)}>
            <p>Fundstellen werden im Entwurf eingebunden.</p>
          </BasisRow>
        )}
        {generation === null ? (
          <BasisRow title="Belege aus der Fallakte">
            <p>{BASIS_BEFORE_RUN}</p>
          </BasisRow>
        ) : (
          <BasisRow title="Zitierte Dokumente">
            <p data-cited-documents title={citedDocumentsLine(generation)} className="line-clamp-2 break-words">
              {citedDocumentsLine(generation)}
            </p>
          </BasisRow>
        )}
        {generation === null ? (
          <RiskPointsRow caseId={caseId} />
        ) : (
          <BasisRow title="Vorgaben und offene Prüfpunkte">
            <p>
              {openIssues.length === 0
                ? "Der Entwurf nennt keine offenen Punkte."
                : openIssues.length === 1
                  ? "1 offener Punkt im Entwurf"
                  : `${openIssues.length} offene Punkte im Entwurf`}
            </p>
            {openIssues[0] && (
              <p title={openIssues[0]} className="line-clamp-1 break-words">
                {openIssues[0]}
              </p>
            )}
          </BasisRow>
        )}
        <BasisRow title="Prüfung vor Freigabe">
          <p>Anschließender Second Review erforderlich.</p>
        </BasisRow>
      </div>
      <div className="mt-auto pt-5">{actions}</div>
    </section>
  );
}

export const PREFILL_FROM_REVIEW = "Vorbelegt mit der Strategie der Schriftsatzprüfung. Bitte prüfen und anpassen.";

/** The latest draft's document, unless it is gone: Schriftsatz prüfen preselects it. */
function reviewableDocumentId(generation: DraftGeneration | null, documents: DocumentItem[]): number | null {
  if (!generation || generation.document_id === null) return null;
  return draftDocumentStatus(generation, documents).deleted ? null : generation.document_id;
}

function ReviewLink({ caseId, documentId }: { caseId: number; documentId: number | null }) {
  return (
    <Link
      to={caseTabUrl(caseId, "draft_review", documentId !== null ? { entwurf: documentId } : undefined)}
      className={LINK_BUTTON}
    >
      Zur Schriftsatzprüfung
    </Link>
  );
}

// ------------------------------------------------------------- form (p. 10)

function ChoiceField({
  label,
  options,
  choice,
  other,
  disabled,
  onChoice,
  onOther,
}: {
  label: string;
  options: string[];
  choice: string;
  other: string;
  disabled: boolean;
  onChoice: (value: string) => void;
  onOther: (value: string) => void;
}) {
  const selectId = useId();
  return (
    <div className="border-b border-line py-3">
      <label htmlFor={selectId} className="text-sm text-muted">
        {label}
      </label>
      <select
        id={selectId}
        value={choice}
        disabled={disabled}
        onChange={(event) => onChoice(event.target.value)}
        className={FIELD}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
        <option value={OTHER}>{OTHER_LABEL}</option>
      </select>
      {choice === OTHER && (
        <input
          type="text"
          aria-label={`${label} (Andere)`}
          value={other}
          required
          maxLength={FREE_TEXT_MAX}
          disabled={disabled}
          placeholder="Bitte angeben"
          onChange={(event) => onOther(event.target.value)}
          className={`${FIELD} font-normal`}
        />
      )}
    </div>
  );
}

function choiceValue(choice: string, other: string): string {
  return (choice === OTHER ? other : choice).trim();
}

function DraftForm({
  caseItem,
  documents,
  documentsNote,
  latestGeneration,
  preferredStrategy,
  onCancel,
  onCreated,
}: {
  caseItem: CaseItem;
  documents: DocumentItem[];
  documentsNote: ReactNode;
  /** The stored draft behind the form ("Neuen Entwurf erstellen"), for the link. */
  latestGeneration: DraftGeneration | null;
  /** The strategy of the review the user came from (?aus_pruefung). */
  preferredStrategy: PreferredStrategy | undefined;
  onCancel: (() => void) | null;
  onCreated: (generation: DraftGeneration) => void;
}) {
  const strategyId = useId();
  const toneId = useId();
  const extraId = useId();
  const [documentType, setDocumentType] = useState(DOCUMENT_TYPES[0]);
  const [documentTypeOther, setDocumentTypeOther] = useState("");
  const [recipient, setRecipient] = useState(RECIPIENTS[0]);
  const [recipientOther, setRecipientOther] = useState("");
  const [tone, setTone] = useState<DraftTone>(DRAFT_TONES[0]);
  const [extra, setExtra] = useState("");
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState("");
  const { strategy, setStrategy, touched, prefillSource } = useStrategyPrefill(caseItem, preferredStrategy);

  const documentTypeValue = choiceValue(documentType, documentTypeOther);
  const recipientValue = choiceValue(recipient, recipientOther);
  const canStart =
    documentTypeValue.length > 0 && recipientValue.length > 0 && strategy.trim().length >= 2 && !running;

  async function start(): Promise<void> {
    if (!canStart) return;
    try {
      setRunning(true);
      setRunError("");
      const generation = await runDraftGeneration(caseItem.id, {
        document_type: documentTypeValue,
        recipient: recipientValue,
        strategy: strategy.trim(),
        tone,
        additional_instructions: extra.trim() || null,
      });
      onCreated(generation);
    } catch (requestError) {
      console.error("Entwurf konnte nicht erstellt werden:", requestError);
      setRunError(runErrorText(requestError));
      setRunning(false);
    }
  }

  return (
    <DraftGrid>
      <section aria-label="Vorgaben für den Entwurf" className="min-w-0 rounded-card border border-line bg-surface p-6">
        <h3 className="text-[20px] font-semibold text-ink">Vorgaben für den Entwurf</h3>
        <div className="mt-3">
          <ChoiceField
            label="Dokumenttyp"
            options={DOCUMENT_TYPES}
            choice={documentType}
            other={documentTypeOther}
            disabled={running}
            onChoice={setDocumentType}
            onOther={setDocumentTypeOther}
          />
          <ChoiceField
            label="Adressat"
            options={RECIPIENTS}
            choice={recipient}
            other={recipientOther}
            disabled={running}
            onChoice={setRecipient}
            onOther={setRecipientOther}
          />
          <div className="border-b border-line py-3">
            <label htmlFor={strategyId} className="text-sm text-muted">
              Strategie (Pflichtfeld)
            </label>
            <textarea
              id={strategyId}
              value={strategy}
              required
              maxLength={STRATEGY_MAX}
              rows={2}
              disabled={running}
              onChange={(event) => setStrategy(event.target.value)}
              className={FIELD}
            />
            {prefillSource && !touched && (
              <p className="mt-1 text-xs text-muted">
                {prefillSource === "preferred"
                  ? PREFILL_FROM_REVIEW
                  : "Vorbelegt mit der Empfehlung aus der Fallübersicht. Bitte prüfen und anpassen."}
              </p>
            )}
          </div>
          <div className="border-b border-line py-3">
            <label htmlFor={toneId} className="text-sm text-muted">
              Ton
            </label>
            <select
              id={toneId}
              value={tone}
              disabled={running}
              onChange={(event) => setTone(event.target.value as DraftTone)}
              className={FIELD}
            >
              {DRAFT_TONES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
          <div className="pt-3">
            <label htmlFor={extraId} className="text-sm text-muted">
              Zusätzliche Vorgabe (optional)
            </label>
            <textarea
              id={extraId}
              value={extra}
              maxLength={STRATEGY_MAX}
              rows={2}
              disabled={running}
              onChange={(event) => setExtra(event.target.value)}
              className={`${FIELD} font-normal`}
            />
          </div>
        </div>
      </section>

      <BasisCard
        caseId={caseItem.id}
        documents={documents}
        documentsNote={documentsNote}
        generation={null}
        actions={
          <>
            {running && (
              <p role="status" className="mb-3 text-sm text-ink-soft">
                KI-Entwurf wird erstellt … Das kann einige Minuten dauern.
              </p>
            )}
            {runError && (
              <p role="alert" className="mb-3 text-sm text-danger">
                {runError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-3">
              <ReviewLink caseId={caseItem.id} documentId={reviewableDocumentId(latestGeneration, documents)} />
              {onCancel && (
                <button type="button" onClick={onCancel} disabled={running} className={SECONDARY_BUTTON}>
                  Abbrechen
                </button>
              )}
              <button type="button" onClick={() => void start()} disabled={!canStart} className={BRAND_BUTTON}>
                Entwurf erstellen
              </button>
            </div>
          </>
        }
      />
    </DraftGrid>
  );
}

// ------------------------------------------------------------------- result

function GenerationLabel({ generation }: { generation: DraftGeneration }) {
  const outdated = generation.freshness?.status === "outdated";
  const createdAt = formatGeneratedAt(generation.created_at);
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="rounded-full bg-brand-soft px-3 py-1 text-xs font-semibold text-brand">
          KI-Entwurf · nicht bestätigt
        </span>
        <span className={outdated ? "font-semibold text-warning" : "text-ink-soft"}>
          {outdated ? "Veraltet" : "Aktuell"}
          {createdAt && ` · erstellt am ${createdAt}`}
        </span>
      </div>
      {outdated &&
        (generation.freshness.reasons ?? []).map((reason) => (
          <p key={reason} className="mt-1 text-sm text-warning">
            {OUTDATED_REASONS[reason] ?? reason}
          </p>
        ))}
    </div>
  );
}

function SettingRow({ label, value, clamp = false }: { label: string; value: string; clamp?: boolean }) {
  return (
    <div className="grid grid-cols-[9rem_minmax(0,1fr)] gap-3 py-1">
      <dt className="text-muted">{label}</dt>
      <dd title={clamp ? value : undefined} className={`break-words text-ink ${clamp ? "line-clamp-2" : ""}`}>
        {value}
      </dd>
    </div>
  );
}

function ResultView({
  caseItem,
  generation,
  documents,
  documentsNote,
  canEdit,
  onDocumentsChanged,
  onNewDraft,
}: {
  caseItem: CaseItem;
  generation: DraftGeneration;
  documents: DocumentItem[];
  documentsNote: ReactNode;
  canEdit: boolean;
  onDocumentsChanged: () => void | Promise<void>;
  onNewDraft: () => void;
}) {
  const [downloadError, setDownloadError] = useState("");
  const { downloadingId, downloadDocument } = useDocumentFileActions(setDownloadError);
  const status = draftDocumentStatus(generation, documents);
  const timedOut = useDocumentPolling(!status.final, onDocumentsChanged);
  const settings = generation.settings;
  const documentId = generation.document_id;
  const needs = generation.needs_source_count;

  return (
    <DraftGrid>
      <section aria-label="KI-Entwurf" className="min-w-0 rounded-card border border-line bg-surface p-6">
        <GenerationLabel generation={generation} />
        <h3 title={generation.document_filename} className="mt-4 line-clamp-1 break-all text-[17px] font-semibold text-ink">
          {generation.document_filename}
        </h3>
        {generation.title && (
          <p title={generation.title} className="mt-1 line-clamp-1 break-words text-sm text-ink-soft">
            {generation.title}
          </p>
        )}

        <dl aria-label="Verwendete Vorgaben" className="mt-4 border-t border-line pt-3 text-sm">
          <SettingRow label="Dokumenttyp" value={settings.document_type} />
          <SettingRow label="Adressat" value={settings.recipient} />
          <SettingRow label="Ton" value={settings.tone} />
          <SettingRow label="Strategie" value={settings.strategy} clamp />
          {settings.additional_instructions && (
            <SettingRow label="Zusätzliche Vorgabe" value={settings.additional_instructions} clamp />
          )}
        </dl>

        <div className="mt-3 border-t border-line pt-3 text-sm">
          <p>
            <span className="text-muted">Verarbeitung: </span>
            <span data-processing-status className={status.final && !status.processed ? "text-danger" : "text-ink"}>
              {status.label}
            </span>
          </p>
          {!status.final && !timedOut && (
            <p className="mt-1 text-xs text-muted">
              Schriftsatz prüfen ist möglich, sobald das Dokument verarbeitet ist.
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-3">
            {documentId !== null && !status.deleted && (
              <button
                type="button"
                onClick={() => void downloadDocument({ id: documentId, file_name: generation.document_filename })}
                disabled={downloadingId === documentId}
                className={SECONDARY_BUTTON}
              >
                Herunterladen (DOCX)
              </button>
            )}
            {timedOut && (
              <button type="button" onClick={() => void onDocumentsChanged()} className={SECONDARY_BUTTON}>
                Status aktualisieren
              </button>
            )}
          </div>
          {downloadError && (
            <p role="alert" className="mt-2 text-sm text-danger">
              {downloadError}
            </p>
          )}
        </div>

        <div className="mt-3 border-t border-line pt-3 text-sm">
          <p data-needs-source className={needs > 0 ? "font-semibold text-warning" : "text-ink-soft"}>
            {needs === 1 ? "1 Absatz ohne Fundstelle" : `${needs} Absätze ohne Fundstelle`}
          </p>
          {needs > 0 && (
            <p className="mt-1 text-xs text-muted">Im Dokument mit „[Fundstelle fehlt – prüfen]“ markiert.</p>
          )}
          <p className="mt-3 font-semibold text-ink">Offene Punkte</p>
          {generation.open_issues.length === 0 ? (
            <p className="mt-1 text-ink-soft">Keine offenen Punkte.</p>
          ) : (
            <ul aria-label="Offene Punkte" className="mt-1 list-disc space-y-1 pl-5 text-ink-soft">
              {generation.open_issues.map((issue) => (
                <li key={issue} className="break-words">
                  {issue}
                </li>
              ))}
            </ul>
          )}
        </div>

        {canEdit && (
          <div className="mt-5 flex justify-end">
            <button type="button" onClick={onNewDraft} className={SECONDARY_BUTTON}>
              Neuen Entwurf erstellen
            </button>
          </div>
        )}
      </section>

      <BasisCard
        caseId={caseItem.id}
        documents={documents}
        documentsNote={documentsNote}
        generation={generation}
        actions={
          <div className="flex flex-wrap justify-end gap-3">
            <ReviewLink caseId={caseItem.id} documentId={reviewableDocumentId(generation, documents)} />
          </div>
        }
      />
    </DraftGrid>
  );
}

function DraftGrid({ children }: { children: ReactNode }) {
  // Two cards of about the same width on p. 10 (678 : 678 image px).
  return <div data-draft-create-grid className="grid gap-5 lg:grid-cols-2">{children}</div>;
}

// ---------------------------------------------------------------------- tab

export default function DraftCreateTab({
  caseItem,
  documents,
  documentsNote = null,
  canEdit,
  onDocumentsChanged,
}: {
  caseItem: CaseItem;
  documents: DocumentItem[];
  /** The page's note when the documents failed to load; replaces the count. */
  documentsNote?: ReactNode;
  canEdit: boolean;
  onDocumentsChanged: () => void | Promise<void>;
}) {
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [generation, setGeneration] = useState<DraftGeneration | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [formOpen, setFormOpen] = useState(false);

  // ?aus_pruefung=<review_id> (from Schriftsatz prüfen). Read once and removed
  // from the URL. Editors only; used only if it is the case's latest review
  // (the only review the backend serves), any other id is ignored.
  const requestedReviewId = useOnceSearchParam("aus_pruefung");
  const [reviewRequest] = useState<number | null>(() =>
    canEdit && requestedReviewId !== null ? requestedReviewId : null,
  );
  const [preferredStrategy, setPreferredStrategy] = useState<PreferredStrategy | undefined>(() =>
    reviewRequest !== null ? { loading: true, strategy: null } : undefined,
  );
  const [reviewMatched, setReviewMatched] = useState(false);
  const formOpenedForReview = useRef(false);

  // Read only: the strategy of the review the user came from.
  useEffect(() => {
    if (reviewRequest === null) return;
    let active = true;
    getLatestDraftReview(caseItem.id)
      .then((review) => {
        if (!active) return;
        const matched = review !== null && review.id === reviewRequest;
        setReviewMatched(matched);
        setPreferredStrategy({ loading: false, strategy: matched ? review.strategy : null });
      })
      .catch((requestError: unknown) => {
        if (!active) return;
        console.error("Strategie der Schriftsatzprüfung konnte nicht geladen werden:", requestError);
        setPreferredStrategy({ loading: false, strategy: null });
      });
    return () => {
      active = false;
    };
  }, [caseItem.id, reviewRequest]);

  // Coming from a review: open the form once, also over a stored draft.
  useEffect(() => {
    if (!reviewMatched || loadState !== "ready" || formOpenedForReview.current) return;
    formOpenedForReview.current = true;
    setFormOpen(true);
  }, [reviewMatched, loadState]);

  function closeForm(): void {
    setFormOpen(false);
    // A later "Neuen Entwurf erstellen" uses the normal prefill.
    setPreferredStrategy(undefined);
  }

  // Read only. Never starts a generation.
  useEffect(() => {
    let active = true;
    setLoadState("loading");
    getLatestDraftGeneration(caseItem.id)
      .then((response) => {
        if (!active) return;
        setGeneration(response);
        setLoadState("ready");
      })
      .catch((requestError: unknown) => {
        if (!active) return;
        console.error("Entwurf konnte nicht geladen werden:", requestError);
        setLoadState("error");
      });
    return () => {
      active = false;
    };
  }, [caseItem.id, reloadKey]);

  const showForm = canEdit && loadState === "ready" && (generation === null || formOpen);

  return (
    <div className="space-y-5">
      <div className="min-w-0">
        <h2 className="text-page-title font-bold text-ink">Entwurf erstellen</h2>
        <p className="mt-1 text-base text-muted">Vorgaben und Quellen vor Generierung festlegen</p>
      </div>

      {loadState === "loading" && (
        <div className="rounded-card border border-line bg-surface p-6">
          <p className="text-sm text-muted">Entwurf wird geladen …</p>
        </div>
      )}

      {loadState === "error" && (
        <div className="rounded-control border border-danger bg-danger-soft p-4 text-sm text-danger">
          <p>Der Entwurf konnte nicht geladen werden.</p>
          <button type="button" onClick={() => setReloadKey((key) => key + 1)} className="mt-2 font-semibold underline">
            Erneut versuchen
          </button>
        </div>
      )}

      {loadState === "ready" && generation === null && !canEdit && (
        <div className="rounded-card border border-line bg-surface p-6">
          <p className="text-sm text-ink-soft">Noch kein Entwurf vorhanden.</p>
        </div>
      )}

      {showForm && (
        <DraftForm
          caseItem={caseItem}
          documents={documents}
          documentsNote={documentsNote}
          latestGeneration={generation}
          preferredStrategy={preferredStrategy}
          onCancel={generation ? closeForm : null}
          onCreated={(result) => {
            setGeneration(result);
            closeForm();
            void onDocumentsChanged();
          }}
        />
      )}

      {loadState === "ready" && generation && !showForm && (
        <ResultView
          caseItem={caseItem}
          generation={generation}
          documents={documents}
          documentsNote={documentsNote}
          canEdit={canEdit}
          onDocumentsChanged={onDocumentsChanged}
          onNewDraft={() => setFormOpen(true)}
        />
      )}
    </div>
  );
}
