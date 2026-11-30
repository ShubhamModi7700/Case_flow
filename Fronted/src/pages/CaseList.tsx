import axios from "axios";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
} from "react";
import {
  Link,
  useSearchParams,
} from "react-router-dom";

import { api } from "../api";
import { useAuth } from "../AuthContext";
import {
  ClassificationBadge,
  DATE_KIND_LABEL,
  TODAY_MIN_ROWS,
  caseTitle,
  formatRank,
} from "../components/ranking/rankingDisplay";
import { type CaseItem, formatCaseNumber } from "../types";
import type {
  DashboardData,
  DashboardTodayData,
} from "../types/dashboard";
import {
  daysBetween,
  formatApiDate,
} from "../utils/apiDate";

// "Alle Vorgänge" (UX simulation V5.2, p. 3) on GET /cases.
//
// Rank, Einstufung, next step and next date come from the case-level ranking
// the API returns. Dates are compared with the server's Berlin date, read
// from GET /dashboard/today; the browser clock is never used.

type SortOption =
  | "priority"
  | "caseAsc"
  | "caseDesc"
  | "newest"
  | "oldest";

const SORT_OPTIONS: SortOption[] = [
  "priority",
  "caseAsc",
  "caseDesc",
  "newest",
  "oldest",
];

function readSort(value: string | null): SortOption {
  return SORT_OPTIONS.includes(value as SortOption)
    ? (value as SortOption)
    : "priority";
}

// Quick filters (docs/plan.md, "Old dashboard: what is no longer
// reachable"). Each switches one existing URL parameter.
const QUICK_FILTERS = [
  { label: "Überfällig", param: "overdue", value: "true" },
  { label: "Hohes Risiko", param: "risk", value: "High" },
  { label: "Ohne Zuständigkeit", param: "missing_owner", value: "true" },
  { label: "Maßnahme fehlt", param: "missing_next_action", value: "true" },
] as const;

export default function CaseList() {
  const [searchParams, setSearchParams] =
    useSearchParams();

  const [cases, setCases] = useState<CaseItem[]>([]);

  const { user } = useAuth();

  // Same roles as the backend's require_editor for POST /cases.
  const canCreateCase =
    user?.role === "Manager" || user?.role === "User";

  const urlSearch = searchParams.get("search") ?? "";

  const [search, setSearch] = useState(urlSearch);

  // The search field in the top bar changes ?search= while this page stays
  // mounted; keep the page's own search field in step with the URL.
  useEffect(() => {
    setSearch(urlSearch);
  }, [urlSearch]);

  const [status, setStatus] = useState(
    searchParams.get("status") ?? "",
  );

  const [risk, setRisk] = useState(
    searchParams.get("risk") ?? "",
  );

  const [sortBy, setSortBy] = useState<SortOption>(
    readSort(searchParams.get("sort")),
  );

  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterPanelId = useId();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Server date (Europe/Berlin). Null until known or if the request fails;
  // then no overdue marker and no "heute / morgen" is shown.
  const [today, setToday] = useState<string | null>(null);

  const [pendingReviews, setPendingReviews] = useState(0);

  useEffect(() => {
    let active = true;

    api
      .get<DashboardTodayData>("/dashboard/today", {
        params: { limit: 1 },
      })
      .then((response) => {
        if (active) setToday(response.data.today);
      })
      .catch((requestError: unknown) => {
        console.error(
          "Serverdatum konnte nicht geladen werden:",
          requestError,
        );
      });

    api
      .get<DashboardData>("/dashboard/summary")
      .then((response) => {
        if (!active) return;
        setPendingReviews(
          (response.data.pending_ai_suggestions ?? 0) +
            (response.data.pending_management_summaries ?? 0),
        );
      })
      .catch((requestError: unknown) => {
        console.error(
          "Vorschläge zur Prüfung konnten nicht geladen werden:",
          requestError,
        );
      });

    return () => {
      active = false;
    };
  }, []);

  const loadCases = useCallback(async () => {
    try {
      setLoading(true);
      setError("");

      const response = await api.get<CaseItem[]>(
        "/cases/",
        {
          params: {
            search:
              searchParams.get("search") ||
              undefined,

            status:
              searchParams.get("status") ||
              undefined,

            status_group:
              searchParams.get("status_group") ||
              undefined,

            risk:
              searchParams.get("risk") ||
              undefined,

            overdue:
              searchParams.get("overdue") ===
                "true" || undefined,

            upcoming:
              searchParams.get("upcoming") ===
                "true" || undefined,

            missing_owner:
              searchParams.get("missing_owner") ===
                "true" || undefined,

            missing_next_action:
              searchParams.get(
                "missing_next_action",
              ) === "true" || undefined,
          },
        },
      );

      setCases(response.data);
    } catch (requestError: unknown) {
      console.error(
        "Fälle konnten nicht geladen werden:",
        requestError,
      );

      if (axios.isAxiosError(requestError)) {
        const statusCode =
          requestError.response?.status;

        const detail =
          requestError.response?.data?.detail;

        if (typeof detail === "string") {
          setError(detail);
        } else if (statusCode === 401) {
          setError(
            "Ihre Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.",
          );
        } else if (statusCode) {
          setError(
            `Fälle konnten nicht geladen werden. Serverstatus: ${statusCode}.`,
          );
        } else {
          setError(
            "Das Backend konnte nicht erreicht werden.",
          );
        }
      } else {
        setError(
          "Fälle konnten nicht geladen werden.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, [searchParams]);

  useEffect(() => {
    void loadCases();
  }, [loadCases]);

  const sortedCases = useMemo(() => {
    const result = [...cases];

    switch (sortBy) {
      case "caseAsc":
        return result.sort(
          (firstCase, secondCase) =>
            firstCase.id - secondCase.id,
        );

      case "caseDesc":
        return result.sort(
          (firstCase, secondCase) =>
            secondCase.id - firstCase.id,
        );

      case "newest":
        return result.sort(
          (firstCase, secondCase) =>
            getDateValue(secondCase.created_at) -
            getDateValue(firstCase.created_at),
        );

      case "oldest":
        return result.sort(
          (firstCase, secondCase) =>
            getDateValue(firstCase.created_at) -
            getDateValue(secondCase.created_at),
        );

      case "priority":
      default:
        // The API already sends this order; ranked cases by rank, cases
        // without a rank (closed) last in the API's order. Array sort is
        // stable, so equal keys keep the API order.
        return result.sort(
          (firstCase, secondCase) =>
            rankKey(firstCase) - rankKey(secondCase),
        );
    }
  }, [cases, sortBy]);

  function handleSearch(
    event: React.FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();

    const next = new URLSearchParams(
      searchParams,
    );

    search
      ? next.set("search", search)
      : next.delete("search");

    status
      ? next.set("status", status)
      : next.delete("status");

    risk
      ? next.set("risk", risk)
      : next.delete("risk");

    sortBy !== "priority"
      ? next.set("sort", sortBy)
      : next.delete("sort");

    next.delete("status_group");

    setSearchParams(next);
  }

  function handleSortChange(
    event: React.ChangeEvent<HTMLSelectElement>,
  ) {
    const nextSort = readSort(event.target.value);

    setSortBy(nextSort);

    const next = new URLSearchParams(
      searchParams,
    );

    if (nextSort === "priority") {
      next.delete("sort");
    } else {
      next.set("sort", nextSort);
    }

    setSearchParams(next);
  }

  function setCaseGroup(group: "" | "open" | "completed") {
    const next = new URLSearchParams(searchParams);

    if (group) {
      next.set("status_group", group);
      next.delete("status");
    } else {
      next.delete("status_group");
    }

    next.delete("overdue");
    next.delete("upcoming");
    next.delete("missing_owner");
    next.delete("missing_next_action");

    setStatus("");
    setSearchParams(next);
  }

  function toggleQuickFilter(
    param: string,
    value: string,
  ) {
    const next = new URLSearchParams(searchParams);
    const active = next.get(param) === value;

    if (active) {
      next.delete(param);
    } else {
      next.set(param, value);
    }

    if (param === "risk") {
      setRisk(active ? "" : value);
    }

    setSearchParams(next);
  }

  function clearFilters() {
    setSearch("");
    setStatus("");
    setRisk("");
    setSortBy("priority");
    setSearchParams({});
  }

  const activeFilter =
    getActiveFilterLabels(searchParams).join(" · ");

  const activeFilterCount = countActiveFilters(searchParams);

  const groupButton = (selected: boolean) =>
    `rounded-nav px-4 py-2 text-sm font-semibold ${
      selected
        ? "bg-brand text-white"
        : "text-ink-soft hover:bg-brand-soft"
    }`;

  const controlClass =
    "rounded-control border border-line bg-surface px-4 py-2.5 text-ink-soft";

  return (
    <div className="max-w-[1260px] p-8 text-ink-soft xl:pl-page-gutter">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-6">
        <div>
          <p className="text-kicker font-semibold uppercase tracking-wide text-muted">
            Meine Fälle / Gesamtübersicht
          </p>

          <h1 className="text-page-title font-bold leading-tight text-ink">
            {!loading && !error
              ? `Alle ${sortedCases.length} Vorgänge`
              : "Alle Vorgänge"}
          </h1>

          {!loading && !error && (
            // Text of the simulation (p. 3); the number of cases is in
            // the heading. The order note only for the priority sort.
            <p className="mt-2 text-base text-muted">
              {sortBy === "priority"
                ? "Erst die Auswahl öffnet eine Fallübersicht. Reihenfolge nach Handlungsbedarf."
                : "Erst die Auswahl öffnet eine Fallübersicht."}
            </p>
          )}
        </div>

        {canCreateCase && (
          <Link
            to="/cases/new"
            className="shrink-0 rounded-control bg-brand px-5 py-3 text-sm font-semibold text-white hover:bg-brand/90"
          >
            + Fall anlegen
          </Link>
        )}
      </header>

      {pendingReviews > 0 && (
        <p className="mb-4 text-sm text-ink-soft">
          <strong className="text-ink">
            {pendingReviews}
          </strong>{" "}
          {pendingReviews === 1
            ? "Vorschlag"
            : "Vorschläge"}{" "}
          zur Prüfung (KI-Vorschläge und
          Management-Zusammenfassungen)
        </p>
      )}

      {/* The default view is the list only (simulation p. 3). Group, quick
          filters, search, status, risk and sort sit behind "Filter"; the
          handlers and URL parameters are the same as before. */}
      <div className="mb-4 flex justify-end">
        <button
          type="button"
          aria-expanded={filtersOpen}
          aria-controls={filterPanelId}
          onClick={() => setFiltersOpen((open) => !open)}
          className="rounded-control border border-line bg-brand-soft px-5 py-2.5 text-sm font-semibold text-brand"
        >
          {activeFilterCount > 0
            ? `Filter (${activeFilterCount})`
            : "Filter"}
        </button>
      </div>

      <div
        id={filterPanelId}
        hidden={!filtersOpen}
        className="mb-4 space-y-3 rounded-card border border-line bg-surface p-4"
      >
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-control border border-line bg-surface p-1">
            <button
              type="button"
              onClick={() => setCaseGroup("")}
              className={groupButton(
                !searchParams.get("status_group"),
              )}
            >
              Alle
            </button>
            <button
              type="button"
              onClick={() => setCaseGroup("open")}
              className={groupButton(
                searchParams.get("status_group") === "open",
              )}
            >
              Offen
            </button>
            <button
              type="button"
              onClick={() => setCaseGroup("completed")}
              className={groupButton(
                searchParams.get("status_group") ===
                  "completed",
              )}
            >
              Abgeschlossen
            </button>
          </div>

          <div
            role="group"
            aria-label="Schnellfilter"
            className="flex flex-wrap gap-2"
          >
            {QUICK_FILTERS.map((chip) => {
              const pressed =
                searchParams.get(chip.param) === chip.value;

              return (
                <button
                  key={chip.param}
                  type="button"
                  aria-pressed={pressed}
                  onClick={() =>
                    toggleQuickFilter(chip.param, chip.value)
                  }
                  className={`rounded-full border px-4 py-1.5 text-sm font-semibold ${
                    pressed
                      ? "border-brand bg-brand text-white"
                      : "border-line bg-surface text-ink-soft hover:bg-brand-soft"
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>
        </div>

        <form onSubmit={handleSearch} className="space-y-3">
          <div className="flex flex-wrap gap-3">
            <input
              value={search}
              onChange={(event) =>
                setSearch(event.target.value)
              }
              aria-label="Vorgänge durchsuchen"
              placeholder="Fallnummer, Titel, Unternehmen, Kontakt oder Verantwortliche Person"
              className={`min-w-0 flex-1 basis-72 ${controlClass}`}
            />

            <button
              type="submit"
              disabled={loading}
              className="rounded-control bg-brand px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {loading ? "Lädt..." : "Suchen"}
            </button>
          </div>

          <div className="flex flex-wrap gap-3">
            <select
              value={status}
              onChange={(event) =>
                setStatus(event.target.value)
              }
              aria-label="Status"
              className={controlClass}
            >
              <option value="">Alle Status</option>
              <option value="New">Neu</option>
              <option value="Under Review">
                In Prüfung
              </option>
              <option value="In Progress">
                In Bearbeitung
              </option>
              <option value="Waiting">
                Wartend
              </option>
              <option value="Completed">
                Abgeschlossen
              </option>
              <option value="Critical">
                Kritisch
              </option>
            </select>

            <select
              value={risk}
              onChange={(event) =>
                setRisk(event.target.value)
              }
              aria-label="Risiko"
              className={controlClass}
            >
              <option value="">Alle Risiken</option>
              <option value="Low">Niedrig</option>
              <option value="Medium">Mittel</option>
              <option value="High">Hoch</option>
            </select>

            <select
              value={sortBy}
              onChange={handleSortChange}
              className={controlClass}
              aria-label="Sortierung"
            >
              <option value="priority">
                Priorität
              </option>

              <option value="caseAsc">
                Fallnummer aufsteigend
              </option>

              <option value="caseDesc">
                Fallnummer absteigend
              </option>

              <option value="newest">
                Neueste zuerst
              </option>

              <option value="oldest">
                Älteste zuerst
              </option>
            </select>

            <button
              type="button"
              onClick={clearFilters}
              className="rounded-control border border-line px-5 py-2.5 text-sm font-semibold text-ink-soft hover:bg-brand-soft"
            >
              Zurücksetzen
            </button>
          </div>
        </form>
      </div>

      {activeFilter && (
        <div className="mb-4 flex items-center justify-between gap-4 rounded-control border border-brand/30 bg-brand-soft px-4 py-3 text-sm text-brand">
          <span>
            Aktiver Management-Filter:{" "}
            <strong>{activeFilter}</strong>
          </span>

          <button
            type="button"
            onClick={clearFilters}
            className="shrink-0 font-semibold hover:underline"
          >
            Filter entfernen
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mb-5 rounded-card border border-danger/30 bg-danger-soft p-4 text-danger"
        >
          {error}
        </div>
      )}

      {loading ? (
        <p className="p-6 text-muted">
          Fälle werden geladen...
        </p>
      ) : sortedCases.length === 0 ? (
        <div className="rounded-card border border-line bg-surface p-10 text-center">
          <p className="font-medium text-ink-soft">
            Keine Fälle gefunden
          </p>
        </div>
      ) : (
        <div className="border-t border-line pt-2">
        <table className="w-full table-fixed border-separate border-spacing-y-1">
          <thead className="text-left text-xs font-semibold uppercase tracking-wide text-muted">
            <tr>
              <th scope="col" className="w-16 px-4 py-2">
                Rang
              </th>
              <th scope="col" className="px-4 py-2">
                Vorgang
              </th>
              <th scope="col" className="w-[32%] px-4 py-2">
                Nächster Schritt / Termin
              </th>
              <th scope="col" className="w-32 px-4 py-2">
                Einstufung
              </th>
              <th scope="col" className="hidden w-24 xl:table-cell">
                <span className="sr-only">Öffnen</span>
              </th>
            </tr>
          </thead>

          <tbody>
            {sortedCases.map((caseItem) => (
              <CaseRow
                key={caseItem.id}
                caseItem={caseItem}
                today={today}
              />
            ))}
          </tbody>
        </table>
        </div>
      )}
    </div>
  );
}

function CaseRow({
  caseItem,
  today,
}: {
  caseItem: CaseItem;
  today: string | null;
}) {
  const ranked = typeof caseItem.rank === "number";
  const overdue = isOverdue(caseItem, today);
  const relative = relativeDate(caseItem, today);
  const href = `/cases/${caseItem.id}`;
  const title = caseTitle(caseItem);
  const step = caseItem.next_step || "Nächste Maßnahme festlegen";
  const emphasised = isOnTodayPage(caseItem);
  // Simulation p. 3: only the row ranked 01 has a frame and a brand bar
  // on the left; the other rows are white without a border.
  const top = caseItem.rank === 1;
  const cell = `bg-surface px-4 py-2 align-middle ${top ? "border-y border-line" : ""}`;
  const lastCell = top ? "border-r border-line" : "";

  return (
    <tr
      className="text-sm"
      data-emphasis={emphasised ? "true" : "false"}
      data-top={top ? "true" : undefined}
    >
      <td
        className={`${cell} rounded-l-control font-semibold tabular-nums ${
          top ? "border-l-4 border-l-brand" : ""
        } ${emphasised ? "text-brand" : "text-muted"}`}
      >
        {ranked ? formatRank(caseItem.rank as number) : "–"}
      </td>

      {/* One line per piece of text, cut with an ellipsis; the full title
          and next step are in the title attribute. The case number opens
          the date line, so a row has two lines as on p. 3. */}
      <td className={cell}>
        <Link
          to={href}
          title={title}
          className={`block truncate text-base text-ink hover:underline ${
            emphasised ? "font-semibold" : "font-normal"
          }`}
        >
          {title}
        </Link>
        <p className="mt-0.5 truncate text-[11px] text-muted">
          <span className="tabular-nums">
            {formatCaseNumber(caseItem.id)}
          </span>
          {" · "}
          {dateLine(caseItem, ranked)}
        </p>
      </td>

      <td className={`${cell} text-ink-soft`}>
        {ranked ? (
          <div className="flex min-w-0 items-baseline">
            <span title={step} className="min-w-0 truncate">
              {step}
            </span>
            {(relative || overdue) && (
              <span className="shrink-0 whitespace-pre">
                {relative && ` · ${relative}`}
                {overdue && (
                  <>
                    {" · "}
                    <span className="font-semibold text-danger">
                      überfällig
                    </span>
                  </>
                )}
              </span>
            )}
          </div>
        ) : caseItem.status === "Completed" ? (
          "Keine – Fall abgeschlossen"
        ) : (
          "–"
        )}
      </td>

      <td className={`${cell} ${ranked ? "" : `rounded-r-control ${lastCell} xl:rounded-none xl:border-r-0`}`}>
        {caseItem.classification ? (
          <ClassificationBadge
            classification={caseItem.classification}
          />
        ) : (
          <span className="text-muted">–</span>
        )}
      </td>

      <td
        className={`${cell} hidden rounded-r-control ${lastCell} text-right xl:table-cell`}
      >
        <Link
          to={href}
          tabIndex={-1}
          aria-hidden="true"
          className="font-semibold text-brand hover:underline"
        >
          Öffnen ›
        </Link>
      </td>
    </tr>
  );
}

function dateLine(caseItem: CaseItem, ranked: boolean): string {
  if (!ranked) {
    if (caseItem.is_archived) return "Fall archiviert";
    if (caseItem.status === "Completed") return "Fall abgeschlossen";
    return "Kein Rang";
  }

  if (!caseItem.next_date || !caseItem.next_date_kind) {
    return "Kein Termin hinterlegt";
  }

  // "Frist am 19.11.2026", "Wiedervorlage am 24.11.2026" (simulation p. 3).
  return `${DATE_KIND_LABEL[caseItem.next_date_kind]} am ${formatApiDate(caseItem.next_date)}`;
}

// The rows Heute wichtig shows (rank 1 to 3 and every Hoch case, see
// selectTodayRows) get a brand rank and a bold title, as rows 01-03 on
// p. 3. Display only; the order is unchanged.
function isOnTodayPage(caseItem: CaseItem): boolean {
  return (
    typeof caseItem.rank === "number" &&
    (caseItem.rank <= TODAY_MIN_ROWS || caseItem.classification === "Hoch")
  );
}

// "Frist heute" / "Aufgabe morgen" as in the simulation; needs the server date.
function relativeDate(
  caseItem: CaseItem,
  today: string | null,
): string {
  if (!today || !caseItem.next_date || !caseItem.next_date_kind) {
    return "";
  }

  const days = daysBetween(today, caseItem.next_date);
  const kind = DATE_KIND_LABEL[caseItem.next_date_kind];

  if (days === 0) return `${kind} heute`;
  if (days === 1) return `${kind} morgen`;
  return "";
}

function rankKey(caseItem: CaseItem): number {
  return typeof caseItem.rank === "number"
    ? caseItem.rank
    : Number.POSITIVE_INFINITY;
}

function getActiveFilterLabels(
  params: URLSearchParams,
): string[] {
  const labels: string[] = [];

  if (params.get("overdue") === "true") {
    labels.push("Überfällige Fristen");
  }

  if (params.get("upcoming") === "true") {
    labels.push("Anstehende Fristen");
  }

  if (
    params.get("missing_owner") === "true"
  ) {
    labels.push("Ohne verantwortliche Person");
  }

  if (
    params.get("missing_next_action") ===
    "true"
  ) {
    labels.push("Ohne nächste Maßnahme");
  }

  if (
    params.get("status_group") === "open"
  ) {
    labels.push("Offene Fälle");
  }

  if (
    params.get("status_group") === "completed"
  ) {
    labels.push("Abgeschlossene Fälle");
  }

  if (params.get("risk") === "High") {
    labels.push("Hohes Risiko");
  }

  if (params.get("risk") === "Medium") {
    labels.push("Mittleres Risiko");
  }

  if (params.get("risk") === "Low") {
    labels.push("Niedriges Risiko");
  }

  // The search box is behind "Filter"; the banner shows the term instead.
  const search = params.get("search");
  if (search) {
    labels.push(`Suche: „${search}“`);
  }

  return labels;
}

// Every parameter that narrows or reorders the list counts once ("risk" is
// set by both the chip and the select, but is one filter).
const FILTER_PARAMS = [
  "search",
  "status",
  "status_group",
  "risk",
  "overdue",
  "upcoming",
  "missing_owner",
  "missing_next_action",
  "sort",
] as const;

function countActiveFilters(params: URLSearchParams): number {
  return FILTER_PARAMS.filter((param) => Boolean(params.get(param))).length;
}

// Overdue against the server's Berlin date (API date strings compare
// lexically). A follow-up date in the past is not overdue, as on Heute
// wichtig. Without the server date nothing is marked.
function isOverdue(
  caseItem: Pick<
    CaseItem,
    "status" | "primary_deadline" | "next_date" | "next_date_kind"
  >,
  today: string | null,
): boolean {
  if (!today || caseItem.status === "Completed") {
    return false;
  }

  if (
    caseItem.primary_deadline &&
    caseItem.primary_deadline < today
  ) {
    return true;
  }

  return Boolean(
    caseItem.next_date &&
      caseItem.next_date_kind &&
      caseItem.next_date_kind !== "follow_up" &&
      caseItem.next_date < today,
  );
}

function getDateValue(
  value: string | null | undefined,
): number {
  if (!value) {
    return 0;
  }

  const timestamp = new Date(value).getTime();

  return Number.isNaN(timestamp)
    ? 0
    : timestamp;
}
