// Icons of the navigation shell, traced from the vector paths on pages 1-4 of
// docs/Case-Flow-UX-Simulation-V5.2-Anwaltstest.pdf. Decorative only: the
// text next to each icon carries the meaning.

import type { ReactNode } from "react";

// Drawn sizes in the simulation (measured in docs/simulation/p01.png):
// sidebar and search icons about 27 x 25 px, the layers and folder icons
// on Heute wichtig about 31 x 26 and 30 x 20 px.
export const NAV_ICON_SIZE = 30;
export const SEARCH_ICON_SIZE = 32;
export const PAGE_LAYERS_ICON_SIZE = 32;
export const PAGE_FOLDER_ICON_SIZE = 31;

export type IconProps = { className?: string; size?: number };

// The 24-unit paths are scaled to `size`; the stroke stays about 2 px.
function strokeFor(size: number): number {
  return Number(((2 * 24) / size).toFixed(2));
}

function OutlineIcon({
  children,
  className = "",
  size = 25,
}: {
  children: ReactNode;
  className?: string;
  size?: number;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={size === 25 ? 2 : strokeFor(size)}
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

export function CalendarIcon({ className, size }: IconProps) {
  return (
    <OutlineIcon className={className} size={size}>
      <rect x="2.5" y="4" width="19" height="17" rx="2" />
      <path d="M2.5 9h19M7.5 3v4M16.5 3v4" />
    </OutlineIcon>
  );
}

export function FolderIcon({ className, size }: IconProps) {
  return (
    <OutlineIcon className={className} size={size}>
      <path d="M1.5 9 5.5 5h6l2 2h9v12h-21Z" />
    </OutlineIcon>
  );
}

export function DocumentIcon({ className, size }: IconProps) {
  return (
    <OutlineIcon className={className} size={size}>
      <rect x="4" y="2.5" width="16" height="19" rx="1.7" />
      <path d="M8 8.5h8M8 13.5h8M8 17.5h7" />
    </OutlineIcon>
  );
}

export function LayersIcon({ className, size }: IconProps) {
  return (
    <OutlineIcon className={className} size={size}>
      <path d="M12 3 22 9 12 15 2 9Z" />
      <path d="m2 15 10 6 10-6" />
    </OutlineIcon>
  );
}

// Risiken & Widersprüche cards (p. 7): triangle and magnifier about
// 34 x 32 image px, so 28 CSS px.
export const RISK_ICON_SIZE = 28;

export function WarningIcon({ className, size }: IconProps) {
  return (
    <OutlineIcon className={className} size={size}>
      <path d="M12 3 2 20.5h20Z" />
      <path d="M12 9.5v5M12 17.5v.01" />
    </OutlineIcon>
  );
}

export function SearchIcon({ className, size = 20 }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={size === 20 ? 2 : strokeFor(size)}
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
