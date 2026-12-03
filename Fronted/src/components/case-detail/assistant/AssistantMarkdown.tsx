import type { ReactNode } from "react";
import type { AssistantSource } from "../../../services/ai";
import { sourceLabel } from "./sourceLabel";

/** Safe, dependency-free Markdown presentation for model-authored text.
 * No HTML is interpreted; source markers remain visible for auditability.
 */
/** A run of source markers such as "[S5][S8] [S9]" as one group "[5, 8, 9]".
 * Separators are real text, so the group reads apart on screen and a copied
 * selection gives "[5, 8, 9]" instead of merged digits ("589").
 */
function SourceMarkerGroup({ ids, byId, onSourceClick }: { ids: string[]; byId: Map<string, AssistantSource>; onSourceClick?: (sourceId: string) => void }) {
  return (
    <sup className="text-[10px] leading-none font-medium text-slate-500">
      [{ids.map((id, j) => {
        const source = byId.get(id);
        const item = source
          ? <button type="button" onClick={() => onSourceClick?.(id)} title={`${sourceLabel(source)}${source.page_number ? ` · Seite ${source.page_number}` : ""}`} className="inline rounded px-0.5 leading-none hover:bg-slate-100 hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600" aria-label={`Quelle ${id} anzeigen: ${sourceLabel(source)}`}>{id.slice(1)}</button>
          : <span title="Quelle nicht zugeordnet">{id}</span>;
        return <span key={j}>{j > 0 ? ", " : ""}{item}</span>;
      })}]
    </sup>
  );
}

function inline(text: string, sources?: AssistantSource[], sourcePrefix?: string, onSourceClick?: (sourceId: string) => void): ReactNode[] {
  const byId = new Map((sources ?? []).map((source) => [source.source_id, source]));
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[S\d+\](?:\s*\[S\d+\])*)/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`")) return <code key={i} className="rounded bg-slate-100 px-1">{part.slice(1, -1)}</code>;
    if (sourcePrefix && /^\[S\d+\]/.test(part)) {
      const ids = [...part.matchAll(/\[(S\d+)\]/g)].map((m) => m[1]);
      if (ids.some((id) => byId.has(id))) return <SourceMarkerGroup key={i} ids={ids} byId={byId} onSourceClick={onSourceClick} />;
    }
    return part;
  });
}

export default function AssistantMarkdown({ content, sources, sourcePrefix, onSourceClick }: { content: string; sources?: AssistantSource[]; sourcePrefix?: string; onSourceClick?: (sourceId: string) => void }) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) { i++; continue; }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      const cls = heading[1].length <= 2 ? "mt-4 mb-2 text-base font-semibold text-slate-900" : "mt-3 mb-1 font-semibold text-slate-900";
      blocks.push(<h4 key={i} className={cls}>{inline(heading[2], sources, sourcePrefix, onSourceClick)}</h4>); i++; continue;
    }
    if (line.includes("|") && i + 1 < lines.length && /^\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1].trim())) {
      const start = i;
      const cells = (s: string) => s.replace(/^\||\|$/g, "").split("|").map(x => x.trim());
      const headers = cells(line); i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|")) { rows.push(cells(lines[i].trim())); i++; }
      blocks.push(<div key={start} className="my-4 max-w-full overflow-x-auto rounded-lg border border-slate-200"><table className="w-full min-w-[600px] border-collapse text-left text-sm"><thead><tr>{headers.map((h, j) => <th key={j} className="border-b border-slate-300 bg-slate-50 px-3 py-3 font-semibold">{inline(h, sources, sourcePrefix, onSourceClick)}</th>)}</tr></thead><tbody>{rows.map((r, j) => <tr key={j}>{headers.map((_, k) => <td key={k} className="border-b border-slate-100 px-3 py-3 align-top leading-6">{inline(r[k] || "", sources, sourcePrefix, onSourceClick)}</td>)}</tr>)}</tbody></table></div>); continue;
    }
    if (/^([-*]|\d+\.)\s+/.test(line)) {
      const start = i; const ordered = /^\d+\./.test(line); const items: string[] = [];
      while (i < lines.length && /^([-*]|\d+\.)\s+/.test(lines[i].trim())) { items.push(lines[i].trim().replace(/^([-*]|\d+\.)\s+/, "")); i++; }
      const children = items.map((item, j) => <li key={j}>{inline(item, sources, sourcePrefix, onSourceClick)}</li>);
      blocks.push(ordered ? <ol key={start} className="my-2 list-decimal space-y-1 pl-6">{children}</ol> : <ul key={start} className="my-2 list-disc space-y-1 pl-6">{children}</ul>); continue;
    }
    const start = i; const paragraph: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|[-*]\s|\d+\.\s)/.test(lines[i].trim())) { paragraph.push(lines[i].trim()); i++; }
    if (!paragraph.length) { i++; continue; }
    blocks.push(<p key={start} className="my-2 leading-7 text-slate-800">{inline(paragraph.join(" "), sources, sourcePrefix, onSourceClick)}</p>);
  }
  return <div className="min-w-0 break-words text-sm">{blocks}</div>;
}
