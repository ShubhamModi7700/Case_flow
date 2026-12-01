import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import App from "../src/App";
import { api } from "../src/api";
import type { UserRole } from "../src/types";

// Tests for the application frame (top bar and sidebar) from the UX
// simulation V5.2. They render the real App route table at literal URLs.
// The pages are stubs except the case list, which carries the search field
// and the "Fall anlegen" button.

const auth = vi.hoisted(() => ({
  user: {
    id: 7,
    email: "test@example.org",
    full_name: "Test Person",
    role: "Manager" as UserRole,
  },
  logout: vi.fn(async () => {}),
}));

vi.mock("../src/api", () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock("../src/AuthContext", () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => children,
  useAuth: () => ({
    user: auth.user,
    loading: false,
    login: vi.fn(),
    logout: auth.logout,
  }),
}));

vi.mock("../src/pages/WeekPage", () => ({
  default: () => <div>Woche-Inhalt</div>,
}));
vi.mock("../src/pages/TodayPage", () => ({
  default: () => <div>Heute-Inhalt</div>,
}));
vi.mock("../src/pages/CaseDetail", () => ({
  default: () => <div>Fall-Inhalt</div>,
}));
vi.mock("../src/pages/DocumentsPage", () => ({
  default: () => <div>Dokumente-Inhalt</div>,
}));
vi.mock("../src/pages/Users", () => ({
  default: () => <div>Benutzer-Inhalt</div>,
}));
vi.mock("../src/pages/CreateCase", () => ({
  default: () => <div>Fall-anlegen-Inhalt</div>,
}));
vi.mock("../src/pages/Login", () => ({
  default: () => <div>Login-Seite</div>,
}));

// The monitoring page is not stubbed: its manager check is under test here.
const MONITORING = {
  generated_at: "2026-12-01T09:00:00+00:00",
  documents_by_status: { Ready: 1 },
  jobs_by_status: { Ready: 1 },
  rates: [],
  stuck_jobs: { waiting_threshold_minutes: 30, lease_minutes: 30, total: 0, items: [] },
  turnaround: { days: 30, count: 0, median_seconds: null, p90_seconds: null },
};

function monitoringCalls() {
  return vi.mocked(api.get).mock.calls.filter(([url]) => url === "/monitoring/document-processing");
}

function open(path: string, role: UserRole = "Manager") {
  auth.user = { ...auth.user, role };
  window.history.replaceState(null, "", path);
  render(<App />);
}

function sidebar() {
  return screen.getByRole("navigation", { name: "Hauptnavigation" });
}

function sidebarLinks() {
  return within(sidebar())
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);
}

function currentLinks() {
  return within(sidebar())
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent);
}

beforeEach(() => {
  auth.logout.mockClear();
  vi.mocked(api.get).mockReset().mockImplementation(async (url: string) => {
    // The case list also reads the server date and the review count.
    if (url === "/dashboard/today") {
      return { data: { today: "2026-11-26", timezone: "Europe/Berlin", total_open_cases: 0, items: [] } };
    }
    if (url === "/dashboard/summary") {
      return { data: { pending_ai_suggestions: 0, pending_management_summaries: 0 } };
    }
    if (url === "/monitoring/document-processing") return { data: MONITORING };
    if (url !== "/cases/") throw new Error(`unexpected GET ${url}`);
    return { data: [] };
  });
});
afterEach(cleanup);

describe("sidebar", () => {
  it("lists the five entries in order with their targets for a manager", () => {
    open("/");
    expect(sidebarLinks()).toEqual([
      ["Heute wichtig", "/"],
      ["Diese Woche", "/woche"],
      ["Meine Fälle", "/cases"],
      ["Dokumente", "/documents"],
      ["Einstellungen", "/users"],
    ]);
  });

  it("marks only Meine Fälle as current on /cases/1/dokumente", async () => {
    open("/cases/1/dokumente");
    expect(await screen.findByText("Fall-Inhalt")).toBeTruthy();
    expect(currentLinks()).toEqual(["Meine Fälle"]);
  });

  it("shows the week page under /woche with Diese Woche as current", async () => {
    open("/woche");
    expect(await screen.findByText("Woche-Inhalt")).toBeTruthy();
    expect(currentLinks()).toEqual(["Diese Woche"]);
  });

  it("opens the user administration from Einstellungen", async () => {
    open("/");
    await userEvent.click(within(sidebar()).getByRole("link", { name: "Einstellungen" }));
    expect(window.location.pathname).toBe("/users");
    expect(await screen.findByText("Benutzer-Inhalt")).toBeTruthy();
    expect(currentLinks()).toEqual(["Einstellungen"]);
  });

  it("keeps Einstellungen current on the Dokumentverarbeitung section", async () => {
    open("/einstellungen/verarbeitung");
    expect(await screen.findByRole("heading", { name: "Dokumentverarbeitung" })).toBeTruthy();
    expect(currentLinks()).toEqual(["Einstellungen"]);
  });

  it("sends /einstellungen to the Benutzer section", async () => {
    open("/einstellungen");
    expect(await screen.findByText("Benutzer-Inhalt")).toBeTruthy();
    expect(window.location.pathname).toBe("/users");
    expect(currentLinks()).toEqual(["Einstellungen"]);
  });

  it.each<UserRole>(["User", "Viewer", "Shareholder"])(
    "shows the role %s the manager-access state on /einstellungen/verarbeitung, without loading",
    async (role) => {
      open("/einstellungen/verarbeitung", role);
      expect(await screen.findByText("Managerzugriff ist erforderlich.")).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Dokumentverarbeitung" })).toBeNull();
      expect(within(sidebar()).queryByRole("link", { name: "Einstellungen" })).toBeNull();
      expect(monitoringCalls()).toHaveLength(0);
    },
  );

  it("draws the sidebar icons and the search icon at the size of the simulation", () => {
    open("/");
    const icons = within(sidebar()).getAllByRole("link").map((link) => link.querySelector("svg"));
    expect(icons.map((icon) => icon?.getAttribute("width"))).toEqual(["30", "30", "30", "30", "30"]);
    // Stroke scaled so that the line stays about 2 px wide.
    expect(icons[0]?.getAttribute("stroke-width")).toBe("1.6");
    const search = screen.getByRole("search").querySelector("svg");
    expect(search?.getAttribute("width")).toBe("32");
  });

  it.each<UserRole>(["User", "Viewer", "Shareholder"])(
    "hides Einstellungen for the role %s",
    (role) => {
      open("/", role);
      expect(sidebarLinks().map(([label]) => label)).toEqual([
        "Heute wichtig",
        "Diese Woche",
        "Meine Fälle",
        "Dokumente",
      ]);
    },
  );
});

describe("search field in the top bar", () => {
  it("sends the text to the case search", async () => {
    open("/");
    const field = screen.getByRole("searchbox", { name: "Fälle durchsuchen" });
    expect(field.getAttribute("placeholder")).toBe("Fälle durchsuchen");

    await userEvent.type(field, "Müller & Co{Enter}");

    expect(window.location.pathname).toBe("/cases");
    expect(new URLSearchParams(window.location.search).get("search")).toBe("Müller & Co");
    // "Alle N Vorgänge" once loaded, "Alle Vorgänge" before.
    expect(await screen.findByRole("heading", { name: /^Alle (\d+ )?Vorgänge$/ })).toBeTruthy();
    expect((field as HTMLInputElement).value).toBe("");
  });

  it("updates the case list when the user is already on it", async () => {
    open("/cases?search=alt");
    const pageField = await screen.findByPlaceholderText(/^Fallnummer, Titel/);
    expect((pageField as HTMLInputElement).value).toBe("alt");

    await userEvent.type(
      screen.getByRole("searchbox", { name: "Fälle durchsuchen" }),
      "neu{Enter}",
    );

    expect(new URLSearchParams(window.location.search).get("search")).toBe("neu");
    await waitFor(() => expect((pageField as HTMLInputElement).value).toBe("neu"));
    await waitFor(() => {
      const caseCalls = vi.mocked(api.get).mock.calls.filter(([url]) => url === "/cases/");
      expect(caseCalls.at(-1)?.[1]).toEqual(
        expect.objectContaining({ params: expect.objectContaining({ search: "neu" }) }),
      );
    });
  });
});

describe("user menu", () => {
  it("shows name and role and logs out with Abmelden", async () => {
    open("/");
    const button = screen.getByRole("button", { name: /Benutzermenü/ });
    expect(button.textContent).toBe("TP");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "Abmelden" })).toBeNull();

    await userEvent.click(button);

    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Test Person")).toBeTruthy();
    expect(screen.getByText("Geschäftsführung")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Abmelden" }));

    expect(auth.logout).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(window.location.pathname).toBe("/login"));
    expect(await screen.findByText("Login-Seite")).toBeTruthy();
  });

  it("works by keyboard and closes with Escape", async () => {
    open("/");
    const button = screen.getByRole("button", { name: /Benutzermenü/ });
    button.focus();

    await userEvent.keyboard("{Enter}");
    expect(button.getAttribute("aria-expanded")).toBe("true");

    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Abmelden" }));

    await userEvent.keyboard("{Escape}");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "Abmelden" })).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});

describe("page layout next to the sidebar", () => {
  // Under jsdom, `URL` is jsdom's class, so paths are built with node:path.
  const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
  const read = (relative: string) => readFileSync(resolve(SRC, relative), "utf8");
  // Every page shown inside the frame (Login has its own full-screen layout).
  const SHELL_PAGES = readdirSync(resolve(SRC, "pages")).filter(
    (file) => file.endsWith(".tsx") && file !== "Login.tsx",
  );

  it("defines the 29 px gap of p. 1 between sidebar and page as a token", () => {
    expect(read("index.css")).toMatch(/--spacing-page-gutter:\s*29px;/);
  });

  it("defines the maximum page width and the reading width as tokens", () => {
    expect(read("index.css")).toMatch(/--spacing-page-max:\s*1440px;/);
    expect(read("index.css")).toMatch(/--spacing-reading:\s*80ch;/);
  });

  // On wide screens every page is capped at --spacing-page-max and stays left
  // next to the sidebar: one wrapper in main, without auto margins, so the
  // extra space is on the right. Its own gutter (xl:px-page-gutter) stays
  // inside the cap, on both sides.
  it.each([
    ["/", "Heute-Inhalt"],
    ["/woche", "Woche-Inhalt"],
    ["/cases", null],
    ["/cases/new", "Fall-anlegen-Inhalt"],
    ["/cases/1", "Fall-Inhalt"],
    ["/documents", "Dokumente-Inhalt"],
    ["/users", "Benutzer-Inhalt"],
    ["/einstellungen/verarbeitung", null],
  ])("%s is capped at the shared page width, left-aligned", async (path, stubText) => {
    open(path);
    const page = stubText
      ? await screen.findByText(stubText)
      : await screen.findByRole("heading", { level: 1 });
    const main = screen.getByRole("main");
    expect(main.children).toHaveLength(1);
    const wrapper = main.firstElementChild as HTMLElement;
    expect(wrapper.className).toBe("max-w-page-max");
    expect(wrapper.contains(page)).toBe(true);
    for (let element: HTMLElement | null = page; element && element !== main; element = element.parentElement) {
      expect(element.className).not.toMatch(/\bmx-auto\b|\bm[lx]-auto\b|\bjustify-center\b/);
    }
  });

  it.each(SHELL_PAGES)("%s sits to the left next to the sidebar, not centred", (file) => {
    const source = read(`pages/${file}`);
    expect(source).not.toMatch(/\bmx-auto\b/);
  });

  // Pages fill the width up to the right edge, with the same 29 px gutter on
  // the right as next to the sidebar (from 1280 px). Small controls may keep
  // their own limits (max-w-md, max-w-56 …); a page-width limit may not.
  it.each(SHELL_PAGES)("%s fills the width with the 29 px gutter on both sides", (file) => {
    const source = read(`pages/${file}`);
    expect(source).not.toMatch(/\bmax-w-(?:\[\d+px\]|[3-7]xl)\b/);
    expect(source).toContain("xl:px-page-gutter");
    expect(source).not.toContain("xl:pl-page-gutter");
  });

  it("gives the shared load-error state the same gutter on both sides", () => {
    const source = read("components/ranking/rankingDisplay.tsx");
    expect(source).toContain("xl:px-page-gutter");
    expect(source).not.toContain("xl:pl-page-gutter");
  });

  it("leaves the frame unchanged: sidebar and main side by side, main without its own padding", () => {
    open("/");
    const main = screen.getByRole("main");
    expect(main.id).toBe("inhalt");
    expect(main.className).toBe("min-w-0 flex-1 focus:outline-none");
    expect(main.parentElement?.className).toBe("flex items-start pl-4 xl:pl-[23px]");
    expect(main.previousElementSibling?.contains(sidebar())).toBe(true);
  });
});

describe("Fall anlegen on the case list", () => {
  it.each<[UserRole, boolean]>([
    ["Manager", true],
    ["User", true],
    ["Viewer", false],
    ["Shareholder", false],
  ])("for the role %s: shown = %s", async (role, shown) => {
    open("/cases", role);
    expect(await screen.findByRole("heading", { name: "Alle Vorgänge" })).toBeTruthy();
    const link = screen.queryByRole("link", { name: "+ Fall anlegen" });
    expect(link !== null).toBe(shown);
    if (link) expect(link.getAttribute("href")).toBe("/cases/new");
  });
});
