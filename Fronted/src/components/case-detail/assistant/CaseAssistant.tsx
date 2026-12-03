import { useEffect, useRef, useState } from "react";
import AssistantMarkdown from "./AssistantMarkdown";
import ChatHistoryList from "./ChatHistoryList";
import PartLoadError from "../PartLoadError";
import { sourceLabel } from "./sourceLabel";

import {
  listCaseChatConversations, getCaseChatConversation, sendCaseChat, deleteCaseChatConversation,
  type ChatConversation, type ChatMessage,
  type AssistantSource,
  type CaseAssistantResponse,
} from "../../../services/ai";

type Props = {
  caseId: number;
};

function errorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "response" in error) {
    const response = (error as { response?: { data?: { detail?: unknown } } }).response;
    if (typeof response?.data?.detail === "string") {
      return response.data.detail;
    }
  }
  return "Die Anfrage an den KI-Chat konnte nicht verarbeitet werden.";
}

function IncompleteSourceNote({ source }: { source: AssistantSource }) {
  if (!source.document_incomplete) return null;
  return (
    <div className="text-xs text-amber-800">
      Dokument unvollständig verarbeitet{source.document_warning ? `: ${source.document_warning}` : ""}
    </div>
  );
}

function sourceLocation(source: AssistantSource): string {
  const parts: string[] = [];
  if (source.page_number !== null) parts.push(`Seite ${source.page_number}`);
  if (source.sheet_name) parts.push(`Blatt ${source.sheet_name}`);
  if (source.email_section) parts.push(`Abschnitt ${source.email_section}`);
  return parts.join(" · ");
}

function SourceBadges({
  sourceIds,
  sourcesById,
}: {
  sourceIds: string[];
  sourcesById: Map<string, AssistantSource>;
}) {
  const uniqueIds = [...new Set(sourceIds)];
  if (uniqueIds.length === 0) return null;
  return (
    <details className="mt-2 text-xs text-slate-600">
      <summary className="w-fit cursor-pointer select-none rounded-md px-1 py-1 font-medium text-slate-600 hover:bg-slate-100">
        Belege anzeigen ({uniqueIds.length})
      </summary>
      <div className="mt-2 flex flex-wrap gap-2">
        {uniqueIds.map((sourceId) => {
          const source = sourcesById.get(sourceId);
          return (
            <span key={sourceId} className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700" title={source?.document_incomplete ? `Dokument unvollständig verarbeitet${source.document_warning ? `: ${source.document_warning}` : ""}` : undefined}>
              [{sourceId}] {source ? <span className={source.source_unavailable ? "text-amber-800" : undefined}>{sourceLabel(source)}</span> : "Quelle nicht zugeordnet"}
              {source && sourceLocation(source) ? ` · ${sourceLocation(source)}` : ""}
              {source?.document_incomplete && <span className="text-amber-800"> · unvollständig</span>}
            </span>
          );
        })}
      </div>
    </details>
  );
}

function CoverageView({ coverage, compact = false }: { coverage: CaseAssistantResponse["coverage"]; compact?: boolean }) {
  if (!coverage) return null;
  const incomplete = coverage.incomplete_documents ?? [];
  return <details className={compact ? "text-xs text-slate-600 [&>summary]:list-none [&>summary::-webkit-details-marker]:hidden" : "rounded-lg border border-slate-200 bg-white p-3 text-xs text-slate-700"}>
    <summary className="cursor-pointer font-semibold" title="Dokumentenabdeckung anzeigen" aria-label="Dokumentenabdeckung anzeigen">{compact ? <span className="inline-flex items-center gap-1"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v1"/></svg>{coverage.failed_documents > 0 && <span className="text-amber-800">{coverage.failed_documents} fehlgeschlagen</span>}{incomplete.length > 0 && <span className="text-amber-800">{incomplete.length} unvollständig</span>}{coverage.supplied_documents < coverage.total_documents && <span className="text-amber-800">Teilabdeckung</span>}</span> : `Dokumentenabdeckung: ${coverage.supplied_documents} von ${coverage.total_documents} Dokumenten im KI-Kontext`}</summary>
    <p className="mt-2">{coverage.supplied_documents} von {coverage.total_documents} Dokumenten im KI-Kontext</p><p className="mt-2">{coverage.ready_documents} vollständig verarbeitet · {coverage.partial_documents ?? 0} unvollständig verarbeitet · {coverage.failed_documents} fehlgeschlagen · {coverage.other_documents} sonstiger Status · {coverage.supplied_chunks} Textauszüge</p>
    <p className="mt-2 text-amber-800">Ausgewählte Textauszüge, keine vollständige Dokumenten- oder Rechtsprüfung.</p>
    {incomplete.length > 0 && <details className="mt-2 text-amber-900"><summary className="cursor-pointer">Unvollständig verarbeitet ({incomplete.length})</summary><ul className="mt-2 max-h-48 overflow-auto list-disc pl-5">{incomplete.map(doc => <li key={doc.document_id}>{doc.filename}{doc.processing_error ? ` – ${doc.processing_error}` : ""}{doc.supplied ? "" : " · nicht im KI-Kontext"}</li>)}</ul></details>}
    {coverage.omitted_documents.length > 0 && <details className="mt-2"><summary className="cursor-pointer">Nicht im KI-Kontext ({coverage.omitted_documents.length})</summary><ul className="mt-2 max-h-48 overflow-auto list-disc pl-5">{coverage.omitted_documents.map(doc => <li key={doc.document_id}>{doc.filename}</li>)}</ul></details>}
  </details>;
}

// KI-Chat: the case tab "KI-Chat" (formerly KI-Assistent). Schriftsatzvorbereitung and
// Fallbericht were removed in the phase 3 cleanup; see docs/plan.md.
export default function CaseAssistant({ caseId }: Props) {
  const [selectedChatSource, setSelectedChatSource] = useState<string | null>(null);
  const [chatText, setChatText] = useState("");
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState("");
  // Failed history load: short German note with "Erneut versuchen" (like the
  // other load errors of the case page), kept apart from send errors.
  const [chatHistoryError, setChatHistoryError] = useState("");
  const [chatHistoryLoading, setChatHistoryLoading] = useState(false);
  const [chatReloadKey, setChatReloadKey] = useState(0);
  // "Gespräche": the user's own conversations of this case and the open one
  // (null = a new, still empty conversation, created by its first message).
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [currentConversationId, setCurrentConversationId] = useState<number | null>(null);
  // Set when one conversation failed to load: "Erneut versuchen" reloads it.
  const [retryConversationId, setRetryConversationId] = useState<number | null>(null);
  const chatInputRef = useRef<HTMLTextAreaElement>(null);
  const chatSendingRef = useRef(false);
  const chatGenerationRef = useRef(0);
  const chatHistoryRequestRef = useRef(0);
  const currentCaseRef = useRef(caseId);
  currentCaseRef.current = caseId;
  // Jump from a search hit in "Gespräche": the chosen question and its answer stay highlighted briefly.
  const [highlightedTurns, setHighlightedTurns] = useState<number[]>([]);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current); }, []);
  function showEarlierQuestion(questionId: number, answerId: number | null): void {
    const target = document.getElementById(`chat-turn-${questionId}`);
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    target.focus({ preventScroll: true });
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    setHighlightedTurns(answerId === null ? [questionId] : [questionId, answerId]);
    highlightTimerRef.current = setTimeout(() => { highlightTimerRef.current = null; setHighlightedTurns([]); }, 2000);
  }
  // A trash icon on a row of the "Gespräche" panel.
  async function deleteConversation(conversationId: number): Promise<void> {
    if (!window.confirm("Dieses Gespräch dauerhaft löschen?")) return;
    try {
      await deleteCaseChatConversation(caseId, conversationId);
      setConversations((list) => list.filter((conversation) => conversation.id !== conversationId));
      setChatError("");
      if (conversationId === currentConversationId) startNewConversation();
    } catch (error) {
      setChatError(errorMessage(error));
    }
  }
  // "Neues Gespräch": an empty chat; the first message creates the conversation.
  function startNewConversation(): void {
    if (chatSendingRef.current) return;
    ++chatGenerationRef.current;
    ++chatHistoryRequestRef.current;
    setCurrentConversationId(null);
    setRetryConversationId(null);
    setChatHistory([]);
    setChatError("");
    setChatHistoryError("");
    setChatHistoryLoading(false);
    chatInputRef.current?.focus();
  }
  async function refreshConversations(forCaseId: number): Promise<void> {
    try {
      const list = await listCaseChatConversations(forCaseId);
      if (currentCaseRef.current === forCaseId) setConversations(list);
    } catch (error) {
      console.error("Gespräche konnten nicht geladen werden:", error);
    }
  }
  // A row of the "Gespräche" panel, or "Erneut versuchen" after a failed load.
  async function openConversation(conversationId: number): Promise<void> {
    if (chatSendingRef.current) return;
    const generation = ++chatGenerationRef.current;
    const historyRequest = ++chatHistoryRequestRef.current;
    const loadingCaseId = caseId;
    setCurrentConversationId(conversationId);
    setRetryConversationId(null);
    setChatHistory([]);
    setChatError("");
    setChatHistoryError("");
    setChatHistoryLoading(true);
    try {
      const rows = await getCaseChatConversation(loadingCaseId, conversationId);
      if (generation === chatGenerationRef.current && historyRequest === chatHistoryRequestRef.current) setChatHistory(rows);
    } catch (error) {
      console.error("Gespräch konnte nicht geladen werden:", error);
      if (generation === chatGenerationRef.current && historyRequest === chatHistoryRequestRef.current) {
        setChatHistoryError("Das Gespräch konnte nicht geladen werden.");
        setRetryConversationId(conversationId);
      }
    } finally {
      if (generation === chatGenerationRef.current) setChatHistoryLoading(false);
    }
  }
  useEffect(() => {
    setChatHistory([]);
    setChatText("");
  }, [caseId]);
  // On open (and "Erneut versuchen"): the list, then the conversation with the newest activity.
  useEffect(() => {
    const generation = ++chatGenerationRef.current;
    const historyRequest = ++chatHistoryRequestRef.current;
    const current = () => generation === chatGenerationRef.current && historyRequest === chatHistoryRequestRef.current && !chatSendingRef.current;
    setChatError("");
    setChatHistoryError("");
    setRetryConversationId(null);
    setConversations([]);
    setCurrentConversationId(null);
    setChatHistoryLoading(true);
    listCaseChatConversations(caseId)
      .then(async (list) => {
        if (!current()) return;
        setConversations(list);
        const newest = list[0];
        if (!newest) return;
        setCurrentConversationId(newest.id);
        const rows = await getCaseChatConversation(caseId, newest.id);
        if (current()) setChatHistory(rows);
      })
      .catch((error) => {
        console.error("Chatverlauf konnte nicht geladen werden:", error);
        if (generation === chatGenerationRef.current && historyRequest === chatHistoryRequestRef.current) {
          setChatHistoryError("Der Chatverlauf konnte nicht geladen werden.");
        }
      })
      .finally(() => {
        if (generation === chatGenerationRef.current) setChatHistoryLoading(false);
      });
    return () => { ++chatGenerationRef.current; };
  }, [caseId, chatReloadKey]);
  async function sendChat(explicitMessage?: string): Promise<void> {
    const message = (explicitMessage ?? chatText).trim();
    if (message.length < 2 || chatSendingRef.current) return;
    chatSendingRef.current = true;
    const generation = chatGenerationRef.current;
    const sendingCaseId = caseId;
    const isCurrent = () => generation === chatGenerationRef.current && currentCaseRef.current === sendingCaseId;
    ++chatHistoryRequestRef.current;
    setChatLoading(true);
    setChatError("");
    setChatHistoryError("");
    setRetryConversationId(null);
    let sentInto: number | null = null;
    try {
      const response = await sendCaseChat(sendingCaseId, message, currentConversationId);
      sentInto = response.conversation_id;
      if (isCurrent()) {
        setChatText("");
        setCurrentConversationId(sentInto);
      }
      const [rows, list] = await Promise.all([
        getCaseChatConversation(sendingCaseId, sentInto),
        listCaseChatConversations(sendingCaseId),
      ]);
      if (isCurrent()) {
        setChatHistory(rows);
        setConversations(list);
      }
    } catch (e) {
      if (sentInto !== null) console.error("Chatverlauf konnte nicht geladen werden:", e);
      if (isCurrent()) {
        if (sentInto !== null) {
          setChatHistoryError("Die Antwort wurde gesendet, aber der Chatverlauf konnte nicht geladen werden.");
          setRetryConversationId(sentInto);
        } else setChatError(errorMessage(e));
      }
    } finally {
      chatSendingRef.current = false;
      if (generation === chatGenerationRef.current && currentCaseRef.current === sendingCaseId) setChatLoading(false);
    }
  }

  return (
    <div className="mb-8">
      <p className="mb-3 text-sm text-slate-600">
        Antworten stammen nur aus den für Sie freigegebenen Falldokumenten und sind keine rechtliche Prüfung.
      </p>
      <section aria-label="KI-Chat" className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 sm:px-5">
          <div>
            <h3 className="font-semibold text-slate-900">KI-Chat</h3>
          </div>
          {!chatHistoryLoading && (
            <div className="flex items-center gap-1">
              <ChatHistoryList
                conversations={conversations}
                currentId={currentConversationId}
                messages={chatHistory}
                onOpen={(id) => void openConversation(id)}
                onJump={showEarlierQuestion}
                onDelete={(id) => void deleteConversation(id)}
                search={(query) => listCaseChatConversations(caseId, query)}
                busy={chatLoading}
              />
              <button
                type="button"
                aria-label="Neues Gespräch"
                title="Neues Gespräch"
                disabled={chatLoading || (currentConversationId === null && chatHistory.length === 0)}
                onClick={startNewConversation}
                className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-40 disabled:hover:bg-transparent"
              >
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M4 5h16v11H9l-5 4V5Z" /><path d="M12 8v5M9.5 10.5h5" /></svg>
              </button>
            </div>
          )}
        </header>
        <div role="log" aria-label="Chatverlauf" aria-live="polite" className={`max-h-[70vh] space-y-5 overflow-y-auto px-3 sm:px-5 ${
            chatHistory.length === 0 && !chatLoading && !chatHistoryLoading
              ? "min-h-[88px] py-3"
              : "min-h-[190px] py-5"
          }`}>
          {chatHistoryLoading && <p className="text-sm text-slate-500">Chatverlauf wird geladen...</p>}
          {!chatHistoryLoading && chatHistory.length === 0 && <div className="mx-auto max-w-lg py-4 text-center">
            <div className="text-base font-semibold text-slate-900">Wie kann ich Ihnen helfen?</div>
</div>}
          {chatHistory.map((turn) => (
            <div key={turn.id} className={`flex ${turn.role === "user" ? "justify-end" : "justify-start"}`}>
              <div id={`chat-turn-${turn.id}`} tabIndex={turn.role === "user" ? -1 : undefined} className={`min-w-0 scroll-mt-2 ${turn.role === "user" ? "max-w-[92%] sm:max-w-[80%]" : "w-full max-w-full"} rounded-2xl px-4 py-3 text-sm transition-colors ${highlightedTurns.includes(turn.id) ? "bg-blue-50 ring-2 ring-blue-400 text-slate-900" : turn.role === "user" ? "bg-slate-100 text-slate-900" : "border border-slate-100 bg-white text-slate-800"}`}>
                <div className="mb-2 text-xs font-semibold text-slate-500">{turn.role === "user" ? "Sie" : "Case Flow"}</div>
                <AssistantMarkdown
                  content={turn.content}
                  sources={turn.role === "assistant" ? turn.response?.sources : undefined}
                  sourcePrefix={turn.role === "assistant" ? `chat-${turn.id}` : undefined}
                  onSourceClick={turn.role === "assistant" ? (sourceId) => {
                    const elementId = `chat-${turn.id}-source-${sourceId}`;
                    const target = document.getElementById(elementId);
                    if (!target) return;
                    const disclosure = target.closest("details");
                    if (disclosure instanceof HTMLDetailsElement) disclosure.open = true;
                    setSelectedChatSource(elementId);
                    target.scrollIntoView({ behavior: "smooth", block: "nearest" });
                    target.focus({ preventScroll: true });
                  } : undefined}
                />
                {turn.role === "assistant" && turn.response && (
                  <div className="mt-2 flex flex-wrap items-start gap-3 text-slate-500">
                    <CoverageView coverage={turn.response.coverage} compact />
                    {turn.response.sources.length > 0 ? (
                      <>
                        {!/\[S\d+\]/.test(turn.content) && turn.response.claims?.some((claim) => claim.source_ids.length > 0) && (
                          <details className="mb-3 rounded-lg border border-slate-200 bg-white">
                            <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-slate-700">Aussagen mit zugeordneten Belegen anzeigen</summary>
                            <div className="space-y-3 border-t border-slate-100 p-3">
                              {turn.response.claims.filter((claim) => claim.source_ids.length > 0).map((claim, index) => (
                                <div key={`${claim.text}-${index}`} className="rounded-md bg-slate-50 p-2 text-sm">
                                  <p>{claim.text}</p>
                                  <SourceBadges sourceIds={claim.source_ids} sourcesById={new Map(turn.response!.sources.map((source) => [source.source_id, source]))} />
                                </div>
                              ))}
                            </div>
                          </details>
                        )}
                        <details className="text-xs text-slate-600 [&>summary]:list-none [&>summary::-webkit-details-marker]:hidden">
                          <summary className="cursor-pointer text-slate-500 hover:text-slate-900" title={`Quellen anzeigen (${turn.response.sources.length})`} aria-label={`Quellen anzeigen (${turn.response.sources.length})`}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M12 6C8 3 4 4 3 5v14c3-2 6-2 9 0 3-2 6-2 9 0V5c-3-2-6-2-9 1v13"/></svg></summary>
                          <div className="space-y-2 border-t border-slate-200 p-3">
                            <p className="text-xs text-slate-500">Abgerufene Textstellen; die Zuordnung einzelner Aussagen bitte prüfen.</p>
                            {turn.response.sources.map((source) => (
                              <div key={source.source_id} id={`chat-${turn.id}-source-${source.source_id}`} className={`rounded-md p-2 text-xs text-slate-700 ${selectedChatSource === `chat-${turn.id}-source-${source.source_id}` ? "bg-blue-100 ring-2 ring-blue-500" : "bg-white"}`} tabIndex={-1}>
                                <strong>[{source.source_id}] <span className={source.source_unavailable ? "font-normal text-amber-800" : undefined}>{sourceLabel(source)}</span></strong>
                                {sourceLocation(source) && <span> · {sourceLocation(source)}</span>}
                                <IncompleteSourceNote source={source} />
                              </div>
                            ))}
                          </div>
                        </details>
                      </>
                    ) : (
                      <p className="text-xs text-amber-800">Keine Dokumentquellen für diese Antwort verfügbar.</p>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
          {chatLoading && <p role="status" className="text-sm text-slate-500">Case Flow erstellt eine Antwort...</p>}
        </div>
        {chatHistoryError && <div className="mx-4 mb-3 sm:mx-5">
          <PartLoadError
            message={chatHistoryError}
            onRetry={() => {
              if (retryConversationId === null) { setChatReloadKey((value) => value + 1); return; }
              void openConversation(retryConversationId);
              void refreshConversations(caseId);
            }}
            retrying={chatHistoryLoading}
          />
        </div>}
        {chatError && <div role="alert" className="mx-4 mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700 sm:mx-5">
          {chatError}
        </div>}
        <form className="border-t border-slate-100 p-3 sm:p-4" onSubmit={(event) => { event.preventDefault(); void sendChat(); }}>
          <label htmlFor="case-chat-message" className="sr-only">Nachricht an Case Flow</label>
          <textarea ref={chatInputRef} id="case-chat-message" rows={2} className="w-full resize-y rounded-xl border border-slate-300 p-3 text-sm outline-none focus:border-slate-500" value={chatText} onChange={(event) => setChatText(event.target.value)} onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void sendChat(); }
          }} placeholder="Fragen Sie etwas zu diesem Fall oder stellen Sie eine Folgefrage..." disabled={chatLoading || chatHistoryLoading} />
          <div className="mt-2 flex items-center justify-between gap-3">
            <span className="text-xs text-slate-500">Nur freigegebene Falldokumente · Enter senden · Shift+Enter Zeilenumbruch</span>
            <button type="submit" disabled={chatLoading || chatHistoryLoading || chatText.trim().length < 2} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40">{chatLoading ? "Antwort läuft..." : "Senden ↑"}</button>
          </div>
        </form>
      </section>
    </div>
  );
}
