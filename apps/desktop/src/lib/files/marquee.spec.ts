/**
 * The arithmetic behind dragging a rectangle over a listing.
 *
 * Which rows a band covers, and how far the listing should move when the pointer is held past an
 * edge. Both are the kind of thing that looks right in a screenshot and is wrong for the drag that
 * went upwards.
 */
import { describe, expect, it } from "vitest";

import {
  EDGE_MARGIN_PX,
  type RowBand,
  bandBetween,
  isDrag,
  rectBetween,
  rowsInBand,
  scrollStep,
} from "@/lib/files/marquee";

/** Four rows of 28 pixels, starting under a 24-pixel header. */
const rows: RowBand[] = [
  { path: "a", top: 24, bottom: 52 },
  { path: "b", top: 52, bottom: 80 },
  { path: "c", top: 80, bottom: 108 },
  { path: "d", top: 108, bottom: 136 },
];

describe("the band a drag makes", () => {
  it("reads the same dragged upwards or downwards", () => {
    expect(bandBetween({ x: 10, y: 100 }, { x: 200, y: 40 })).toEqual({ top: 40, bottom: 100 });
    expect(bandBetween({ x: 10, y: 40 }, { x: 200, y: 100 })).toEqual({ top: 40, bottom: 100 });
  });

  it("is not a drag until the pointer has actually moved", () => {
    expect(isDrag({ x: 10, y: 10 }, { x: 12, y: 12 })).toBe(false);
    expect(isDrag({ x: 10, y: 10 }, { x: 10, y: 30 })).toBe(true);
    expect(isDrag({ x: 10, y: 10 }, { x: 60, y: 12 })).toBe(true);
  });
});

describe("the rows a band covers", () => {
  it("takes every row it touches, including the ones it only clips", () => {
    expect(rowsInBand(rows, { top: 40, bottom: 100 })).toEqual(["a", "b", "c"]);
  });

  it("takes one row when the band sits inside it", () => {
    expect(rowsInBand(rows, { top: 60, bottom: 70 })).toEqual(["b"]);
  });

  it("catches both rows a drag across a boundary reaches", () => {
    expect(rowsInBand(rows, { top: 51, bottom: 53 })).toEqual(["a", "b"]);
  });

  it("is empty for a band between two rows", () => {
    // The gap between rows is one pixel of list padding in the real thing; a band that lands there
    // and touches neither is a band over nothing.
    const apart: RowBand[] = [
      { path: "a", top: 0, bottom: 10 },
      { path: "b", top: 30, bottom: 40 },
    ];
    expect(rowsInBand(apart, { top: 15, bottom: 25 })).toEqual([]);
  });

  it("is empty for a rectangle drawn on empty space", () => {
    expect(rowsInBand(rows, { top: 200, bottom: 300 })).toEqual([]);
  });
});

describe("scrolling while a drag is held past an edge", () => {
  const viewport = { top: 100, height: 300 };

  it("stands still in the middle", () => {
    expect(scrollStep(250, viewport)).toBe(0);
    expect(scrollStep(100 + EDGE_MARGIN_PX, viewport)).toBe(0);
  });

  it("moves upwards when the pointer is near the top, faster the further past it", () => {
    expect(scrollStep(100 + EDGE_MARGIN_PX - 5, viewport)).toBe(-5);
    expect(scrollStep(100, viewport)).toBe(-EDGE_MARGIN_PX);
    expect(scrollStep(0, viewport)).toBe(-EDGE_MARGIN_PX);
  });

  it("moves downwards near the bottom, and no further than the margin", () => {
    expect(scrollStep(400 - EDGE_MARGIN_PX + 5, viewport)).toBe(5);
    expect(scrollStep(500, viewport)).toBe(EDGE_MARGIN_PX);
  });
});

/**
 * The same drag over a grid of tiles.
 *
 * The list's rows span the width, so the vertical extent of the rectangle is the whole answer there.
 * A tile is only as wide as itself, which is why the grid passes both extents: a rectangle over the
 * middle of a row of tiles takes exactly the ones it passes over.
 */
describe("the rectangle a grid's drag makes", () => {
  const tiles: RowBand[] = [
    { path: "a", top: 0, bottom: 90, left: 0, right: 80 },
    { path: "b", top: 0, bottom: 90, left: 84, right: 164 },
    { path: "c", top: 0, bottom: 90, left: 168, right: 248 },
    { path: "d", top: 90, bottom: 180, left: 0, right: 80 },
  ];

  it("takes the horizontal extent as well as the vertical one", () => {
    expect(rectBetween({ x: 10, y: 10 }, { x: 100, y: 50 })).toEqual({ top: 10, bottom: 50, left: 10, right: 100 });
  });

  it("reads the same dragged up-left as down-right", () => {
    expect(rectBetween({ x: 100, y: 50 }, { x: 10, y: 10 })).toEqual({ top: 10, bottom: 50, left: 10, right: 100 });
  });

  it("takes only the tiles the rectangle crosses in its row", () => {
    expect(rowsInBand(tiles, { top: 10, bottom: 50, left: 0, right: 90 })).toEqual(["a", "b"]);
  });

  it("takes a whole column when the rectangle runs down it", () => {
    expect(rowsInBand(tiles, { top: 0, bottom: 180, left: 10, right: 60 })).toEqual(["a", "d"]);
  });

  it("takes nothing when it lands in the gutter between two tiles", () => {
    expect(rowsInBand(tiles, { top: 10, bottom: 50, left: 81, right: 83 })).toEqual([]);
  });

  it("keeps the list's own reading where the rows carry no width", () => {
    // A list's bands have no horizontal extent, and the whole row is the tile there: the vertical
    // overlap is the answer, and asking about the width would take every row away.
    const listRows: RowBand[] = [
      { path: "a", top: 0, bottom: 30 },
      { path: "b", top: 30, bottom: 60 },
    ];
    expect(rowsInBand(listRows, { top: 0, bottom: 60, left: 500, right: 600 })).toEqual(["a", "b"]);
  });
});
