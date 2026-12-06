/**
 * The desktop's editor window: tabs, the question before a tab goes, and the dot in the title.
 *
 * What is asserted here is the window's own behaviour — the strip, which tab is in front, what a
 * close asks, and what the frame's title says — rather than the editing rules, which
 * `FileEditor.spec.ts` holds for both surfaces because the composable underneath is shared.
 *
 * Three things this window must never do:
 *
 * 1. **Lose a buffer by switching.** A tab that is not in front keeps its document; `v-show` and the
 *    per-tab pane component are what make that true, and a regression to `v-if` would be invisible
 *    until somebody typed, switched away and back.
 * 2. **Close over unsaved text without asking.** Both the tab's own close button and the frame's ask,
 *    and the frame's answer covers every tab rather than one.
 * 3. **Forget to tell the desk.** The title and the dot are the only way somebody finds the window
 *    they left an edit in, and both are reported upward.
 */
import { createPinia, setActivePinia } from "pinia";
import { type App, createApp, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/runtime", () => ({ isDesktopRuntime: vi.fn(() => true) }));
vi.mock("@/lib/backend/tauri", () => ({
  filesReadText: vi.fn(),
  filesWriteText: vi.fn(),
}));

import { i18n } from "@/i18n";
import { filesReadText, filesWriteText } from "@/lib/backend/tauri";
import { pressEditorKey } from "@/lib/editor/testing";
import WorkbenchEditorWindow from "@/components/workspace/WorkbenchEditorWindow.vue";
import { useEditorDocumentsStore } from "@/stores/editorDocuments";
import { useFilesStore } from "@/stores/files";
import { useNotificationsStore } from "@/stores/notifications";
import { usePreferencesStore } from "@/stores/preferences";
import { EditorView } from "@codemirror/view";

const readText = vi.mocked(filesReadText);
const writeText = vi.mocked(filesWriteText);

const CONF = "/etc/nginx/nginx.conf";
const YML = "/srv/app/docker-compose.yml";
const STAMP = 1_700_000_000;

let app: App | undefined;
let host: HTMLDivElement;
let closed: number;
let titles: string[];

function answer(content: string) {
  return { content, modifiedAt: STAMP, size: content.length };
}

async function render(): Promise<void> {
  const documents = useEditorDocumentsStore();
  documents.open("browser-1", CONF);
  documents.open("browser-1", YML);

  app = createApp({
    render() {
      return h(WorkbenchEditorWindow, {
        active: true,
        onClose: () => {
          closed += 1;
        },
        "onUpdate:title": (title: string) => titles.push(title),
      });
    },
  }).use(i18n);

  host = document.createElement("div");
  document.body.append(host);
  app.mount(host);
  await settle();
}

/** Every pane on screen, hidden ones included — the hidden ones are what keep their buffers. */
function panes(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-editor-pane]")];
}

function tabs(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-tab]")];
}

function visiblePane(): HTMLElement {
  const shown = panes().find((pane) => (pane as HTMLElement).style.display !== "none");
  if (shown === undefined) {
    throw new Error("no pane is showing");
  }
  return shown;
}

function view(scope: HTMLElement): EditorView {
  const element = scope.querySelector<HTMLElement>(".cm-content");
  if (element === null) {
    throw new Error("the pane has no document");
  }
  const found = EditorView.findFromDOM(element);
  if (found === null) {
    throw new Error("the CodeMirror view is not attached");
  }
  return found;
}

async function type(value: string): Promise<void> {
  const target = view(visiblePane());
  target.dispatch({ changes: { from: 0, to: target.state.doc.toString().length, insert: value } });
  await settle();
}

function question(): HTMLElement | null {
  const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
  return dialogs.length > 0 ? (dialogs[0] ?? null) : null;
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

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  setActivePinia(createPinia());
  closed = 0;
  titles = [];
  readText
    .mockClear()
    .mockImplementation(async (_handle: string, path: string) =>
      answer(path === CONF ? "server {}\n" : "services: {}\n"),
    );
  writeText.mockClear().mockResolvedValue(undefined);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
  for (const node of document.querySelectorAll('[role="dialog"]')) {
    node.remove();
  }
  // The store is module-level, so a test that left documents open would leak into the next one.
  const documents = useEditorDocumentsStore();
  documents.closeAll();
  useFilesStore().unsavedEditors = [];
});

describe("the strip", () => {
  it("draws one tab per open file, in the order they were opened", async () => {
    await render();

    expect(tabs().map((tab) => tab.textContent)).toEqual([
      expect.stringContaining("nginx.conf"),
      expect.stringContaining("docker-compose.yml"),
    ]);
  });

  it("reads every file it holds, once", async () => {
    await render();

    expect(readText).toHaveBeenCalledWith("browser-1", CONF);
    expect(readText).toHaveBeenCalledWith("browser-1", YML);
    expect(readText).toHaveBeenCalledTimes(2);
  });

  it("puts the newest file in front", async () => {
    await render();

    const documents = useEditorDocumentsStore();
    expect(documents.activeId).toBe(`browser-1:${YML}`);
    expect(view(visiblePane()).state.doc.toString()).toContain("services");
  });

  it("keeps a buffer when the tab is switched away and back", async () => {
    await render();
    const documents = useEditorDocumentsStore();
    documents.activate(`browser-1:${CONF}`);
    await settle();
    await type("server { listen 80; }\n");

    documents.activate(`browser-1:${YML}`);
    await settle();
    documents.activate(`browser-1:${CONF}`);
    await settle();

    expect(view(visiblePane()).state.doc.toString()).toBe("server { listen 80; }\n");
  });
});

describe("the dirty marks", () => {
  it("marks the tab that holds unsaved text, and only that one", async () => {
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();
    await type("changed\n");

    const marked = tabs().filter((tab) => tab.querySelector("[data-tab-dirty]") !== null);
    expect(marked).toHaveLength(1);
    expect(marked[0]?.textContent).toContain("nginx.conf");
  });

  it("says so in the window's title through the event the desk listens to", async () => {
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();
    await type("changed\n");

    // Two tabs open, so the frame names the count rather than one file; the dot beside it is the
    // desk's to draw, from the `anyUnsaved` it also reads.
    expect(titles.at(-1)).toBe("Editor (2 files)");
    expect(useEditorDocumentsStore().anyUnsaved).toBe(true);
    expect(useFilesStore().unsavedEditors.length).toBeGreaterThan(0);
  });

  it("stops marking once the change is saved", async () => {
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();
    await type("changed\n");

    const save = visiblePane().querySelector<HTMLButtonElement>("[data-editor-tab-save]");
    save?.click();
    await settle();

    expect(writeText).toHaveBeenCalledWith("browser-1", CONF, "changed\n", STAMP);
    expect(useEditorDocumentsStore().anyUnsaved).toBe(false);
  });

  it("locks the buffer while a save is in flight", async () => {
    let finish: (() => void) | undefined;
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();
    await type("changed\n");

    visiblePane().querySelector<HTMLButtonElement>("[data-editor-tab-save]")?.click();
    await settle();
    expect(view(visiblePane()).state.readOnly, "the buffer is locked while it is being written").toBe(true);
    expect(
      visiblePane().querySelector(".cm-content")?.getAttribute("contenteditable"),
      "and nothing can be typed into it",
    ).not.toBe("true");

    finish?.();
    await settle();
    expect(view(visiblePane()).state.readOnly).toBe(false);
  });
});

describe("closing a tab", () => {
  it("closes a clean tab without asking", async () => {
    await render();

    const first = tabs()[0] as HTMLElement;
    first.querySelector<HTMLButtonElement>("[data-tab-close]")?.click();
    await settle();

    expect(question()).toBeNull();
    expect(tabs()).toHaveLength(1);
    expect(closed, "the window is still open").toBe(0);
  });

  it("asks before closing a tab with unsaved text, with all three answers", async () => {
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();
    await type("changed\n");

    const first = tabs()[0] as HTMLElement;
    first.querySelector<HTMLButtonElement>("[data-tab-close]")?.click();
    await settle();

    const asked = question();
    expect(asked).not.toBeNull();
    expect(buttonNamed(asked as HTMLElement, "Keep editing")).toBeTruthy();
    expect(buttonNamed(asked as HTMLElement, "Discard changes")).toBeTruthy();
    expect(buttonNamed(asked as HTMLElement, "Save and close")).toBeTruthy();
    expect(tabs(), "nothing has been decided").toHaveLength(2);
  });

  it("keeps the tab when the answer is to keep editing", async () => {
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();
    await type("changed\n");

    (tabs()[0] as HTMLElement).querySelector<HTMLButtonElement>("[data-tab-close]")?.click();
    await settle();
    buttonNamed(question() as HTMLElement, "Keep editing").click();
    await settle();

    expect(tabs()).toHaveLength(2);
    expect(view(visiblePane()).state.doc.toString()).toBe("changed\n");
  });

  it("takes the tab away only when discarding is the answer", async () => {
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();
    await type("changed\n");

    (tabs()[0] as HTMLElement).querySelector<HTMLButtonElement>("[data-tab-close]")?.click();
    await settle();
    buttonNamed(question() as HTMLElement, "Discard changes").click();
    await settle();

    expect(writeText).not.toHaveBeenCalled();
    expect(tabs()).toHaveLength(1);
  });

  it("closes the window when the last tab goes", async () => {
    await render();

    for (let index = 0; index < 2; index += 1) {
      (tabs()[0] as HTMLElement).querySelector<HTMLButtonElement>("[data-tab-close]")?.click();
      await settle();
    }

    expect(tabs()).toHaveLength(0);
    expect(closed).toBe(1);
  });
});

describe("closing the window", () => {
  it("closes outright when nothing is unsaved", async () => {
    await render();

    document.querySelector<HTMLButtonElement>("[data-editor-window-close]")?.click();
    await settle();

    expect(question()).toBeNull();
    expect(closed).toBe(1);
  });

  it("asks once for the whole frame, not once per tab", async () => {
    await render();
    const documents = useEditorDocumentsStore();
    documents.activate(`browser-1:${CONF}`);
    await settle();
    await type("conf changed\n");
    documents.activate(`browser-1:${YML}`);
    await settle();
    await type("yml changed\n");

    document.querySelector<HTMLButtonElement>("[data-editor-window-close]")?.click();
    await settle();

    const asked = question();
    expect(asked, "one question for the frame").not.toBeNull();
    expect(asked?.textContent).toContain("2 file(s)");
    expect(buttonNamed(asked as HTMLElement, "Discard all")).toBeTruthy();
  });

  it("saves every dirty tab when that is the answer, then closes", async () => {
    await render();
    const documents = useEditorDocumentsStore();
    documents.activate(`browser-1:${CONF}`);
    await settle();
    await type("conf changed\n");
    documents.activate(`browser-1:${YML}`);
    await settle();
    await type("yml changed\n");

    document.querySelector<HTMLButtonElement>("[data-editor-window-close]")?.click();
    await settle();
    buttonNamed(question() as HTMLElement, "Save and close").click();
    await settle();

    expect(writeText).toHaveBeenCalledWith("browser-1", CONF, "conf changed\n", STAMP);
    expect(writeText).toHaveBeenCalledWith("browser-1", YML, "yml changed\n", STAMP);
    expect(closed).toBe(1);
  });
});

describe("the notice centre", () => {
  it("is told when a save lands, in the editor's own class", async () => {
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();
    await type("changed\n");

    const notifications = useNotificationsStore();
    expect(notifications.notices, "nothing has happened yet").toEqual([]);

    visiblePane().querySelector<HTMLButtonElement>("[data-editor-tab-save]")?.click();
    await settle();

    const notice = notifications.notices[0];
    expect(notice, "the save was announced").toBeDefined();
    expect(notice?.source, "it belongs to the editor's own class").toBe("editor");
    expect(notice?.titleKey).toBe("workbench.notices.editor.saved");
    expect(notice?.params?.name).toBe(CONF);
  });

  it("is told where a copy landed, because that name is on screen nowhere else", async () => {
    writeText.mockImplementation(async (_handle: string, path: string) => {
      if (path === CONF) {
        throw {
          version: 1,
          code: "FILE-MODIFIED-SINCE-READ",
          messageKey: "errors.file.modifiedSinceRead",
          messageParams: { path: CONF },
          origin: { subsystem: "sftp" },
          outcome: "notSent",
        };
      }
    });
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();
    await type("changed\n");

    visiblePane().querySelector<HTMLButtonElement>("[data-editor-tab-save]")?.click();
    await settle();
    buttonNamed(question() as HTMLElement, "Save a copy").click();
    await settle();

    const copy = useNotificationsStore().notices.find((notice) => notice.titleKey === "workbench.notices.editor.copy");
    expect(copy, "the copy was announced").toBeDefined();
    expect(copy?.params?.name).toBe("/etc/nginx/nginx (copy).conf");
  });
});

describe("a stale save in a tab", () => {
  it("asks the window's three-way question rather than failing silently", async () => {
    writeText.mockImplementation(async (_handle: string, path: string) => {
      if (path === CONF) {
        throw {
          version: 1,
          code: "FILE-MODIFIED-SINCE-READ",
          messageKey: "errors.file.modifiedSinceRead",
          messageParams: { path: CONF },
          origin: { subsystem: "sftp" },
          outcome: "notSent",
        };
      }
    });
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();
    await type("changed\n");

    visiblePane().querySelector<HTMLButtonElement>("[data-editor-tab-save]")?.click();
    await settle();

    const asked = question();
    expect(asked).not.toBeNull();
    expect(asked?.textContent).toContain("changed on the far side");
    expect(buttonNamed(asked as HTMLElement, "Overwrite")).toBeTruthy();
    expect(buttonNamed(asked as HTMLElement, "Save a copy")).toBeTruthy();
    expect(buttonNamed(asked as HTMLElement, "Re-read")).toBeTruthy();
  });

  it("overwrites with no stamp when that is the answer", async () => {
    writeText.mockImplementation(async (_handle: string, path: string) => {
      if (path === CONF) {
        throw {
          version: 1,
          code: "FILE-MODIFIED-SINCE-READ",
          messageKey: "errors.file.modifiedSinceRead",
          messageParams: { path: CONF },
          origin: { subsystem: "sftp" },
          outcome: "notSent",
        };
      }
    });
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();
    await type("changed\n");

    visiblePane().querySelector<HTMLButtonElement>("[data-editor-tab-save]")?.click();
    await settle();
    buttonNamed(question() as HTMLElement, "Overwrite").click();
    await settle();

    expect(writeText).toHaveBeenLastCalledWith("browser-1", CONF, "changed\n", null);
  });
});

/**
 * The line endings a pane speaks, which the dialog also speaks: the editor works in LF and the file
 * keeps what it was read with. Before the rules moved into the shared hook, only the dialog kept
 * them, and a Windows file opened in the window was rewritten as LF by the first save.
 */
describe("the line endings a pane writes", () => {
  it("keeps the CRLF the file was read with", async () => {
    readText.mockImplementation(async (_handle: string, path: string) =>
      answer(path === CONF ? "one\r\ntwo\r\n" : "services: {}\r\n"),
    );
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();

    expect(view(visiblePane()).state.doc.toString(), "the editor speaks LF").toBe("one\ntwo\n");

    await type("one\ntwo\nthree\n");
    visiblePane().querySelector<HTMLButtonElement>("[data-editor-tab-save]")?.click();
    await settle();

    expect(writeText).toHaveBeenCalledWith("browser-1", CONF, "one\r\ntwo\r\nthree\r\n", STAMP);
  });
});

describe("a save in flight in a pane", () => {
  it("is not started a second time by the keyboard", async () => {
    let finish: (() => void) | undefined;
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();
    await type("changed\n");

    visiblePane().querySelector<HTMLButtonElement>("[data-editor-tab-save]")?.click();
    await settle();
    expect(writeText).toHaveBeenCalledTimes(1);

    pressEditorKey(visiblePane(), "s", { ctrlKey: true });
    await settle();
    expect(writeText, "the second request is refused while the first is pending").toHaveBeenCalledTimes(1);

    finish?.();
    await settle();
    expect(writeText).toHaveBeenCalledTimes(1);
  });
});

/**
 * Ctrl/Cmd+Enter inside a window: save, without closing anything.
 *
 * The dialog's submit is "save and close" because a dialog is something you can leave. A tab is not,
 * so the same key is a plain save here — and CodeMirror's own answer to Mod-Enter (a blank line) must
 * not reach the document.
 */
describe("Mod+Enter in a pane", () => {
  it("saves without closing the tab or the window", async () => {
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();
    await type("changed\n");

    pressEditorKey(visiblePane(), "Enter", { ctrlKey: true });
    await settle();

    expect(writeText).toHaveBeenCalledWith("browser-1", CONF, "changed\n", STAMP);
    expect(view(visiblePane()).state.doc.toString(), "no blank line was inserted").toBe("changed\n");
    expect(tabs(), "the tab is still open").toHaveLength(2);
    expect(closed, "and the window is still open").toBe(0);
    expect(useEditorDocumentsStore().anyUnsaved).toBe(false);
  });
});

/**
 * The settings page's indent choice reaching a pane in the window. The dialog reads the same three
 * fields from the same store, so the two surfaces are asserted on either side of the style choice.
 */
describe("the indent the settings page chose", () => {
  it("is what a Tab in a pane inserts", async () => {
    const preferences = usePreferencesStore();
    preferences.editorIndentWidth = 4;
    preferences.editorIndentStyle = "tabs";
    await render();
    useEditorDocumentsStore().activate(`browser-1:${CONF}`);
    await settle();

    const target = view(visiblePane());
    target.dispatch({ selection: { anchor: 0 } });
    pressEditorKey(visiblePane(), "Tab");
    await settle();

    expect(target.state.doc.toString()).toBe("\tserver {}\n");
  });
});
