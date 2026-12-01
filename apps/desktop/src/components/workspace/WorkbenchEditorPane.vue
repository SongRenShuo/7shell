<script setup lang="ts">
/**
 * One open file inside the editor window: the editor, its tools, and its status row.
 *
 * It is a component rather than a loop inside the window because each tab owns a *buffer* — its own
 * read, its own stamp, its own unsaved flag — and a shared one would have every tab reading the file
 * that happens to be in front. Keeping one document per component instance is what makes switching
 * tabs free and the unsaved marks honest.
 *
 * What it does *not* own is the close question. Asking before a tab goes away is the window's
 * business: the tab strip is there, the answer may be "switch to it instead", and a component that
 * put a dialog up from inside a hidden tab would be a dialog nobody can see.
 */
import { LoaderCircle, Save } from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import CodeEditor from "@/components/files/CodeEditor.vue";
import EditorTools from "@/components/files/EditorTools.vue";
import { describeShellError } from "@/i18n/errors";
import { useEditorShortcuts } from "@/lib/editor/useEditorShortcuts";
import { useEditorFile } from "@/lib/files/editorFile";
import { formatSize } from "@/lib/files/format";
import { useEditorDocumentsStore } from "@/stores/editorDocuments";
import { useFilesStore } from "@/stores/files";
import { useNotificationsStore } from "@/stores/notifications";
import { usePreferencesStore } from "@/stores/preferences";

const props = defineProps<{
  /** The document this tab holds: the browser handle, the path, and the id both are keyed by. */
  documentId: string;
  handle: string;
  path: string;
  /** Whether this tab is the one in front. A hidden tab keeps its buffer and draws nothing. */
  active: boolean;
}>();

const emit = defineEmits<{
  /** A save was refused because the far side moved on; the window asks the three-way question. */
  conflict: [];
}>();

const { t } = useI18n();
const files = useFilesStore();
const documents = useEditorDocumentsStore();
const notifications = useNotificationsStore();
const preferences = usePreferencesStore();
const { bindings, actionOf } = useEditorShortcuts();

const file = useEditorFile(
  () => props.handle,
  () => props.path,
);
const {
  text,
  editorText,
  dirty,
  loaded,
  loading,
  saving,
  failure,
  conflict,
  readOnly,
  tooLargeToEdit,
  size,
  load,
  save,
} = file;

const editor = ref<InstanceType<typeof CodeEditor> | null>(null);

const problem = computed(() => (failure.value ? describeShellError(translate, failure.value) : null));

/** The view switches, and the size the face is drawn at. */
const wrap = ref(true);
const showWhitespace = ref(false);
const fontSize = ref(12);

/**
 * Where this buffer is named in the list of unsaved text.
 *
 * Same key the dialog uses, so the shell's quit guard sees one entry per file no matter which
 * surface opened it — a file open in both would otherwise be two entries for one buffer.
 */
const unsavedKey = computed(() => `${props.handle}:${props.path}`);

watch(
  () => dirty.value,
  (value) => {
    documents.setUnsaved(props.documentId, value);
    files.setUnsaved(unsavedKey.value, value);
  },
  { immediate: true },
);
/**
 * Says whether this document is mid-read or mid-write.
 *
 * The window's questions wait on this, and a window that walked its panes to find out would be
 * reaching into components it holds only by ref — so the fact lives in the store both of them share.
 */
watch(
  () => loading.value || saving.value,
  (value) => documents.setBusy(props.documentId, value),
  { immediate: true },
);
onBeforeUnmount(() => {
  documents.setUnsaved(props.documentId, false);
  documents.setBusy(props.documentId, false);
  files.setUnsaved(unsavedKey.value, false);
});

/**
 * A conflict raised by a save is handed up rather than drawn here.
 *
 * The window is the one surface with room for the three answers, and a question drawn inside a tab
 * would be covered by the next tab switched to — which is a question somebody cannot answer.
 */
watch(
  () => conflict.value,
  (value) => {
    if (value) {
      emit("conflict");
    }
  },
);

function translate(key: string, params?: Record<string, string>): string {
  return params ? t(key, params) : t(key);
}

const measured = ref({ lines: 0, characters: 0 });

watch(
  () => props.active,
  () => {
    if (props.active) {
      void nextTick(() => refreshMeasure());
    }
  },
);
watch(text, () => refreshMeasure());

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

/** Reads the file, once, on the first draw. Reopening a tab is handled by the store, not here. */
watch(
  () => [props.handle, props.path] as const,
  async () => {
    await load();
    await nextTick();
    refreshMeasure();
    if (props.active && loaded.value && !readOnly.value) {
      editor.value?.focus();
    }
  },
  { immediate: true },
);

/** Saves without closing, which is what Ctrl+S means inside a window. */
async function saveNow(): Promise<void> {
  const wasDirty = dirty.value;
  await save();
  // The notice centre hears about a save that landed: by the time somebody looks back at the
  // desktop the frame may be behind another, and "it went through" is what they want to find.
  // A refusal is the window's question to draw, not a notice — it is still on screen.
  if (wasDirty && !dirty.value && !conflict.value && failure.value === null) {
    notifications.push({
      source: "editor",
      titleKey: "workbench.notices.editor.saved",
      bodyKey: "workbench.notices.editor.savedDetail",
      params: { name: props.path },
    });
  }
}

/**
 * Ctrl/Cmd+Enter: save, and nothing else.
 *
 * The dialog's submit is "save and close" because a dialog has somewhere to go. A window has not:
 * the tab stays in front and the file is written. CodeMirror's own map answers Mod-Enter by
 * inserting a blank line, which would be a stray line in the file this key is about to write — so
 * the listener is in the capture phase on the pane and the editor never receives it.
 */
function onPaneKey(event: KeyboardEvent): void {
  if (actionOf(event) !== "submit") {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (event.isComposing || event.repeat || loading.value || saving.value || readOnly.value) {
    return;
  }
  void saveNow();
}

/**
 * A copy written beside a file is announced, because where it landed is not on screen.
 *
 * The window's question is answered and dismissed by then, and the copy's name is the one thing the
 * person needs to find it in the browser underneath.
 */
function noteCopy(written: string | null): void {
  if (written === null) {
    return;
  }
  notifications.push({
    source: "editor",
    titleKey: "workbench.notices.editor.copy",
    bodyKey: "workbench.notices.editor.copyDetail",
    params: { name: written },
  });
}

/** A save refused as stale is announced too: the answer was a question, and the frame stays behind. */
function noteConflict(): void {
  notifications.push({
    source: "editor",
    titleKey: "workbench.notices.editor.conflict",
    bodyKey: "workbench.notices.editor.conflictDetail",
    params: { name: props.path },
  });
}

/** Puts the keyboard in this tab's document, for the window to call when the tab is switched to. */
function focus(): void {
  editor.value?.focus();
}

/**
 * The conflict question was answered with a copy, and this is where the notice is filed.
 *
 * The window asks and the pane owns the buffer, so the pane is the one that knows a copy landed —
 * and the notice centre is the pane's to tell, because the copy's name is the only way to find it.
 */
async function writeCopyForNotice(): Promise<void> {
  noteCopy(await file.saveCopy());
}

/** A conflict raised by a save is worth a notice, because the question may outlive the window. */
function announceConflict(): void {
  noteConflict();
}

/** The buffer and its rules, for the answers the window draws: overwrite, copy, re-read. */
defineExpose({ focus, file, dirty, writeCopyForNotice, announceConflict });

/**
 * What the window sees of this pane.
 *
 * Written out rather than inferred from `defineExpose`, because the window hands these refs around
 * as a plain object and the template's automatic unwrapping does not follow them there — a
 * `Ref<boolean>` read from outside is the ref, not the boolean, and a window that compared it to
 * `true` would be comparing an object to a value.
 */
export interface EditorPaneSurface {
  focus: () => void;
  dirty: { readonly value: boolean };
  /** "Save a copy", writing the notice about where the copy landed with it. */
  writeCopyForNotice: () => Promise<void>;
  /** Files the notice about a save that was refused as stale. */
  announceConflict: () => void;
  file: {
    save: (options?: { expected?: number | null; path?: string }) => Promise<boolean>;
    overwrite: () => Promise<boolean>;
    saveCopy: () => Promise<string | null>;
    reload: () => Promise<void>;
    readonly loading: { readonly value: boolean };
    readonly saving: { readonly value: boolean };
  };
}
</script>

<template>
  <div
    v-show="props.active"
    class="flex min-h-0 flex-1 flex-col overflow-hidden"
    data-editor-pane
    @keydown.capture="onPaneKey"
  >
    <!-- The reading wait, before there is anything to read. -->
    <div v-if="loading" class="grid flex-1 place-items-center text-xs text-muted-foreground">
      <span class="flex items-center gap-2">
        <LoaderCircle :size="13" class="animate-spin" />
        {{ t("files.editor.loading") }}
      </span>
    </div>

    <template v-else>
      <div class="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1">
        <EditorTools
          v-model:wrap="wrap"
          v-model:whitespace="showWhitespace"
          v-model:font-size="fontSize"
          @find="editor?.openFind()"
        />
        <code
          class="min-w-0 flex-1 truncate text-right font-mono text-[10px] text-muted-foreground"
          :title="props.path"
        >
          {{ props.path }}
        </code>
      </div>

      <span
        v-if="readOnly"
        class="shrink-0 border-b border-border px-3 py-1 text-[10px] text-muted-foreground"
        data-editor-readonly
      >
        {{
          tooLargeToEdit
            ? t("files.editor.readOnlyLarge", { size: formatSize(size) })
            : t("files.editor.readOnlyUnread")
        }}
      </span>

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
        :tab-focus-binding="bindings['editor.toggleTabFocus']"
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
        <button
          type="button"
          class="ml-auto flex shrink-0 items-center gap-1 rounded-sm px-1.5 py-0.5 transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="saving || loading || !loaded || readOnly || !dirty"
          data-editor-tab-save
          @click="saveNow()"
        >
          <Save :size="11" />
          {{ t("files.editor.save") }}
        </button>
      </p>

      <p v-if="problem" class="shrink-0 border-t border-destructive/40 bg-destructive/10 px-3 py-1.5 text-[11px]">
        <span>{{ problem.message }}</span>
        <span class="ml-2 font-mono text-[10px] text-muted-foreground">{{ problem.code }}</span>
      </p>
    </template>
  </div>
</template>
