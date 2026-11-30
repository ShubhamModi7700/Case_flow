import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";
import { Link, useNavigate } from "react-router-dom";

import type { UserRole } from "../../types";
import { LogoMark, SEARCH_ICON_SIZE, SearchIcon } from "./ShellIcons";

// Same labels as the role selection on the user administration page.
const ROLE_LABELS: Record<UserRole, string> = {
  Manager: "Geschäftsführung",
  User: "Benutzer",
  Shareholder: "Shareholder",
  Viewer: "Betrachter",
};

const FOCUS_RING =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

function getInitials(fullName: string, email = ""): string {
  const words = fullName.trim().split(/\s+/).filter(Boolean);

  if (words.length === 0) {
    return email.charAt(0).toUpperCase() || "?";
  }

  const first = words[0].charAt(0);
  const last = words.length > 1 ? words[words.length - 1].charAt(0) : "";

  return (first + last).toUpperCase();
}

function CaseSearch() {
  const navigate = useNavigate();
  const [text, setText] = useState("");

  function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();

    const query = text.trim();

    // Goes to the existing case search. A search inside a single case does
    // not exist yet, hence "Fälle durchsuchen" instead of the simulation's
    // "In diesem Fall suchen".
    navigate(
      query
        ? `/cases?search=${encodeURIComponent(query)}`
        : "/cases",
    );
    setText("");
  }

  return (
    <form
      role="search"
      onSubmit={handleSubmit}
      className="flex h-[41px] w-full max-w-search items-center gap-2 rounded-control border border-line bg-canvas px-3 text-muted focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/20"
    >
      <SearchIcon size={SEARCH_ICON_SIZE} />
      <label htmlFor="shell-case-search" className="sr-only">
        Fälle durchsuchen
      </label>
      <input
        id="shell-case-search"
        type="search"
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="Fälle durchsuchen"
        autoComplete="off"
        className="h-full min-w-0 flex-1 bg-transparent text-search text-ink outline-none placeholder:text-muted"
      />
    </form>
  );
}

function UserMenu({
  fullName,
  email,
  role,
  onLogout,
}: {
  fullName: string;
  email: string;
  role: UserRole;
  onLogout: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;

    function handlePointerDown(event: MouseEvent) {
      if (!wrapperRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    document.addEventListener("mousedown", handlePointerDown);

    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [open]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && open) {
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    }
  }

  return (
    <div
      ref={wrapperRef}
      className="relative shrink-0"
      onKeyDown={handleKeyDown}
      onBlur={(event) => {
        // Close when keyboard focus leaves the menu.
        if (
          event.relatedTarget &&
          !wrapperRef.current?.contains(event.relatedTarget as Node)
        ) {
          setOpen(false);
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-label={`Benutzermenü für ${fullName}`}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className={`flex h-10 w-10 items-center justify-center rounded-full bg-surface-muted text-initials font-bold text-ink-soft hover:bg-line ${FOCUS_RING}`}
      >
        {getInitials(fullName, email)}
      </button>

      <div
        id={panelId}
        hidden={!open}
        className="absolute right-0 top-full z-40 mt-2 w-64 rounded-control border border-line bg-surface p-4 shadow-lg"
      >
        <p className="truncate font-semibold text-ink">{fullName}</p>
        <p className="mt-1 text-sm text-muted">
          {ROLE_LABELS[role] ?? role}
        </p>

        <button
          type="button"
          onClick={onLogout}
          className={`mt-4 w-full rounded-control border border-line px-4 py-2 text-sm font-semibold text-ink-soft hover:bg-canvas ${FOCUS_RING}`}
        >
          Abmelden
        </button>
      </div>
    </div>
  );
}

export default function TopBar({
  fullName,
  email,
  role,
  onLogout,
}: {
  fullName: string;
  email: string;
  role: UserRole;
  onLogout: () => void;
}) {
  return (
    <header className="sticky top-0 z-30 flex h-topbar items-center gap-4 border-b border-line bg-surface px-4 xl:gap-5 xl:px-7">
      <Link
        to="/"
        className={`flex shrink-0 items-center gap-3 rounded-control ${FOCUS_RING}`}
      >
        <LogoMark />
        <span className="leading-tight">
          <span className="block text-kicker font-semibold uppercase tracking-wide text-muted">
            AI Agents
          </span>
          <span className="block text-wordmark font-black text-ink">
            Case Flow
          </span>
        </span>
      </Link>

      <div className="ml-auto flex min-w-0 flex-1 justify-end">
        <CaseSearch />
      </div>

      <UserMenu
        fullName={fullName}
        email={email}
        role={role}
        onLogout={onLogout}
      />
    </header>
  );
}
