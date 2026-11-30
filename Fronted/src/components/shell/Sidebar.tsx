import type { ComponentType } from "react";
import { NavLink } from "react-router-dom";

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
};

// Order and labels as in the simulation (pages 1-4). "Diese Woche" shows the
// existing dashboard until its own page is built; "Einstellungen" opens the
// user administration, which only managers may use.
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
  },
];

export default function Sidebar({
  isManager,
}: {
  isManager: boolean;
}) {
  const entries = ENTRIES.filter(
    (entry) => !entry.managerOnly || isManager,
  );

  return (
    <nav
      aria-label="Hauptnavigation"
      className="h-full overflow-y-auto rounded-card border border-line bg-surface-subtle px-3 py-6"
    >
      <ul className="space-y-5">
        {entries.map(({ label, to, end, Icon }) => (
          <li key={to}>
            <NavLink
              to={to}
              end={end}
              className={({ isActive }) =>
                [
                  "flex h-[52px] items-center gap-4 rounded-nav px-4 text-nav transition-colors",
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
                  isActive
                    ? "bg-brand-soft font-bold text-brand"
                    : "font-medium text-ink-soft hover:bg-canvas hover:text-ink",
                ].join(" ")
              }
            >
              {({ isActive }) => (
                <>
                  <Icon
                    size={NAV_ICON_SIZE}
                    className={
                      isActive ? "text-brand" : "text-muted"
                    }
                  />
                  <span className="truncate">{label}</span>
                </>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
