/**
 * The shell's one width breakpoint, as the stylesheet states it.
 *
 * The workbench narrows in exactly one place and by exactly one figure, and this suite is what
 * keeps it that way. Two claims are pinned:
 *
 * 1. **There is one width query in `globals.css`, and it is the 1100px the plan chose.** A second
 *    query creeping in is the "media-query magic" the decision rules out — every page inside a
 *    window is its own width, so a page's layout is a container's business, and only the desk's own
 *    furniture (which *is* the window) may answer to the window.
 * 2. **What that block touches is the desk's two pieces of furniture.** The doors' grid and the
 *    widgets column — nothing inside a window, because a window is its own width.
 *
 * The markup it relies on is pinned too: the widgets' strip is reachable only if the aside carries
 * the same attribute the block selects, and the elements it re-lays out keep the markers the
 * block names. A stylesheet agreeing with itself while the markup says something else is the kind
 * of green that ships a broken desktop.
 *
 * Nothing here renders: a test document lays nothing out, and a `@media` rule is what a computed
 * style would only ever agree with by accident. Reading the sheet's text is the honest assertion.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

/** The width the desktop was drawn for. Below it the shell re-stacks; at it, nothing changes. */
const DESK_WIDE_PX = 1100;

/** The query a max-width rule has to name to mean "everything below `DESK_WIDE_PX`". */
const NARROW_QUERY = `@media (max-width: ${DESK_WIDE_PX - 0.02}px)`;

const sheet = readFileSync(resolve("apps/desktop/src/styles/globals.css"), "utf8");

/** The narrow block, from its query to the next top-level `@media` (its rules nest in braces). */
function narrowBlock(): string {
  const start = sheet.indexOf(NARROW_QUERY);
  expect(start, `globals.css carries ${NARROW_QUERY}`).toBeGreaterThan(-1);
  const rest = sheet.slice(start + NARROW_QUERY.length);
  const next = rest.indexOf("\n@media");
  return next === -1 ? rest : rest.slice(0, next);
}

describe("the shell's width breakpoint", () => {
  it("is the one width query in the sheet, at the figure the plan chose", () => {
    // `.98` is how "everything below the threshold" is said in a max-width query: `1100px` would
    // include the width the design keeps wide, and the two halves would disagree by one pixel.
    expect(NARROW_QUERY).toBe("@media (max-width: 1099.98px)");

    const widthQueries = [...sheet.matchAll(/@media\s*\((?!prefers-reduced-motion)[^)]*\)/g)].map((match) =>
      match[0].replace(/\s+/g, " "),
    );
    expect(widthQueries, "one width query, and it is this one").toEqual([NARROW_QUERY]);
  });

  it("re-lays out the doors' grid and the widgets' column there, and nothing else", () => {
    const block = narrowBlock();
    expect(block, "the doors are re-stacked on a narrow desk").toContain("[data-workbench-icons]");
    expect(block, "the widgets go from the edge to the floor").toContain("[data-workbench-widgets]");
    expect(block, "the doors stop reserving a column that is no longer there").toContain("[data-workbench-desktop]");
    expect(block, "no page inside a window is re-laid out by the window's width").not.toContain(
      "[data-workbench-system]",
    );
    // The taskbar is a strip of controls rather than furniture: it answers to its own width, through
    // a container query inside `WorkbenchTaskbar.vue`, so a bar shorter than its cells folds words
    // where it is drawn rather than having the window decide for it.
    expect(block, "the taskbar answers to its own container, not to the window").not.toContain(
      "data-workbench-taskbar",
    );
  });

  it("leaves the desktop's tokens and the lane's typography alone", () => {
    // `lane/visual` owns the font faces and the `--font-*` stacks; a width block has no business
    // restating either, and a `--font-` inside it would mean the reflow had started re-dressing
    // the desktop.
    const block = narrowBlock();
    expect(block).not.toContain("--font-");
    expect(block).not.toContain("@font-face");
    expect(block, "and it adds no colour of its own").not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

describe("the markup the block reaches", () => {
  const widgets = readFileSync(resolve("apps/desktop/src/components/workspace/WorkbenchWidgets.vue"), "utf8");
  const taskbar = readFileSync(resolve("apps/desktop/src/components/workspace/WorkbenchTaskbar.vue"), "utf8");
  const pane = readFileSync(resolve("apps/desktop/src/components/workspace/WorkbenchPane.vue"), "utf8");

  it("keeps the widgets' column addressable by the attribute the block selects", () => {
    expect(widgets, "the aside carries the marker").toContain("data-workbench-widgets");
    // The narrow block overrides layout through these properties, so the column's own rule has to
    // read them — a rule that hard-codes `width: 13rem` cannot be re-pointed from the sheet.
    expect(widgets, "its width is a variable the block can change").toContain("var(--wb-widgets-width");
    expect(widgets, "and so is its direction and its edges").toContain("var(--wb-widgets-direction");
    expect(widgets, "the card's growth in the strip is a variable too").toContain("var(--wb-widget-flex");
  });

  it("keeps the taskbar's power label addressable, so its own width query can fold it", () => {
    // A label folded away is not a control lost: the button keeps its `aria-label` and its title,
    // which is the whole of what it was saying.
    expect(taskbar, "the label is a marked element, not bare text").toContain("data-workbench-taskbar-power-label");
    expect(taskbar, "and the button still names itself without it").toMatch(
      /data-workbench-taskbar-power[\s\S]{0,240}aria-label/,
    );
    expect(taskbar, "the bar is its own container, so a narrow bar answers itself").toContain("@container");
  });

  it("keeps the door grid's and the desk's markers in the pane", () => {
    expect(pane, "the grid is addressable").toContain("data-workbench-icons");
    expect(pane, "the desk is addressable").toContain("data-workbench-desktop");
  });
});
