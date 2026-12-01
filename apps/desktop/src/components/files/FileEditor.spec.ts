/**
 * The editor: what it reads, what it writes, and every question it asks on the way.
 *
 * The surface under all of this is CodeMirror, so the document is a `contenteditable` div rather
 * than a textarea. Typing goes through the editor's own `dispatch`, the way a person's keystroke
 * arrives, because the component's contract with CodeMirror is that the document changes and the
 * emitted value follows.
 *
 * Three sets of rules are asserted here, in the order they were paid for:
 *
 * 1. **Nothing is written until the read succeeded.** A failed read leaves an empty buffer, and that
 *    buffer saved over the file would be a truncation wearing the name of an edit.
 * 2. **Every way out asks the same question**, with three answers rather than two — because the way
 *    out is not what loses the work; the unsaved buffer is.
 * 3. **A stale save is a question.** The far side moved on, and the three answers are overwrite,
 *    save a copy, and re-read.
 */
import { EditorView } from "@codemirror/view";
import { createPinia, setActivePinia } from "pinia";
import { type App, createApp, h, nextTick, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/runtime", () => ({ isDesktopRuntime: vi.fn(() => true) }));
vi.mock("@/lib/backend/tauri", () => ({
  filesReadText: vi.fn(),
  filesWriteText: vi.fn(),
}));

import FileEditor from "@/components/files/FileEditor.vue";
import { i18n } from "@/i18n";
import { filesReadText, filesWriteText } from "@/lib/backend/tauri";
import { pressEditorKey } from "@/lib/editor/testing";
import { useFilesStore } from "@/stores/files";
import { usePreferencesStore } from "@/stores/preferences";

const readText = vi.mocked(filesReadText);
const writeText = vi.mocked(filesWriteText);

const PATH = "/etc/nginx/nginx.conf";
const STAMP = 1_700_000_000;

/** A read answer, with the stamp a real server would send. */
function answer(content: string, modifiedAt: number | undefined = STAMP) {
  return { content, modifiedAt, size: content.length };
}

type ReadAnswer = ReturnType<typeof answer>;

/** A refusal shaped like the one Rust sends, so the component's own classification is what runs. */
function refusal(code: string, messageKey: string) {
  return {
    version: 1,
    code,
    messageKey,
    messageParams: { path: PATH },
    origin: { subsystem: "sftp" },
    outcome: "notSent",
  };
}

let app: App | undefined;
let host: HTMLDivElement;
let closed: boolean[];
/** The path the dialog is pointed at, so a test can open another file into the same instance. */
const editedPath = ref(PATH);

async function render(): Promise<void> {
  app = createApp({
    data: () => ({ open: true }),
    render() {
      return h(FileEditor, {
        open: this.open,
        handle: "browser-1",
        path: editedPath.value,
        "onUpdate:open": (value: boolean) => {
          closed.push(value);
          this.open = value;
        },
      });
    },
  }).use(i18n);

  host = document.createElement("div");
  document.body.append(host);
  app.mount(host);
  await settle();
}

/** The editor's own dialog: the first one on screen, since a question would be the second. */
function editor(): HTMLElement {
  const element = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!element) {
    throw new Error("the editor was not drawn");
  }
  return element;
}

function question(): HTMLElement | null {
  const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
  return dialogs.length > 1 ? (dialogs[1] ?? null) : null;
}

/** The CodeMirror document, which is where the text actually lives. */
function content(): HTMLElement {
  const element = document.querySelector<HTMLElement>(".cm-content");
  if (!element) {
    throw new Error("the editor has no document");
  }
  return element;
}

/** What the editor is showing, read out of CodeMirror's own document. */
function shown(): string {
  return document.querySelector(".cm-content")?.textContent ?? "";
}

/**
 * The CodeMirror view behind the document element.
 *
 * `EditorView.findFromDOM` is the library's own way back from an element to the view that drew it,
 * which is what makes this a supported lookup rather than a poke at an internal property.
 */
function view(): EditorView {
  const found = EditorView.findFromDOM(content());
  if (found === null) {
    throw new Error("the CodeMirror view is not attached");
  }
  return found;
}

/** Typing, which is what makes the buffer dirty. */
async function type(value: string): Promise<void> {
  const target = view();
  target.dispatch({ changes: { from: 0, to: target.state.doc.toString().length, insert: value } });
  await settle();
}

function buttonNamed(scope: HTMLElement, text: string): HTMLButtonElement {
  const element = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!element) {
    throw new Error(`no button says ${text}`);
  }
  return element;
}

function saveButton(): HTMLButtonElement {
  const element = editor().querySelector<HTMLButtonElement>("[data-editor-save]");
  if (!element) {
    throw new Error("the editor has no save button");
  }
  return element;
}

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  setActivePinia(createPinia());
  closed = [];
  editedPath.value = PATH;
  readText.mockClear().mockResolvedValue(answer("one line\n"));
  writeText.mockClear().mockResolvedValue(undefined);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
  for (const node of document.querySelectorAll('[role="dialog"]')) {
    node.remove();
  }
});

describe("opening and saving", () => {
  it("reads the file through the backend and shows it", async () => {
    await render();

    expect(readText).toHaveBeenCalledWith("browser-1", PATH);
    expect(shown()).toContain("one line");
  });

  it("writes what was typed, naming the version it read", async () => {
    await render();
    await type("two lines");

    saveButton().click();
    await settle();

    expect(writeText).toHaveBeenCalledWith("browser-1", PATH, "two lines", STAMP);
  });

  it("says nothing was typed when the buffer matches what was read", async () => {
    await render();

    expect(editor().querySelector("[data-editor-dirty]"), "a fresh buffer is not dirty").toBeNull();
    expect(saveButton().disabled, "and there is nothing to save").toBe(true);
  });

  it("marks the title while something is unsaved", async () => {
    await render();
    await type("two lines");

    expect(editor().querySelector("[data-editor-dirty]")).not.toBeNull();
  });

  it("writes the file back with the line endings it was read with", async () => {
    readText.mockResolvedValueOnce(answer("one\r\ntwo\r\n"));
    await render();
    await type("one\ntwo\nthree\n");

    saveButton().click();
    await settle();

    expect(writeText).toHaveBeenCalledWith("browser-1", PATH, "one\r\ntwo\r\nthree\r\n", STAMP);
  });

  it("saves with Ctrl+S and keeps the editor and its buffer open", async () => {
    await render();
    await type("saved without closing");
    pressEditorKey(editor(), "s", { ctrlKey: true });
    await settle();
    expect(writeText).toHaveBeenCalledWith("browser-1", PATH, "saved without closing", STAMP);
    expect(closed).toEqual([]);
    expect(view().state.sliceDoc()).toBe("saved without closing");
    expect(useFilesStore().unsavedEditors).toEqual([]);
  });

  it("saves and closes with Ctrl+Enter", async () => {
    await render();
    await type("saved and closed");
    pressEditorKey(editor(), "Enter", { ctrlKey: true });
    await settle();
    expect(writeText).toHaveBeenCalledWith("browser-1", PATH, "saved and closed", STAMP);
    expect(closed).toEqual([false]);
  });

  it("does not write again or close while the first save is pending", async () => {
    let finish: (() => void) | undefined;
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await render();
    await type("one submission");
    pressEditorKey(editor(), "s", { ctrlKey: true });
    await settle();
    expect(view().state.readOnly, "the buffer is locked while it is being written").toBe(true);
    expect(content().getAttribute("contenteditable"), "and nothing can be typed into it").not.toBe("true");
    pressEditorKey(editor(), "s", { ctrlKey: true });
    pressEditorKey(editor(), "Enter", { ctrlKey: true });
    pressEditorKey(editor(), "Escape");
    await settle();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(closed).toEqual([]);
    expect(question()).toBeNull();
    finish?.();
    await settle();
    expect(view().state.readOnly).toBe(false);
    expect(useFilesStore().unsavedEditors).toEqual([]);
  });

  it("keeps a keyboard save failure dirty and asks before Escape discards it", async () => {
    writeText.mockRejectedValueOnce(new Error("the disk is full"));
    await render();
    await type("unsaved text");
    pressEditorKey(editor(), "s", { ctrlKey: true });
    await settle();
    expect(view().state.sliceDoc()).toBe("unsaved text");
    expect(useFilesStore().unsavedEditors).toHaveLength(1);
    pressEditorKey(editor(), "Escape");
    await settle();
    expect(question()).not.toBeNull();
    expect(closed).toEqual([]);
  });

  it("does not let an old read replace the file opened after it", async () => {
    let finish: ((read: ReadAnswer) => void) | undefined;
    readText.mockImplementationOnce(
      () =>
        new Promise<ReadAnswer>((resolve) => {
          finish = resolve;
        }),
    );
    await render();
    readText.mockResolvedValueOnce(answer("new file"));
    editedPath.value = "/etc/nginx/new.conf";
    await settle();
    expect(view().state.sliceDoc()).toBe("new file");
    finish?.(answer("old file"));
    await settle();
    expect(view().state.sliceDoc()).toBe("new file");
  });

  it("does not close a different file when an earlier save and close finishes", async () => {
    let finish: (() => void) | undefined;
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await render();
    await type("old draft");
    pressEditorKey(editor(), "Enter", { ctrlKey: true });
    await settle();
    readText.mockResolvedValueOnce(answer("new file"));
    editedPath.value = "/etc/nginx/new.conf";
    await settle();
    expect(useFilesStore().unsavedEditors).toEqual([]);
    finish?.();
    await settle();
    expect(closed).toEqual([]);
    expect(view().state.sliceDoc()).toBe("new file");
    expect(writeText).toHaveBeenCalledWith("browser-1", PATH, "old draft", STAMP);
  });
});

describe("a file that could not be read", () => {
  /**
   * The buffer after a failed read is empty, and the save button used to be live. One click would
   * have written that empty buffer over the remote file — the editor destroying the very file it
   * had just said it could not show.
   */
  it("offers no way to write the empty buffer back over the file", async () => {
    readText.mockRejectedValueOnce(refusal("FILE-NOT-TEXT", "errors.file.notText"));
    await render();

    expect(editor().textContent).toContain("FILE-NOT-TEXT");
    expect(view().state.readOnly, "there is nothing to type into").toBe(true);
    expect(saveButton().disabled, "an unread file must not be savable").toBe(true);
    expect(editor().querySelector("[data-editor-readonly]"), "and it is drawn locked").not.toBeNull();

    pressEditorKey(editor(), "s", { ctrlKey: true });
    pressEditorKey(editor(), "Enter", { ctrlKey: true });
    saveButton().click();
    await settle();
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe("a file too large to edit", () => {
  it("opens it read-only and says why", async () => {
    const big = "x".repeat(2 * 1024 * 1024);
    readText.mockResolvedValueOnce(answer(big));
    await render();

    expect(editor().querySelector("[data-editor-readonly]")?.textContent).toContain("read-only");
    expect(saveButton().disabled, "a read-only preview is not savable").toBe(true);
    expect(content().getAttribute("contenteditable"), "and there is nothing to type into").not.toBe("true");
  });
});

describe("the keys", () => {
  it("saves on Ctrl+S without closing", async () => {
    await render();
    await type("two lines");

    content().dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
    await settle();

    expect(writeText).toHaveBeenCalledWith("browser-1", PATH, "two lines", STAMP);
    expect(closed, "saving is not closing").toEqual([]);
  });

  it("opens the find panel on Ctrl+F", async () => {
    await render();

    content().dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
    await settle();

    expect(editor().querySelector(".cm-search"), "the search panel is open").not.toBeNull();
  });
});

/**
 * The settings page's indent choice reaching this surface. The window's pane reads the same three
 * fields from the same store, which is what keeps the two editors from indenting differently.
 */
describe("the indent the settings page chose", () => {
  it("is what a Tab in the dialog inserts", async () => {
    const preferences = usePreferencesStore();
    preferences.editorIndentWidth = 4;
    preferences.editorIndentStyle = "spaces";
    await render();

    view().dispatch({ selection: { anchor: 0 } });
    pressEditorKey(editor(), "Tab");
    await settle();

    expect(view().state.doc.toString()).toBe("    one line\n");
  });
});

describe("closing with nothing to lose", () => {
  it("closes without a question when nothing was typed", async () => {
    await render();

    buttonNamed(editor(), "Cancel").click();
    await settle();

    expect(closed).toEqual([false]);
    expect(question()).toBeNull();
  });
});

describe("closing with unsaved changes", () => {
  it("asks, with all three answers, and stays open until one is given", async () => {
    await render();
    await type("two lines");

    buttonNamed(editor(), "Cancel").click();
    await settle();

    const asked = question();
    expect(asked, "the question is a dialog of its own").not.toBeNull();
    expect(asked?.textContent).toContain("Unsaved changes");
    expect(buttonNamed(asked as HTMLElement, "Keep editing")).toBeTruthy();
    expect(buttonNamed(asked as HTMLElement, "Discard changes")).toBeTruthy();
    expect(buttonNamed(asked as HTMLElement, "Save and close")).toBeTruthy();
    expect(closed, "nothing has been decided").toEqual([]);
  });

  it("keeps the work when the answer is to keep editing", async () => {
    await render();
    await type("two lines");

    buttonNamed(editor(), "Cancel").click();
    await settle();
    buttonNamed(question() as HTMLElement, "Keep editing").click();
    await settle();

    expect(closed).toEqual([]);
    expect(shown()).toContain("two lines");
  });

  it("loses it only when throwing it away is the answer", async () => {
    await render();
    await type("two lines");

    buttonNamed(editor(), "Cancel").click();
    await settle();
    buttonNamed(question() as HTMLElement, "Discard changes").click();
    await settle();

    expect(writeText).not.toHaveBeenCalled();
    expect(closed).toEqual([false]);
  });

  it("writes it out when saving is the answer", async () => {
    await render();
    await type("two lines");

    buttonNamed(editor(), "Cancel").click();
    await settle();
    buttonNamed(question() as HTMLElement, "Save and close").click();
    await settle();

    expect(writeText).toHaveBeenCalledWith("browser-1", PATH, "two lines", STAMP);
    expect(closed).toEqual([false]);
  });

  it("keeps the editor, with the reason, when the write fails", async () => {
    writeText.mockRejectedValue(refusal("APP-INTERNAL", "errors.app.internal"));
    await render();
    await type("two lines");

    buttonNamed(editor(), "Cancel").click();
    await settle();
    buttonNamed(question() as HTMLElement, "Save and close").click();
    await settle();

    expect(closed).toEqual([]);
    expect(question(), "the question stands aside for the failure").toBeNull();
    expect(editor().textContent).toContain("APP-INTERNAL");
  });

  it("takes Escape as the question too, rather than as a way out", async () => {
    await render();
    await type("two lines");

    editor().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await settle();

    expect(closed).toEqual([]);
    expect(question()).not.toBeNull();
  });
});

/**
 * The stale save: somebody else wrote the file while this buffer was open. The answer is a question
 * with three doors, and each one is asserted through the request it actually sends.
 */
describe("a file that changed under the buffer", () => {
  beforeEach(() => {
    // Only the file itself is stale: a write to another name is a new file and has nothing to be
    // stale against, which is exactly what "save a copy" relies on.
    writeText.mockImplementation(async (_handle: string, path: string) => {
      if (path === PATH) {
        throw refusal("FILE-MODIFIED-SINCE-READ", "errors.file.modifiedSinceRead");
      }
    });
  });

  it("asks rather than reporting a failure", async () => {
    await render();
    await type("two lines");

    saveButton().click();
    await settle();

    const asked = question();
    expect(asked, "a conflict is a question").not.toBeNull();
    expect(asked?.textContent).toContain("changed on the far side");
    expect(buttonNamed(asked as HTMLElement, "Overwrite")).toBeTruthy();
    expect(buttonNamed(asked as HTMLElement, "Save a copy")).toBeTruthy();
    expect(buttonNamed(asked as HTMLElement, "Re-read")).toBeTruthy();
    expect(editor().textContent, "the failure banner is not what a conflict looks like").not.toContain(
      "FILE-MODIFIED-SINCE-READ",
    );
  });

  it("overwrites with no stamp when that is the answer", async () => {
    await render();
    await type("two lines");

    saveButton().click();
    await settle();
    buttonNamed(question() as HTMLElement, "Overwrite").click();
    await settle();

    expect(writeText).toHaveBeenLastCalledWith("browser-1", PATH, "two lines", null);
  });

  it("saves a copy beside the file when that is the answer", async () => {
    await render();
    await type("two lines");

    saveButton().click();
    await settle();
    buttonNamed(question() as HTMLElement, "Save a copy").click();
    await settle();

    expect(writeText).toHaveBeenLastCalledWith("browser-1", "/etc/nginx/nginx (copy).conf", "two lines", null);
    expect(editor().textContent).toContain("nginx (copy).conf");
  });

  it("re-reads the far side's version when that is the answer", async () => {
    readText.mockResolvedValue(answer("their version\n"));
    await render();
    await type("two lines");

    saveButton().click();
    await settle();
    buttonNamed(question() as HTMLElement, "Re-read").click();
    await settle();

    expect(readText).toHaveBeenLastCalledWith("browser-1", PATH);
    expect(shown()).toContain("their version");
  });
});

/**
 * The shell has to know that a window would be closed over unsaved text, and a dialog is not
 * something it can look inside — so the editor says so itself, and unsays it the moment there is
 * nothing left to lose.
 */
describe("telling the shell what is at stake", () => {
  it("names itself while it holds something unsaved, and stops when it does not", async () => {
    await render();
    const files = useFilesStore();
    expect(files.unsavedEditors).toEqual([]);

    await type("two lines");
    expect(files.unsavedEditors).toEqual([`browser-1:${PATH}`]);

    // The save answers "two lines" back, because the buffer is what the file now holds, and the
    // stamp is asked for again so the next save is checked against what is really there.
    readText.mockResolvedValue(answer("two lines"));
    saveButton().click();
    await settle();

    expect(files.unsavedEditors).toEqual([]);
  });

  it("stops saying so when the editor goes away with the text still unsaved", async () => {
    await render();
    const files = useFilesStore();
    await type("two lines");
    expect(files.unsavedEditors).toHaveLength(1);

    app?.unmount();
    app = undefined;

    expect(files.unsavedEditors).toEqual([]);
  });
});
