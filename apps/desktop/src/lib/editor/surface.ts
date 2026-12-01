/**
 * The CodeMirror core both editing surfaces are built from.
 *
 * There are two surfaces because there are two jobs: `CodeEditor.vue` is a document — a file, with
 * syntax, find, folding and a gutter — and `TextEditor.vue` is a form field — a YAML box inside a
 * dialog, with a bottom bar and its owner's save/submit/cancel. What they must not do twice is the
 * part that is not a choice: how CodeMirror is assembled. The read-only pair, the indentation unit
 * and its Enter override, the accessible attributes, the line-ending bridge and the order of the
 * keymaps are all facts about an editing surface rather than about either shell, and getting one of
 * them right in one shell and wrong in the other is how the two drifted before.
 *
 * So this module is headless: it builds compartments and extensions, and never mounts a view. A
 * shell keeps its own props, its own UI and its own theme; everything below the surface is here.
 *
 * The one order that matters: a keymap's position is its precedence. The indentation compartment can
 * hold an Enter override, so {@link surfaceExtensions} emits it before the standard map; a shell that
 * assembled the list by hand would have to remember that rule, which is why it does not.
 */
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, standardKeymap } from "@codemirror/commands";
import { bracketMatching, foldKeymap, indentOnInput, indentUnit } from "@codemirror/language";
import { searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, Text, type Extension } from "@codemirror/state";
import { drawSelection, EditorView, highlightSpecialChars, keymap, type KeyBinding } from "@codemirror/view";

import { normalizeEditorIndentWidth } from "@/types/app";

/**
 * The things that can be reconfigured without rebuilding the document.
 *
 * Each is its own compartment because they change for different reasons at different times: the
 * grammar is fixed when a file opens, wrapping and whitespace are switches somebody flips, the
 * gutters and the size are view options, readonly is what a failed read produces, the indentation is
 * the settings page's choice about how a Tab and a newline are written, and the keys are the settings
 * page's choice about which press toggles Tab-focus mode.
 *
 * A form surface uses three of them — `editable`, `indentation` and `attributes` — and reconfigures
 * them together; a document surface uses all nine.
 */
export interface SurfaceCompartments {
  /** The grammar, when the surface has one. */
  language: Compartment;
  /** Whether long lines wrap. */
  wrapping: Compartment;
  /** Whether spaces and tabs are drawn as marks. */
  whitespace: Compartment;
  /** The read-only/editable pair. */
  editable: Compartment;
  /** The line-number and fold gutters. */
  gutters: Compartment;
  /** The face's size. */
  sizing: Compartment;
  /** The indent unit, the tab size and the keys that must beat the standard map. */
  indentation: Compartment;
  /** The key that toggles Tab-focus mode. */
  focusKeys: Compartment;
  /** The document's accessible attributes. */
  attributes: Compartment;
}

/** A fresh set of compartments, so no two mounted surfaces share a reconfiguration target. */
export function surfaceCompartments(): SurfaceCompartments {
  return {
    language: new Compartment(),
    wrapping: new Compartment(),
    whitespace: new Compartment(),
    editable: new Compartment(),
    gutters: new Compartment(),
    sizing: new Compartment(),
    indentation: new Compartment(),
    focusKeys: new Compartment(),
    attributes: new Compartment(),
  };
}

/** History and the drawn selection: the two extensions no editing surface goes without. */
export function baseExtensions(): Extension[] {
  return [history(), drawSelection()];
}

/**
 * What a document surface adds to the base.
 *
 * A file is read character by character rather than as a form field: invisible characters are made
 * visible, several selections are allowed, brackets are matched, and typing a closing brace re-indents
 * the line the way the grammar says. A form field keeps none of this, because a YAML box in a dialog
 * is being written, not read.
 */
export function documentBaseExtensions(): Extension[] {
  return [
    highlightSpecialChars(),
    ...baseExtensions(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
  ];
}

/**
 * Whether typing is locked.
 *
 * A read-only file and a save in flight are two reasons for the same answer: one says the text is
 * not ours to change, the other says it is being written right now. Keeping them one predicate is
 * what stops a caller from having to spell `readonly || busy` at every use site.
 */
export function typingLocked(readonly: boolean, busy: boolean): boolean {
  return readonly || busy;
}

/** The pair that answers "may this be typed into?" to both the state and the view. */
export function editableExtensions(locked: boolean): Extension {
  return [EditorState.readOnly.of(locked), EditorView.editable.of(!locked)];
}

/** One level of indentation, as the characters Tab inserts. */
export function indentUnitOf(style: "spaces" | "tabs", width: number): string {
  return style === "tabs" ? "\t" : " ".repeat(normalizeEditorIndentWidth(width));
}

export interface IndentationOptions {
  /** One level, as the characters Tab inserts (see {@link indentUnitOf}). */
  unit: string;
  /** The column width one level counts for; clamped to the settings page's 1–8. */
  width: number;
  /**
   * Bindings that must beat the standard map — the form's Tab and Enter, or the document's plain
   * newline when auto-indent is off. They live in the indentation compartment because the
   * compartment is emitted before the standard map.
   */
  keys?: KeyBinding[];
}

/**
 * How deep one level of indentation is, what a tab character counts for, and what a newline does.
 *
 * One extension for the three answers because they are one choice: `indentUnit` is what Tab and
 * `indentOnInput` insert, `tabSize` is the column a tab character counts for and how wide it is
 * drawn, and the keys are the same question asked at a line break. The width is clamped rather than
 * trusted, because a prop is another caller's number.
 */
export function indentationExtensions(options: IndentationOptions): Extension {
  const width = normalizeEditorIndentWidth(options.width);
  return [
    indentUnit.of(options.unit),
    EditorState.tabSize.of(width),
    options.keys !== undefined && options.keys.length > 0 ? keymap.of(options.keys) : [],
  ];
}

export interface ContentAttributesOptions {
  /** The accessible name: the file's name, or the field's label. */
  label: string;
  /** Whether typing is locked, written both ways so a screen reader always hears an answer. */
  locked: boolean;
  /** Whether a write is in flight. */
  busy: boolean;
  /** The form's own wiring — an id, a described-by, a tab stop — merged in as given. */
  extra?: Record<string, string>;
}

/**
 * The document's accessible name, its lock state, and the spell-checking answer.
 *
 * `aria-readonly` and `aria-busy` are written both ways rather than only when true: a screen reader
 * asks whether the field is editable, and an attribute that disappears is an answer nobody hears.
 * Spell checking is off because a configuration file is not prose, and a red squiggle under a
 * hostname is noise.
 */
export function contentAttributesExtension(options: ContentAttributesOptions): Extension {
  return EditorView.contentAttributes.of({
    "aria-label": options.label,
    "aria-readonly": String(options.locked),
    "aria-busy": String(options.busy),
    spellcheck: "false",
    ...options.extra,
  });
}

/**
 * The document's ordinary editing keys.
 *
 * Search's own map is here rather than added with the panel, because a panel toggled on later would
 * have a keymap that was not in force when the document was created; the find key itself is taken by
 * the surface's own binding, so it is filtered out. `indentWithTab` is the document's Tab, and the
 * indentation compartment ahead of this map holds the Enter override that turns the default map's
 * re-indent off.
 */
export function documentKeymap(): Extension {
  return keymap.of([
    ...searchKeymap.filter((binding) => binding.key !== "Mod-f"),
    ...foldKeymap,
    indentWithTab,
    ...historyKeymap,
    ...defaultKeymap,
  ]);
}

/**
 * The form's ordinary editing keys: undo and redo, the history map and the platform-standard map.
 *
 * Every binding stops propagation because the form is a field inside a dialog: a key it answered
 * must not also reach whatever the dialog listens for.
 */
export function formKeymap(): Extension[] {
  return [
    keymap.of([{ key: "Mod-Shift-z", run: redo, preventDefault: true, stopPropagation: true }]),
    keymap.of([...historyKeymap, ...standardKeymap].map((binding) => ({ ...binding, stopPropagation: true }))),
  ];
}

export interface SurfaceAssembly {
  /** The compartments the shell owns and reconfigures. */
  compartments: SurfaceCompartments;
  /** The read-only/editable pair for the current state. */
  editable: Extension;
  /** The indentation unit, tab size and keys for the current state. */
  indentation: Extension;
  /** The accessible attributes for the current state. */
  attributes: Extension;
  /** History, selection drawing, and whatever the document surface adds. */
  base: Extension;
  /** The shell's own extensions ahead of the standard map: search, app keys, focus keys, wrapping. */
  leading?: Extension;
  /** Language, gutters, sizing and the other view options, before the theme. */
  trailing?: Extension;
  /** The one thing each shell keeps its own: its colours. */
  theme?: Extension;
  /** Which standard map answers the ordinary editing keys. */
  keys: "document" | "form";
  /** The change listener and anything that must come after it. */
  tail?: Extension;
}

/**
 * The surface, in the only order that works.
 *
 * The indentation compartment is emitted before the standard map because a keymap's position is its
 * precedence: an Enter override placed after `defaultKeymap` would never be reached. The shell's own
 * keys stay ahead of the indentation compartment, so a save or a Tab-focus binding still beats an
 * indent, and the theme comes after the language so a grammar's own highlight style cannot outrank
 * the palette's.
 */
export function surfaceExtensions(options: SurfaceAssembly): Extension[] {
  return [
    options.compartments.editable.of(options.editable),
    options.compartments.attributes.of(options.attributes),
    options.base,
    options.leading ?? [],
    // Ahead of the standard map below: the indentation compartment's Enter override must win.
    options.compartments.indentation.of(options.indentation),
    options.trailing ?? [],
    options.theme ?? [],
    options.keys === "document" ? documentKeymap() : formKeymap(),
    options.tail ?? [],
  ];
}

/**
 * Composition keys are the input method's, not the editor's.
 *
 * A handled CodeMirror key cancels its native default; stopping composition keys before that handler
 * is what lets the IME accept candidates without inserting an editor line behind it.
 */
export function stopComposition(view: () => EditorView | null, event: KeyboardEvent): void {
  if (event.isComposing || view()?.compositionStarted) {
    event.stopPropagation();
  }
}

/** The document as CodeMirror holds it: logical lines, whatever the file's separator is. */
export function logicalDocument(text: string): Text {
  return Text.of(text.split(/\r\n|\r|\n/));
}

/** The document as the file spells it: the logical lines joined with the separator it was read with. */
export function documentText(doc: Text, separator: string): string {
  return doc.sliceString(0, doc.length, separator);
}

/**
 * A binding from the shortcuts table in CodeMirror's spelling.
 *
 * The table writes `Mod+Shift+M`; CodeMirror writes `Mod-Shift-m`. Its modifier names are
 * case-insensitive but a character key is not: an uppercase `M` would only be reached through the
 * shift-folded lookup, so a one-character key is lowercased here and named keys (`Enter`, `ArrowUp`)
 * are left alone.
 */
export function codeMirrorBinding(binding: string): string {
  const parts = binding.trim().split("+");
  const key = parts.pop() ?? "";
  const named = [...key].length === 1 ? key.toLowerCase() : key;
  return [...parts, named].join("-");
}
