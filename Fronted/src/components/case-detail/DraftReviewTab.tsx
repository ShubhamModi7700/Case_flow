import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";

import type { AssistantSource } from "../../services/ai";
import { getLatestDraftGeneration } from "../../services/draftCreate";
import {
  type DraftPassage,
  type DraftReview,
  type DraftReviewImpact,
  type DraftReviewKind,
  type DraftReviewOutdatedReason,
  type DraftReviewPoint,
  getLatestDraftReview,
  runDraftReview,
} from "../../services/draftReview";
import type { CaseItem, DocumentItem } from "../../types";
import { DocumentIcon, WarningIcon } from "../shell/ShellIcons";
import { badgeClass } from "./Badges";
import { formatGeneratedAt, sourceText } from "./caseIntelligenceParts";
import { caseTabUrl } from "./caseTabs";
import { processingChip } from "./DocumentsTab";
import { useOnceSearchParam } from "./useOnceSearchParam";
import { type PreferredStrategy, STRATEGY_MAX, useStrategyPrefill } from "./useStrategyPrefill";

// Schriftsatz prüfen (UX simulation V5.2, p. 9).
//
// Opening the tab only reads the latest stored review
// (GET …/draft-reviews/latest). A review starts only when an editor clicks
// "Prüfung starten"; the chosen document then becomes a draft and is no
// longer evidence for the other AI functions (docs/plan.md, section
// "Schriftsatz prüfen tab"). Layout as on p. 9: the draft excerpt at the left,
// the points at the right; clicking a point shows its passage. Long texts are
// clamped, the full text is in a title attribute.
//
// The loop with Entwurf erstellen (docs/plan.md, "Loop (session 4)"):
// ?entwurf=<document_id> opens the start panel for editors, preselects that
// document if it can be reviewed and prefills the strategy of the matching
// generation (GET …/draft-generations/latest). "Zu Entwurf erstellen" in the
// header opens Entwurf erstellen with ?aus_pruefung=<review_id>.

type LoadState = "loading" | "error" | "ready";

export const RUN_ERROR =
  "Die Schriftsatzprüfung konnte nicht erstellt werden. Bitte versuchen Sie es später erneut.";

/**
 * Fixed messages of the backend's 409 and 422 answers (routes/draft_review.py,
 * services/draft_text.py). Only these are shown; any other detail could
 * contain exception text and is replaced by RUN_ERROR.
 */
export const SHOWN_RUN_DETAILS = [
  "Der Entwurf ist noch nicht verarbeitet.",
  "Der Entwurf ist zu lang für die Prüfung.",
  "Als Entwurf können nur DOCX- und PDF-Dokumente geprüft werden.",
];

export const PREFILL_FROM_DRAFT = "Vorbelegt mit der Strategie des KI-Entwurfs. Bitte prüfen und anpassen.";

export const DRAFT_NOTICE =
  "Das gewählte Dokument wird als Entwurf markiert. Sachverhalt, Risiken, KI-Assistent und Zusammenfassungen verwenden es danach nicht mehr als Beleg. Das lässt sich derzeit nicht rückgängig machen.";

const KIND_LABELS: Record<DraftReviewKind, string> = {
  contradiction: "Widerspruch",
  missing_evidence: "Fehlender Beleg",
  strategy_conflict: "Strategiekonflikt",
  legal_risk: "Rechtliches Risiko",
  wording_risk: "Formulierungsrisiko",
};

const IMPACT_CLASSES: Record<Exclude<DraftReviewImpact, "Unklar">, string> = {
  Hoch: "bg-danger-soft text-danger",
  Mittel: "bg-warning-soft text-warning",
  Niedrig: "bg-surface-muted text-ink-soft",
};

export const OUTDATED_REASONS: Record<DraftReviewOutdatedReason, string> = {
  draft_reprocessed: "Der Entwurf wurde seitdem neu verarbeitet.",
  draft_deleted: "Der Entwurf wurde gelöscht oder aus dem Fall entfernt.",
  case_documents_changed: "Die Dokumente der Fallakte haben sich seitdem geändert.",
};

const BRAND_BUTTON =
  "rounded-xl bg-brand px-5 py-3 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60";
const SECONDARY_BUTTON =
  "whitespace-nowrap rounded-control border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60";

// ---------------------------------------------------------------- documents

const DRAFT_EXTENSION = /\.(docx|pdf)$/i;

export function isDraftFileType(document: DocumentItem): boolean {
  return DRAFT_EXTENSION.test(document.file_name.trim());
}

/**
 * Null when the document can be reviewed (the backend's rule: Ready or
 * Partial with embeddings Ready), otherwise the reason shown in the picker.
 */
export function draftBlockReason(document: DocumentItem): string | null {
  const status = document.processing_status;
  if (status !== "Ready" && status !== "Partial") {
    return processingChip(status)?.label ?? status;
  }
  if (document.embedding_status !== "Ready") {
    return "Indexierung nicht abgeschlossen";
  }
  return null;
}

function documentOptionText(document: DocumentItem): string {
  const parts = [document.file_name];
  if (document.document_role === "draft") parts.push("(Entwurf)");
  const reason = draftBlockReason(document);
  if (reason) {
    parts.push(`– ${reason}`);
  } else if (document.processing_status === "Partial") {
    parts.push("– Teilweise verarbeitet");
  }
  return parts.join(" ");
}

// ----------------------------------------------------------------- passages

/** "Abs. 3" (DOCX) or "S. 2" (PDF); null when the passage has neither. */
export function passagePosition(passage: DraftPassage | undefined): string | null {
  if (!passage) return null;
  if (passage.paragraph !== null && passage.paragraph !== undefined) return `Abs. ${passage.paragraph}`;
  if (passage.page_number !== null && passage.page_number !== undefined) return `S. ${passage.page_number}`;
  return null;
}

function excerptHeading(passage: DraftPassage | undefined): string {
  if (passage?.paragraph !== null && passage?.paragraph !== undefined) {
    return `Auszug · Absatz ${passage.paragraph}`;
  }
  if (passage?.page_number !== null && passage?.page_number !== undefined) {
    return `Auszug · Seite ${passage.page_number}`;
  }
  return "Auszug";
}

const QUOTE_CHARS: Record<string, string> = {
  "„": '"', "“": '"', "”": '"', "‟": '"', "«": '"', "»": '"',
  "‚": "'", "‘": "'", "’": "'", "‛": "'", "‹": "'", "›": "'",
};

/**
 * Normalised as in the backend's quote check (services/draft_review.py):
 * quote characters unified, whitespace runs collapsed. `origin[i]` is the
 * index in `text` of normalised character i.
 */
function normalizeWithMap(text: string): { value: string; origin: number[] } {
  let value = "";
  const origin: number[] = [];
  let inSpace = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (/\s/.test(char)) {
      if (!inSpace && value.length > 0) {
        value += " ";
        origin.push(index);
      }
      inSpace = true;
      continue;
    }
    inSpace = false;
    value += QUOTE_CHARS[char] ?? char;
    origin.push(index);
  }
  return { value, origin };
}

/** Position of the quote in the passage text ([start, end)), or null. */
export function findQuote(text: string, quote: string | null): { start: number; end: number } | null {
  const needle = quote?.trim();
  if (!needle) return null;
  const exact = text.indexOf(needle);
  if (exact >= 0) return { start: exact, end: exact + needle.length };

  const haystack = normalizeWithMap(text);
  const normalizedNeedle = normalizeWithMap(needle).value.trim();
  if (!normalizedNeedle) return null;
  const found = haystack.value.indexOf(normalizedNeedle);
  if (found < 0) return null;
  const last = found + normalizedNeedle.length - 1;
  return { start: haystack.origin[found], end: haystack.origin[last] + 1 };
}

/** A quote further into the passage than this is moved to the front. */
const QUOTE_LEAD = 200;
const QUOTE_CONTEXT = 80;

/**
 * Text before, inside and after the quote. In a long passage (a PDF page)
 * the text well before the quote is cut at a word boundary, so the mark
 * stays inside the clamped lines.
 */
export function splitAtQuote(
  text: string,
  range: { start: number; end: number },
): { before: string; quote: string; after: string } {
  let before = text.slice(0, range.start);
  if (range.start > QUOTE_LEAD) {
    const cut = text.lastIndexOf(" ", range.start - QUOTE_CONTEXT);
    if (cut > 0) before = `… ${text.slice(cut + 1, range.start)}`;
  }
  return { before, quote: text.slice(range.start, range.end), after: text.slice(range.end) };
}

// ------------------------------------------------------------------ sources

type LabelledSource = { label: string; source: AssistantSource };

function labelledSources(point: DraftReviewPoint, sourcesById: Map<string, AssistantSource>): LabelledSource[] {
  const result: LabelledSource[] = [];
  for (const [label, ids] of [
    ["Beleg", point.supporting_source_ids],
    ["Gegenbeleg", point.contradicting_source_ids],
  ] as const) {
    for (const id of ids ?? []) {
      const source = sourcesById.get(id);
      if (source) result.push({ label, source });
    }
  }
  return result;
}

/** "Entwurf, Abs. 3 · Beleg: vertrag.pdf, S. 2 · Gegenbeleg: …" */
export function sourceLineText(
  point: DraftReviewPoint,
  passage: DraftPassage | undefined,
  sourcesById: Map<string, AssistantSource>,
): string {
  const position = passagePosition(passage);
  return [
    position ? `Entwurf, ${position}` : "Entwurf",
    ...labelledSources(point, sourcesById).map(({ label, source }) => `${label}: ${sourceText(source)}`),
  ].join(" · ");
}

function SourceLine({
  point,
  passage,
  sourcesById,
}: {
  point: DraftReviewPoint;
  passage: DraftPassage | undefined;
  sourcesById: Map<string, AssistantSource>;
}) {
  const position = passagePosition(passage);
  return (
    // A span: the line sits inside the point's button.
    <span
      data-source-line
      title={sourceLineText(point, passage, sourcesById)}
      className="mt-2 line-clamp-1 block break-all text-[13px] text-muted"
    >
      <span className="mr-2 text-xs font-semibold uppercase tracking-wide">Fundstelle</span>
      <span>{position ? `Entwurf, ${position}` : "Entwurf"}</span>
      {labelledSources(point, sourcesById).map(({ label, source }) => (
        <span key={`${label}-${source.source_id}`}>
          <span aria-hidden="true" className="mx-1.5">·</span>
          <span className={source.source_unavailable ? "text-amber-800" : undefined}>
            {label}: {sourceText(source)}
          </span>
        </span>
      ))}
    </span>
  );
}

// ------------------------------------------------------------------- result

function ExcerptCard({
  review,
  point,
  passagesById,
}: {
  review: DraftReview;
  point: DraftReviewPoint | null;
  passagesById: Map<string, DraftPassage>;
}) {
  const cited = point ? passagesById.get(point.draft_passage_id) : undefined;
  const citedIndex = cited ? review.passages.indexOf(cited) : -1;
  const candidate = citedIndex > 0 ? review.passages[citedIndex - 1] : undefined;
  // Only the passage directly before the cited one ("Abs. n-1" / "S. n-1").
  const previous =
    candidate &&
    cited &&
    ((cited.paragraph != null && candidate.paragraph === cited.paragraph - 1) ||
      (cited.page_number != null && candidate.page_number === cited.page_number - 1))
      ? candidate
      : undefined;
  const range = cited && point ? findQuote(cited.text, point.draft_quote) : null;
  const unplacedQuote = point?.draft_quote && cited && !range ? point.draft_quote.trim() : "";

  return (
    <section
      aria-label="Auszug aus dem Entwurf"
      className="flex min-w-0 flex-col rounded-card border border-line bg-surface p-6"
    >
      <h3
        title={review.document_filename}
        className="line-clamp-1 break-all text-[17px] font-semibold text-ink"
      >
        {review.document_filename}
      </h3>
      {point && <p className="mt-1 text-sm text-muted">{excerptHeading(cited)}</p>}
      <div className="mt-4 border-t border-line pt-5">
        {!point && <p className="text-sm text-muted">Kein Auszug: keine Prüfpunkte.</p>}
        {point && !cited && (
          <p className="text-sm text-muted">Die zitierte Stelle des Entwurfs ist nicht gespeichert.</p>
        )}
        {previous && (
          <p
            data-previous-passage
            title={previous.text}
            className="mb-4 line-clamp-3 whitespace-pre-line break-words text-[15px] text-ink-soft"
          >
            {previous.text}
          </p>
        )}
        {cited && (
          <p
            data-cited-passage
            title={cited.text}
            className="line-clamp-8 whitespace-pre-line break-words text-[15px] text-ink"
          >
            {range ? <QuotedText text={cited.text} range={range} /> : cited.text}
          </p>
        )}
        {unplacedQuote && (
          <p
            title={unplacedQuote}
            className="mt-4 line-clamp-3 break-words rounded-control bg-danger-soft px-4 py-3 text-[15px] font-semibold text-danger"
          >
            „{unplacedQuote}“
          </p>
        )}
      </div>
    </section>
  );
}

function QuotedText({ text, range }: { text: string; range: { start: number; end: number } }) {
  const parts = splitAtQuote(text, range);
  return (
    <>
      {parts.before}
      <mark className="rounded-control bg-danger-soft box-decoration-clone px-1 font-semibold text-danger">
        {parts.quote}
      </mark>
      {parts.after}
    </>
  );
}

function PointItem({
  point,
  selected,
  onSelect,
  passage,
  sourcesById,
}: {
  point: DraftReviewPoint;
  selected: boolean;
  onSelect: () => void;
  passage: DraftPassage | undefined;
  sourcesById: Map<string, AssistantSource>;
}) {
  const titleId = useId();
  const kindLabel = KIND_LABELS[point.kind] ?? point.kind;
  return (
    <li className="border-b border-line last:border-b-0">
      <button
        type="button"
        aria-pressed={selected}
        aria-labelledby={titleId}
        data-kind={point.kind}
        onClick={onSelect}
        className={`flex w-full min-w-0 gap-4 rounded-control px-3 py-4 text-left ${
          selected ? "bg-brand-soft" : "hover:bg-surface-subtle"
        }`}
      >
        <span role="img" aria-label={kindLabel} title={kindLabel} className="mt-0.5">
          {point.kind === "missing_evidence" ? (
            <DocumentIcon size={28} className="text-brand" />
          ) : (
            <WarningIcon size={28} className="text-danger" />
          )}
        </span>
        <span className="block min-w-0 flex-1">
          <span className="flex items-start justify-between gap-4">
            <span
              id={titleId}
              title={point.title}
              className="line-clamp-1 min-w-0 break-words text-[17px] font-semibold text-ink"
            >
              {point.title}
            </span>
            {point.impact !== "Unklar" && IMPACT_CLASSES[point.impact] && (
              <span data-impact className={`${badgeClass} ${IMPACT_CLASSES[point.impact]}`}>
                {point.impact}
              </span>
            )}
          </span>
          <span
            title={point.explanation}
            className="mt-1 line-clamp-1 block break-words text-[15px] text-ink-soft"
          >
            {point.explanation}
          </span>
          <SourceLine point={point} passage={passage} sourcesById={sourcesById} />
        </span>
      </button>
    </li>
  );
}

function ReviewResult({ review }: { review: DraftReview }) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  useEffect(() => setSelectedIndex(0), [review.id]);

  const passagesById = new Map(review.passages.map((passage) => [passage.passage_id, passage]));
  const sourcesById = new Map(review.sources.map((source) => [source.source_id, source]));
  const points = review.points;
  const selected = points[selectedIndex] ?? points[0] ?? null;
  const countTitle = points.length === 1 ? "1 Punkt zur Prüfung" : `${points.length} Punkte zur Prüfung`;

  return (
    // Columns about 575 : 778 image px on p. 9.
    <div data-draft-review-grid className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,4fr)]">
      <ExcerptCard review={review} point={selected} passagesById={passagesById} />
      <section
        aria-label={countTitle}
        className="min-w-0 rounded-card border border-line bg-surface p-6"
      >
        <h3 className="text-[20px] font-semibold text-ink">{countTitle}</h3>
        {points.length === 0 ? (
          <p className="mt-4 text-sm text-ink-soft">Die KI-Prüfung hat keine Prüfpunkte ergeben.</p>
        ) : (
          <ul aria-label="Prüfpunkte" className="mt-3">
            {points.map((point, index) => (
              <PointItem
                key={`${point.draft_passage_id}-${index}`}
                point={point}
                selected={point === selected}
                onSelect={() => setSelectedIndex(index)}
                passage={passagesById.get(point.draft_passage_id)}
                sourcesById={sourcesById}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ReviewLabel({ review }: { review: DraftReview }) {
  const outdated = review.freshness?.status === "outdated";
  const createdAt = formatGeneratedAt(review.created_at);
  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="rounded-full bg-brand-soft px-3 py-1 text-xs font-semibold text-brand">
          KI-Prüfung · nicht bestätigt
        </span>
        <span className={outdated ? "font-semibold text-warning" : "text-ink-soft"}>
          {outdated ? "Veraltet" : "Aktuell"}
          {createdAt && ` · erstellt am ${createdAt}`}
        </span>
      </div>
      {outdated &&
        (review.freshness.reasons ?? []).map((reason) => (
          <p key={reason} className="mt-1 text-sm text-warning">
            {OUTDATED_REASONS[reason] ?? reason}
          </p>
        ))}
      {review.strategy && (
        <p title={review.strategy} className="mt-1 line-clamp-1 break-words text-sm text-muted">
          Strategie: {review.strategy}
        </p>
      )}
    </div>
  );
}

function ReviewNotes({ review }: { review: DraftReview }) {
  const notes: string[] = [];
  if (review.draft_incomplete) {
    notes.push("Der Entwurf war nur teilweise verarbeitet. Geprüft wurde nur der lesbare Inhalt.");
  }
  if (review.draft_text_uncertain) {
    notes.push(
      "Der Text des Entwurfs ließ sich an einzelnen Stellen nicht exakt zusammensetzen. Absatzangaben können abweichen.",
    );
  }
  if (review.unsupported_points > 0) {
    notes.push(
      review.unsupported_points === 1
        ? "1 KI-Punkt ohne gültige Fundstelle wurde ausgeblendet."
        : `${review.unsupported_points} KI-Punkte ohne gültige Fundstelle wurden ausgeblendet.`,
    );
  }
  if (notes.length === 0) return null;
  return (
    <div
      aria-label="Hinweise zur Prüfung"
      className="rounded-control border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-warning"
    >
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
    </div>
  );
}

// -------------------------------------------------------------- start panel

function runErrorText(requestError: unknown): string {
  const response = (requestError as { response?: { status?: number; data?: { detail?: unknown } } })?.response;
  const detail = response?.data?.detail;
  if (
    (response?.status === 409 || response?.status === 422) &&
    typeof detail === "string" &&
    SHOWN_RUN_DETAILS.includes(detail)
  ) {
    return detail;
  }
  return RUN_ERROR;
}

function DraftReviewStartPanel({
  caseItem,
  documents,
  initialDocumentId,
  preferredStrategy,
  onCancel,
  onReviewed,
}: {
  caseItem: CaseItem;
  documents: DocumentItem[];
  /** From ?entwurf: chosen at the start if it can be reviewed. */
  initialDocumentId: number | null;
  preferredStrategy: PreferredStrategy | undefined;
  onCancel: (() => void) | null;
  onReviewed: (review: DraftReview) => void;
}) {
  const documentId = useId();
  const strategyId = useId();
  const notesId = useId();
  const [selectedDocument, setSelectedDocument] = useState(() => {
    const initial = documents.find((document) => document.id === initialDocumentId);
    return initial && isDraftFileType(initial) && draftBlockReason(initial) === null ? String(initial.id) : "";
  });
  const [notes, setNotes] = useState("");
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState("");

  // Same rule as the Fallübersicht (shared with Entwurf erstellen). Read only.
  // A strategy of the generation the user came from wins.
  const {
    strategy,
    setStrategy,
    touched: strategyTouched,
    prefillSource,
  } = useStrategyPrefill(caseItem, preferredStrategy);

  const candidates = documents.filter(isDraftFileType);
  const canStart = selectedDocument !== "" && strategy.trim().length >= 2 && !running;

  async function start(): Promise<void> {
    if (!canStart) return;
    try {
      setRunning(true);
      setRunError("");
      const review = await runDraftReview(caseItem.id, {
        document_id: Number(selectedDocument),
        strategy: strategy.trim(),
        additional_instructions: notes.trim() || null,
      });
      onReviewed(review);
    } catch (requestError) {
      console.error("Schriftsatzprüfung fehlgeschlagen:", requestError);
      setRunError(runErrorText(requestError));
    } finally {
      setRunning(false);
    }
  }

  return (
    <section
      aria-label="Prüfung starten"
      className="min-w-0 rounded-card border border-line bg-surface p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-[20px] font-semibold text-ink">Prüfung starten</h3>
          <p className="mt-1 text-sm text-muted">
            Ein Entwurf der Fallakte wird gegen die übrigen Dokumente und die Strategie geprüft.
          </p>
        </div>
        <Link
          to={`/documents?case_id=${caseItem.id}&upload=1`}
          className="text-sm font-semibold text-brand hover:underline"
        >
          Entwurf hochladen
        </Link>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <div className="min-w-0">
          <label htmlFor={documentId} className="text-sm font-semibold text-ink">
            Entwurf (DOCX oder PDF)
          </label>
          {candidates.length === 0 ? (
            <p className="mt-2 text-sm text-ink-soft">
              In dieser Fallakte liegt kein DOCX- oder PDF-Dokument.
            </p>
          ) : (
            <select
              id={documentId}
              value={selectedDocument}
              onChange={(event) => setSelectedDocument(event.target.value)}
              disabled={running}
              className="mt-2 w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink"
            >
              <option value="">Dokument wählen …</option>
              {candidates.map((document) => (
                <option
                  key={document.id}
                  value={String(document.id)}
                  disabled={draftBlockReason(document) !== null}
                >
                  {documentOptionText(document)}
                </option>
              ))}
            </select>
          )}
          <p
            role="note"
            className="mt-3 rounded-control border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-warning"
          >
            {DRAFT_NOTICE}
          </p>
        </div>

        <div className="min-w-0 space-y-4">
          <div>
            <label htmlFor={strategyId} className="text-sm font-semibold text-ink">
              Strategie (Pflichtfeld)
            </label>
            <textarea
              id={strategyId}
              value={strategy}
              required
              maxLength={STRATEGY_MAX}
              rows={4}
              disabled={running}
              onChange={(event) => setStrategy(event.target.value)}
              className="mt-2 w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink"
            />
            {prefillSource && !strategyTouched && (
              <p className="mt-1 text-xs text-muted">
                {prefillSource === "preferred"
                  ? PREFILL_FROM_DRAFT
                  : "Vorbelegt mit der Empfehlung aus der Fallübersicht. Bitte prüfen und anpassen."}
              </p>
            )}
          </div>
          <div>
            <label htmlFor={notesId} className="text-sm font-semibold text-ink">
              Hinweise (optional)
            </label>
            <textarea
              id={notesId}
              value={notes}
              maxLength={STRATEGY_MAX}
              rows={2}
              disabled={running}
              onChange={(event) => setNotes(event.target.value)}
              className="mt-2 w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink"
            />
          </div>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-end gap-3">
        {running && (
          <p role="status" className="text-sm text-ink-soft">
            KI-Prüfung läuft … Das kann einige Minuten dauern.
          </p>
        )}
        {runError && (
          <p role="alert" className="text-sm text-danger">
            {runError}
          </p>
        )}
        {onCancel && (
          <button type="button" onClick={onCancel} disabled={running} className={SECONDARY_BUTTON}>
            Abbrechen
          </button>
        )}
        <button type="button" onClick={() => void start()} disabled={!canStart} className={BRAND_BUTTON}>
          Prüfung starten
        </button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------- tab

export default function DraftReviewTab({
  caseItem,
  documents,
  canEdit,
  onDocumentsChanged,
}: {
  caseItem: CaseItem;
  documents: DocumentItem[];
  canEdit: boolean;
  onDocumentsChanged: () => void | Promise<void>;
}) {
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [review, setReview] = useState<DraftReview | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [panelOpen, setPanelOpen] = useState(false);

  // ?entwurf=<document_id> (from Entwurf erstellen). Read once and removed
  // from the URL. Used only by editors and only for a DOCX / PDF of this
  // case; any other id is ignored. Cleared when the panel closes, so a later
  // "Neue Prüfung" starts empty.
  const requestedDraftId = useOnceSearchParam("entwurf");
  const [pendingDraftId, setPendingDraftId] = useState<number | null>(() =>
    canEdit &&
    requestedDraftId !== null &&
    documents.some((document) => document.id === requestedDraftId && isDraftFileType(document))
      ? requestedDraftId
      : null,
  );
  const [preferredStrategy, setPreferredStrategy] = useState<PreferredStrategy | undefined>(() =>
    pendingDraftId !== null ? { loading: true, strategy: null } : undefined,
  );
  const panelOpenedForRequest = useRef(false);

  // Read only: the strategy of the generation that created this document.
  useEffect(() => {
    if (pendingDraftId === null) return;
    let active = true;
    getLatestDraftGeneration(caseItem.id)
      .then((generation) => {
        if (!active) return;
        setPreferredStrategy({
          loading: false,
          strategy: generation && generation.document_id === pendingDraftId ? generation.settings.strategy : null,
        });
      })
      .catch((requestError: unknown) => {
        if (!active) return;
        console.error("Strategie des KI-Entwurfs konnte nicht geladen werden:", requestError);
        setPreferredStrategy({ loading: false, strategy: null });
      });
    return () => {
      active = false;
    };
    // Only the id read from the URL at mount; clearing it later does not refetch.
  }, []);

  function closePanel(): void {
    setPanelOpen(false);
    setPendingDraftId(null);
    setPreferredStrategy(undefined);
  }

  // Read only. Never starts a review.
  useEffect(() => {
    let active = true;
    setLoadState("loading");
    getLatestDraftReview(caseItem.id)
      .then((response) => {
        if (!active) return;
        setReview(response);
        setLoadState("ready");
      })
      .catch((requestError: unknown) => {
        if (!active) return;
        console.error("Schriftsatzprüfung konnte nicht geladen werden:", requestError);
        setLoadState("error");
      });
    return () => {
      active = false;
    };
  }, [caseItem.id, reloadKey]);

  // Coming from Entwurf erstellen: open the start panel once, also over a
  // stored review (as "Neue Prüfung").
  useEffect(() => {
    if (pendingDraftId === null || loadState !== "ready" || panelOpenedForRequest.current) return;
    panelOpenedForRequest.current = true;
    setPanelOpen(true);
  }, [pendingDraftId, loadState]);

  const showPanel = canEdit && loadState === "ready" && (review === null || panelOpen);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-page-title font-bold text-ink">Schriftsatz prüfen</h2>
          <p className="mt-1 text-base text-muted">
            Second Review · gegen Fallakte und vorgegebene Strategie
          </p>
          {loadState === "ready" && review && <ReviewLabel review={review} />}
        </div>
        {canEdit && loadState === "ready" && review && (
          <div className="flex flex-wrap gap-3">
            {/* Navigates only; nothing from the review is sent to the AI (Q1). */}
            <Link
              to={caseTabUrl(caseItem.id, "draft_create", { aus_pruefung: review.id })}
              className={SECONDARY_BUTTON}
            >
              Zu Entwurf erstellen
            </Link>
            {!panelOpen && (
              <button type="button" onClick={() => setPanelOpen(true)} className={SECONDARY_BUTTON}>
                Neue Prüfung
              </button>
            )}
          </div>
        )}
      </div>

      {loadState === "loading" && (
        <div className="rounded-card border border-line bg-surface p-6">
          <p className="text-sm text-muted">Schriftsatzprüfung wird geladen …</p>
        </div>
      )}

      {loadState === "error" && (
        <div className="rounded-control border border-danger bg-danger-soft p-4 text-sm text-danger">
          <p>Die Schriftsatzprüfung konnte nicht geladen werden.</p>
          <button
            type="button"
            onClick={() => setReloadKey((key) => key + 1)}
            className="mt-2 font-semibold underline"
          >
            Erneut versuchen
          </button>
        </div>
      )}

      {loadState === "ready" && review === null && !canEdit && (
        <div className="rounded-card border border-line bg-surface p-6">
          <p className="text-sm text-ink-soft">Noch keine Prüfung vorhanden.</p>
        </div>
      )}

      {showPanel && (
        <DraftReviewStartPanel
          caseItem={caseItem}
          documents={documents}
          initialDocumentId={pendingDraftId}
          preferredStrategy={preferredStrategy}
          onCancel={review ? closePanel : null}
          onReviewed={(result) => {
            setReview(result);
            closePanel();
            void onDocumentsChanged();
          }}
        />
      )}

      {loadState === "ready" && review && (
        <>
          <ReviewNotes review={review} />
          <ReviewResult review={review} />
        </>
      )}
    </div>
  );
}
