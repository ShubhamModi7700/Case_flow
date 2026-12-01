import { useId } from "react";
import type { ReactNode } from "react";

import { badgeClass } from "./Badges";

// Card of one numbered item in Was ist zu tun? (UX simulation V5.2, p. 6):
// number, title with the badge at the right, reasoning, "QUELLE" line, then
// extra content. Title and reasoning are one line each, as on p. 6; the full
// text is in their title attribute (and, for the approved summary, in
// "Details zur Empfehlung").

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
        className="min-w-0 rounded-card border border-line bg-surface px-6 py-4"
      >
        <div className="flex gap-5">
          {number && (
            <p className="w-8 shrink-0 text-lg font-bold tabular-nums text-brand">
              {number}
            </p>
          )}
          <div className="min-w-0 flex-1">
            {kicker}
            <div className="flex items-start justify-between gap-4">
              <h3
                id={titleId}
                title={title}
                className={`line-clamp-1 min-w-0 break-words text-lg font-semibold text-ink ${
                  muted ? "line-through opacity-60" : ""
                }`}
              >
                {title}
              </h3>
              <div data-badges className="flex shrink-0 flex-wrap justify-end gap-2">
                {badge}
              </div>
            </div>
            {reasoning && (
              <p
                title={reasoning}
                className="mt-1 line-clamp-1 break-words text-[15px] text-ink-soft"
              >
                {reasoning}
              </p>
            )}
            <div className="mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px]">
              <span className="font-normal uppercase tracking-wide text-muted">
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
  return <span className={`${badgeClass} ${className}`}>{children}</span>;
}
