import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { ChatMessage } from "../../../services/ai";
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

/** Short German relative time of a question: "jetzt", "5 Min.", "2 Std.",
 * "gestern", "01.12." or "01.12.2025" (other year). Days in Berlin time. */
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

/** "Frühere Fragen": a clock button with a count badge that opens a panel with
 * the user's own questions, newest first, and a local search over question and
 * answer. With `onClear` the panel ends with a red "Verlauf löschen" row.
 * Needs only the chat messages and callbacks, so it can move with the chat. */
export default function ChatHistoryList({
  messages,
  onSelect,
  onClear,
  clearDisabled = false,
}: {
  messages: ChatMessage[];
  onSelect: (questionId: number, answerId: number | null) => void;
  onClear?: () => void;
  clearDisabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [lastJumpedId, setLastJumpedId] = useState<number | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const clearRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  const questions = useMemo(
    () => pairChatQuestions(messages).sort((a, b) => timeOf(b.question) - timeOf(a.question) || b.question.id - a.question.id),
    [messages],
  );
  const terms = words(query);
  const visible = terms.length === 0 ? questions : questions.filter(({ question, answer }) => {
    const text = `${question.content}\n${answer?.content ?? ""}`.toLocaleLowerCase("de-DE");
    return terms.every((term) => text.includes(term));
  });

  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    function handlePointerDown(event: MouseEvent) {
      if (!wrapperRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [open]);

  if (questions.length === 0) return null;

  function jump({ question, answer }: ChatQuestion): void {
    setLastJumpedId(question.id);
    setOpen(false);
    onSelect(question.id, answer?.id ?? null);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === "Escape") {
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows: (HTMLButtonElement | null)[] = rowRefs.current.slice(0, visible.length);
    if (clearRef.current && !clearRef.current.disabled) rows.push(clearRef.current);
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

  return (
    <div ref={wrapperRef} className="relative" onKeyDown={handleKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        aria-label="Frühere Fragen"
        title="Frühere Fragen"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="relative rounded-md p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600"
      >
        <ClockIcon />
        <span aria-hidden="true" data-testid="chat-history-count" className="absolute -right-1 -top-1 min-w-4 rounded-full bg-slate-700 px-1 text-center text-[10px] font-semibold leading-4 text-white">
          {questions.length}
        </span>
      </button>
      {open && (
        <div id={panelId} role="dialog" aria-label="Frühere Fragen" className="absolute right-0 top-full z-20 mt-1 w-[380px] max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-2 text-sm shadow-lg">
          <div className="flex items-center gap-2 rounded-lg border border-slate-300 px-2.5 py-1.5 focus-within:border-slate-500">
            <SearchIcon />
            <input
              ref={searchRef}
              type="search"
              aria-label="Fragen durchsuchen"
              placeholder="Fragen durchsuchen …"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && visible.length > 0) { event.preventDefault(); jump(visible[0]); }
              }}
              className="min-w-0 flex-1 bg-transparent text-sm outline-none"
            />
          </div>
          {visible.length === 0 ? (
            <p className="px-2 pb-1 pt-2 text-xs text-slate-500">Keine Treffer für „{query.trim()}“.</p>
          ) : (
            <ul className="mt-1 max-h-80 space-y-0.5 overflow-y-auto">
              {visible.map((item, index) => {
                const { question } = item;
                const selected = question.id === lastJumpedId;
                const when = relativeQuestionTime(question.created_at, now);
                return (
                  <li key={question.id}>
                    <button
                      ref={(element) => { rowRefs.current[index] = element; }}
                      type="button"
                      aria-current={selected ? "true" : undefined}
                      onClick={() => jump(item)}
                      className={`flex w-full items-baseline gap-3 rounded-md px-2 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-blue-600 ${selected ? "bg-slate-200 font-semibold text-slate-900" : "text-slate-800 hover:bg-slate-100"}`}
                    >
                      <span title={question.content} className="min-w-0 flex-1 truncate">{question.content}</span>
                      {when && <time dateTime={question.created_at ?? undefined} title={formatGeneratedAt(question.created_at ?? null) ?? undefined} className="shrink-0 text-xs font-normal text-slate-500">{when}</time>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {onClear && (
            <div className="mt-1 border-t border-slate-200 pt-1">
              <button
                ref={clearRef}
                type="button"
                disabled={clearDisabled}
                onClick={() => { setOpen(false); onClear(); }}
                className="w-full rounded-md px-2 py-1.5 text-left text-red-700 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-40"
              >
                Verlauf löschen
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
