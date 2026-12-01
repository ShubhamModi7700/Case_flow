import type { ComponentType } from "react";
import { Link, useLocation } from "react-router-dom";

import {
  CalendarIcon,
  DocumentIcon,
  FolderIcon,
  LayersIcon,
  NAV_ICON_SIZE,
  type IconProps,
} from "./ShellIcons";

type SidebarEntry = {
  label: string;
  to: string;
  end?: boolean;
  Icon: ComponentType<IconProps>;
  managerOnly?: boolean;
  /** Further path prefixes under which the entry is marked current. */
  activePrefixes?: string[];
};

// Order and labels as in the simulation (pages 1-4). "Einstellungen" opens the
// user administration and also covers its second section, Dokumentverarbeitung
// (/einstellungen/...); only managers see it.
const ENTRIES: SidebarEntry[] = [
  { label: "Heute wichtig", to: "/", end: true, Icon: CalendarIcon },
  { label: "Diese Woche", to: "/woche", Icon: CalendarIcon },
  { label: "Meine Fälle", to: "/cases", Icon: FolderIcon },
  { label: "Dokumente", to: "/documents", Icon: DocumentIcon },
  {
    label: "Einstellungen",
    to: "/users",
    Icon: LayersIcon,
    managerOnly: true,
    activePrefixes: ["/einstellungen"],
  },
];

function underPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export default function Sidebar({
  isManager,
}: {
  isManager: boolean;
}) {
  const { pathname } = useLocation();
  const entries = ENTRIES.filter(
    (entry) => !entry.managerOnly || isManager,
  );

  return (
    <nav
      aria-label="Hauptnavigation"
      className="h-full overflow-y-auto rounded-card border border-line bg-surface-subtle px-3 py-6"
    >
      <ul className="space-y-5">
        {entries.map(({ label, to, end, Icon, activePrefixes }) => {
          // Same rule as NavLink (exact with `end`, otherwise the path and
          // everything below it), plus the entry's extra prefixes.
          const isActive =
            (end ? pathname === to : underPrefix(pathname, to)) ||
            (activePrefixes ?? []).some((prefix) =>
              underPrefix(pathname, prefix),
            );
          return (
            <li key={to}>
              <Link
                to={to}
                aria-current={isActive ? "page" : undefined}
                className={[
                  "flex h-[52px] items-center gap-4 rounded-nav px-4 text-nav transition-colors",
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
                  isActive
                    ? "bg-brand-soft font-bold text-brand"
                    : "font-medium text-ink-soft hover:bg-canvas hover:text-ink",
                ].join(" ")}
              >
                <Icon
                  size={NAV_ICON_SIZE}
                  className={isActive ? "text-brand" : "text-muted"}
                />
                <span className="truncate">{label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
