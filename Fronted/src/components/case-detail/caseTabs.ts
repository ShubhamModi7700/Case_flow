import type { TabName } from "./types";

/**
 * Single place that maps case tabs to URL names.
 *
 * Renaming or regrouping tabs: change CASE_TAB_URL_NAMES and add the old
 * URL name to FORMER_CASE_TAB_URL_NAMES, so existing links redirect.
 */

export const CASE_DETAIL_ROUTE = "/cases/:caseId/:tab?";

export const DEFAULT_CASE_TAB: TabName = "overview";

export const CASE_TAB_URL_NAMES: Record<TabName, string> = {
  overview: "falluebersicht",
  facts: "sachverhalt",
  todo: "was-ist-zu-tun",
  risks: "risiken",
  documents: "dokumente",
  draft_review: "schriftsatz-pruefen",
  draft_create: "entwurf-erstellen",
  assistant: "ki-chat",
  review: "ki-pruefung",
  activity: "aktivitaeten",
};

/**
 * Tab bar, in the order of the UX simulation (p. 4, p. 9, p. 10). Only tabs
 * with content are listed. KI-Chat stays last. "review" and "activity"
 * are opened from the case header.
 */
export const CASE_TAB_BAR: ReadonlyArray<{ tab: TabName; label: string }> = [
  { tab: "overview", label: "Fallübersicht" },
  { tab: "facts", label: "Sachverhalt" },
  { tab: "todo", label: "Was ist zu tun?" },
  { tab: "risks", label: "Risiken & Widersprüche" },
  { tab: "documents", label: "Dokumente" },
  { tab: "draft_review", label: "Schriftsatz prüfen" },
  { tab: "draft_create", label: "Entwurf erstellen" },
  { tab: "assistant", label: "KI-Chat" },
];

export function isTabBarTab(value: unknown): value is TabName {
  return CASE_TAB_BAR.some((entry) => entry.tab === value);
}

/** Former URL name → current tab. Links using these names redirect. */
export const FORMER_CASE_TAB_URL_NAMES: Readonly<Record<string, TabName>> = {
  uebersicht: "overview",
  handlungsempfehlung: "todo",
  aufgaben: "todo",
  verlauf: "activity",
  "ki-vorschlaege": "review",
  // Tab "KI-Assistent" renamed to "KI-Chat" in the phase 3 cleanup.
  "ki-assistent": "assistant",
};

export function caseTabUrl(
  caseId: number | string,
  tab: TabName,
  params?: Readonly<Record<string, string | number>>,
): string {
  const path = `/cases/${caseId}/${CASE_TAB_URL_NAMES[tab]}`;
  if (!params) return path;
  const query = new URLSearchParams(
    Object.entries(params).map(([name, value]) => [name, String(value)]),
  ).toString();
  return query ? `${path}?${query}` : path;
}

export interface ResolvedCaseTab {
  tab: TabName;
  /** false: the URL must be replaced with caseTabUrl(caseId, tab). */
  canonical: boolean;
}

export function resolveCaseTab(
  urlName: string | undefined,
  formerUrlNames: Readonly<Record<string, TabName>> = FORMER_CASE_TAB_URL_NAMES,
): ResolvedCaseTab {
  if (urlName === undefined || urlName === "") {
    return { tab: DEFAULT_CASE_TAB, canonical: true };
  }

  const current = (Object.keys(CASE_TAB_URL_NAMES) as TabName[]).find(
    (tab) => CASE_TAB_URL_NAMES[tab] === urlName,
  );
  if (current) {
    return { tab: current, canonical: true };
  }

  if (Object.hasOwn(formerUrlNames, urlName)) {
    return { tab: formerUrlNames[urlName], canonical: false };
  }

  return { tab: DEFAULT_CASE_TAB, canonical: false };
}
