import { useMemo, useState } from "react";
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

/** "Frühere Fragen (n)": the user's own questions, newest first, with a local
 * search over question and answer. Needs only the chat messages, so it can
 * move with the chat. */
export default function ChatHistoryList({
  messages,
  onSelect,
}: {
  messages: ChatMessage[];
  onSelect: (questionId: number, answerId: number | null) => void;
}) {
  const [query, setQuery] = useState("");
  const questions = useMemo(
    () => pairChatQuestions(messages).sort((a, b) => timeOf(b.question) - timeOf(a.question) || b.question.id - a.question.id),
    [messages],
  );
  const terms = words(query);
  const visible = terms.length === 0 ? questions : questions.filter(({ question, answer }) => {
    const text = `${question.content}\n${answer?.content ?? ""}`.toLocaleLowerCase("de-DE");
    return terms.every((term) => text.includes(term));
  });
  if (questions.length === 0) return null;

  return (
    <details className="border-b border-slate-100 px-4 py-2 text-sm sm:px-5">
      <summary className="w-fit cursor-pointer select-none rounded-md px-1 py-1 font-medium text-slate-700 hover:bg-slate-100">
        Frühere Fragen ({questions.length})
      </summary>
      <div className="mt-2 space-y-2 pb-2">
        <input
          type="search"
          aria-label="Frühere Fragen durchsuchen"
          placeholder="In Fragen und Antworten suchen"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-slate-500"
        />
        {visible.length === 0 ? (
          <p className="text-xs text-slate-500">Keine Treffer für „{query.trim()}“.</p>
        ) : (
          <ul className="max-h-60 space-y-0.5 overflow-y-auto">
            {visible.map(({ question, answer }) => {
              const when = formatGeneratedAt(question.created_at ?? null);
              return (
                <li key={question.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(question.id, answer?.id ?? null)}
                    title={question.content}
                    className="flex w-full items-baseline gap-3 rounded-md px-2 py-1 text-left hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600"
                  >
                    <span className="min-w-0 flex-1 truncate text-slate-800">{question.content}</span>
                    {when && <time dateTime={question.created_at ?? undefined} className="shrink-0 text-xs text-slate-500">{when}</time>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </details>
  );
}
