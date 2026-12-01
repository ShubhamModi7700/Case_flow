import { describe, expect, it } from "vitest";

import { formatFileSize } from "../src/utils/fileHelpers";

// Dokumentverwaltung (pages/DocumentsPage.tsx) shows sizes with this helper.
// Same German decimal comma as the Dokumente tab of a case.
describe("formatFileSize", () => {
  it("uses a German decimal comma for KB, MB and GB", () => {
    expect(formatFileSize(73_011)).toBe("71,3 KB");
    expect(formatFileSize(1_258_291)).toBe("1,2 MB");
    expect(formatFileSize(1.5 * 1024 ** 3)).toBe("1,5 GB");
  });

  it("shows bytes without decimals and keeps the empty case", () => {
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(0)).toBe("0 B");
    expect(formatFileSize(Number.NaN)).toBe("0 B");
  });
});
