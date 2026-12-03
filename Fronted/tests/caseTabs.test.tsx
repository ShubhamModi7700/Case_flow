import { describe, expect, it } from "vitest";
import {
  CASE_TAB_BAR,
  CASE_TAB_URL_NAMES,
  FORMER_CASE_TAB_URL_NAMES,
  caseTabUrl,
  resolveCaseTab,
} from "../src/components/case-detail/caseTabs";
import type { TabName } from "../src/components/case-detail/types";

describe("case tab URL names", () => {
  it("are unique lowercase words without umlauts", () => {
    const names = Object.values(CASE_TAB_URL_NAMES);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });

  it("round-trip through caseTabUrl and resolveCaseTab", () => {
    for (const tab of Object.keys(CASE_TAB_URL_NAMES) as TabName[]) {
      const segment = caseTabUrl(12, tab).split("/").pop();
      expect(resolveCaseTab(segment)).toEqual({ tab, canonical: true });
    }
    expect(caseTabUrl(12, "overview")).toBe("/cases/12/falluebersicht");
    expect(caseTabUrl(12, "facts")).toBe("/cases/12/sachverhalt");
    expect(caseTabUrl(12, "todo")).toBe("/cases/12/was-ist-zu-tun");
    expect(caseTabUrl(12, "risks")).toBe("/cases/12/risiken");
    expect(caseTabUrl(12, "documents")).toBe("/cases/12/dokumente");
    expect(caseTabUrl(12, "draft_review")).toBe("/cases/12/schriftsatz-pruefen");
    expect(caseTabUrl(12, "draft_create")).toBe("/cases/12/entwurf-erstellen");
    expect(caseTabUrl(12, "assistant")).toBe("/cases/12/ki-chat");
    expect(caseTabUrl(12, "review")).toBe("/cases/12/ki-pruefung");
    expect(caseTabUrl(12, "activity")).toBe("/cases/12/aktivitaeten");
  });

  it("append query parameters when given (loop between Schriftsatz prüfen and Entwurf erstellen)", () => {
    expect(caseTabUrl(12, "draft_review", { entwurf: 21 })).toBe("/cases/12/schriftsatz-pruefen?entwurf=21");
    expect(caseTabUrl(12, "draft_create", { aus_pruefung: 3 })).toBe("/cases/12/entwurf-erstellen?aus_pruefung=3");
    expect(caseTabUrl(12, "draft_review", { a: "x y", b: 1 })).toBe("/cases/12/schriftsatz-pruefen?a=x+y&b=1");
    expect(caseTabUrl(12, "draft_review", {})).toBe("/cases/12/schriftsatz-pruefen");
    expect(caseTabUrl(12, "draft_review", undefined)).toBe("/cases/12/schriftsatz-pruefen");
  });

  it("resolve sachverhalt to the Sachverhalt tab without redirect", () => {
    expect(resolveCaseTab("sachverhalt")).toEqual({ tab: "facts", canonical: true });
  });

  it("resolve risiken to the Risiken tab without redirect", () => {
    expect(resolveCaseTab("risiken")).toEqual({ tab: "risks", canonical: true });
  });

  it("resolve schriftsatz-pruefen to the Schriftsatz prüfen tab without redirect", () => {
    expect(resolveCaseTab("schriftsatz-pruefen")).toEqual({ tab: "draft_review", canonical: true });
  });

  it("resolve entwurf-erstellen to the Entwurf erstellen tab without redirect", () => {
    expect(resolveCaseTab("entwurf-erstellen")).toEqual({ tab: "draft_create", canonical: true });
  });

  it("treat a missing tab as the overview without redirect", () => {
    expect(resolveCaseTab(undefined)).toEqual({ tab: "overview", canonical: true });
  });

  it("redirect an unknown name to the overview", () => {
    expect(resolveCaseTab("unbekannt")).toEqual({ tab: "overview", canonical: false });
    expect(resolveCaseTab("Dokumente")).toEqual({ tab: "overview", canonical: false });
    expect(resolveCaseTab("toString")).toEqual({ tab: "overview", canonical: false });
  });

  it("redirect a former name passed in explicitly", () => {
    const former: Record<string, TabName> = { "alter-name": "todo" };
    expect(resolveCaseTab("alter-name", former)).toEqual({ tab: "todo", canonical: false });
  });

  it.each([
    ["uebersicht", "overview"],
    ["handlungsempfehlung", "todo"],
    ["aufgaben", "todo"],
    ["verlauf", "activity"],
    ["ki-vorschlaege", "review"],
    ["ki-assistent", "assistant"],
  ] as const)("redirect the former name %s to %s", (former, tab) => {
    expect(resolveCaseTab(former)).toEqual({ tab, canonical: false });
  });

  it("keep former names apart from current names", () => {
    const current = new Set(Object.values(CASE_TAB_URL_NAMES));
    for (const former of Object.keys(FORMER_CASE_TAB_URL_NAMES)) {
      expect(current.has(former)).toBe(false);
    }
  });
});

describe("case tab bar", () => {
  it("lists the simulation tabs that have content, in simulation order", () => {
    // p. 9: Schriftsatz prüfen follows Dokumente; p. 10: Entwurf erstellen
    // follows Schriftsatz prüfen; KI-Chat (formerly KI-Assistent) stays last.
    expect(CASE_TAB_BAR.map((entry) => entry.tab)).toEqual([
      "overview",
      "facts",
      "todo",
      "risks",
      "documents",
      "draft_review",
      "draft_create",
      "assistant",
    ]);
    expect(CASE_TAB_BAR.map((entry) => entry.label)).toEqual([
      "Fallübersicht",
      "Sachverhalt",
      "Was ist zu tun?",
      "Risiken & Widersprüche",
      "Dokumente",
      "Schriftsatz prüfen",
      "Entwurf erstellen",
      "KI-Chat",
    ]);
  });
});
