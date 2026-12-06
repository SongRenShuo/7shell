/**
 * How the editing surface indents, which is the settings page's choice arriving at the document.
 *
 * The surface used to hard-code two spaces, so the three fields the settings page offered — the
 * width, the style and whether Enter re-indents — were written down and never read. These tests
 * press the keys rather than inspecting the extension list, because what matters is what a Tab and
 * a newline leave in the buffer.
 *
 * Three answers are asserted: a width of four in spaces, a tab character in tabs mode, and a plain
 * newline when auto-indent is off. A fourth asserts that a choice made while a file is open
 * reconfigures the same view rather than replacing the document under the caret.
 */
import { EditorView } from "@codemirror/view";
import { type App, createApp, h, nextTick, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import CodeEditor from "@/components/files/CodeEditor.vue";
import { pressEditorKey } from "@/lib/editor/testing";

let app: App | undefined;
let host: HTMLDivElement;

/** The props under test, held as refs so a test can change them while the editor is mounted. */
const text = ref("a");
const indentWidth = ref(2);
const indentStyle = ref<"spaces" | "tabs">("spaces");
const autoIndent = ref(true);
const tabFocusBinding = ref("Mod+Shift+M");

async function render(): Promise<void> {
  app = createApp({
    render() {
      return h(CodeEditor, {
        modelValue: text.value,
        "onUpdate:modelValue": (value: string) => {
          text.value = value;
        },
        name: "notes.txt",
        indentWidth: indentWidth.value,
        indentStyle: indentStyle.value,
        autoIndent: autoIndent.value,
        tabFocusBinding: tabFocusBinding.value,
      });
    },
  });

  host = document.createElement("div");
  document.body.append(host);
  app.mount(host);
  await settle();
}

/** The CodeMirror view behind the document, found the library's own way back from the DOM. */
function view(): EditorView {
  const element = host.querySelector<HTMLElement>(".cm-content");
  if (element === null) {
    throw new Error("the editor has no document");
  }
  const found = EditorView.findFromDOM(element);
  if (found === null) {
    throw new Error("the CodeMirror view is not attached");
  }
  return found;
}

/** What the document holds, which is where an indent either appears or does not. */
function shown(): string {
  return view().state.doc.toString();
}

function cursor(at: number): void {
  view().dispatch({ selection: { anchor: at } });
}

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  text.value = "a";
  indentWidth.value = 2;
  indentStyle.value = "spaces";
  autoIndent.value = true;
  tabFocusBinding.value = "Mod+Shift+M";
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
});

describe("the indent unit", () => {
  it("is the width the settings page chose, written as spaces", async () => {
    indentWidth.value = 4;
    await render();

    cursor(0);
    pressEditorKey(host, "Tab");
    await settle();
    expect(shown(), "a Tab is one level, four columns wide").toBe("    a");

    cursor(shown().length);
    pressEditorKey(host, "Enter");
    await settle();
    expect(shown(), "and the next line starts at the same depth").toBe("    a\n    ");
  });

  it("is a tab character when the style is tabs", async () => {
    indentWidth.value = 4;
    indentStyle.value = "tabs";
    await render();

    cursor(0);
    pressEditorKey(host, "Tab");
    await settle();
    expect(shown(), "the character is a tab, not four spaces").toBe("\ta");

    cursor(shown().length);
    pressEditorKey(host, "Enter");
    await settle();
    expect(shown(), "and the new line is indented with one tab").toBe("\ta\n\t");
  });

  it("is two spaces when nothing wider is asked for", async () => {
    await render();

    cursor(0);
    pressEditorKey(host, "Tab");
    await settle();
    expect(shown()).toBe("  a");
  });
});

describe("a newline with auto-indent off", () => {
  it("is inserted without copying the line's indentation", async () => {
    autoIndent.value = false;
    text.value = "    a";
    await render();

    cursor(shown().length);
    pressEditorKey(host, "Enter");
    await settle();
    expect(shown(), "the new line is flush, not indented to match").toBe("    a\n");
  });
});

describe("a choice made while a file is open", () => {
  it("reconfigures the same document rather than rebuilding it", async () => {
    indentWidth.value = 2;
    await render();
    const before = view();

    indentWidth.value = 4;
    indentStyle.value = "tabs";
    await settle();

    expect(view(), "the view was not replaced").toBe(before);
    expect(before.state.doc.toString(), "the text is untouched").toBe("a");

    before.dispatch({ selection: { anchor: 0 } });
    pressEditorKey(host, "Tab");
    await settle();
    expect(before.state.doc.toString()).toBe("\ta");
  });
});

/**
 * Tab-focus mode is the escape hatch for a document that otherwise never lets Tab leave it. The
 * binding comes from the shortcuts table as a prop, so the settings page's choice reaches the
 * surface without the surface reading the store.
 */
describe("Tab focus mode", () => {
  it("stops Tab from indenting once it is toggled on", async () => {
    await render();

    cursor(0);
    pressEditorKey(host, "Tab");
    await settle();
    expect(shown(), "before the toggle, Tab is the indent").toBe("  a");

    pressEditorKey(host, "M", { ctrlKey: true, shiftKey: true });
    await settle();
    pressEditorKey(host, "Tab");
    await settle();
    expect(shown(), "after it, Tab belongs to focus and inserts nothing").toBe("  a");
  });

  it("takes the binding the caller passes", async () => {
    tabFocusBinding.value = "Alt+T";
    await render();

    pressEditorKey(host, "t", { altKey: true });
    await settle();
    cursor(0);
    pressEditorKey(host, "Tab");
    await settle();

    expect(shown(), "Alt+T toggled it, so Tab no longer indents").toBe("a");
  });
});
