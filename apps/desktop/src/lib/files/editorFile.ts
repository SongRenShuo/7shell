/**
 * One open file: what it was read as, what is typed over it, and how it is saved.
 *
 * Both surfaces that hold an editor — the dialog a file browser opens and the desktop's editor
 * window — need exactly this, and the parts that matter are the parts that are easy to get wrong
 * twice. Keeping them here means the dialog and the window cannot disagree about whether a failed
 * read is savable, what a conflict is, or what "save a copy" writes.
 *
 * Four rules, in the order they were learned:
 *
 * 1. **Nothing can be written until the read succeeded.** A failed read leaves an empty buffer, and
 *    an empty buffer saved over the file would be a truncation wearing the name of an edit.
 * 2. **A save names the version it read.** The read answers with a modification time, and the write
 *    carries it. A far side whose time differs refuses the write with a code of its own, and that
 *    refusal is a question rather than a failure — see {@link conflict}.
 * 3. **A conflict is three answers, and each is its own request.** Overwrite deliberately (a write
 *    with no stamp), save a copy beside it (a write to a new name, with no stamp — it is a new file),
 *    or read again and take the far side's text.
 * 4. **A file too large to edit is still a file to read.** Above {@link READ_ONLY_BYTES} the editor
 *    opens the same buffer read-only rather than refusing: seeing the top of a 6 MB log is what
 *    somebody asking for it wanted, and "too large to edit" is a different sentence from "too large
 *    to show".
 */
import { computed, ref } from "vue";

import { backend } from "@/lib/backend/api";
import { type ShellError, asShellError } from "@/lib/backend/errors";

/**
 * Above this a file opens read-only.
 *
 * The Rust side refuses to read anything over 4 MiB (its own `MAX_EDIT_BYTES`), so this is not a
 * second ceiling — it is the point below that ceiling where editing stops being pleasant. A buffer
 * this large is one somebody is glancing at; a typo in it is worth less than the seconds a keystroke
 * takes once the document is that big.
 */
export const READ_ONLY_BYTES = 1024 * 1024;

/** The refusal code a stale save answers with. Named here so no caller spells it twice. */
export const MODIFIED_SINCE_READ = "FILE-MODIFIED-SINCE-READ";

export interface EditorFileState {
  /** The text in the buffer. */
  readonly text: string;
  /** Whether this buffer is the file's current content, which is what "unsaved" is the negation of. */
  readonly dirty: boolean;
  /** Whether a read has succeeded, so a save has something to have read. */
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly saving: boolean;
  /** Whether the file is too large to edit, so the surface draws it locked. */
  readonly readOnly: boolean;
  /** Why the last operation failed, if it did. */
  readonly failure: ShellError | null;
  /** Whether the last save was refused because the far side had moved on. */
  readonly conflict: boolean;
  readonly size: number;
}

export function useEditorFile(handle: () => string, path: () => string) {
  const text = ref("");
  /** What was read, or last written: the buffer is dirty when it no longer matches this. */
  const original = ref("");
  const loading = ref(false);
  /** Whether the last read succeeded, which is what a save has to have behind it. */
  const loaded = ref(false);
  const saving = ref(false);
  const failure = ref<ShellError | null>(null);
  /** Whether the last save was refused because the file changed underneath it. */
  const conflict = ref(false);
  /** The modification time the read answered, which every save carries back. */
  const stamp = ref<number | null>(null);
  /** How large the file was, as the read reported it. */
  const size = ref(0);
  /**
   * Whether this file is above the editing threshold.
   *
   * Decided from what the read reported, not from the listing that opened it: a listing's size is a
   * claim, and this is answering about bytes that are actually in hand. The listing size is used for
   * one thing only — deciding whether asking is worth a round trip at all — and that is the caller's.
   */
  const tooLargeToEdit = ref(false);

  const dirty = computed(() => !loading.value && text.value !== original.value);
  const readOnly = computed(() => tooLargeToEdit.value || !loaded.value);

  /** Forgets everything, so reopening the same wire does not show the last file's text. */
  function reset(): void {
    text.value = "";
    original.value = "";
    failure.value = null;
    conflict.value = false;
    loaded.value = false;
    loading.value = false;
    saving.value = false;
    stamp.value = null;
    size.value = 0;
    tooLargeToEdit.value = false;
  }

  /**
   * Reads the file.
   *
   * `editedRejected` is told whether the read refused it for its size: the caller may then decide to
   * ask for a read with a larger ceiling, which is a different request rather than a retry.
   */
  async function load(): Promise<void> {
    reset();
    loading.value = true;
    try {
      const file = await backend.files.readText(handle(), path());
      text.value = file.content;
      original.value = file.content;
      stamp.value = file.modifiedAt ?? null;
      size.value = file.size;
      tooLargeToEdit.value = file.size > READ_ONLY_BYTES;
      loaded.value = true;
    } catch (error) {
      failure.value = asShellError(error, "files_read_text");
    } finally {
      loading.value = false;
    }
  }

  /**
   * Writes the buffer back, naming the version it read.
   *
   * `options.expected` defaults to the stamp from the read; passing `null` deliberately sends no
   * stamp, which is what "overwrite anyway" and "save a copy" both mean — the first because somebody
   * has been told what is there and chosen, the second because a new name has no version to match.
   *
   * A refusal for staleness is caught rather than thrown: it is not a failure of the save but an
   * answer about the file, and the surface above shows three buttons rather than an error.
   */
  async function save(options: { expected?: number | null; path?: string } = {}): Promise<boolean> {
    if (!loaded.value) {
      return false;
    }
    const expected = options.expected === undefined ? stamp.value : options.expected;
    saving.value = true;
    failure.value = null;
    conflict.value = false;
    try {
      await backend.files.writeText(handle(), options.path ?? path(), text.value, expected);
      // A save to the file that was read makes the buffer the file's content; a save elsewhere
      // ("save a copy") leaves this buffer still differing from the file it was read from.
      if ((options.path ?? path()) === path()) {
        original.value = text.value;
        // The write moved the far side's clock; the next save must not be checked against the old
        // one. Asking for the new stamp is one more round trip, and it is the only honest way —
        // a save that assumed its own time would refuse the very next one.
        await refreshStamp();
      }
      return true;
    } catch (error) {
      const failureValue = asShellError(error, "files_write_text");
      if (failureValue.code === MODIFIED_SINCE_READ) {
        conflict.value = true;
      } else {
        failure.value = failureValue;
      }
      return false;
    } finally {
      saving.value = false;
    }
  }

  /** Reads the file's stamp back without disturbing the buffer, after a write moved it. */
  async function refreshStamp(): Promise<void> {
    try {
      const file = await backend.files.readText(handle(), path());
      stamp.value = file.modifiedAt ?? null;
      size.value = file.size;
    } catch {
      // The write succeeded, which is what the caller asked about. A stamp that could not be read
      // back leaves the next save unchecked, which is an ordinary save rather than a wrong one.
      stamp.value = null;
    }
  }

  /**
   * "Overwrite": write the buffer with no stamp, because the person has been told what is there.
   *
   * After it lands the buffer *is* the file again, so the copy of the far side's version the conflict
   * would otherwise offer is gone — which is the point of choosing this.
   */
  async function overwrite(): Promise<boolean> {
    conflict.value = false;
    return save({ expected: null });
  }

  /**
   * "Save a copy": write the buffer beside the file, under a name nothing has.
   *
   * The name is the file's own with a suffix before its extension, and a number if that is taken —
   * decided on this side because the backend's write has no "refuse if it exists" mode, and a copy
   * that silently replaced an earlier copy would be the same data loss one directory over.
   */
  async function saveCopy(): Promise<string | null> {
    const target = copyName(path());
    conflict.value = false;
    const wrote = await save({ expected: null, path: target });
    return wrote ? target : null;
  }

  /**
   * "Re-read": take the far side's version into the buffer, throwing away what was typed.
   *
   * Nobody is offered this without being told it loses their text; the surface above says so before
   * it is reachable, which is why this function does not ask again.
   */
  async function reload(): Promise<void> {
    conflict.value = false;
    await load();
  }

  return {
    text,
    original,
    loading,
    loaded,
    saving,
    failure,
    conflict,
    stamp,
    size,
    dirty,
    readOnly,
    tooLargeToEdit,
    reset,
    load,
    save,
    overwrite,
    saveCopy,
    reload,
    refreshStamp,
  };
}

/**
 * A name beside `path` that a copy can take.
 *
 * `notes.txt` becomes `notes (copy).txt`, and a second copy `notes (copy 2).txt`. The extension is
 * kept because it is what makes the copy open in the same tool; the suffix goes before it for the
 * same reason.
 */
export function copyName(path: string): string {
  const slash = path.lastIndexOf("/");
  const directory = slash < 0 ? "" : path.slice(0, slash + 1);
  const name = slash < 0 ? path : path.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  const stem = dot <= 0 ? name : name.slice(0, dot);
  const extension = dot <= 0 ? "" : name.slice(dot);
  return `${directory}${stem} (copy)${extension}`;
}

/** The same, with a number, for a copy of a copy. */
export function copyNameNumbered(path: string, number: number): string {
  const slash = path.lastIndexOf("/");
  const directory = slash < 0 ? "" : path.slice(0, slash + 1);
  const name = slash < 0 ? path : path.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  const stem = dot <= 0 ? name : name.slice(0, dot);
  const extension = dot <= 0 ? "" : name.slice(dot);
  return `${directory}${stem} (copy ${number})${extension}`;
}
