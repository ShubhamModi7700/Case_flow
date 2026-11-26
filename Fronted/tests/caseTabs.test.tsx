import { describe, expect, it } from "vitest";
import {
  CASE_TAB_URL_NAMES,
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
    expect(caseTabUrl(12, "documents")).toBe("/cases/12/dokumente");
  });

  it("treat a missing tab as the overview without redirect", () => {
    expect(resolveCaseTab(undefined)).toEqual({ tab: "overview", canonical: true });
  });

  it("redirect an unknown name to the overview", () => {
    expect(resolveCaseTab("unbekannt")).toEqual({ tab: "overview", canonical: false });
    expect(resolveCaseTab("Dokumente")).toEqual({ tab: "overview", canonical: false });
    expect(resolveCaseTab("toString")).toEqual({ tab: "overview", canonical: false });
  });

  it("redirect a former name to its current tab", () => {
    const former: Record<string, TabName> = { "was-ist-zu-tun": "recommended-action" };
    expect(resolveCaseTab("was-ist-zu-tun", former)).toEqual({
      tab: "recommended-action",
      canonical: false,
    });
  });
});
