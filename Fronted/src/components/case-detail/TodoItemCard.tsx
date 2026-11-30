import { useId } from "react";
import type { ReactNode } from "react";

// Card of one numbered item in Was ist zu tun? (UX simulation V5.2, p. 6):
// number, title with badge, reasoning, "QUELLE" line, then extra content.

export function TodoItemCard({
  number,
  title,
  badge,
  kicker,
  reasoning,
  source,
  children,
  muted = false,
}: {
  /** "01", "02" …; completed tasks have none. */
  number?: string;
  title: string;
  badge: ReactNode;
  kicker?: ReactNode;
  reasoning?: string;
  source: ReactNode;
  children?: ReactNode;
  muted?: boolean;
}) {
  const titleId = useId();
  return (
    <li>
      <article
        aria-labelledby={titleId}
        className="min-w-0 rounded-card border border-line bg-surface p-6"
      >
        <div className="flex gap-5">
          {number && (
            <p className="w-8 shrink-0 text-xl font-bold tabular-nums text-brand">
              {number}
            </p>
          )}
          <div className="min-w-0 flex-1">
            {kicker}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h3
                id={titleId}
                className={`break-words font-semibold text-ink ${
                  muted ? "line-through opacity-60" : ""
                }`}
              >
                {title}
              </h3>
              {badge}
            </div>
            {reasoning && (
              <p className="mt-1 line-clamp-2 break-words text-sm text-ink-soft">
                {reasoning}
              </p>
            )}
            <div className="mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs">
              <span className="font-semibold uppercase tracking-wide text-muted">
                Quelle
              </span>
              {source}
            </div>
            {children}
          </div>
        </div>
      </article>
    </li>
  );
}

export function Pill({
  children,
  className,
}: {
  children: ReactNode;
  className: string;
}) {
  return (
    <span
      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${className}`}
    >
      {children}
    </span>
  );
}
