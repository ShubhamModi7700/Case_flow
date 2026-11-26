import { useCallback, useEffect, useId, useState } from "react";
import { Link } from "react-router-dom";

import { api } from "../api";
import {
  CARD_CLASS,
  ClassificationLabel,
  DATE_KIND_LABEL,
  LoadError,
  caseTitle,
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
// Left out on purpose: the simulation's "Eine unbestätigte Frist wird nicht als
// gesichert dargestellt" - the data has no "confirmed deadline" status
// (docs/plan.md).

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
      .get<DashboardWeekData>("/dashboard/week")
      .then((response) => setData(response.data))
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
      <div role="status" className="p-8 text-muted">
        Diese Woche wird geladen …
      </div>
    );
  }

  const firstDay = addDays(data.today, 1);
  const groups = normaliseWeekGroups(data.groups);

  return (
    <div className="mx-auto max-w-[1260px] p-8 text-ink-soft">
      <header>
        <h1 className="text-page-title font-bold leading-tight text-ink">Nächste 7 Tage</h1>
        {firstDay && (
          <p className="mt-2 text-lg text-muted">Vorschau ab {formatApiDate(firstDay)}</p>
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
        <div className="mt-8 space-y-8">
          {groups.map((group) => (
            <WeekGroup key={group.day} group={group} />
          ))}
        </div>
      )}
    </div>
  );
}

function WeekGroup({ group }: { group: DashboardWeekGroup }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="mb-3 text-xl font-bold text-ink">
        {formatApiDate(group.day)}
      </h2>
      <ol className="space-y-3">
        {group.items.map((item) => (
          <WeekCard key={item.case_id} item={item} />
        ))}
      </ol>
    </section>
  );
}

function WeekCard({ item }: { item: DashboardWeekItem }) {
  return (
    <li className={`flex flex-wrap items-center justify-between gap-4 ${CARD_CLASS} px-6 py-5`}>
      <div className="min-w-0">
        <p className="text-xs text-muted tabular-nums">{formatCaseNumber(item.case_id)}</p>
        <h3 className="text-lg font-semibold text-ink">
          <Link to={`/cases/${item.case_id}`} className="hover:text-brand hover:underline">
            {caseTitle(item)}
          </Link>
        </h3>
        <p className="mt-1 text-muted">
          {DATE_KIND_LABEL[item.entry_kind]} · {item.entry_step}
        </p>
      </div>
      <ClassificationLabel classification={item.classification} />
    </li>
  );
}
