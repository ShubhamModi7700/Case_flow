import { useCallback, useEffect, useId, useState } from "react";
import { Link } from "react-router-dom";

import { api } from "../api";
import {
  API_DATE,
  CARD_CLASS,
  ClassificationBadge,
  DATE_KIND_LABEL,
  DeadlineLine,
  LoadError,
  caseTitle,
  isOptionalRankingDeadline,
  isRankedCaseItem,
} from "../components/ranking/rankingDisplay";
import type {
  DashboardWeekData,
  DashboardWeekGroup,
  DashboardWeekItem,
} from "../types/dashboard";
import { formatCaseNumber } from "../types";
import { addDays, formatApiDate } from "../utils/apiDate";

// "Diese Woche" (UX simulation V5.2, p. 2) on GET /dashboard/week.
//
// The API lists the cases with a relevant date from today+1 to today+7, each
// once under its earliest date in that window. The window start is derived
// from the API's `today`, never from the browser clock.
//
// A deadline counts with its preparation start and its due date (step 25,
// part 2). Each card shows the deadline it is listed under, or else the case's
// deciding deadline, with "unbestätigt" for a suggested one.

export const UNCONFIRMED_NOTE = "Eine unbestätigte Frist wird nicht als gesichert dargestellt.";

function isWeekItem(value: unknown): value is DashboardWeekItem {
  if (!isRankedCaseItem(value)) return false;
  const item = value as unknown as Record<string, unknown>;
  return (
    typeof item.entry_kind === "string" &&
    Object.prototype.hasOwnProperty.call(DATE_KIND_LABEL, item.entry_kind) &&
    typeof item.entry_step === "string" &&
    isOptionalRankingDeadline(item.entry_deadline)
  );
}

/**
 * True only for a usable GET /dashboard/week answer. A misrouted request can
 * return an HTML page with status 200; that must show the error state, not
 * broken cards.
 */
export function isDashboardWeekData(value: unknown): value is DashboardWeekData {
  if (typeof value !== "object" || value === null) return false;
  const data = value as Record<string, unknown>;
  return (
    typeof data.today === "string" &&
    API_DATE.test(data.today) &&
    Array.isArray(data.groups) &&
    data.groups.every((group: unknown) => {
      if (typeof group !== "object" || group === null) return false;
      const { day, items } = group as Record<string, unknown>;
      return (
        typeof day === "string" &&
        API_DATE.test(day) &&
        Array.isArray(items) &&
        items.every(isWeekItem)
      );
    })
  );
}

/** Groups in date order, every case once (under its first date), no empty groups. */
export function normaliseWeekGroups(groups: DashboardWeekGroup[]): DashboardWeekGroup[] {
  const seen = new Set<number>();
  return [...groups]
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
    .map((group) => ({
      day: group.day,
      items: group.items.filter((item) => {
        if (seen.has(item.case_id)) return false;
        seen.add(item.case_id);
        return true;
      }),
    }))
    .filter((group) => group.items.length > 0);
}

export default function WeekPage() {
  const [data, setData] = useState<DashboardWeekData | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    setData(null);
    api
      .get<unknown>("/dashboard/week")
      .then((response) => {
        if (isDashboardWeekData(response.data)) {
          setData(response.data);
        } else {
          console.error("Ungültige Antwort von /dashboard/week:", response.data);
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
    return <LoadError message="Diese Woche konnte nicht geladen werden." onRetry={load} />;
  }

  if (!data) {
    return (
      <div role="status" className="p-8 text-muted xl:px-page-gutter">
        Diese Woche wird geladen …
      </div>
    );
  }

  const firstDay = addDays(data.today, 1);
  const groups = normaliseWeekGroups(data.groups);

  return (
    <div className="p-8 text-ink-soft xl:px-page-gutter">
      <header>
        <p className="text-kicker font-semibold uppercase tracking-wide text-muted">
          Diese Woche / Stand: {formatApiDate(data.today)}
        </p>
        <h1 className="text-page-title font-bold leading-tight text-ink">Nächste 7 Tage</h1>
        {firstDay && (
          <p className="mt-2 text-lg text-muted">
            Vorschau ab {formatApiDate(firstDay)} · nicht identisch mit der Gesamtliste
          </p>
        )}
      </header>

      {groups.length === 0 ? (
        <div className={`mt-8 ${CARD_CLASS} p-6`}>
          <p>Keine Termine in den nächsten 7 Tagen.</p>
          <Link to="/" className="mt-2 inline-block font-semibold text-brand hover:underline">
            Zu Heute wichtig <span aria-hidden="true">›</span>
          </Link>
        </div>
      ) : (
        <div className="mt-8 space-y-4">
          {groups.map((group) => (
            <WeekGroup key={group.day} group={group} />
          ))}
        </div>
      )}

      {/* p. 2: below the cards. */}
      <p className="mt-8 text-[15px] text-muted">{UNCONFIRMED_NOTE}</p>
    </div>
  );
}

// As on p. 2, each card carries its date in a box on the left; the date
// heading of the group is kept for screen readers only.
function WeekGroup({ group }: { group: DashboardWeekGroup }) {
  const headingId = useId();
  const day = formatApiDate(group.day);
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="sr-only">
        {day}
      </h2>
      <ol className="space-y-4">
        {group.items.map((item) => (
          <WeekCard key={item.case_id} item={item} day={day} />
        ))}
      </ol>
    </section>
  );
}

function WeekCard({ item, day }: { item: DashboardWeekItem; day: string }) {
  const title = caseTitle(item);
  const step = `${DATE_KIND_LABEL[item.entry_kind]} · ${item.entry_step}`;
  const deadline = item.entry_deadline ?? item.deadline ?? null;

  // Long titles and steps are cut after two lines, as on Heute wichtig; the
  // full text stays in the DOM and in the title attribute.
  return (
    <li className={`flex flex-wrap items-center gap-x-9 gap-y-4 ${CARD_CLASS} px-5 py-6`}>
      <span
        aria-hidden="true"
        data-testid="week-date"
        className="flex h-[63px] w-[161px] shrink-0 items-center justify-center rounded-control bg-brand-soft font-semibold text-brand tabular-nums"
      >
        {day}
      </span>
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-xs text-muted tabular-nums">{formatCaseNumber(item.case_id)}</p>
        <h3 title={title} className="line-clamp-2 break-words text-[22px] text-ink">
          <Link to={`/cases/${item.case_id}`} className="hover:text-brand hover:underline">
            {title}
          </Link>
        </h3>
        <p title={step} className="mt-1 line-clamp-2 break-words text-[17px] text-muted">
          {step}
        </p>
        {deadline && <DeadlineLine deadline={deadline} className="mt-1 text-[15px] text-muted" />}
      </div>
      {/* p. 2: a wide filled box at the right, 263 x 45 px. */}
      <ClassificationBadge
        classification={item.classification}
        sizeClassName="h-[45px] min-w-[160px] items-center justify-center px-6 text-[15px] xl:w-[263px]"
      />
    </li>
  );
}
