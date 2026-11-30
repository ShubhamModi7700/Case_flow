import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { Link } from "react-router-dom";

import { api } from "../api";
import { useAuth } from "../AuthContext";
import {
  API_DATE,
  CARD_CLASS,
  ClassificationDot,
  DATE_KIND_LABEL,
  LoadError,
  TODAY_MIN_ROWS,
  caseTitle,
  isRankedCaseItem,
} from "../components/ranking/rankingDisplay";
import {
  FolderIcon,
  LayersIcon,
  PAGE_FOLDER_ICON_SIZE,
  PAGE_LAYERS_ICON_SIZE,
} from "../components/shell/ShellIcons";
import { formatCaseNumber } from "../types";
import type { DashboardTodayData, RankedCaseItem } from "../types/dashboard";
import { daysBetween, formatApiDate } from "../utils/apiDate";

// "Heute wichtig" (UX simulation V5.2, p. 1) on GET /dashboard/today.
//
// Rows shown: every case classified Hoch, and at least MIN_ROWS rows. The API
// sorts by classification first, so all Hoch cases lead the list; we request
// the API maximum and cut after the last Hoch case or after MIN_ROWS rows,
// whichever comes later (docs/plan.md, row "Heute wichtig").
export const TODAY_REQUEST_LIMIT = 100;
const MIN_ROWS = TODAY_MIN_ROWS;

export function selectTodayRows(items: RankedCaseItem[]): RankedCaseItem[] {
  return items.filter(
    (item, index) => index < MIN_ROWS || item.classification === "Hoch",
  );
}

/**
 * True only for a usable GET /dashboard/today answer. A misrouted request can
 * return an HTML page with status 200; that must show the error state, not
 * "undefined offene Fälle".
 */
export function isDashboardTodayData(value: unknown): value is DashboardTodayData {
  if (typeof value !== "object" || value === null) return false;
  const data = value as Record<string, unknown>;
  return (
    typeof data.today === "string" &&
    API_DATE.test(data.today) &&
    typeof data.total_open_cases === "number" &&
    Number.isFinite(data.total_open_cases) &&
    Array.isArray(data.items) &&
    data.items.every(isRankedCaseItem)
  );
}

// The API sends a date, not a time. The greeting is the only thing that reads
// the clock, and only the hour, in the API's time zone.
function currentHour(timeZone: string): number {
  try {
    const hour = new Intl.DateTimeFormat("de-DE", {
      hour: "numeric",
      hourCycle: "h23",
      timeZone,
    }).format(new Date());
    return Number.parseInt(hour, 10);
  } catch {
    return new Date().getHours();
  }
}

export function greetingFor(hour: number): string {
  if (hour < 11) return "Guten Morgen.";
  if (hour < 18) return "Guten Tag.";
  return "Guten Abend.";
}

function nextDateLabel(item: RankedCaseItem, today: string): string {
  if (!item.next_date || !item.next_date_kind) return "Kein Termin hinterlegt";

  const kind = DATE_KIND_LABEL[item.next_date_kind];
  const days = daysBetween(today, item.next_date);
  // A follow-up is not overdue in the same sense as a deadline or task.
  const relative =
    days === 0 ? " heute"
    : days === 1 ? " morgen"
    : days !== null && days < 0 && item.next_date_kind !== "follow_up" ? " überfällig"
    : "";

  return `${kind}${relative} · ${formatApiDate(item.next_date)}`;
}

export default function TodayPage() {
  const { user } = useAuth();
  const canUpload = user?.role === "Manager" || user?.role === "User";

  const [data, setData] = useState<DashboardTodayData | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    setData(null);
    api
      .get<unknown>("/dashboard/today", {
        params: { limit: TODAY_REQUEST_LIMIT },
      })
      .then((response) => {
        if (isDashboardTodayData(response.data)) {
          setData(response.data);
        } else {
          console.error("Ungültige Antwort von /dashboard/today:", response.data);
          setFailed(true);
        }
      })
      .catch((requestError) => {
        console.error(requestError);
        setFailed(true);
      });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (failed) {
    return <LoadError message="Heute wichtig konnte nicht geladen werden." onRetry={load} />;
  }

  if (!data) {
    return (
      <div role="status" className="p-8 text-muted xl:pl-page-gutter">
        Heute wichtig wird geladen …
      </div>
    );
  }

  const total = data.total_open_cases;
  const rows = total > 0 ? selectTodayRows(data.items) : [];
  const remaining = Math.max(total - rows.length, 0);
  const allPlanned = rows.length > 0 && data.items.every((item) => item.classification === "Geplant");

  return (
    <div className="max-w-[1260px] p-8 text-ink-soft xl:pl-page-gutter">
      <header>
        <p className="text-kicker font-semibold uppercase tracking-wide text-muted">
          Heute wichtig / Stand: {formatApiDate(data.today)}
        </p>
        <h1 className="text-[40px] font-bold leading-tight text-ink">
          {greetingFor(currentHour(data.timezone))}
        </h1>
        <p className="mt-2 text-lg text-muted">
          {total === 0
            ? "Keine offenen Fälle."
            : `${total} ${total === 1 ? "offener Fall" : "offene Fälle"}. Case Flow zeigt zuerst, wo Handlungsbedarf besteht.`}
        </p>
        {total > 0 && (
          <p className="mt-1 text-[15px] text-muted">
            Wählen Sie einen Vorgang aus oder öffnen Sie die Liste aller Fälle.
          </p>
        )}
      </header>

      <section aria-labelledby="heute-wichtig" className="mt-6">
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="heute-wichtig" className="text-[28px] font-bold text-ink">
            Heute wichtig
          </h2>
          {total > 0 && (
            <p className="text-sm font-semibold text-brand">
              {rows.length} von {total} · nach Handlungsbedarf priorisiert
            </p>
          )}
        </div>

        {total === 0 ? (
          <p className="rounded-card border border-line bg-surface p-6 text-muted">
            Keine offenen Fälle.
          </p>
        ) : (
          <>
            {allPlanned && (
              <p className="mb-3 rounded-card border border-line bg-surface-subtle px-5 py-3 text-sm text-ink-soft">
                Derzeit kein dringender Handlungsbedarf – alle offenen Fälle sind eingeplant.
              </p>
            )}
            <ol className="space-y-3">
              {rows.map((item, index) => (
                <TodayRow
                  key={item.case_id}
                  item={item}
                  today={data.today}
                  primary={index === 0}
                />
              ))}
            </ol>
          </>
        )}

        {remaining > 0 && (
          <div
            data-testid="weitere-vorgaenge"
            className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-card bg-brand-soft px-5 py-2"
          >
            <div className="flex items-center gap-4">
              <LayersIcon size={PAGE_LAYERS_ICON_SIZE} className="text-brand" />
              <div>
                <p className="text-[17px] font-semibold text-ink">
                  {remaining === 1
                    ? "1 weiterer Vorgang vorhanden"
                    : `${remaining} weitere Vorgänge vorhanden`}
                </p>
                <p className="text-sm text-ink-soft">
                  Alle {total} Vorgänge und ihre Priorisierung ansehen
                </p>
              </div>
            </div>
            <Link to="/cases" className="font-semibold text-brand hover:underline">
              Alle {total} anzeigen <span aria-hidden="true">›</span>
            </Link>
          </div>
        )}
      </section>

      {canUpload && (
        <section
          aria-labelledby="unterlagen-hinzufuegen"
          className="mt-3 flex flex-wrap items-center justify-between gap-4 rounded-card border border-line bg-surface px-6 py-4"
        >
          <div className="flex items-center gap-4">
            <FolderIcon size={PAGE_FOLDER_ICON_SIZE} className="text-brand" />
            <div>
              <h2 id="unterlagen-hinzufuegen" className="text-lg font-semibold text-ink">
                Unterlagen hinzufügen
              </h2>
              <p className="text-sm text-muted">E-Mails mit Anhängen · PDF · Word · Excel</p>
            </div>
          </div>
          <Link
            to="/documents?upload=1"
            className="flex h-[43px] items-center rounded-control bg-brand-soft px-10 font-semibold text-brand hover:bg-brand hover:text-white"
          >
            Mehrfach-Upload
          </Link>
        </section>
      )}
    </div>
  );
}

type TodayRowProps = { item: RankedCaseItem; today: string; primary: boolean };

/**
 * True while the element's text is cut off by its line clamp. Measured only
 * while `active` (the clamp is on), so the answer survives expanding the text.
 */
function useIsClamped(ref: RefObject<HTMLElement | null>, active: boolean, text: string) {
  const [clamped, setClamped] = useState(false);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    const measure = () => setClamped(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [ref, active, text]);

  return clamped;
}

function TodayRow({ item, today, primary }: TodayRowProps) {
  const titleId = useId();
  const stepId = useId();
  const stepRef = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const urgent = item.classification === "Hoch" || item.classification === "Mittel";
  const title = caseTitle(item);
  const step = item.next_step || "Nächste Maßnahme festlegen";
  const reasons = `${item.classification}: ${item.classification_reasons.join(" · ")}`;
  const stepCut = useIsClamped(stepRef, !expanded, step);

  // Real next steps run to ten lines and more; the card shows two lines of
  // title and step and one line of reasons. The full text stays in the DOM
  // and in the title attribute; "Mehr anzeigen" shows the whole step on the
  // card (only when it is cut off). It is a button outside the case link, so
  // it never opens the case.
  return (
    <li className={`grid grid-cols-[auto_1fr] items-center gap-x-5 gap-y-3 ${CARD_CLASS} px-6 py-5 md:grid-cols-[auto_minmax(0,1.1fr)_minmax(0,1fr)_auto]`}>
      <ClassificationDot classification={item.classification} className="h-3 w-3" />

      <div className="min-w-0">
        <p className="text-xs text-muted tabular-nums">{formatCaseNumber(item.case_id)}</p>
        <h3 id={titleId} title={title} className="line-clamp-2 break-words text-xl font-semibold text-ink">
          <span className="sr-only">Einstufung {item.classification}: </span>
          {title}
        </h3>
        <p
          ref={stepRef}
          id={stepId}
          title={step}
          className={`mt-1 break-words ${expanded ? "whitespace-pre-line" : "line-clamp-2"} ${urgent ? "text-brand" : "text-muted"}`}
        >
          {step}
        </p>
        {(stepCut || expanded) && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={stepId}
            onClick={() => setExpanded((open) => !open)}
            className="mt-1 text-sm font-semibold text-brand hover:underline"
          >
            {expanded ? "Weniger anzeigen" : "Mehr anzeigen"}
          </button>
        )}
      </div>

      <div className="col-start-2 min-w-0 md:col-start-auto">
        <p className="text-[15px]">{nextDateLabel(item, today)}</p>
        {item.classification_reasons.length > 0 && (
          <p title={reasons} className="mt-1 truncate text-sm text-muted">
            {reasons}
          </p>
        )}
      </div>

      <Link
        to={`/cases/${item.case_id}`}
        aria-describedby={titleId}
        className={
          primary
            ? "col-start-2 flex h-[41px] min-w-[154px] items-center justify-center justify-self-start rounded-control bg-brand px-6 font-semibold text-white hover:bg-brand/90 md:col-start-auto md:justify-self-end"
            : "col-start-2 flex h-[41px] min-w-[154px] items-center justify-center justify-self-start rounded-control bg-brand-soft px-6 font-semibold text-brand hover:bg-brand hover:text-white md:col-start-auto md:justify-self-end"
        }
      >
        Fall öffnen
      </Link>
    </li>
  );
}
