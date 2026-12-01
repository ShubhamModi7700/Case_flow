import { NavLink } from "react-router-dom";

// The two sections of "Einstellungen" (managers only): the existing user
// administration and the monitoring of document processing. Same look as the
// case tab bar (TabButton).
export const SETTINGS_SECTIONS = [
  { label: "Benutzer", to: "/users" },
  { label: "Dokumentverarbeitung", to: "/einstellungen/verarbeitung" },
] as const;

export default function SettingsNav() {
  return (
    <div className="mb-8">
      <p className="text-kicker font-semibold uppercase tracking-wide text-muted">
        Einstellungen
      </p>
      <div className="mt-3 border-b border-line pb-1.5">
        <nav aria-label="Einstellungen" className="flex flex-wrap gap-2">
          {SETTINGS_SECTIONS.map(({ label, to }) => (
            <NavLink
              key={to}
              to={to}
              end
              className={({ isActive }) =>
                `rounded-nav px-7 py-3 text-sm ${
                  isActive
                    ? "bg-brand-soft font-semibold text-brand"
                    : "text-muted hover:text-ink"
                }`
              }
            >
              {label}
            </NavLink>
          ))}
        </nav>
      </div>
    </div>
  );
}
