import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";

import {
  ClassificationBadge,
  ClassificationLabel,
} from "../src/components/ranking/rankingDisplay";
import type { RankingClass } from "../src/types/dashboard";

// One colour scheme for the Einstufung: the dot (Heute wichtig, Diese Woche)
// and the badge (Alle Vorgänge) use the same colour token per classification.

afterEach(cleanup);

const EXPECTED: [RankingClass, string][] = [
  ["Hoch", "danger"],
  ["Mittel", "warning"],
  ["Im Blick", "brand"],
  ["Geplant", "muted"],
];

function dotTone(classification: RankingClass) {
  const { container } = render(<ClassificationLabel classification={classification} />);
  const dot = container.querySelector('span.rounded-full[aria-hidden="true"]');
  return dot?.className.match(/\bbg-([a-z-]+)/)?.[1];
}

function badgeTone(classification: RankingClass) {
  const { container } = render(<ClassificationBadge classification={classification} />);
  // Skip font sizes (text-sm, text-lg …); the colour token is the other text-*.
  const sizes = /^(xs|sm|base|lg|\d*xl)$/;
  const tones = [...(container.firstElementChild as HTMLElement).className.matchAll(/\btext-([a-z-]+)/g)]
    .map((match) => match[1])
    .filter((value) => !sizes.test(value));
  return tones.length === 1 ? tones[0] : tones.join(",");
}

describe("Einstufung colours", () => {
  it.each(EXPECTED)("dot and badge of %s both use %s", (classification, tone) => {
    expect(badgeTone(classification)).toBe(tone);
    expect(dotTone(classification)).toBe(tone);
  });
});
