<script setup lang="ts">
/**
 * The editing surface: CodeMirror, dressed in this interface's tokens.
 *
 * This component owns the editor and nothing else — no backend, no dialog, no unsaved question. It
 * takes text and gives text back, which is what lets one surface serve a dialog and a desktop window
 * without either of them owning a second editor. [`FileEditor.vue`] is the dialog around it;
 * [`WorkbenchEditorWindow.vue`] is the window.
 *
 * Three rules shape what happens here:
 *
 * 1. **The document leads while somebody types; the prop leads when it changes.** The watcher on
 *    `modelValue` replaces the document only when the two really differ — a save that re-read the
 *    file, a conflict resolved by taking the far side's version — so typing is never fought by a
 *    re-render, and the caret stays where it was when nothing changed.
 * 2. **The theme is the stylesheet's.** See `lib/files/editorTheme.ts`: every colour is a
 *    `var(--token)`, so the light face, the dark face and all twelve palettes come out of the tokens
 *    already on the document rather than out of a second theme kept in step by hand.
 * 3. **The keys are offered here and owned above.** Ctrl+S and Ctrl+F are bound to callbacks this
 *    component emits; what saving means, and whether it is allowed at all, is the caller's. A binding
 *    that saved on its own would be a component writing to a file it was only asked to draw.
 */
import { defaultKeymap, history, historyKeymap, indentWithTab, insertNewline } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from "@codemirror/language";
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, Transaction, type Extension } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  highlightWhitespace,
  keymap,
  lineNumbers,
  placeholder as placeholderExtension,
} from "@codemirror/view";
import { onBeforeUnmount, onMounted, ref, watch } from "vue";

import { languageOf, languageSupport } from "@/lib/files/editorLanguage";
import { editorTheme } from "@/lib/files/editorTheme";
import { normalizeEditorIndentWidth } from "@/types/app";

const props = withDefaults(
  defineProps<{
    /** The buffer, as the caller holds it. Changed from outside when a save or a re-read lands. */
    modelValue: string;
    /** The file's name, which is what picks the grammar. A path is accepted and only its last part read. */
    name: string;
    /** Whether the text may be typed into. A file that could not be read is drawn locked. */
    readonly?: boolean;
    /**
     * Whether the buffer is mid-write. A save in flight locks the document exactly as a read-only
     * file does, so the bytes being written cannot change under the write.
     */
    busy?: boolean;
    /** Whether long lines wrap. */
    wrap?: boolean;
    /** Whether spaces and tabs are drawn as marks. */
    showWhitespace?: boolean;
    /** Whether the line-number and fold gutters are drawn. */
    showGutter?: boolean;
    /** The face's size in pixels, so one setting moves every editor at once. */
    fontSize?: number;
    /** How many columns one level of indentation is, from the settings page's 1–8. */
    indentWidth?: number;
    /** Whether that level is written as spaces or as a tab character. */
    indentStyle?: "spaces" | "tabs";
    /** Whether Enter re-indents the new line to match the one it came from. */
    autoIndent?: boolean;
    /** Something to say while the document is empty, for a caller that has nothing yet. */
    placeholder?: string;
    /**
     * The key that toggles Tab-focus mode, in the shortcuts table's spelling (`Mod+Shift+M`).
     *
     * The caller passes the resolved binding rather than this component reading the settings store,
     * which is what keeps the editing surface free of stores. The default is the table's own.
     */
    tabFocusBinding?: string;
  }>(),
  {
    readonly: false,
    busy: false,
    wrap: true,
    showWhitespace: false,
    showGutter: true,
    fontSize: 12,
    // Two spaces is what this surface has always indented with, so a caller that says nothing gets
    // the behaviour it had before the choice existed rather than the settings page's default.
    indentWidth: 2,
    indentStyle: "spaces",
    autoIndent: true,
    placeholder: undefined,
    tabFocusBinding: "Mod+Shift+M",
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
  /** Ctrl/Cmd+S. Whether it saves is the caller's decision, including "not at all". */
  save: [];
  /** Ctrl/Cmd+F. The panel has been opened; this says so, for a caller that tracks it. */
  find: [];
}>();

/** The element CodeMirror is mounted into. Null until `onMounted`, and again after a teardown. */
const host = ref<HTMLElement | null>(null);
let view: EditorView | null = null;

/**
 * The eight things that can be reconfigured without rebuilding the document.
 *
 * Each is its own compartment because they change for different reasons at different times: the
 * grammar is fixed when the file opens, wrapping and whitespace are switches somebody flips, the
 * gutters and the size are view options, readonly is what a failed read produces, the indentation
 * is the settings page's choice about how a Tab and a newline are written, and the keys are the
 * settings page's choice about which press toggles Tab-focus mode.
 */
const language = new Compartment();
const wrapping = new Compartment();
const whitespace = new Compartment();
const editable = new Compartment();
const gutters = new Compartment();
const sizing = new Compartment();
const indentation = new Compartment();
const focusKeys = new Compartment();
const attributes = new Compartment();

function languageExtension(): Extension {
  const support = languageSupport(languageOf(props.name));
  return support ?? [];
}

function wrappingExtension(): Extension {
  return props.wrap ? EditorView.lineWrapping : [];
}

function whitespaceExtension(): Extension {
  return props.showWhitespace ? highlightWhitespace() : [];
}

/**
 * Whether the document may be typed into.
 *
 * A read-only file and a save in flight are two reasons for the same answer: one says the text is
 * not ours to change, the other says it is being written right now. Keeping them one predicate is
 * what stops a caller from having to spell `readonly || busy` at every use site.
 */
function locked(): boolean {
  return props.readonly || props.busy;
}

function editableExtension(): Extension {
  return [EditorState.readOnly.of(locked()), EditorView.editable.of(!locked())];
}

function guttersExtension(): Extension {
  return props.showGutter ? [lineNumbers(), highlightActiveLineGutter(), foldGutter()] : [];
}

function sizingExtension(): Extension {
  return EditorView.theme({ ".cm-content, .cm-gutter": { fontSize: `${props.fontSize}px` } });
}

/**
 * How deep one level of indentation is, and what a newline does after it.
 *
 * One compartment for the three answers because they are one choice: `indentUnit` is what Tab and
 * `indentOnInput` insert, `tabSize` is the column a tab character counts for and how wide it is
 * drawn, and Enter's binding is the same question asked at a line break. The width is clamped to the
 * range the settings page offers rather than trusted, because a prop is another caller's number.
 *
 * The Enter override is only present when auto-indent is off, and it sits ahead of `defaultKeymap`
 * in `initialExtensions` so its `insertNewline` wins over `insertNewlineAndIndent` — a keymap's
 * position is its precedence, and one placed after the default map would never be reached.
 */
function indentationExtension(): Extension {
  const width = normalizeEditorIndentWidth(props.indentWidth);
  return [
    indentUnit.of(props.indentStyle === "tabs" ? "\t" : " ".repeat(width)),
    EditorState.tabSize.of(width),
    props.autoIndent ? [] : keymap.of([{ key: "Enter", run: insertNewline }]),
  ];
}

/**
 * Ctrl+S and Ctrl+F, ahead of everything else.
 *
 * Both return `true`, so the browser's own save page dialog and find bar never appear over a window
 * that has already answered the key. `Mod` is Ctrl everywhere and Cmd on a Mac, which is what a person
 * presses on either without being told.
 */
function appKeys(): Extension {
  return keymap.of([
    { key: "Mod-s", preventDefault: true, run: () => (emit("save"), true) },
    {
      key: "Mod-f",
      preventDefault: true,
      run: (target) => {
        openSearchPanel(target);
        emit("find");
        return true;
      },
    },
  ]);
}

/**
 * A binding from the shortcuts table in CodeMirror's spelling.
 *
 * The table writes `Mod+Shift+M`; CodeMirror writes `Mod-Shift-m`. Its modifier names are
 * case-insensitive but a character key is not: an uppercase `M` would only be reached through the
 * shift-folded lookup, so a one-character key is lowercased here and named keys (`Enter`, `ArrowUp`)
 * are left alone.
 */
function codeMirrorBinding(binding: string): string {
  const parts = binding.trim().split("+");
  const key = parts.pop() ?? "";
  const named = [...key].length === 1 ? key.toLowerCase() : key;
  return [...parts, named].join("-");
}

/**
 * The key that lets Tab move focus instead of indenting.
 *
 * Tab-focus mode is CodeMirror's own answer to the accessibility problem of a Tab key that never
 * leaves the document: while it is on, Tab and Shift-Tab are the browser's again. The key that
 * toggles it is the settings page's, which is why the binding is a prop rather than a constant.
 * An empty binding means nobody wants the key, which is an answer rather than a fallback.
 */
function focusKeysExtension(): Extension {
  if (props.tabFocusBinding === "") {
    return [];
  }
  return keymap.of([
    {
      key: codeMirrorBinding(props.tabFocusBinding),
      preventDefault: true,
      run: () => (view?.setTabFocusMode(), true),
    },
  ]);
}

/**
 * The document's accessible name, its lock state, and the spell-checking answer.
 *
 * The name is the file's, which is the most useful thing to announce and needs no new translation.
 * `aria-readonly` and `aria-busy` are written both ways rather than only when true: a screen reader
 * asks whether the field is editable, and an attribute that disappears is an answer nobody hears.
 * Spell checking is off because a configuration file is not prose, and a red squiggle under a
 * hostname is noise.
 */
function attributesExtension(): Extension {
  return EditorView.contentAttributes.of({
    "aria-label": props.name,
    "aria-readonly": String(locked()),
    "aria-busy": String(props.busy),
    spellcheck: "false",
  });
}

/**
 * Composition keys are the input method's, not the editor's.
 *
 * A handled CodeMirror key cancels its native default; stopping composition keys before that handler
 * is what lets the IME accept candidates without inserting an editor line behind it.
 */
function guardComposition(event: KeyboardEvent): void {
  if (event.isComposing || view?.compositionStarted) {
    event.stopPropagation();
  }
}

/**
 * Everything the editor is built with, in the order that matters.
 *
 * `search()` is part of the initial state rather than added later, because a panel toggled on
 * afterwards is a panel whose own keymap was not in force when the document was created.
 */
function initialExtensions(): Extension[] {
  return [
    highlightSpecialChars(),
    history(),
    drawSelection(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    appKeys(),
    focusKeys.of(focusKeysExtension()),
    // Ahead of the map below, whose `defaultKeymap` answers Enter with `insertNewlineAndIndent`: the
    // indentation compartment is where the override that turns that off lives.
    indentation.of(indentationExtension()),
    keymap.of([
      // The find key is already taken above; the rest of the panel's keys (next match, replace) are
      // what this contributes.
      ...searchKeymap.filter((binding) => binding.key !== "Mod-f"),
      ...foldKeymap,
      indentWithTab,
      ...historyKeymap,
      ...defaultKeymap,
    ]),
    language.of(languageExtension()),
    wrapping.of(wrappingExtension()),
    whitespace.of(whitespaceExtension()),
    editable.of(editableExtension()),
    gutters.of(guttersExtension()),
    sizing.of(sizingExtension()),
    attributes.of(attributesExtension()),
    editorTheme(),
    EditorView.updateListener.of((update) => {
      if (!update.docChanged) {
        return;
      }
      const text = update.state.doc.toString();
      // Only when it really differs: the prop watcher compares the other way, and a round trip that
      // emitted an unchanged value would put the two in a loop.
      if (text !== props.modelValue) {
        emit("update:modelValue", text);
      }
    }),
    props.placeholder === undefined ? [] : placeholderExtension(props.placeholder),
  ];
}

function create(): void {
  if (host.value === null || view !== null) {
    return;
  }
  view = new EditorView({
    state: EditorState.create({ doc: props.modelValue, extensions: initialExtensions() }),
    parent: host.value,
  });
}

onMounted(create);
onBeforeUnmount(() => {
  view?.destroy();
  view = null;
});

/**
 * The prop changed underneath: a save re-read the file, or a conflict was resolved by taking the far
 * side's version. The document is replaced only when it differs, so a re-render handing the same text
 * back leaves the caret exactly where somebody left it.
 *
 * The selection is clamped rather than reset: the replacement is usually an edit to the same file, and
 * jumping to the top would lose the line somebody was reading.
 *
 * The replacement is not an edit somebody made, so it is kept out of the history: Ctrl+Z after a
 * conflict was resolved by taking the far side's version must not undo back into the version that
 * was just discarded.
 */
watch(
  () => props.modelValue,
  (value) => {
    if (view === null || view.state.doc.toString() === value) {
      return;
    }
    const anchor = Math.min(view.state.selection.main.anchor, value.length);
    const head = Math.min(view.state.selection.main.head, value.length);
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      selection: { anchor, head },
      annotations: Transaction.addToHistory.of(false),
    });
  },
);

watch(
  () => props.name,
  () => {
    view?.dispatch({ effects: language.reconfigure(languageExtension()) });
    view?.dispatch({ effects: attributes.reconfigure(attributesExtension()) });
  },
);
watch(
  () => props.wrap,
  () => view?.dispatch({ effects: wrapping.reconfigure(wrappingExtension()) }),
);
watch(
  () => props.showWhitespace,
  () => view?.dispatch({ effects: whitespace.reconfigure(whitespaceExtension()) }),
);
watch(
  () => [props.readonly, props.busy] as const,
  ([readonly, busy], previous) => {
    view?.dispatch({ effects: editable.reconfigure(editableExtension()) });
    view?.dispatch({ effects: attributes.reconfigure(attributesExtension()) });
    const wasLocked = previous?.[0] === true || previous?.[1] === true;
    // A document that became editable is one somebody just re-read (or finished writing), and the
    // caret belongs in it.
    if (wasLocked && !readonly && !busy) {
      view?.focus();
    }
  },
);
watch(
  () => props.tabFocusBinding,
  () => view?.dispatch({ effects: focusKeys.reconfigure(focusKeysExtension()) }),
);
watch(
  () => props.showGutter,
  () => view?.dispatch({ effects: gutters.reconfigure(guttersExtension()) }),
);
watch(
  () => props.fontSize,
  () => view?.dispatch({ effects: sizing.reconfigure(sizingExtension()) }),
);
watch(
  () => [props.indentWidth, props.indentStyle, props.autoIndent] as const,
  () => view?.dispatch({ effects: indentation.reconfigure(indentationExtension()) }),
);

/** Puts the keyboard in the document, for a window just opened or a tab just switched to. */
function focus(): void {
  view?.focus();
}

/** How many lines and characters the buffer has, for a caller drawing a status row. */
function measure(): { lines: number; characters: number } {
  if (view === null) {
    return { lines: 0, characters: 0 };
  }
  return { lines: view.state.doc.lines, characters: view.state.doc.length };
}

/** Opens the find panel from outside, for a caller with a toolbar button rather than a key. */
function openFind(): void {
  if (view !== null) {
    openSearchPanel(view);
  }
}

defineExpose({ focus, measure, openFind });
</script>

<template>
  <div
    ref="host"
    class="h-full min-h-0 w-full overflow-hidden"
    data-code-editor
    @keydown.capture="guardComposition"
  ></div>
</template>
