/**
 * The desktop's marquee arithmetic: the rectangle two corners make, what it covers, and what a
 * second press does to a selection.
 *
 * What can be wrong here is exactly what a screenshot never shows — a rectangle dragged up and to
 * the left, a drag that ended before it started, an icon caught by one pixel, a Ctrl-drag that
 * unselected what it passed over. The component suite says the wiring; this one says the geometry.
 */
import { describe, expect, it } from "vitest";

import {
  MARQUEE_DRAG_PX,
  boxesOverlap,
  idsCovered,
  isMarqueeDrag,
  marqueeBetween,
  mergeSelection,
  type MarqueeBox,
} from "@/lib/workbench/iconMarquee";

/** A grid cell, as the desktop's density draws one: 84px square with 4px of gutter. */
function cell(id: string, left: number, top: number): { id: string; box: MarqueeBox } {
  return { id, box: { left, top, width: 84, height: 84 } };
}

const GRID = [cell("a", 8, 8), cell("b", 96, 8), cell("c", 8, 96), cell("d", 96, 96), cell("e", 184, 8)];

describe("the marquee rectangle", () => {
  it("is the same box whichever corner the drag started from", () => {
    const downRight = marqueeBetween({ x: 10, y: 20 }, { x: 90, y: 120 });
    const upLeft = marqueeBetween({ x: 90, y: 120 }, { x: 10, y: 20 });

    expect(upLeft).toEqual(downRight);
    expect(downRight).toEqual({ left: 10, top: 20, width: 80, height: 100 });
  });

  it("is empty when the drag ended where it started", () => {
    expect(marqueeBetween({ x: 50, y: 50 }, { x: 50, y: 50 })).toEqual({ left: 50, top: 50, width: 0, height: 0 });
  });
});

describe("what counts as a drag", () => {
  it("leaves a press that barely moved as a click", () => {
    expect(isMarqueeDrag({ x: 100, y: 100 }, { x: 100 + MARQUEE_DRAG_PX, y: 100 })).toBe(false);
    expect(isMarqueeDrag({ x: 100, y: 100 }, { x: 100, y: 100 })).toBe(false);
  });

  it("calls a press that moved past the threshold a drag, in either direction", () => {
    expect(isMarqueeDrag({ x: 100, y: 100 }, { x: 100 + MARQUEE_DRAG_PX + 1, y: 100 })).toBe(true);
    expect(isMarqueeDrag({ x: 100, y: 100 }, { x: 100, y: 100 - MARQUEE_DRAG_PX - 1 })).toBe(true);
  });
});

describe("whether two boxes touch", () => {
  it("counts a real overlap", () => {
    const a: MarqueeBox = { left: 0, top: 0, width: 10, height: 10 };
    expect(boxesOverlap(a, { left: 5, top: 5, width: 10, height: 10 })).toBe(true);
    expect(boxesOverlap(a, { left: 9, top: 0, width: 1, height: 1 }), "one pixel is enough").toBe(true);
  });

  it("does not count boxes that only share an edge", () => {
    const a: MarqueeBox = { left: 0, top: 0, width: 10, height: 10 };
    expect(boxesOverlap(a, { left: 10, top: 0, width: 10, height: 10 }), "a shared edge is no overlap").toBe(false);
    expect(boxesOverlap(a, { left: 0, top: 10, width: 10, height: 10 })).toBe(false);
    expect(boxesOverlap(a, { left: 20, top: 20, width: 1, height: 1 })).toBe(false);
  });
});

describe("the icons a rectangle covers", () => {
  it("takes the icons it covers and leaves the rest", () => {
    expect(idsCovered(GRID, { left: 0, top: 0, width: 100, height: 90 })).toEqual(["a", "b"]);
  });

  it("selects an icon it clips by one pixel, the way a person aiming at a cell expects", () => {
    // The left edge of b is at 96 and the rectangle reaches 97: b is touched, a (which ends at 92)
    // is not, and the width is the whole of what decides it.
    expect(idsCovered(GRID, { left: 93, top: 0, width: 4, height: 20 })).toEqual(["b"]);
  });

  it("catches a whole column when the rectangle spans it vertically", () => {
    expect(idsCovered(GRID, { left: 0, top: 0, width: 90, height: 400 })).toEqual(["a", "c"]);
  });

  it("answers nothing for a rectangle in the gutter", () => {
    expect(idsCovered(GRID, { left: 93, top: 200, width: 2, height: 2 }), "an empty stretch of desk").toEqual([]);
  });

  it("keeps the measured order rather than the order the pointer crossed the icons", () => {
    // Dragged from the right edge back to the left: the covered set is the grid's, not the drag's.
    expect(idsCovered(GRID, { left: 0, top: 0, width: 400, height: 200 })).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("adding a drag to a selection already made", () => {
  it("keeps what was chosen and appends the newcomers", () => {
    expect(mergeSelection(["a", "d"], ["b", "c"])).toEqual(["a", "d", "b", "c"]);
  });

  it("does not choose the same icon twice", () => {
    expect(mergeSelection(["a", "b"], ["b", "c", "a"])).toEqual(["a", "b", "c"]);
  });

  it("leaves the selection alone when the drag caught something already in it", () => {
    expect(mergeSelection(["a"], ["a"])).toEqual(["a"]);
  });
});
