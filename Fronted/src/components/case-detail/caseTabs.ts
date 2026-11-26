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
  overview: "uebersicht",
  "recommended-action": "handlungsempfehlung",
  documents: "dokumente",
  tasks: "aufgaben",
  timeline: "verlauf",
  assistant: "ki-assistent",
  KI: "ki-vorschlaege",
};

/** Former URL name → current tab. Links using these names redirect. */
export const FORMER_CASE_TAB_URL_NAMES: Readonly<Record<string, TabName>> = {};

export function caseTabUrl(caseId: number | string, tab: TabName): string {
  return `/cases/${caseId}/${CASE_TAB_URL_NAMES[tab]}`;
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
