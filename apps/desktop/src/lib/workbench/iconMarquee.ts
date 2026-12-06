/**
 * The rectangle somebody drags across an empty desktop, and which icons it covers.
 *
 * The desktop's icons are a grid, not a list, so the file browser's band arithmetic
 * (`lib/files/marquee`) does not carry over: a band is one dimension and rows span it, while a grid
 * has to be hit in two. What does carry over is the discipline — the arithmetic lives here, away
 * from the pointer handling, because a rectangle wrong in a way a screenshot never shows (dragged
 * up and to the left, ended before it started, caught an icon by a single pixel) is the failure
 * that reaches a person's hands.
 *
 * **The hit test is measured, not computed.** The grid's cell size and column count are decided by
 * CSS (`auto-fill`, a density preference), so a module that computed columns from a cell width
 * would be a second copy of the layout and would disagree with it the first time the density
 * changed. The caller measures each icon's box once, when the drag begins, and hands the boxes
 * here; the answers stay in one coordinate space — the one the pointer reports in — so nothing in
 * this file needs to know about scroll offsets.
 *
 * Touching is enough, the same rule the file browser's listing uses: an icon a rectangle clips by
 * one pixel is covered, which is what a person aiming at the edge of a cell expects and what the
 * platform does.
 */

/** A point in whatever space the pointer reports: viewport pixels for the desktop. */
export interface MarqueePoint {
  readonly x: number;
  readonly y: number;
}

/** A rectangle, as CSS wants it: where it starts and how far it reaches. */
export interface MarqueeBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** One icon, as measured when the drag began. */
export interface MarqueeCandidate {
  readonly id: string;
  readonly box: MarqueeBox;
}

/** Whether a press that moved this far is a drag rather than a click. The listing's own threshold. */
export const MARQUEE_DRAG_PX = 4;

/** The rectangle two corners make, whichever way round they were dragged. */
export function marqueeBetween(from: MarqueePoint, to: MarqueePoint): MarqueeBox {
  return {
    left: Math.min(from.x, to.x),
    top: Math.min(from.y, to.y),
    width: Math.abs(to.x - from.x),
    height: Math.abs(to.y - from.y),
  };
}

/**
 * Whether a press is worth calling a drag.
 *
 * Below the threshold it is a click that moved — and on a desktop that means "none of these",
 * which is exactly what the click handler underneath is for. The same 4px the file browser's
 * listing uses, so a press feels the same on both surfaces.
 */
export function isMarqueeDrag(from: MarqueePoint, to: MarqueePoint): boolean {
  return Math.abs(to.x - from.x) > MARQUEE_DRAG_PX || Math.abs(to.y - from.y) > MARQUEE_DRAG_PX;
}

/**
 * Whether two rectangles share any area at all.
 *
 * Strict inequalities: a rectangle whose edge merely touches another's does not overlap it. Two
 * boxes meeting exactly at an edge is the degenerate case where an icon is neither inside nor
 * outside, and calling it covered would make a rectangle dragged along a column's gutter select
 * the column, which nobody asked for.
 */
export function boxesOverlap(a: MarqueeBox, b: MarqueeBox): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}

/** The ids of every icon the rectangle covers, in the order they were measured. */
export function idsCovered(candidates: readonly MarqueeCandidate[], marquee: MarqueeBox): string[] {
  return candidates.filter((candidate) => boxesOverlap(candidate.box, marquee)).map((candidate) => candidate.id);
}

/**
 * One list's ids with another's added, without duplicates.
 *
 * Ctrl-dragging is a union of what was already chosen and what the rectangle caught; an id cannot
 * be selected twice, and the order is the first list's with the newcomers after it, so the
 * selection reads the way the grid draws it rather than the way the pointer crossed it.
 */
export function mergeSelection(current: readonly string[], added: readonly string[]): string[] {
  const seen = new Set(current);
  const merged = [...current];
  for (const id of added) {
    if (!seen.has(id)) {
      seen.add(id);
      merged.push(id);
    }
  }
  return merged;
}
