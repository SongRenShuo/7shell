/**
 * The desktop's key table, and the one rule that matters about it: the keys the overlay prints are
 * the keys the pane answers to.
 *
 * A help overlay is the only place somebody finds out what a desktop's keys are, so an entry that
 * has drifted from the implementation is a lie in the one place a person went looking for the truth.
 * That is why the table is not a description of the pane — the pane reads it — and these cases hold
 * the matching rules the table's bindings depend on.
 */
import { describe, expect, it } from "vitest";

import {
  DESKTOP_SHORTCUTS,
  desktopShortcutLabels,
  isDesktopShortcut,
  matchesDesktopShortcut,
} from "@/lib/workbench/desktopShortcuts";

/** A key event, as the browser reports one. */
function press(key: string, modifiers: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>> = {}) {
  return {
    key,
    ctrlKey: modifiers.ctrlKey ?? false,
    altKey: modifiers.altKey ?? false,
    shiftKey: modifiers.shiftKey ?? false,
    metaKey: modifiers.metaKey ?? false,
  };
}

describe("the desktop's key table", () => {
  it("names every key the desktop answers to, with a label for each", () => {
    const ids = DESKTOP_SHORTCUTS.map((entry) => entry.id);

    expect(ids).toEqual(["launcher", "cycleForward", "cycleBackward", "openIcon", "help", "dismiss"]);
    for (const entry of DESKTOP_SHORTCUTS) {
      expect(entry.labelKey, `${entry.id} needs a sentence in the overlay`).toMatch(/^workbench\.desktop\.shortcuts\./);
      expect(entry.bindings.length, `${entry.id} is pressed at least one way`).toBeGreaterThan(0);
      if (entry.display !== undefined) {
        expect(entry.display.length, `${entry.id}'s display spellings match its bindings`).toBe(entry.bindings.length);
      }
    }
  });
});

describe("the launcher key", () => {
  it("answers a lone Meta and a lone Alt, whichever the host delivers", () => {
    // Chrome reports metaKey true on the keydown of Meta itself; a strict modifier comparison would
    // make the launcher unreachable, which is the bug this case exists for.
    expect(isDesktopShortcut(press("Meta", { metaKey: true }), "launcher")).toBe(true);
    expect(isDesktopShortcut(press("Alt", { altKey: true }), "launcher")).toBe(true);
  });

  it("does not answer a Meta or Alt press that is part of a chord, because the chord's key is not this one", () => {
    expect(isDesktopShortcut(press("s", { metaKey: true }), "launcher")).toBe(false);
    expect(isDesktopShortcut(press("Tab", { altKey: true }), "launcher")).toBe(false);
  });
});

describe("walking the windows", () => {
  it("answers Alt+Tab forward and Alt+Shift+Tab back", () => {
    expect(isDesktopShortcut(press("Tab", { altKey: true }), "cycleForward")).toBe(true);
    expect(isDesktopShortcut(press("Tab", { altKey: true, shiftKey: true }), "cycleBackward")).toBe(true);
  });

  it("keeps the two apart: a shifted Tab is not the forward walk", () => {
    expect(isDesktopShortcut(press("Tab", { altKey: true, shiftKey: true }), "cycleForward")).toBe(false);
    expect(isDesktopShortcut(press("Tab", { altKey: true }), "cycleBackward")).toBe(false);
  });

  it("leaves a plain Tab to whatever has the keyboard", () => {
    expect(isDesktopShortcut(press("Tab"), "cycleForward")).toBe(false);
    expect(isDesktopShortcut(press("Tab"), "cycleBackward")).toBe(false);
  });
});

describe("the desk's other keys", () => {
  it("opens the chosen icon on Enter", () => {
    expect(isDesktopShortcut(press("Enter"), "openIcon")).toBe(true);
    expect(isDesktopShortcut(press("Escape"), "openIcon")).toBe(false);
  });

  it("opens the help overlay on ?, which is Shift and the slash key", () => {
    expect(isDesktopShortcut(press("?", { shiftKey: true }), "help")).toBe(true);
    expect(isDesktopShortcut(press("?", { shiftKey: true }), "dismiss"), "one key, one job").toBe(false);
  });

  it("dismisses on Escape", () => {
    expect(isDesktopShortcut(press("Escape"), "dismiss")).toBe(true);
  });
});

describe("what the overlay prints", () => {
  it("is the table's own spelling, spaced the way a menu spaces a binding", () => {
    expect(desktopShortcutLabels("launcher"), "bare modifiers keep the table's own capitalisation").toEqual([
      "Meta",
      "Alt",
    ]);
    expect(desktopShortcutLabels("cycleForward")).toEqual(["Alt + Tab"]);
    expect(desktopShortcutLabels("cycleBackward")).toEqual(["Alt + Shift + Tab"]);
    expect(desktopShortcutLabels("help"), "the glyph, not the two keys it takes to type it").toEqual(["?"]);
    expect(desktopShortcutLabels("dismiss")).toEqual(["Esc"]);
  });

  it("spells a combination with the platform's own glyphs on a Mac", () => {
    // The same seam menus read through (`lib/shortcuts/display`), so a key reads the same in the
    // overlay as it does on the row that offers it.
    expect(desktopShortcutLabels("cycleForward", "macos aarch64")).toEqual(["⌥ ⇥"]);
    expect(desktopShortcutLabels("launcher", "macos aarch64"), "a glyph has no platform variant to make").toEqual([
      "Meta",
      "Alt",
    ]);
  });

  it("gives an id the table does not carry no labels at all", () => {
    // Not reachable through the typed API; the guard is what keeps a future id a compile error in
    // the pane rather than an empty row here.
    expect(
      desktopShortcutLabels("not-a-key" as Parameters<typeof desktopShortcutLabels>[0]),
      "an unknown id prints nothing rather than a guess",
    ).toEqual([]);
  });
});

describe("the matching rules the table leans on", () => {
  it("refuses a binding nothing can parse", () => {
    expect(matchesDesktopShortcut(press("x"), "Ctrl+"), "a trailing separator names no key").toBe(false);
    expect(matchesDesktopShortcut(press("x"), ""), "an empty binding is no binding").toBe(false);
  });

  it("requires every modifier a combination names, and none it does not", () => {
    expect(matchesDesktopShortcut(press("Tab", { altKey: true }), "Alt+Tab")).toBe(true);
    expect(matchesDesktopShortcut(press("Tab", { altKey: true, shiftKey: true }), "Alt+Tab"), "extra Shift").toBe(
      false,
    );
    expect(matchesDesktopShortcut(press("Tab", { altKey: true, ctrlKey: true }), "Alt+Tab"), "extra Ctrl").toBe(false);
  });
});
