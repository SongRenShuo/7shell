/**
 * Every key this desktop listens on, in one table.
 *
 * The application's own combinations live in `lib/shortcuts/registry`, because they are shared by
 * every surface and can be rebound in the settings. The desktop's keys are a different animal:
 * they exist only while the workbench is the tab on screen, they cannot be rebound, and the thing
 * that gets them wrong is not a settings page — it is the help overlay, which is the *only* place a
 * person can read them. An overlay listing a key the desktop does not listen on is worse than no
 * overlay at all, because it is a promise in the one place somebody went looking for the truth.
 *
 * So the table is what the implementation reads, and the overlay is a view of the table. Nothing in
 * `WorkbenchPane.vue` spells a key name out; it asks this module whether an event is the launcher,
 * the next window, the help gesture. A change here is one edit and both surfaces move together —
 * `desktopShortcuts.spec.ts` holds the matching rules, and the pane's suite presses the keys the
 * table names rather than repeating them, so a table entry that stopped matching a real press fails
 * there too.
 *
 * The bindings are written in the application's own spelling (`Mod+V` style, see
 * `lib/shortcuts/binding`) so a key is read the same way here as in a menu. Two things are special
 * about a desktop, and both are said rather than worked around:
 *
 * 1. **The launcher key is pressed alone.** Meta is not a modifier here — it is a key, and the
 *    gesture is "down and up with nothing in between". A binding of `Meta` therefore names the key
 *    itself rather than a combination with an empty tail, which is what `parseBinding` would read.
 * 2. **`?` is Shift and the slash key on most layouts**, so that is what the matcher holds; the
 *    table carries a separate display spelling so the overlay shows the glyph somebody actually
 *    aims for rather than the two keys it takes to type it.
 */
import { parseBinding, type ShortcutEventLike } from "@/lib/shortcuts/binding";
import { formatShortcutDisplay } from "@/lib/shortcuts/display";

/** The keys the desktop answers to. Adding one means adding it here, and the overlay follows. */
export type DesktopShortcutId = "launcher" | "cycleForward" | "cycleBackward" | "openIcon" | "help" | "dismiss";

export interface DesktopShortcut {
  readonly id: DesktopShortcutId;
  /** What the key does, as a message key: the overlay is where a person reads it. */
  readonly labelKey: string;
  /**
   * Every spelling this key is pressed with.
   *
   * More than one where the host decides which arrives — a desktop handed to a browser never sees a
   * lone Meta press, so Alt does the same job — and the overlay draws one row for both.
   */
  readonly bindings: readonly string[];
  /**
   * How the key is written for a person, when the binding's own spelling would read wrong.
   *
   * One entry per binding, in the same order. Absent means the binding's spelling is already what
   * somebody should read once `formatShortcutDisplay` has spaced it (`Alt + Tab`, `Enter`,
   * `Escape`). Present means the spelling is exactly this and is not formatted: the launcher's
   * bare modifiers would otherwise print lower-cased, and `?` would print as the two keys it takes
   * to type it.
   */
  readonly display?: readonly string[];
}

/**
 * The keys a desktop listens on, in the order the overlay lists them.
 *
 * Ordered by how likely somebody is to need them: the two ways into the starter first, then walking
 * the windows, then the things done to what is on the desk.
 */
export const DESKTOP_SHORTCUTS: readonly DesktopShortcut[] = [
  {
    id: "launcher",
    labelKey: "workbench.desktop.shortcuts.launcher",
    // Two keys, one gesture: whichever the host delivers is the one that works (see the module
    // comment). Both are armed and both are honoured.
    bindings: ["Meta", "Alt"],
    display: ["Meta", "Alt"],
  },
  {
    id: "cycleForward",
    labelKey: "workbench.desktop.shortcuts.cycleForward",
    bindings: ["Alt+Tab"],
  },
  {
    id: "cycleBackward",
    labelKey: "workbench.desktop.shortcuts.cycleBackward",
    bindings: ["Alt+Shift+Tab"],
  },
  {
    id: "openIcon",
    labelKey: "workbench.desktop.shortcuts.openIcon",
    bindings: ["Enter"],
  },
  {
    id: "help",
    labelKey: "workbench.desktop.shortcuts.help",
    // The character, not the two keys it takes to type it: `?` is what arrives, and `parseBinding`
    // reads a one-character key as itself.
    bindings: ["Shift+?"],
    display: ["?"],
  },
  {
    id: "dismiss",
    labelKey: "workbench.desktop.shortcuts.dismiss",
    bindings: ["Escape"],
  },
];

/** The keys a lone-modifier binding can name: a press of one of these, with nothing else down. */
const BARE_KEYS = new Set(["meta", "alt", "shift", "control", "altgraph"]);

/**
 * Whether an event is one of the desktop's keys.
 *
 * The rules are `matchesShortcut`'s — every modifier the binding names is down, every one it does
 * not name is up — with the one exception the desktop needs: a binding that names a bare modifier
 * (`Meta`, `Alt`) matches that key pressed by itself, whatever the event's modifier flags say.
 * Chrome reports `metaKey: true` on the keydown of Meta alone, so a strict comparison would make
 * the launcher unreachable.
 *
 * A press with nothing in it but the modifier is exactly what "armed" means at the call site: the
 * caller disarms on any other key, which is the chord-avoidance rule the launcher has always had.
 * This function only answers "is the key this one".
 */
export function matchesDesktopShortcut(event: ShortcutEventLike, binding: string): boolean {
  const parsed = parseBinding(binding);
  if (parsed === null) {
    return false;
  }
  if (parsed.modifiers.length === 0 && BARE_KEYS.has(parsed.key)) {
    return event.key.toLowerCase() === parsed.key;
  }

  const wantsCtrl = parsed.modifiers.some((modifier) => modifier === "Mod" || modifier === "Ctrl");
  const wantsMeta = parsed.modifiers.includes("Meta");
  const wantsAlt = parsed.modifiers.includes("Alt");
  const wantsShift = parsed.modifiers.includes("Shift");

  // A lone `Alt` binding is handled above, so an `Alt + Tab` never reaches a press of Alt alone.
  if (event.ctrlKey !== wantsCtrl || event.metaKey !== wantsMeta) {
    return false;
  }
  if (event.altKey !== wantsAlt || event.shiftKey !== wantsShift) {
    return false;
  }
  return event.key.toLowerCase() === parsed.key;
}

/** Whether an event is the key a table entry names. */
export function isDesktopShortcut(event: ShortcutEventLike, id: DesktopShortcutId): boolean {
  const entry = DESKTOP_SHORTCUTS.find((candidate) => candidate.id === id);
  if (entry === undefined) {
    return false;
  }
  return entry.bindings.some((binding) => matchesDesktopShortcut(event, binding));
}

/**
 * The keys an entry is pressed with, as a person should read them.
 *
 * The display spelling verbatim when the table carries one, the binding formatted for the platform
 * otherwise (`Alt+Tab` becomes `Alt + Tab`, or the macOS glyphs). This is what the overlay prints,
 * and it is read off the same entry the matcher holds, so the overlay cannot advertise a key the
 * matcher does not answer to.
 */
export function desktopShortcutLabels(id: DesktopShortcutId, platform = ""): readonly string[] {
  const entry = DESKTOP_SHORTCUTS.find((candidate) => candidate.id === id);
  if (entry === undefined) {
    return [];
  }
  if (entry.display !== undefined) {
    return entry.display;
  }
  return entry.bindings.map((binding) => formatShortcutDisplay(binding, platform));
}
