/**
 * Which rows get drawn, at every position of the scrollbar.
 *
 * The ends of the list and the exact seams are the cases a screenshot never shows: a listing whose
 * last row is missing, a strip of nothing at the bottom, a spacer that is a row too tall. They are
 * all arithmetic, so they are all here.
 */
import { describe, expect, it } from "vitest";

import { UNMEASURED_ROWS, gridBands, gridWindow, rowBands, rowWindow } from "./window";

/** A listing of `count` rows, a screenful of `viewport`, rows `pitch` tall. */
function windowAt(scrolled: number, options: Partial<Parameters<typeof rowWindow>[0]> = {}) {
  return rowWindow({ scrolled, viewport: 300, pitch: 30, count: 1000, overscan: 3, ...options });
}

/** The same, four tiles across and 90 pixels to a row: the grid's own fixture. */
function gridAt(scrolled: number, options: Partial<Parameters<typeof gridWindow>[0]> = {}) {
  return gridWindow({ scrolled, viewport: 300, pitch: 90, columns: 4, count: 1000, overscan: 3, ...options });
}

/** The whole content height, which the spacers and the drawn rows have to add up to. */
function covered(window: ReturnType<typeof rowWindow>, pitch = 30): number {
  return window.before + (window.last - window.first) * pitch + window.after;
}

/** How many rows the window covers, spacers included. */
function coveredInRows(window: ReturnType<typeof rowWindow>): number {
  return window.last - window.first;
}

describe("the window over a long listing", () => {
  it("draws a screenful at the top, with a spacer for everything under it", () => {
    const window = windowAt(0);

    expect(window.first).toBe(0);
    expect(window.before).toBe(0);
    // Ten rows fit in 300px, plus the overscan below.
    expect(window.last).toBe(13);
    expect(window.after).toBe((1000 - 13) * 30);
  });

  it("follows the scrollbar", () => {
    const window = windowAt(3000);

    // 3000 / 30 = row 100, minus the overscan above.
    expect(window.first).toBe(97);
    expect(window.before).toBe(97 * 30);
    expect(window.last).toBe(113);
  });

  it("draws to the last row and no further when the bottom is reached", () => {
    const window = windowAt(29_700);

    expect(window.last).toBe(1000);
    expect(window.after).toBe(0);
    expect(window.first).toBeLessThan(1000);
  });

  it("keeps the content as tall as the listing is, wherever it is scrolled", () => {
    for (const scrolled of [0, 7, 3000, 12_345, 29_700, 40_000]) {
      expect(covered(windowAt(scrolled)), `scrolled to ${scrolled}`).toBe(1000 * 30);
    }
  });

  it("asks for nothing when the listing has no rows", () => {
    expect(windowAt(0, { count: 0 })).toEqual({ first: 0, last: 0, before: 0, after: 0 });
  });

  it("draws a screenful of rows before any of them has been measured", () => {
    // A panel that has not been laid out yet reports no row height, and answering "draw nothing"
    // would leave it empty until something else woke it up.
    const window = windowAt(0, { pitch: 0 });

    expect(window.first).toBe(0);
    expect(window.last).toBe(UNMEASURED_ROWS);
    expect(coveredInRows(window)).toBe(UNMEASURED_ROWS);
  });

  it("does not draw more rows than there are, before they are measured", () => {
    expect(windowAt(0, { pitch: 0, count: 3 }).last).toBe(3);
  });

  it("draws a screenful when the container has not been measured yet", () => {
    // A panel inside a tab that has not been shown is nought pixels tall, and answering "draw
    // nothing" would leave it looking empty until something else woke it up.
    const window = windowAt(0, { viewport: 0 });

    expect(window.last).toBeGreaterThan(0);
  });

  it("does not ask for rows before the first or past the last", () => {
    const top = windowAt(0, { overscan: 50 });
    const bottom = windowAt(29_700, { overscan: 50 });

    expect(top.first).toBe(0);
    expect(bottom.last).toBe(1000);
    expect(bottom.first).toBeGreaterThanOrEqual(0);
  });

  it("places every row of a listing, drawn or not", () => {
    const bands = rowBands(["a", "b", "c"], 100, 30);

    expect(bands).toEqual([
      { path: "a", top: 100, bottom: 130 },
      { path: "b", top: 130, bottom: 160 },
      { path: "c", top: 160, bottom: 190 },
    ]);
  });

  it("places no rows when the height of one is not known", () => {
    // Nothing to multiply by: a caller in this state falls back to what is drawn.
    expect(rowBands(["a", "b"], 0, 0)).toEqual([]);
  });

  it("treats a scroll above the first row as the first row", () => {
    // A browser can report a negative scroll offset during an elastic overscroll.
    expect(windowAt(-120).first).toBe(0);
  });
});

/**
 * The same listing read across: the grid's rows are rows of tiles, and its arithmetic is the list's
 * with the count divided by the number of columns. What is checked here is that the seams stay on a
 * row boundary — a window that started in the middle of a row would place its tiles under the
 * columns of the row above it.
 */
describe("the window over a grid", () => {
  it("draws a screenful of whole rows at the top, with a spacer under them", () => {
    const window = gridAt(0);

    expect(window.first).toBe(0);
    expect(window.before).toBe(0);
    // 300px at 90 a row holds four rows of whole tiles: 16 tiles, plus the three rows of overscan
    // below makes seven rows, which is 28 tiles.
    expect(window.last).toBe(28);
    expect(window.after).toBe((Math.ceil(1000 / 4) - 7) * 90);
  });

  it("starts the drawn tiles on a row boundary wherever it is scrolled to", () => {
    for (const scrolled of [0, 45, 90, 135, 900, 3000]) {
      const window = gridAt(scrolled);

      expect(window.first % 4, `the first drawn tile of ${scrolled} is the first of its row`).toBe(0);
      expect(window.before % 90, `the spacer above ${scrolled} is a whole number of rows`).toBe(0);
      expect(window.after % 90, `and so is the one below`).toBe(0);
    }
  });

  it("draws every tile of the row a scroll landed inside", () => {
    // Halfway down the second row of tiles: the first row is entirely above the viewport, but the
    // window keeps whole rows, so it starts at the row the scroll is in minus the overscan.
    const window = gridAt(135);

    expect(window.first).toBe(0);
  });

  it("covers the whole grid at the top and at the bottom", () => {
    const rows = Math.ceil(1000 / 4);
    for (const scrolled of [0, 900, rows * 90]) {
      const window = gridAt(scrolled);
      const drawnRows = (window.last - window.first) / 4;
      expect(window.before + drawnRows * 90 + window.after, `the scroll height at ${scrolled}`).toBe(rows * 90);
    }
  });

  it("never draws past the end, even when the last row is short", () => {
    // 1001 tiles over four columns is 251 rows, the last of which holds one tile.
    const window = gridWindow({ scrolled: 250 * 90, viewport: 300, pitch: 90, columns: 4, count: 1001, overscan: 0 });

    expect(window.last).toBe(1001);
  });

  it("draws a screenful when nothing has been measured yet", () => {
    const window = gridWindow({ scrolled: 0, viewport: 300, pitch: 0, columns: 0, count: 1000, overscan: 3 });

    expect(window.first).toBe(0);
    expect(window.last).toBe(UNMEASURED_ROWS);
    expect(window.before + window.after).toBe(0);
  });

  it("draws nothing for an empty directory", () => {
    expect(gridWindow({ scrolled: 0, viewport: 300, pitch: 90, columns: 4, count: 0, overscan: 3 })).toEqual({
      first: 0,
      last: 0,
      before: 0,
      after: 0,
    });
  });

  it("places a tile at the column and row its index names", () => {
    const bands = gridBands(["a", "b", "c", "d", "e"], {
      start: 10,
      pitch: 90,
      columns: 4,
      columnPitch: 80,
      tileWidth: 76,
      left: 6,
    });

    expect(bands).toEqual([
      { path: "a", top: 10, bottom: 100, left: 6, right: 82 },
      { path: "b", top: 10, bottom: 100, left: 86, right: 162 },
      { path: "c", top: 10, bottom: 100, left: 166, right: 242 },
      { path: "d", top: 10, bottom: 100, left: 246, right: 322 },
      { path: "e", top: 100, bottom: 190, left: 6, right: 82 },
    ]);
  });

  it("places no tiles when the grid has not been measured", () => {
    expect(gridBands(["a"], { start: 0, pitch: 0, columns: 4, columnPitch: 80, tileWidth: 76, left: 0 })).toEqual([]);
    expect(gridBands(["a"], { start: 0, pitch: 90, columns: 0, columnPitch: 80, tileWidth: 76, left: 0 })).toEqual([]);
  });
});
