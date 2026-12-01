/**
 * The files the desktop's editor window has open, and which one is in front.
 *
 * One window, many tabs. A desktop that opened a new window per file would bury the desk under
 * frames the moment somebody compared two configuration files, and the thing they actually want is
 * what a tab strip gives them: the same surface, a row of names, one of them in front.
 *
 * The state lives here rather than inside the window component for two reasons, both about what has
 * to be known from outside the frame it is drawn in:
 *
 * 1. **The window's title says whether anything in it is unsaved.** A title is drawn by the pane,
 *    which cannot look inside the component, so the fact has to be somewhere it can read.
 * 2. **The file browser that opened it is not inside the window.** A browser in a files window emits
 *    "edit this", and the pane adds it as a tab — two components that share a frame, not a parent.
 *
 * Everything here is keyed by the handle and the path together: the same path on two connections is
 * two files, and one of them being unsaved says nothing about the other.
 */
import { defineStore } from "pinia";
import { computed, ref } from "vue";

/** One open file: the browser it rides on, and where it is. */
export interface EditorDocument {
  /** Stable for as long as the tab exists, and the key the unsaved map uses. */
  readonly id: string;
  readonly handle: string;
  readonly path: string;
}

/** The identity of a document: two of these name the same file, wherever they were opened from. */
export function documentKey(handle: string, path: string): string {
  return `${handle}:${path}`;
}

export const useEditorDocumentsStore = defineStore("editorDocuments", () => {
  /** The open documents, in the order the tabs draw them. */
  const documents = ref<EditorDocument[]>([]);
  /** Which tab is in front, as a document id. Null when the last one closed. */
  const activeId = ref<string | null>(null);
  /**
   * Which documents hold text that is not on the far side.
   *
   * A record rather than a set so it survives being spread into a ref; every write replaces it,
   * which is what a `watch` in the pane sees.
   */
  const unsaved = ref<Record<string, boolean>>({});

  /** Whether any document in the window is unsaved, which is what the window's title wears. */
  const anyUnsaved = computed(() => documents.value.some((document) => unsaved.value[document.id] === true));

  /** The document in front, or null when there is none. */
  const active = computed(() => documents.value.find((document) => document.id === activeId.value) ?? null);

  /**
   * Opens a file, or brings it to the front when it is already open.
   *
   * Reopening an open file must not reload it: whatever has been typed and not saved is the reason
   * somebody came back to this tab, and a second read would throw it away without asking.
   */
  function open(handle: string, path: string): EditorDocument {
    const id = documentKey(handle, path);
    const existing = documents.value.find((document) => document.id === id);
    if (existing !== undefined) {
      activeId.value = existing.id;
      return existing;
    }
    const added: EditorDocument = { id, handle, path };
    documents.value = [...documents.value, added];
    activeId.value = id;
    return added;
  }

  function activate(id: string): void {
    if (documents.value.some((document) => document.id === id)) {
      activeId.value = id;
    }
  }

  /**
   * Takes a tab away.
   *
   * The neighbour takes the front rather than the window being left with nothing in front of it: a
   * strip with tabs and no active one draws a frame that looks empty. The last one closing leaves
   * `activeId` null, which is how the window knows it may close.
   */
  function close(id: string): void {
    const index = documents.value.findIndex((document) => document.id === id);
    if (index < 0) {
      return;
    }
    const wasActive = activeId.value === id;
    const remaining = documents.value.filter((document) => document.id !== id);
    documents.value = remaining;
    // Forget the unsaved flag with the document: a closed tab has nothing left to lose.
    const nextUnsaved = { ...unsaved.value };
    delete nextUnsaved[id];
    unsaved.value = nextUnsaved;
    if (!wasActive) {
      return;
    }
    const neighbour = remaining[Math.min(index, remaining.length - 1)];
    activeId.value = neighbour?.id ?? null;
  }

  /** Closes everything, for the window going away. */
  function closeAll(): void {
    documents.value = [];
    activeId.value = null;
    unsaved.value = {};
    busy.value = {};
  }

  /**
   * Which documents are mid-read or mid-write.
   *
   * Here rather than in each pane because the window's questions need one answer — "is anything in
   * this frame busy?" — and a window that walked its panes to find out would be reaching into
   * components it only holds by ref.
   */
  const busy = ref<Record<string, boolean>>({});

  /** Whether any document in the window is mid-read or mid-write. */
  const anyBusy = computed(() => Object.values(busy.value).some(Boolean));

  /** Whether one document is busy. */
  function isBusy(id: string): boolean {
    return busy.value[id] === true;
  }

  /** Records that a document started or finished a read or a write. */
  function setBusy(id: string, value: boolean): void {
    if (value === (busy.value[id] === true)) {
      return;
    }
    const next = { ...busy.value };
    if (value) {
      next[id] = true;
    } else {
      delete next[id];
    }
    busy.value = next;
  }

  /** Records that one document has, or no longer has, text that is not on the far side. */
  function setUnsaved(id: string, dirty: boolean): void {
    if (dirty === (unsaved.value[id] === true)) {
      return;
    }
    const next = { ...unsaved.value };
    if (dirty) {
      next[id] = true;
    } else {
      delete next[id];
    }
    unsaved.value = next;
  }

  /** Whether one document is unsaved, for a tab's own mark. */
  function isUnsaved(id: string): boolean {
    return unsaved.value[id] === true;
  }

  return {
    documents,
    activeId,
    unsaved,
    busy,
    anyUnsaved,
    anyBusy,
    active,
    open,
    activate,
    close,
    closeAll,
    setUnsaved,
    isUnsaved,
    setBusy,
    isBusy,
  };
});
