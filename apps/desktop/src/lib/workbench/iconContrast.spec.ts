/**
 * The one measurement that decides a desktop icon label's readability.
 *
 * The five-phase decision was "white text on a picture", and it is right — right and insufficient,
 * because white on a white picture measures 1.00:1 whichever opacity it is drawn at. What fixes it
 * is a plate behind the label, and these cases hold the number that plate's alpha is: the smallest
 * step that clears WCAG AA (4.5:1) against the worst picture a session can choose.
 *
 * The ratios are recomputed from the exported constant, so making the plate fainter turns this red
 * rather than quietly lowering the floor a person reads through.
 */
import { describe, expect, it } from "vitest";

import {
  LABEL_PLATE_ALPHA,
  LABEL_PLATE_RGB,
  LABEL_TEXT_RGB,
  composite,
  contrastRatio,
  relativeLuminance,
} from "@/lib/workbench/iconContrast";

/** The worst backdrop the desk can produce: a picture that is pure white. */
const WHITE: [number, number, number] = [255, 255, 255];

/** A picture's own colour under the label, as the desk would draw it. */
function ratioOver(backdrop: [number, number, number]): number {
  const plate = composite(LABEL_PLATE_RGB, LABEL_PLATE_ALPHA, backdrop);
  return contrastRatio(LABEL_TEXT_RGB, plate);
}

describe("the desktop icon label", () => {
  it("clears WCAG AA against the worst picture a session can choose", () => {
    // A photograph of snow: the case the 95%-white label shipped broken on (ratio 1.00).
    expect(ratioOver(WHITE), "white text needs help on a white picture, and the plate is it").toBeGreaterThanOrEqual(
      4.5,
    );
  });

  it("measures the 95% label it replaced as the failure it was", () => {
    // The arithmetic that motivated the change, kept so the reasoning is checkable rather than a
    // claim in a comment: opacity alone cannot rescue white text from a white backdrop.
    const faint = composite(LABEL_TEXT_RGB, 0.95, WHITE);
    expect(contrastRatio(faint, WHITE)).toBeCloseTo(1.0, 2);
    expect(contrastRatio(LABEL_TEXT_RGB, WHITE), "and 100% opacity is no better").toBeCloseTo(1.0, 2);
  });

  it("is darker than plain text but not a pill: the plate stops just past what AA asks", () => {
    // The chosen alpha is inside a narrow band. Below ~0.52 a white picture fails AA; far above
    // 0.6 the label reads as a button on the desk. Both bounds are asserted so the constant cannot
    // wander in either direction without a person deciding to.
    expect(LABEL_PLATE_ALPHA).toBeGreaterThanOrEqual(0.55);
    expect(LABEL_PLATE_ALPHA).toBeLessThanOrEqual(0.62);
    const fainter = contrastRatio(LABEL_TEXT_RGB, composite(LABEL_PLATE_RGB, 0.5, WHITE));
    expect(fainter, "half-opacity is the failure that this margin exists to clear").toBeLessThan(4.5);
  });

  it("reads far better on every backdrop the build ships than on the white worst case", () => {
    // The three gradients' darkest and lightest stops, plus a mid grey. The white case decides the
    // number; these say it is not a floor for the pictures the product actually draws.
    const backdrops: [name: string, rgb: [number, number, number]][] = [
      ["aurora lightest", [21, 94, 117]],
      ["dawn lightest", [180, 83, 9]],
      ["forest lightest", [63, 98, 18]],
      ["mid grey", [128, 128, 128]],
    ];
    for (const [name, rgb] of backdrops) {
      expect(ratioOver(rgb), name).toBeGreaterThan(ratioOver(WHITE));
    }
    // And the shipped dark washes are comfortably past AAA, which is why they never needed the plate.
    expect(ratioOver([30, 27, 75])).toBeGreaterThan(7);
  });

  it("computes luminance the way WCAG does, so the numbers above mean what they say", () => {
    expect(relativeLuminance([0, 0, 0])).toBe(0);
    expect(relativeLuminance([255, 255, 255])).toBeCloseTo(1, 6);
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 6);
    expect(contrastRatio([255, 255, 255], [255, 255, 255])).toBe(1);
    // The order of the arguments does not matter: a ratio is symmetric.
    expect(contrastRatio([0, 0, 0], [128, 128, 128])).toBeCloseTo(contrastRatio([128, 128, 128], [0, 0, 0]), 6);
  });

  it("composites a plate over a picture the way a browser does", () => {
    expect(composite([0, 0, 0], 0, [200, 100, 50]), "no plate leaves the picture alone").toEqual([200, 100, 50]);
    expect(composite([0, 0, 0], 1, [200, 100, 50]), "a solid plate is the plate").toEqual([0, 0, 0]);
    expect(composite([0, 0, 0], 0.5, [200, 100, 50])).toEqual([100, 50, 25]);
  });
});
