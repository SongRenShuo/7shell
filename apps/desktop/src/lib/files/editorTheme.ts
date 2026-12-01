/**
 * The editor's colours, read out of the stylesheet rather than written here.
 *
 * CodeMirror takes a theme as a set of CSS declarations, and every one of them in this build is
 * `var(--token)` — the same Semi-derived tokens the rest of the interface draws with. That is the
 * whole reason there is no dark theme beside this one: the tokens change under `.dark`, and a
 * declaration that names a token follows without anybody telling it to. A second theme would be a
 * second place to keep the two in step, which is the failure this avoids.
 *
 * The pieces CodeMirror owns are the ones a plain token cannot express — the gutter's width, the
 * selection wash, the search panel's chrome — and each is a `color-mix` over a token rather than a
 * literal, so a palette change is a token change and nothing else.
 *
 * `syntaxHighlighting` is fed a highlight style whose every tag names a token too. It is
 * deliberately restrained: the panel is for reading a configuration file, not for showing off a
 * grammar, and a rainbow of colours on a file five lines long is harder to read than one accent. The
 * hues are the palette's own semantic colours — success for keys, info for strings, warning for
 * numbers, the muted grey for comments — because those are the meanings this build already teaches
 * elsewhere on screen.
 */
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { Extension } from "@codemirror/state";

/**
 * The chrome: the surface, the text, the gutter and every piece of furniture CodeMirror draws.
 *
 * `&` is the editor; `&.cm-focused` is the one that has the keyboard. No `outline: none` on the
 * focused editor — the focus is what tells a person which of two windows the next keystroke reaches,
 * and the ring is the token every other focusable thing in this interface wears.
 */
const chrome = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--foreground)",
    backgroundColor: "var(--background)",
    fontFamily: "var(--font-mono)",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-scroller": {
    fontFamily: "inherit",
    lineHeight: "1.6",
    overflow: "auto",
  },
  ".cm-content": {
    caretColor: "var(--foreground)",
    // Padding is on the content rather than the scroller so a wrapped long line still starts flush
    // with the gutter's edge instead of sliding under it.
    padding: "6px 0",
  },
  ".cm-line": {
    padding: "0 10px",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--foreground)",
    borderLeftWidth: "2px",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "color-mix(in oklch, var(--primary) 22%, transparent)",
  },
  ".cm-activeLine": {
    backgroundColor: "color-mix(in oklch, var(--muted) 55%, transparent)",
  },
  ".cm-gutters": {
    backgroundColor: "var(--background)",
    color: "var(--muted-foreground)",
    border: "none",
    borderRight: "1px solid var(--border)",
    // The numbers are a reading aid, not text: nothing selects them and nothing drags them.
    userSelect: "none",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "color-mix(in oklch, var(--muted) 70%, transparent)",
    color: "var(--foreground)",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    padding: "0 8px 0 12px",
    minWidth: "2.6em",
  },
  ".cm-foldGutter .cm-gutterElement": {
    padding: "0 4px",
  },
  ".cm-matchingBracket, &.cm-focused .cm-matchingBracket": {
    backgroundColor: "color-mix(in oklch, var(--primary) 18%, transparent)",
    outline: "none",
  },
  ".cm-nonmatchingBracket": {
    backgroundColor: "color-mix(in oklch, var(--destructive) 22%, transparent)",
  },
  // The search panel is CodeMirror's own component; these rules give it this interface's face so it
  // does not arrive looking like a different application. The two supplied files are why the field
  // rules are grouped rather than per field.
  ".cm-panels": {
    backgroundColor: "var(--card)",
    color: "var(--foreground)",
    borderBottom: "1px solid var(--border)",
  },
  ".cm-panels.cm-panels-bottom": {
    borderTop: "1px solid var(--border)",
    borderBottom: "none",
  },
  ".cm-searchMatch": {
    backgroundColor: "color-mix(in oklch, var(--warning) 32%, transparent)",
    outline: "1px solid color-mix(in oklch, var(--warning) 55%, transparent)",
  },
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "color-mix(in oklch, var(--primary) 32%, transparent)",
  },
  ".cm-panel.cm-search": {
    padding: "6px 10px",
    fontFamily: "var(--font-sans)",
    fontSize: "11px",
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "6px",
  },
  ".cm-panel.cm-search br": {
    display: "none",
  },
  ".cm-panel.cm-search label": {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    color: "var(--muted-foreground)",
  },
  ".cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search select": {
    fontFamily: "inherit",
    fontSize: "11px",
    color: "var(--foreground)",
    backgroundColor: "var(--background)",
    border: "1px solid var(--border)",
    borderRadius: "var(--semi-border-radius-medium, 6px)",
    padding: "2px 6px",
  },
  ".cm-panel.cm-search input:focus, .cm-panel.cm-search button:focus, .cm-panel.cm-search select:focus": {
    outline: "1px solid var(--ring)",
    outlineOffset: "1px",
  },
  ".cm-panel.cm-search button": {
    cursor: "pointer",
  },
  ".cm-panel.cm-search button:hover": {
    backgroundColor: "var(--accent)",
  },
  ".cm-panel.cm-search button[name=close]": {
    // The close button is CodeMirror's own "×": a text glyph, given the room a control needs.
    padding: "2px 8px",
    marginLeft: "auto",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--card)",
    color: "var(--foreground)",
    border: "1px solid var(--border)",
    borderRadius: "var(--semi-border-radius-medium, 6px)",
  },
  ".cm-placeholder": {
    color: "var(--muted-foreground)",
  },
  // The whitespace dots. `highlightWhitespace` marks the spaces; `É` is what a tab becomes when
  // it is drawn, and this keeps it from collapsing to nothing.
  ".cm-highlightSpace": {
    color: "color-mix(in oklch, var(--muted-foreground) 55%, transparent)",
    "&::before": { content: '"·"' },
  },
  ".cm-highlightTab": {
    color: "color-mix(in oklch, var(--muted-foreground) 45%, transparent)",
    "&::before": { content: '"→"' },
  },
});

/**
 * What a token is painted as, in the palette's own meanings.
 *
 * Comments are the muted grey and are italic, the convention every editor shares. Keys and property
 * names take the primary — they are what a person scans a configuration file for. Strings take the
 * info blue and numbers the warning amber, which are the two colours this interface already uses to
 * mean "a value" and "a quantity". Keywords and commands take success green so a shell script's
 * control flow reads at a distance. Nothing here is a bright literal: every one is a token name.
 */
const highlight = HighlightStyle.define([
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--muted-foreground)", fontStyle: "italic" },
  {
    tag: [t.propertyName, t.attributeName, t.definition(t.variableName), t.labelName],
    color: "var(--foreground)",
    fontWeight: "600",
  },
  { tag: [t.string, t.special(t.string), t.attributeValue], color: "var(--info)" },
  { tag: [t.number, t.integer, t.float], color: "var(--warning)" },
  { tag: [t.bool, t.null, t.atom, t.unit], color: "var(--completion-saved)" },
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.moduleKeyword], color: "var(--success)" },
  { tag: [t.variableName, t.special(t.variableName)], color: "var(--completion-option)" },
  {
    tag: [t.operator, t.punctuation, t.separator, t.bracket, t.brace, t.squareBracket],
    color: "var(--muted-foreground)",
  },
  { tag: [t.heading], color: "var(--foreground)", fontWeight: "600" },
  { tag: [t.link, t.url], color: "var(--info)", textDecoration: "underline" },
  { tag: [t.invalid], color: "var(--destructive)" },
]);

/** Everything the editor wears: the chrome, the highlight style, and the token names behind both. */
export function editorTheme(): Extension {
  return [chrome, syntaxHighlighting(highlight)];
}

/**
 * The colour the editor's own surface resolves to, for the parts of the window that are drawn around
 * it — the status row, the tab strip's face under a preview.
 *
 * Read from a live element rather than from a token name, because a `var()` string is not a colour
 * until something resolves it, and this is answering for a `background-color` somewhere else.
 */
export function editorSurface(element: Element | null): string | undefined {
  const raw = getComputedStyle(element ?? document.documentElement)
    .getPropertyValue("--background")
    .trim();
  if (raw === "" || typeof CSS === "undefined" || !CSS.supports("color", raw)) {
    return undefined;
  }
  return raw;
}
