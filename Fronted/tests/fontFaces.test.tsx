import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Lato (the font of the UX simulation) is bundled locally under
// src/assets/fonts with its OFL licence; no CDN, no npm dependency.

// Under jsdom, `URL` is jsdom's class, so paths are built with node:path.
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const srcPath = (relative: string) => resolve(SRC, relative);

const css = readFileSync(srcPath("index.css"), "utf8");

function fontFaces(): { weight: string; url: string; family: string }[] {
  return [...css.matchAll(/@font-face\s*{([^}]*)}/g)].map(([, body]) => ({
    family: /font-family:\s*"?([^";]+)"?;/.exec(body)?.[1] ?? "",
    weight: /font-weight:\s*(\d+);/.exec(body)?.[1] ?? "",
    url: /url\("?([^")]+)"?\)\s*format\("woff2"\)/.exec(body)?.[1] ?? "",
  }));
}

describe("bundled Lato font", () => {
  it("declares Lato 400, 600 and 700 as local woff2 files", () => {
    const faces = fontFaces();
    expect(faces.map((face) => [face.family, face.weight])).toEqual([
      ["Lato", "400"],
      ["Lato", "600"],
      ["Lato", "700"],
    ]);
    for (const face of faces) {
      expect(face.url).toMatch(/^\.\/assets\/fonts\/lato-\d{3}\.woff2$/);
    }
  });

  it("ships each declared file as real woff2 data", () => {
    for (const face of fontFaces()) {
      const file = srcPath(face.url.replace(/^\.\//, ""));
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file).subarray(0, 4).toString("latin1")).toBe("wOF2");
    }
  });

  it("ships the SIL Open Font License next to the fonts", () => {
    const licence = readFileSync(srcPath("assets/fonts/OFL.txt"), "utf8");
    expect(licence).toContain("SIL OPEN FONT LICENSE Version 1.1");
    expect(licence).toContain('Reserved Font Name "Lato"');
  });

  it("uses Lato as the main font with the system fonts as fallback", () => {
    const stack = /--font-sans:\s*([^;]+);/.exec(css)?.[1].replace(/\s+/g, " ").trim();
    expect(stack?.startsWith("Lato,")).toBe(true);
    expect(stack).toContain("system-ui");
    expect(stack).toContain("sans-serif");
  });

  it("loads no font from a remote server", () => {
    expect(css).not.toMatch(/url\(\s*"?https?:/);
    expect(css).not.toMatch(/@import\s+url\(/);
  });
});
