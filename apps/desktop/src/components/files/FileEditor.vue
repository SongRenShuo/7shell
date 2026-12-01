<script setup lang="ts">
/**
 * One remote file, edited in a dialog.
 *
 * The application-domain half of the editor: a file browser inside a workspace tab opens this, and
 * the desktop's windows open [`WorkbenchEditorWindow.vue`] instead. Both draw [`CodeEditor.vue`] and
 * share [`useEditorFile`], which is what keeps them from disagreeing about a failed read, a stale
 * save or a save-as.
 *
 * What this component owns is the *dialog*: the modal frame, the question about unsaved text, and
 * the three answers to a conflict. The rules it must never lose:
 *
 * 1. **Nothing can be written until the read succeeded.** A failed read leaves an empty buffer, and
 *    that buffer saved over the file would be a truncation wearing the name of an edit.
 * 2. **Every way out asks the same question.** Cancel, Escape and a click on the overlay all lead to
 *    it, because the way out is not what loses the work — the unsaved buffer is.
 * 3. **A stale save is a question, not a failure.** The far side moved on; the person chooses between
 *    overwriting, saving a copy, and re-reading.
 */
import { LoaderCircle, Save } from "@lucide/vue";
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from "reka-ui";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import CodeEditor from "@/components/files/CodeEditor.vue";
import EditorTools from "@/components/files/EditorTools.vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import { describeShellError } from "@/i18n/errors";
import { backend } from "@/lib/backend/api";
import { asShellError } from "@/lib/backend/errors";
import { lineSeparatorOf } from "@/lib/editor/commands";
import { READ_ONLY_BYTES, useEditorFile } from "@/lib/files/editorFile";
import { baseName, formatSize } from "@/lib/files/format";
import { matchesShortcut } from "@/lib/shortcuts/binding";
import { resolveBindings } from "@/lib/shortcuts/registry";
import { useAppStore } from "@/stores/app";
import { useFilesStore } from "@/stores/files";
import { usePreferencesStore } from "@/stores/preferences";

const props = defineProps<{
  open: boolean;
  handle: string;
  /** The full path, so the editor never builds one from a name. */
  path: string;
}>();
const emit = defineEmits<{ "update:open": [value: boolean] }>();

const { t } = useI18n();
const app = useAppStore();
const files = useFilesStore();
const preferences = usePreferencesStore();

const file = useEditorFile(
  () => props.handle,
  () => props.path,
);
const {
  text,
  original,
  dirty,
  loaded,
  loading,
  saving,
  failure,
  conflict,
  readOnly,
  tooLargeToEdit,
  size,
  stamp,
  reset,
  save,
  overwrite,
  saveCopy,
  reload,
} = file;

/** The editor surface, so the find button and a fresh open can put the keyboard in it. */
const editor = ref<InstanceType<typeof CodeEditor> | null>(null);

const title = computed(() => t("files.editor.title", { name: baseName(props.path) }));
const problem = computed(() => (failure.value ? describeShellError(translate, failure.value) : null));

/** The two view switches, and the size the face is drawn at. */
const wrap = ref(true);
const showWhitespace = ref(false);
const fontSize = ref(12);

/** Whether the question about unsaved changes is on screen. */
const asking = ref(false);
/** The path a "save a copy" wrote, so the dialog can say where it went. */
const copiedTo = ref<string | null>(null);
/** The line and character count, refreshed whenever the buffer changes. */
const measured = ref({ lines: 0, characters: 0 });

/**
 * What this editor is called in the list of editors holding unsaved text.
 *
 * The shell reads that list when the window is asked to close, so a quit that would throw this away
 * asks first — a dialog is not something the frame can look inside, and the buffer is not something
 * its own close path can vouch for.
 */
const unsavedKey = computed(() => `${props.handle}:${props.path}`);
watch(
  [unsavedKey, dirty],
  ([key, value], previous) => {
    // The old name is unsaid as well: a dialog can be pointed at another file while it is open, and
    // an entry left behind would be a window asked about a buffer nobody holds.
    const oldKey = previous?.[0];
    if (oldKey && oldKey !== key) {
      files.setUnsaved(oldKey, false);
    }
    files.setUnsaved(key, value);
  },
  { immediate: true },
);
onBeforeUnmount(() => files.setUnsaved(unsavedKey.value, false));

function translate(key: string, params?: Record<string, string>): string {
  return params ? t(key, params) : t(key);
}

/**
 * The file's own line ending, taken from what was read.
 *
 * The editor speaks LF, as CodeMirror does, and a file read over SFTP need not: a buffer that came
 * back with CRLF is written back with CRLF, so opening a Windows file and saving one character does
 * not rewrite every line in it. The separator is read off `original` rather than off `text` because
 * `original` is what the far side holds — typing must not change how the file is joined.
 */
const separator = computed(() => lineSeparatorOf(original.value));

/** The buffer as the editor sees it: LF in, the file's own separator out. */
const editorText = computed({
  get: () => text.value.replace(/\r\n|\r/g, "\n"),
  set: (value: string) => {
    text.value = value.split("\n").join(separator.value);
  },
});

/**
 * The read, with one answer the shared hook cannot give: whether this reply is still about the file
 * in front.
 *
 * A dialog outlives the file it was opened on — the browser can open another one into the same
 * instance — and a read that started first can land last. `useEditorFile.load` keeps one buffer and
 * writes whatever came back; the generation taken here is what drops the older answer, so the
 * document on screen is always the file the dialog is naming.
 */
let readGeneration = 0;

async function readInto(handle: string, path: string): Promise<void> {
  const generation = ++readGeneration;
  reset();
  loading.value = true;
  try {
    const read = await backend.files.readText(handle, path);
    if (generation !== readGeneration) {
      return;
    }
    text.value = read.content;
    original.value = read.content;
    stamp.value = read.modifiedAt ?? null;
    size.value = read.size;
    tooLargeToEdit.value = read.size > READ_ONLY_BYTES;
    loaded.value = true;
  } catch (error) {
    if (generation !== readGeneration) {
      return;
    }
    failure.value = asShellError(error, "files_read_text");
  } finally {
    if (generation === readGeneration) {
      loading.value = false;
    }
  }
}

watch(
  () => [props.open, props.handle, props.path] as const,
  async ([open, handle, path]) => {
    if (!open) {
      return;
    }
    asking.value = false;
    copiedTo.value = null;
    await readInto(handle, path);
    await nextTick();
    refreshMeasure();
    if (loaded.value && !readOnly.value) {
      editor.value?.focus();
    }
  },
  { immediate: true },
);

/** Re-reads the line and character count, which is a reading of the document rather than of the prop. */
function refreshMeasure(): void {
  if (!loaded.value) {
    measured.value = { lines: 0, characters: 0 };
    return;
  }
  const counts = editor.value?.measure();
  if (counts !== undefined) {
    measured.value = counts;
  }
}

watch(text, () => refreshMeasure());

/**
 * One save at a time, and only for the file that is still in front.
 *
 * The shared hook writes whatever buffer it holds; the guard belongs here because "a save is
 * already in flight" and "the dialog was pointed at another file while this one was writing" are
 * both facts about the dialog. A second request would be a second write of the same bytes, and a
 * close that landed after the file changed would close a document nobody asked about.
 */
async function saveCurrent(): Promise<boolean> {
  if (!loaded.value || loading.value || saving.value) {
    return false;
  }
  const { handle, path } = props;
  const wrote = await save();
  if (!props.open || props.handle !== handle || props.path !== path) {
    return false;
  }
  return wrote;
}

/**
 * Ctrl/Cmd+S: the one key that saves without closing.
 *
 * It goes through the same save the footer button uses, so a conflict raised here is the same
 * question a conflict raised there is.
 */
async function saveNow(): Promise<void> {
  if (asking.value) {
    return;
  }
  copiedTo.value = null;
  await saveCurrent();
}

/** The keys in force, so a save-and-close is whatever the settings page says it is. */
const bindings = computed(() => resolveBindings(preferences.keybindings));

/**
 * Ctrl/Cmd+Enter: save and close, caught before the editor sees the key.
 *
 * CodeMirror's own map answers Mod-Enter by inserting a blank line, which would be a stray line in
 * the file this key is about to write — so the listener is in the capture phase on the dialog and
 * the editor never receives it. It is also what keeps a pending question from being answered by a
 * key: while the question is up, Mod-Enter is swallowed and nothing else happens.
 */
function onDialogKey(event: KeyboardEvent): void {
  if (!matchesShortcut(event, bindings.value["editor.submit"], app.platform)) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (event.isComposing || event.repeat || asking.value) {
    return;
  }
  void saveAndClose();
}

/** The one way out: ask if there is something to lose, and leave if there is not. */
function requestClose(event?: KeyboardEvent): void {
  if (saving.value || event?.isComposing) {
    return;
  }
  if (dirty.value) {
    asking.value = true;
    return;
  }
  emit("update:open", false);
}

/** "Discard": the question is the last thing standing between the buffer and the bin. */
function discardAndClose(): void {
  asking.value = false;
  emit("update:open", false);
}

/** "Save and close": a write that failed keeps the editor, with the reason in it. */
async function saveAndClose(): Promise<void> {
  if (await saveCurrent()) {
    asking.value = false;
    emit("update:open", false);
    return;
  }
  // The question stands aside so whatever the save answered — a failure or a conflict — is what is on
  // screen. A conflict keeps the editor open on purpose: closing it would throw away the text the
  // person has just been asked about.
  asking.value = false;
}

/** "Overwrite": the far side's version is replaced, deliberately, by what is in the buffer. */
async function overwriteAnyway(): Promise<void> {
  await overwrite();
}

/** "Save a copy": the buffer goes beside the file under a name nothing has. */
async function saveCopyBeside(): Promise<void> {
  const written = await saveCopy();
  if (written !== null) {
    copiedTo.value = written;
  }
}

/** "Re-read": the far side's version replaces the buffer. */
async function reloadFromFar(): Promise<void> {
  await reload();
  await nextTick();
  refreshMeasure();
}
</script>

<template>
  <DialogRoot
    :open="props.open"
    @update:open="
      (value: boolean) => {
        if (!value) requestClose();
      }
    "
  >
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-50 bg-overlay" />
      <DialogContent
        class="fixed top-1/2 left-1/2 z-50 flex h-[min(42rem,calc(100vh-4rem))] w-[min(64rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-border bg-card shadow-xl focus:outline-none"
        @keydown.capture="onDialogKey"
        @escape-key-down.prevent="requestClose"
        @interact-outside.prevent="requestClose()"
      >
        <header class="shrink-0 border-b border-border px-4 py-3">
          <DialogTitle class="flex items-center gap-2 text-sm font-medium">
            <span class="truncate">{{ title }}</span>
            <span
              v-if="dirty"
              class="size-1.5 shrink-0 rounded-full bg-warning"
              :aria-label="t('files.editor.dirty')"
              data-editor-dirty
            ></span>
          </DialogTitle>
          <DialogDescription class="mt-0.5 font-mono text-[11px] break-all text-muted-foreground">
            {{ props.path }}
          </DialogDescription>
        </header>

        <!-- The reading wait, before there is anything to read. -->
        <div v-if="loading" class="grid flex-1 place-items-center text-xs text-muted-foreground">
          <span class="flex items-center gap-2">
            <LoaderCircle :size="13" class="animate-spin" />
            {{ t("files.editor.loading") }}
          </span>
        </div>

        <!-- The editor itself, with its own tools along the top. -->
        <template v-else>
          <div class="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1">
            <EditorTools
              v-model:wrap="wrap"
              v-model:whitespace="showWhitespace"
              v-model:font-size="fontSize"
              @find="editor?.openFind()"
            />
            <span v-if="readOnly" class="ml-auto truncate text-[10px] text-muted-foreground" data-editor-readonly>
              {{
                tooLargeToEdit
                  ? t("files.editor.readOnlyLarge", { size: formatSize(size) })
                  : t("files.editor.readOnlyUnread")
              }}
            </span>
          </div>

          <CodeEditor
            ref="editor"
            v-model="editorText"
            :name="props.path"
            :readonly="readOnly"
            :busy="saving"
            :wrap="wrap"
            :show-whitespace="showWhitespace"
            :font-size="fontSize"
            :indent-width="preferences.editorIndentWidth"
            :indent-style="preferences.editorIndentStyle"
            :auto-indent="preferences.editorAutoIndent"
            class="min-h-0 flex-1"
            @save="saveNow()"
          />

          <p
            class="flex shrink-0 items-center gap-2 border-t border-border px-3 py-1 text-[10px] text-muted-foreground"
            data-editor-status
          >
            <span class="nums">{{
              t("files.editor.status", { lines: measured.lines, characters: measured.characters })
            }}</span>
            <span class="truncate">{{ t("files.editor.note") }}</span>
          </p>
        </template>

        <div class="shrink-0 space-y-2 px-4 py-3">
          <!-- The place a "save a copy" landed, said once and then left alone. -->
          <p v-if="copiedTo" class="rounded-md border border-border bg-muted/40 px-3 py-2 text-[11px]">
            {{ t("files.editor.copySaved", { name: copiedTo }) }}
          </p>

          <p v-if="problem" class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs">
            <span>{{ problem.message }}</span>
            <span class="mt-1 block font-mono text-[10px] text-muted-foreground">{{ problem.code }}</span>
          </p>

          <div class="flex justify-end gap-2 border-t border-border pt-3">
            <button
              type="button"
              class="rounded-md border border-border px-3 py-1.5 text-xs transition-colors hover:bg-accent"
              :disabled="saving"
              @click="requestClose()"
            >
              {{ t("files.cancel") }}
            </button>
            <button
              type="button"
              class="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
              :disabled="saving || loading || !loaded || readOnly || !dirty"
              data-editor-save
              @click="saveNow()"
            >
              <Save :size="12" />
              {{ t("files.editor.save") }}
            </button>
          </div>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>

  <!--
    The question about what was typed and not saved. It is drawn over the editor rather than in it:
    the editor is the thing that has to stay put while somebody decides about it, and its own Escape
    has already been taken over by this.
  -->
  <ConfirmDialog
    v-if="asking"
    :open="true"
    :title="t('files.editor.unsavedTitle')"
    :message="t('files.editor.unsavedMessage', { name: baseName(props.path) })"
    :cancel-label="t('files.editor.unsavedKeep')"
    :discard-label="t('files.editor.unsavedDiscard')"
    :confirm-label="t('files.editor.unsavedSave')"
    :loading="saving"
    @discard="discardAndClose()"
    @confirm="saveAndClose()"
    @update:open="asking = false"
  />

  <!--
    The conflict: the file changed under the buffer. Three answers rather than two, because "cancel"
    would leave somebody staring at a save that keeps refusing and no way to say what they meant.
    Overwriting destroys the far side's version and is washed in red; the copy is the plain action;
    re-reading is the safe one that still loses the typed text, so it is named for what it does
    rather than called "cancel".
  -->
  <ConfirmDialog
    v-if="conflict"
    :open="true"
    :title="t('files.editor.conflictTitle')"
    :message="t('files.editor.conflictMessage', { name: baseName(props.path) })"
    :cancel-label="t('files.editor.conflictReload')"
    :discard-label="t('files.editor.conflictOverwrite')"
    :confirm-label="t('files.editor.conflictCopy')"
    :loading="saving"
    danger
    @discard="overwriteAnyway()"
    @confirm="saveCopyBeside()"
    @update:open="reloadFromFar()"
  />
</template>
