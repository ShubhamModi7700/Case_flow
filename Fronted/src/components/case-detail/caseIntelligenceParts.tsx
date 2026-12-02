import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import {
  type AssistantCaseIntelligenceResponse,
  type AssistantSource,
  getCaseAssistantIntelligence,
  getLatestCaseIntelligence,
} from "../../services/ai";
import { unavailableSourceText } from "../sources/UnavailableSource";

// Shared by the case tabs that show the stored case-intelligence snapshot
// (Sachverhalt, Risiken & Widersprüche). Opening a tab only reads the
// snapshot (GET …/intelligence/latest); an AI analysis starts only when an
// editor clicks the button. The content has no approval step and is
// labelled "nicht bestätigt".

export type IntelligenceLoadState = "loading" | "error" | "ready";

const RUN_ERROR =
  "Die KI-Analyse konnte nicht erstellt werden. Bitte versuchen Sie es später erneut.";

export interface LatestCaseIntelligence {
  loadState: IntelligenceLoadState;
  data: AssistantCaseIntelligenceResponse | null;
  outdated: boolean;
  /** Button text, or null when the snapshot is current (no button). */
  runLabel: string | null;
  running: boolean;
  runError: string;
  reload: () => void;
  runAnalysis: () => Promise<void>;
}

export function useLatestCaseIntelligence(caseId: number): LatestCaseIntelligence {
  const [loadState, setLoadState] = useState<IntelligenceLoadState>("loading");
  const [data, setData] = useState<AssistantCaseIntelligenceResponse | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState("");

  // Read only. Never starts an analysis.
  useEffect(() => {
    let active = true;
    setLoadState("loading");
    getLatestCaseIntelligence(caseId)
      .then((response) => {
        if (!active) return;
        setData(response);
        setLoadState("ready");
      })
      .catch((requestError: unknown) => {
        if (!active) return;
        console.error("KI-Analyse konnte nicht geladen werden:", requestError);
        setLoadState("error");
      });
    return () => {
      active = false;
    };
  }, [caseId, reloadKey]);

  const outdated = data?.freshness?.status === "outdated";
  const runLabel = data === null ? "KI-Analyse starten" : outdated ? "Analyse aktualisieren" : null;

  async function runAnalysis(): Promise<void> {
    if (running) return;
    try {
      setRunning(true);
      setRunError("");
      // refresh=true only replaces an existing (outdated) snapshot.
      await getCaseAssistantIntelligence(caseId, data !== null);
      setReloadKey((key) => key + 1);
    } catch (requestError) {
      console.error("KI-Analyse fehlgeschlagen:", requestError);
      // The API's detail contains the exception text; it is not shown.
      setRunError(RUN_ERROR);
    } finally {
      setRunning(false);
    }
  }

  return {
    loadState,
    data,
    outdated,
    runLabel,
    running,
    runError,
    reload: () => setReloadKey((key) => key + 1),
    runAnalysis,
  };
}

export function formatGeneratedAt(value: string | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleString("de-DE", {
    timeZone: "Europe/Berlin",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Heading, "KI-Analyse · nicht bestätigt", freshness and the start button. */
export function IntelligenceHeader({
  title,
  subline,
  state,
  canEdit,
}: {
  title: string;
  subline?: ReactNode;
  state: LatestCaseIntelligence;
  canEdit: boolean;
}) {
  const { data, outdated, runLabel, running, runError, loadState } = state;
  const generatedAt = formatGeneratedAt(data?.freshness?.generated_at ?? null);

  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-page-title font-bold text-ink">{title}</h2>
        {subline && <p className="mt-1 text-base text-muted">{subline}</p>}
        {data && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <span className="rounded-full bg-brand-soft px-3 py-1 text-xs font-semibold text-brand">
              KI-Analyse · nicht bestätigt
            </span>
            <span className={outdated ? "font-semibold text-warning" : "text-ink-soft"}>
              {outdated ? "Veraltet" : "Aktuell"}
              {generatedAt && ` · erstellt am ${generatedAt}`}
            </span>
          </div>
        )}
        {outdated && (
          <p className="mt-1 text-sm text-warning">
            Falldaten, Dokumente oder Aufgaben haben sich seitdem geändert.
          </p>
        )}
      </div>

      {canEdit && runLabel && loadState === "ready" && (
        <div className="flex flex-col items-end gap-1">
          <button
            type="button"
            onClick={() => void state.runAnalysis()}
            disabled={running}
            className="rounded-xl bg-brand px-5 py-3 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {runLabel}
          </button>
          {running && (
            <p role="status" className="text-sm text-ink-soft">
              KI-Analyse läuft … Das kann einige Minuten dauern.
            </p>
          )}
          {runError && (
            <p role="alert" className="text-sm text-danger">
              {runError}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Loading, load error and "no snapshot". Renders nothing once a snapshot is
 * loaded; the tab then shows its own content.
 */
export function IntelligenceLoadStates({
  state,
  loadingText,
}: {
  state: LatestCaseIntelligence;
  loadingText: string;
}) {
  if (state.loadState === "loading") {
    return <p className="text-sm text-muted">{loadingText}</p>;
  }
  if (state.loadState === "error") {
    return (
      <div className="rounded-control border border-danger bg-danger-soft p-4 text-sm text-danger">
        <p>Die KI-Analyse konnte nicht geladen werden.</p>
        <button type="button" onClick={state.reload} className="mt-2 font-semibold underline">
          Erneut versuchen
        </button>
      </div>
    );
  }
  if (state.data === null) {
    return <p className="text-sm text-ink-soft">Für diesen Fall liegt noch keine KI-Analyse vor.</p>;
  }
  return null;
}

export function sourcesByIdOf(
  data: AssistantCaseIntelligenceResponse | null,
): Map<string, AssistantSource> {
  return new Map((data?.sources ?? []).map((source) => [source.source_id, source]));
}

export function resolveSources(
  sourceIds: string[],
  sourcesById: Map<string, AssistantSource>,
): AssistantSource[] {
  return sourceIds
    .map((id) => sourcesById.get(id))
    .filter((source): source is AssistantSource => Boolean(source));
}

export function sourceText(source: AssistantSource): string {
  if (source.source_unavailable) {
    return unavailableSourceText(source.filename, source.unavailable_reason);
  }
  return source.page_number !== null && source.page_number !== undefined
    ? `${source.filename}, S. ${source.page_number}`
    : source.filename;
}

/**
 * File and page per source; audit-3.9 note for missing chunks.
 * "chips": one grey chip per source, wrapping (no tab uses it at present).
 * "plain" (Risiken, p. 7; Sachverhalt): muted text separated by " · ", one line; the
 * full list is in the title attribute. The separator is CSS only, so each
 * list item still holds exactly one source.
 */
export function SourceList({
  sources,
  variant = "chips",
}: {
  sources: AssistantSource[];
  variant?: "chips" | "plain";
}) {
  if (sources.length === 0) {
    return (
      <p className={variant === "plain" ? "mt-3 text-[13px] text-muted" : "mt-2 text-xs text-muted"}>
        Ohne Quellenangabe
      </p>
    );
  }
  if (variant === "plain") {
    return (
      <ul
        aria-label="Quellen"
        title={sources.map(sourceText).join(" · ")}
        className="mt-3 line-clamp-1 break-all text-[13px] text-muted"
      >
        {sources.map((source) => (
          <li
            key={source.source_id}
            className={`inline [&+li]:before:mx-1.5 [&+li]:before:text-muted [&+li]:before:content-['·'] ${
              source.source_unavailable ? "text-amber-800" : ""
            }`}
          >
            {sourceText(source)}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul aria-label="Quellen" className="mt-2 flex flex-wrap gap-2 text-xs">
      {sources.map((source) => (
        <li
          key={source.source_id}
          className={
            source.source_unavailable
              ? "text-amber-800"
              : "rounded-nav bg-surface-muted px-2 py-1 text-ink-soft"
          }
        >
          {sourceText(source)}
        </li>
      ))}
    </ul>
  );
}

export function Card({
  title,
  subline,
  children,
  className = "",
}: {
  title: string;
  subline?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={title}
      className={`min-w-0 rounded-card border border-line bg-surface p-6 ${className}`.trim()}
    >
      <h3 className="text-[20px] font-semibold text-ink">{title}</h3>
      {subline && <p className="mt-1 text-sm text-muted">{subline}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}
