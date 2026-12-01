import { useId } from "react";

import type { AssistantCaseIntelligence, AssistantSource } from "../../services/ai";
import { RISK_ICON_SIZE, SearchIcon, WarningIcon } from "../shell/ShellIcons";
import { badgeClass } from "./Badges";
import {
  Card,
  IntelligenceHeader,
  IntelligenceLoadStates,
  SourceList,
  resolveSources,
  sourcesByIdOf,
  useLatestCaseIntelligence,
} from "./caseIntelligenceParts";

// Risiken & Widersprüche (UX simulation V5.2, p. 7).
//
// Items come from the stored case-intelligence snapshot (read only, see
// caseIntelligenceParts); the mapping of fields to kinds and type labels is
// documented in docs/plan.md, section "Risiken & Widersprüche tab"; the
// layout follows p. 7 (section "Risiken and Dokumente compared with p. 7 and
// p. 8"). The simulation's priority badge (Hoch, Prüfen) has no source in the
// analysis and is not shown.

export type RiskKind = "contradiction" | "missing_evidence" | "open_question";
export type RiskBasis = "documented" | "ai_assessment" | "open_question";

export interface RiskItem {
  kind: RiskKind;
  basis: RiskBasis;
  title: string;
  description: string[];
  sources: AssistantSource[];
}

const KIND_ORDER: RiskKind[] = ["contradiction", "missing_evidence", "open_question"];

const KIND_LABELS: Record<RiskKind, { label: string; one: string; many: string }> = {
  contradiction: { label: "Widerspruch", one: "Widerspruch", many: "Widersprüche" },
  missing_evidence: { label: "Fehlender Beleg", one: "fehlender Beleg", many: "fehlende Belege" },
  open_question: { label: "Offene Frage", one: "offene Frage", many: "offene Fragen" },
};

const BASIS_ORDER: RiskBasis[] = ["documented", "ai_assessment", "open_question"];

const BASIS_LABELS: Record<RiskBasis, { label: string; explanation: string; className: string }> = {
  documented: {
    label: "Belegte Tatsache",
    explanation: "In konkret benannter Quelle dokumentiert.",
    className: "bg-success-soft text-success",
  },
  ai_assessment: {
    label: "KI-Einschätzung",
    explanation: "Aus Quellenabgleich abgeleitet.",
    className: "bg-brand-soft text-brand",
  },
  open_question: {
    label: "Offene Frage",
    explanation: "Weitere Prüfung oder Unterlagen nötig.",
    className: "bg-warning-soft text-warning",
  },
};

/**
 * Notes the backend itself writes into information_gaps
 * (services/intelligence_batches.py, services/case_intelligence.py). They
 * describe the analysis, not missing evidence, and are not counted.
 */
export const ANALYSIS_NOTE_PREFIXES = [
  "Analyseumfang:",
  "Nicht analysierte Dokumente:",
  "Unvollständig verarbeitete Dokumente",
  "KI-Aussagen ohne gültige Quelle",
  "Semantische Themengruppierung nicht durchgeführt",
  "Aus den freigegebenen Dokumenten konnte keine strukturierte Fall-Intelligence erzeugt werden",
];

export function isAnalysisNote(text: string): boolean {
  const trimmed = text.trim();
  return ANALYSIS_NOTE_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

function cleanTexts(values: string[] | undefined): string[] {
  return (values ?? []).map((value) => value.trim()).filter(Boolean);
}

export function riskItems(
  intelligence: AssistantCaseIntelligence,
  sourcesById: Map<string, AssistantSource>,
): RiskItem[] {
  const items: RiskItem[] = [];

  for (const statement of intelligence.contradictions ?? []) {
    const sources = resolveSources(statement.source_ids, sourcesById);
    if (!statement.text.trim()) continue;
    items.push({
      kind: "contradiction",
      // Documented only while at least one cited source can still be shown.
      basis: sources.some((source) => !source.source_unavailable) ? "documented" : "ai_assessment",
      title: statement.text.trim(),
      description: [],
      sources,
    });
  }

  for (const link of intelligence.evidence_map ?? []) {
    const status = link.evidence_status;
    if ((status !== "contradicted" && status !== "insufficient") || !link.claim.trim()) continue;
    const description = cleanTexts([link.evidence_reason ?? ""]);
    const missing = cleanTexts(link.missing_proof);
    if (status === "insufficient" && missing.length > 0) {
      description.push(`Fehlt: ${missing.join("; ")}`);
    }
    items.push({
      kind: status === "contradicted" ? "contradiction" : "missing_evidence",
      basis: "ai_assessment",
      title: link.claim.trim(),
      description,
      sources: resolveSources(link.source_ids, sourcesById),
    });
  }

  for (const gap of cleanTexts(intelligence.information_gaps)) {
    if (isAnalysisNote(gap)) continue;
    items.push({ kind: "missing_evidence", basis: "ai_assessment", title: gap, description: [], sources: [] });
  }

  for (const issue of cleanTexts(intelligence.unresolved_issues)) {
    items.push({ kind: "open_question", basis: "open_question", title: issue, description: [], sources: [] });
  }

  // Stable sort: by kind, otherwise in the order of the analysis.
  return items.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
}

export function analysisNotes(intelligence: AssistantCaseIntelligence): string[] {
  return cleanTexts(intelligence.information_gaps).filter(isAnalysisNote);
}

/** "1 Widerspruch · 2 fehlende Belege" – only kinds with items. */
export function riskCountLine(items: RiskItem[]): string {
  return KIND_ORDER.map((kind) => {
    const count = items.filter((item) => item.kind === kind).length;
    if (count === 0) return null;
    const labels = KIND_LABELS[kind];
    return `${count} ${count === 1 ? labels.one : labels.many}`;
  })
    .filter((part): part is string => part !== null)
    .join(" · ");
}

// Card as on p. 7: icon at the left, title (two lines; real titles need more
// than the one line of p. 7) with the type label at
// the top right, one line of description, the sources as one plain line. The
// full texts are in title attributes. The explaining line of each type label
// is in the "Einordnung" card. The icon is decorative and follows the kind
// (no severity exists, see the priority badge in docs/plan.md).
function RiskCard({ item }: { item: RiskItem }) {
  const titleId = useId();
  const basis = BASIS_LABELS[item.basis];
  const description = item.description.join(" ");
  return (
    <li>
      <article
        aria-labelledby={titleId}
        data-kind={item.kind}
        className="flex min-w-0 gap-4 rounded-card border border-line bg-surface px-5 py-4"
      >
        {item.kind === "open_question" ? (
          <SearchIcon size={RISK_ICON_SIZE} className="mt-5 text-brand" />
        ) : (
          <WarningIcon size={RISK_ICON_SIZE} className="mt-5 text-danger" />
        )}
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">
            {KIND_LABELS[item.kind].label}
          </p>
          <div className="flex items-start justify-between gap-4">
            <h3
              id={titleId}
              title={item.title}
              className="line-clamp-2 min-w-0 break-words text-lg font-semibold text-ink"
            >
              {item.title}
            </h3>
            <span className={`${badgeClass} ${basis.className}`}>{basis.label}</span>
          </div>
          {description && (
            <p
              title={description}
              className="mt-1 line-clamp-1 break-words text-[15px] text-ink-soft"
            >
              {description}
            </p>
          )}
          <SourceList sources={item.sources} variant="plain" />
        </div>
      </article>
    </li>
  );
}

/** "Einordnung" (p. 7): the three type labels with their explaining line. */
function BasisLegend() {
  return (
    <Card title="Einordnung" className="h-full">
      <dl className="divide-y divide-line">
        {BASIS_ORDER.map((basis) => (
          <div key={basis} className="py-5 first:pt-2">
            <dt className="text-[17px] font-semibold text-ink">{BASIS_LABELS[basis].label}</dt>
            <dd className="mt-2 text-[15px] text-muted">{BASIS_LABELS[basis].explanation}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

export default function RisksTab({ caseId, canEdit }: { caseId: number; canEdit: boolean }) {
  const state = useLatestCaseIntelligence(caseId);
  const { data, loadState } = state;

  const intelligence = data?.intelligence ?? null;
  const items = intelligence ? riskItems(intelligence, sourcesByIdOf(data)) : [];
  const notes = intelligence ? analysisNotes(intelligence) : [];
  const countLine = riskCountLine(items);

  const notesCard = notes.length > 0 && (
    <Card title="Hinweise zum Analyseumfang">
      <ul className="list-disc space-y-1 pl-5 text-sm text-ink-soft">
        {notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </Card>
  );

  return (
    <div className="space-y-5">
      <IntelligenceHeader
        title="Risiken & Widersprüche"
        subline={countLine || undefined}
        state={state}
        canEdit={canEdit}
      />

      {(loadState !== "ready" || data === null) && (
        <div className="rounded-card border border-line bg-surface p-6">
          <IntelligenceLoadStates state={state} loadingText="Risiken werden geladen …" />
        </div>
      )}

      {loadState === "ready" && data !== null && items.length === 0 && (
        <div className="rounded-card border border-line bg-surface p-6">
          <p className="text-sm text-ink-soft">
            Die gespeicherte KI-Analyse enthält keine Widersprüche, fehlenden Belege oder offenen Fragen.
          </p>
        </div>
      )}

      {items.length > 0 ? (
        // Columns about 870 : 483 image px on p. 7.
        <div
          data-risks-grid
          className="grid gap-5 lg:grid-cols-[minmax(0,9fr)_minmax(0,5fr)]"
        >
          <div className="min-w-0 space-y-5">
            <ul aria-label="Risiken und Widersprüche" className="space-y-3">
              {items.map((item, index) => (
                <RiskCard key={`${item.kind}-${index}`} item={item} />
              ))}
            </ul>
            {notesCard}
          </div>
          <BasisLegend />
        </div>
      ) : (
        notesCard
      )}
    </div>
  );
}
