// Icons of the navigation shell, traced from the vector paths on pages 1-4 of
// docs/Case-Flow-UX-Simulation-V5.2-Anwaltstest.pdf. Decorative only: the
// text next to each icon carries the meaning.

import type { ReactNode } from "react";

function OutlineIcon({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="25"
      height="25"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={`shrink-0 ${className}`}
    >
      {children}
    </svg>
  );
}

export function CalendarIcon({ className }: { className?: string }) {
  return (
    <OutlineIcon className={className}>
      <rect x="2.5" y="4" width="19" height="17" rx="2" />
      <path d="M2.5 9h19M7.5 3v4M16.5 3v4" />
    </OutlineIcon>
  );
}

export function FolderIcon({ className }: { className?: string }) {
  return (
    <OutlineIcon className={className}>
      <path d="M1.5 9 5.5 5h6l2 2h9v12h-21Z" />
    </OutlineIcon>
  );
}

export function DocumentIcon({ className }: { className?: string }) {
  return (
    <OutlineIcon className={className}>
      <rect x="4" y="2.5" width="16" height="19" rx="1.7" />
      <path d="M8 8.5h8M8 13.5h8M8 17.5h7" />
    </OutlineIcon>
  );
}

export function LayersIcon({ className }: { className?: string }) {
  return (
    <OutlineIcon className={className}>
      <path d="M12 3 22 9 12 15 2 9Z" />
      <path d="m2 15 10 6 10-6" />
    </OutlineIcon>
  );
}

export function SearchIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
      className={`shrink-0 ${className ?? ""}`}
    >
      <circle cx="10" cy="10" r="6.5" />
      <path d="m15 15 6 6" />
    </svg>
  );
}

export function LogoMark() {
  return (
    <span
      aria-hidden="true"
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control bg-brand"
    >
      <svg
        viewBox="0 0 32 32"
        width="32"
        height="32"
        fill="none"
        stroke="#ffffff"
        strokeWidth="2.6"
        focusable="false"
      >
        <path d="M8 10h16M8 16h16M8 22h11" />
      </svg>
    </span>
  );
}
