import { useCallback, useEffect, useState } from "react";

import { api } from "../../api";
import { type CaseDeadline, DEADLINE_TYPES, type DeadlineType } from "../../types";
import { formatApiDate, formatApiWeekdayDate } from "../../utils/apiDate";
import { getApiErrorMessage } from "./TaskEntry";
import { Pill, TodoItemCard } from "./TodoItemCard";

// "Fristen" in Was ist zu tun? (step 25, part 1; docs/plan.md "Several
// deadlines per case"). Every deadline of the case with its type and
// preparation start. A suggested deadline is shown with "unbestätigt"; it is
// never hidden. Only Managers with edit rights change deadlines.

const OPEN = new Set(["suggested", "confirmed"]);

const secondaryButton =
  "rounded-control border border-line px-3 py-1.5 text-sm font-medium text-ink-soft hover:bg-surface-subtle disabled:opacity-50";

export const UNCONFIRMED_LABEL = "unbestätigt";

type Draft = {
  due_date: string;
  deadline_type: DeadlineType;
  description: string;
  /** Empty: the default lead of the type. */
  preparation_lead_days: string;
};

function draftPayload(draft: Draft) {
  return {
    due_date: draft.due_date,
    deadline_type: draft.deadline_type,
    description: draft.description.trim() || null,
    preparation_lead_days:
      draft.preparation_lead_days.trim() === "" ? null : Number(draft.preparation_lead_days),
  };
}

function describe(deadline: CaseDeadline): string {
  return `${deadline.deadline_type} am ${formatApiDate(deadline.due_date)}`;
}

/** Calendar day of a timestamp in Europe/Berlin, e.g. "16.11.2026". */
function formatTimestampDate(value: string | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString("de-DE", {
    timeZone: "Europe/Berlin",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function DeadlineSource({ deadline }: { deadline: CaseDeadline }) {
  if (deadline.source_document_id !== null || deadline.source_passage) {
    const file = deadline.source_file_name ?? "Dokument nicht mehr vorhanden";
    const where = deadline.source_page !== null ? `${file}, S. ${deadline.source_page}` : file;
    return (
      <span className="min-w-0 break-words text-ink-soft">
        {where}
        {deadline.source_passage && <> · „{deadline.source_passage}“</>}
      </span>
    );
  }
  if (deadline.created_by_name) {
    return <span className="text-ink-soft">Von Hand erfasst von {deadline.created_by_name}</span>;
  }
  return <span className="text-ink-soft">Aus bisheriger Hauptfrist übernommen</span>;
}

function DeadlineFields({
  draft,
  setDraft,
}: {
  draft: Draft;
  setDraft: (draft: Draft) => void;
}) {
  return (
    <>
      <label className="text-sm font-medium">
        Datum
        <input
          className="input mt-1"
          type="date"
          required
          value={draft.due_date}
          onChange={(event) => setDraft({ ...draft, due_date: event.target.value })}
        />
      </label>
      <label className="text-sm font-medium">
        Art
        <select
          className="input mt-1"
          value={draft.deadline_type}
          // A new type brings its own default lead.
          onChange={(event) =>
            setDraft({ ...draft, deadline_type: event.target.value as DeadlineType, preparation_lead_days: "" })
          }
        >
          {DEADLINE_TYPES.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
      </label>
      <label className="text-sm font-medium">
        Beschreibung
        <input
          className="input mt-1"
          maxLength={500}
          value={draft.description}
          onChange={(event) => setDraft({ ...draft, description: event.target.value })}
        />
      </label>
      <label className="text-sm font-medium">
        Vorbereitung (Arbeitstage vorher)
        <input
          className="input mt-1"
          type="number"
          min={0}
          max={60}
          placeholder="Standard der Fristart"
          value={draft.preparation_lead_days}
          onChange={(event) => setDraft({ ...draft, preparation_lead_days: event.target.value })}
        />
      </label>
    </>
  );
}

function DeadlineEntry({
  deadline,
  today,
  canChange,
  onChanged,
}: {
  deadline: CaseDeadline;
  today: string | null;
  canChange: boolean;
  onChanged: () => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  const open = OPEN.has(deadline.status);
  const suggested = deadline.status === "suggested";
  const overdue = Boolean(open && today && deadline.due_date < today);
  const confirmedOn = formatTimestampDate(deadline.confirmed_at);
  const closedOn = formatTimestampDate(deadline.closed_at);

  async function run(request: () => Promise<unknown>, fallback: string): Promise<void> {
    try {
      setWorking(true);
      setError("");
      await request();
      setDraft(null);
      onChanged();
    } catch (requestError: unknown) {
      setError(getApiErrorMessage(requestError, fallback));
    } finally {
      setWorking(false);
    }
  }

  function act(action: "confirm" | "reject" | "done", fallback: string): void {
    if (
      action === "reject" &&
      !window.confirm(`Möchten Sie die Frist „${describe(deadline)}“ wirklich verwerfen?`)
    ) {
      return;
    }
    void run(() => api.post(`/deadlines/${deadline.id}/${action}`), fallback);
  }

  function beginEdit() {
    setError("");
    setDraft({
      due_date: deadline.due_date,
      deadline_type: deadline.deadline_type,
      description: deadline.description ?? "",
      preparation_lead_days: String(deadline.preparation_lead_days),
    });
  }

  return (
    <TodoItemCard
      title={`${formatApiDate(deadline.due_date)} · ${deadline.deadline_type}`}
      muted={!open}
      badge={
        <>
          {suggested && <Pill className="bg-warning-soft text-warning">{UNCONFIRMED_LABEL}</Pill>}
          {deadline.status === "done" && <Pill className="bg-success-soft text-success">Erledigt</Pill>}
          {deadline.status === "rejected" && <Pill className="bg-surface-muted text-ink-soft">Verworfen</Pill>}
        </>
      }
      reasoning={deadline.description?.trim() || undefined}
      source={<DeadlineSource deadline={deadline} />}
    >
      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-soft">
        {overdue && (
          <span className="font-semibold text-danger">
            überfällig seit {formatApiDate(deadline.due_date)}
          </span>
        )}
        <span>
          Vorbereitung ab {formatApiWeekdayDate(deadline.preparation_start)} (
          {deadline.preparation_lead_days} Arbeitstage)
        </span>
        {suggested && <span>Aus einem Dokument erkannt – noch nicht bestätigt</span>}
        {!suggested && confirmedOn && (
          <span>
            Bestätigt{deadline.confirmed_by_name ? ` von ${deadline.confirmed_by_name}` : ""} am {confirmedOn}
          </span>
        )}
        {!open && closedOn && (
          <span>
            {deadline.status === "done" ? "Erledigt" : "Verworfen"}
            {deadline.closed_by_name ? ` von ${deadline.closed_by_name}` : ""} am {closedOn}
          </span>
        )}
      </p>

      {error && (
        <p role="alert" className="mt-3 rounded-control border border-danger bg-danger-soft p-3 text-sm text-danger">
          {error}
        </p>
      )}

      {canChange && open && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {suggested && (
            <button
              type="button"
              disabled={working}
              onClick={() => act("confirm", "Die Frist konnte nicht bestätigt werden.")}
              className="rounded-control bg-brand px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              Bestätigen
            </button>
          )}
          <button
            type="button"
            disabled={working}
            onClick={() => (draft ? setDraft(null) : beginEdit())}
            className={secondaryButton}
          >
            {draft ? "Abbrechen" : "Bearbeiten"}
          </button>
          <button
            type="button"
            disabled={working}
            onClick={() => act("done", "Die Frist konnte nicht als erledigt markiert werden.")}
            className={secondaryButton}
          >
            Als erledigt markieren
          </button>
          <button
            type="button"
            disabled={working}
            onClick={() => act("reject", "Die Frist konnte nicht verworfen werden.")}
            className="rounded-control border border-danger px-3 py-1.5 text-sm font-medium text-danger hover:bg-danger-soft disabled:opacity-50"
          >
            Verwerfen
          </button>
        </div>
      )}

      {canChange && open && draft && (
        <form
          aria-label="Frist bearbeiten"
          className="mt-4 grid gap-3 rounded-control border border-line bg-surface-subtle p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void run(
              () => api.patch(`/deadlines/${deadline.id}`, draftPayload(draft)),
              "Die Frist konnte nicht gespeichert werden.",
            );
          }}
        >
          <DeadlineFields draft={draft} setDraft={setDraft} />
          <button
            className="rounded-control bg-ink px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            disabled={working}
            type="submit"
          >
            {working ? "Speichern…" : "Änderungen speichern"}
          </button>
        </form>
      )}
    </TodoItemCard>
  );
}

const EMPTY_DRAFT: Draft = {
  due_date: "",
  deadline_type: "Sonstige",
  description: "",
  preparation_lead_days: "",
};

function NewDeadlineForm({ caseId, onCreated }: { caseId: number; onCreated: () => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  if (draft === null) {
    return (
      <button
        type="button"
        onClick={() => {
          setError("");
          setDraft({ ...EMPTY_DRAFT });
        }}
        className="text-sm font-semibold text-brand hover:underline"
      >
        + Frist hinzufügen
      </button>
    );
  }

  return (
    <form
      aria-label="Neue Frist"
      className="grid gap-3 rounded-control border border-line bg-surface-subtle p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void (async () => {
          try {
            setWorking(true);
            setError("");
            await api.post(`/cases/${caseId}/deadlines`, draftPayload(draft));
            setDraft(null);
            onCreated();
          } catch (requestError: unknown) {
            setError(getApiErrorMessage(requestError, "Die Frist konnte nicht angelegt werden."));
          } finally {
            setWorking(false);
          }
        })();
      }}
    >
      <DeadlineFields draft={draft} setDraft={setDraft} />
      {error && (
        <p role="alert" className="rounded-control border border-danger bg-danger-soft p-3 text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button
          className="rounded-control bg-ink px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          disabled={working}
          type="submit"
        >
          {working ? "Speichern…" : "Frist speichern"}
        </button>
        <button type="button" disabled={working} onClick={() => setDraft(null)} className={secondaryButton}>
          Abbrechen
        </button>
      </div>
    </form>
  );
}

export default function DeadlineList({
  caseId,
  today,
  canChange,
  onChanged,
}: {
  caseId: number;
  /** Server date (Europe/Berlin); null marks nothing as overdue. */
  today: string | null;
  /** Manager with edit rights on the case. */
  canChange: boolean;
  /** After a change: the Hauptfrist and the history of the case follow. */
  onChanged: () => void;
}) {
  const [deadlines, setDeadlines] = useState<CaseDeadline[]>([]);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [showClosed, setShowClosed] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await api.get<CaseDeadline[]>(`/cases/${caseId}/deadlines`);
      setDeadlines(response.data);
      setLoadState("ready");
    } catch (requestError) {
      console.error("Die Fristen konnten nicht geladen werden:", requestError);
      setLoadState("error");
    }
  }, [caseId]);

  useEffect(() => {
    setLoadState("loading");
    void load();
  }, [load]);

  function handleChanged() {
    void load();
    onChanged();
  }

  const open = deadlines.filter((deadline) => OPEN.has(deadline.status));
  const closed = deadlines.filter((deadline) => !OPEN.has(deadline.status));

  return (
    <section aria-label="Fristen" className="space-y-2.5">
      <h3 className="text-lg font-semibold text-ink">
        Fristen{loadState === "ready" && open.length > 0 ? ` (${open.length})` : ""}
      </h3>

      {loadState === "loading" && <p className="text-sm text-muted">Fristen werden geladen …</p>}
      {loadState === "error" && (
        <div className="rounded-control border border-danger bg-danger-soft p-4 text-sm text-danger">
          <p>Die Fristen konnten nicht geladen werden.</p>
          <button
            type="button"
            onClick={() => {
              setLoadState("loading");
              void load();
            }}
            className="mt-2 font-semibold underline"
          >
            Erneut versuchen
          </button>
        </div>
      )}

      {loadState === "ready" && (
        <>
          {open.length > 0 ? (
            <ul aria-label="Offene Fristen" className="space-y-2.5">
              {open.map((deadline) => (
                <DeadlineEntry
                  key={deadline.id}
                  deadline={deadline}
                  today={today}
                  canChange={canChange}
                  onChanged={handleChanged}
                />
              ))}
            </ul>
          ) : (
            <p className="rounded-card border border-line bg-surface p-4 text-sm text-ink-soft">
              Keine offenen Fristen.
            </p>
          )}

          {closed.length > 0 && (
            <div>
              <button
                type="button"
                aria-expanded={showClosed}
                onClick={() => setShowClosed((visible) => !visible)}
                className="text-sm font-semibold text-brand hover:underline"
              >
                Erledigte und verworfene Fristen ({closed.length})
              </button>
              {showClosed && (
                <ul aria-label="Erledigte und verworfene Fristen" className="mt-3 space-y-2.5">
                  {closed.map((deadline) => (
                    <DeadlineEntry
                      key={deadline.id}
                      deadline={deadline}
                      today={today}
                      canChange={canChange}
                      onChanged={handleChanged}
                    />
                  ))}
                </ul>
              )}
            </div>
          )}

          {canChange ? (
            <NewDeadlineForm caseId={caseId} onCreated={handleChanged} />
          ) : (
            <p className="text-sm text-ink-soft">Nur Manager können Fristen bestätigen oder ändern.</p>
          )}
        </>
      )}
    </section>
  );
}
