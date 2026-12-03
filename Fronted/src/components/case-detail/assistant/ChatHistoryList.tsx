import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { ChatConversation, ChatMessage } from "../../../services/ai";
import { formatGeneratedAt } from "../caseIntelligenceParts";

/** One own question with the answer that followed it (if any). */
export type ChatQuestion = { question: ChatMessage; answer: ChatMessage | null };

/** Pairs each user message with the next assistant message before the next
 * user message. Input in chat order (oldest first). */
export function pairChatQuestions(messages: ChatMessage[]): ChatQuestion[] {
  const pairs: ChatQuestion[] = [];
  for (const message of messages) {
    if (message.role === "user") pairs.push({ question: message, answer: null });
    else if (pairs.length > 0 && pairs[pairs.length - 1].answer === null) pairs[pairs.length - 1].answer = message;
  }
  return pairs;
}

function timeOf(message: ChatMessage): number {
  const time = message.created_at ? new Date(message.created_at).getTime() : NaN;
  return Number.isNaN(time) ? -Infinity : time;
}

function words(value: string): string[] {
  return value.toLocaleLowerCase("de-DE").split(/\s+/).filter(Boolean);
}

const berlinDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" });

/** Berlin calendar date as [year, month, day]. */
function berlinDate(time: number): [number, number, number] {
  const parts = Object.fromEntries(berlinDay.formatToParts(new Date(time)).map((p) => [p.type, p.value]));
  return [Number(parts.year), Number(parts.month), Number(parts.day)];
}

/** Short German relative time: "jetzt", "5 Min.", "2 Std.", "gestern",
 * "01.12." or "01.12.2025" (other year). Days in Berlin time. */
export function relativeQuestionTime(iso: string | null | undefined, now: number): string | null {
  if (!iso) return null;
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return null;
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) return "jetzt";
  if (minutes < 60) return `${minutes} Min.`;
  const [y, m, d] = berlinDate(time);
  const [ny, nm, nd] = berlinDate(now);
  const dayIndex = (year: number, month: number, day: number) => Date.UTC(year, month - 1, day) / 86400000;
  const days = dayIndex(ny, nm, nd) - dayIndex(y, m, d);
  if (days === 0) return `${Math.floor(minutes / 60)} Std.`;
  if (days === 1) return "gestern";
  const date = `${String(d).padStart(2, "0")}.${String(m).padStart(2, "0")}.`;
  return y === ny ? date : `${date}${y}`;
}

function ClockIcon() {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>;
}

function SearchIcon() {
  return <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="shrink-0 text-slate-400"><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></svg>;
}

function TrashIcon() {
  return <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>;
}

/** Delay between the last keystroke and the server search. */
export const CONVERSATION_SEARCH_DELAY_MS = 250;

function TimeLabel({ iso, now }: { iso: string | null | undefined; now: number }) {
  const when = relativeQuestionTime(iso, now);
  if (!when) return null;
  return <time dateTime={iso ?? undefined} title={formatGeneratedAt(iso ?? null) ?? undefined} className="shrink-0 text-xs font-normal text-slate-500">{when}</time>;
}

/** "Gespräche": a clock button with the number of own conversations as a
 * badge. It opens a panel with one row per conversation (newest activity
 * first, the open one selected) and a small trash icon per row. The search
 * asks the server (`search`) for conversations whose title or messages
 * contain every word; under the open conversation it also lists its own
 * matching questions, which jump to the question in the chat (`onJump`).
 * Makes no request itself, so it can move with the chat. */
export default function ChatHistoryList({
  conversations,
  currentId,
  messages,
  onOpen,
  onJump,
  onDelete,
  search,
  busy = false,
}: {
  conversations: ChatConversation[];
  currentId: number | null;
  /** Messages of the open conversation (chat order). */
  messages: ChatMessage[];
  onOpen: (conversationId: number) => void;
  onJump: (questionId: number, answerId: number | null) => void;
  onDelete: (conversationId: number) => void;
  search: (query: string) => Promise<ChatConversation[]>;
  /** While an answer is written: no switching and no deleting. */
  busy?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ChatConversation[] | null>(null);
  const [searchFailed, setSearchFailed] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchFnRef = useRef(search);
  searchFnRef.current = search;
  const searchRequestRef = useRef(0);
  const panelId = useId();

  const terms = words(query);
  const searching = terms.length > 0;

  // Server search after typing stops; an older answer never replaces a newer one.
  useEffect(() => {
    const request = ++searchRequestRef.current;
    setSearchFailed(false);
    if (!query.trim()) {
      setResults(null);
      return;
    }
    const timer = setTimeout(() => {
      searchFnRef.current(query.trim())
        .then((rows) => { if (request === searchRequestRef.current) setResults(rows); })
        .catch(() => { if (request === searchRequestRef.current) { setResults([]); setSearchFailed(true); } });
    }, CONVERSATION_SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query]);

  // A deleted conversation leaves the search results at once.
  const known = new Set(conversations.map((conversation) => conversation.id));
  const visible = searching ? (results ?? []).filter((conversation) => known.has(conversation.id)) : conversations;

  // Own questions of the open conversation that contain every word (question or answer).
  const questionHits = terms.length === 0 ? [] : pairChatQuestions(messages)
    .filter(({ question, answer }) => {
      const text = `${question.content}\n${answer?.content ?? ""}`.toLocaleLowerCase("de-DE");
      return terms.every((term) => text.includes(term));
    })
    .sort((a, b) => timeOf(b.question) - timeOf(a.question) || b.question.id - a.question.id);

  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    function handlePointerDown(event: MouseEvent) {
      if (!wrapperRef.current?.contains(event.target as Node)) close();
    }
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [open]);

  if (conversations.length === 0) return null;

  function close(): void {
    setOpen(false);
    setQuery("");
  }

  function openConversation(id: number): void {
    close();
    if (id !== currentId) onOpen(id);
  }

  function jump({ question, answer }: ChatQuestion): void {
    close();
    onJump(question.id, answer?.id ?? null);
  }

  function navRows(): HTMLButtonElement[] {
    return [...(panelRef.current?.querySelectorAll<HTMLButtonElement>("[data-nav-row]") ?? [])].filter((row) => !row.disabled);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
      buttonRef.current?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = navRows();
    const index = rows.findIndex((row) => row === document.activeElement);
    event.preventDefault();
    if (event.key === "ArrowDown") {
      rows[Math.min(index + 1, rows.length - 1)]?.focus();
    } else if (index <= 0) {
      searchRef.current?.focus();
    } else {
      rows[index - 1]?.focus();
    }
  }

  const now = Date.now();
  const showNoHits = searching && results !== null && visible.length === 0;

  return (
    <div ref={wrapperRef} className="relative" onKeyDown={handleKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        aria-label="Gespräche"
        title="Gespräche"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => (open ? close() : setOpen(true))}
        className="relative rounded-md p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600"
      >
        <ClockIcon />
        <span aria-hidden="true" data-testid="chat-history-count" className="absolute -right-1 -top-1 min-w-4 rounded-full bg-slate-700 px-1 text-center text-[10px] font-semibold leading-4 text-white">
          {conversations.length}
        </span>
      </button>
      {open && (
        <div ref={panelRef} id={panelId} role="dialog" aria-label="Gespräche" className="absolute right-0 top-full z-20 mt-1 w-[380px] max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-2 text-sm shadow-lg">
          <div className="flex items-center gap-2 rounded-lg border border-slate-300 px-2.5 py-1.5 focus-within:border-slate-500">
            <SearchIcon />
            <input
              ref={searchRef}
              type="search"
              aria-label="Gespräche durchsuchen"
              placeholder="Gespräche durchsuchen …"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  navRows()[0]?.click();
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-sm outline-none"
            />
          </div>
          {searching && results === null && <p role="status" className="px-2 pb-1 pt-2 text-xs text-slate-500">Suche läuft …</p>}
          {searchFailed && <p role="alert" className="px-2 pb-1 pt-2 text-xs text-red-700">Die Suche konnte nicht ausgeführt werden.</p>}
          {showNoHits && !searchFailed && <p className="px-2 pb-1 pt-2 text-xs text-slate-500">Keine Treffer für „{query.trim()}“.</p>}
          {visible.length > 0 && (
            <ul className="mt-1 max-h-80 space-y-0.5 overflow-y-auto">
              {visible.map((conversation) => {
                const selected = conversation.id === currentId;
                const hits = selected ? questionHits : [];
                return (
                  <li key={conversation.id}>
                    <div className={`flex items-center gap-1 rounded-md ${selected ? "bg-slate-200" : "hover:bg-slate-100"}`}>
                      <button
                        data-nav-row=""
                        type="button"
                        aria-current={selected ? "true" : undefined}
                        disabled={busy && !selected}
                        onClick={() => openConversation(conversation.id)}
                        className={`flex min-w-0 flex-1 items-baseline gap-3 rounded-md px-2 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50 ${selected ? "font-semibold text-slate-900" : "text-slate-800"}`}
                      >
                        <span title={conversation.title} className="min-w-0 flex-1 truncate">{conversation.title}</span>
                        <TimeLabel iso={conversation.updated_at} now={now} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Gespräch löschen: ${conversation.title}`}
                        title="Gespräch löschen"
                        disabled={busy}
                        onClick={() => { close(); onDelete(conversation.id); }}
                        className="shrink-0 rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-40"
                      >
                        <TrashIcon />
                      </button>
                    </div>
                    {hits.length > 0 && (
                      <ul aria-label="Treffer in diesem Gespräch" className="mb-1 ml-4 mt-0.5 space-y-0.5 border-l border-slate-200 pl-2">
                        {hits.map((item) => (
                          <li key={item.question.id}>
                            <button
                              data-nav-row=""
                              type="button"
                              onClick={() => jump(item)}
                              className="flex w-full items-baseline gap-3 rounded-md px-2 py-1 text-left text-xs text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600"
                            >
                              <span title={item.question.content} className="min-w-0 flex-1 truncate">{item.question.content}</span>
                              <TimeLabel iso={item.question.created_at} now={now} />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
