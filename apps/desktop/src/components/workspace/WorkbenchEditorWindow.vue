<script setup lang="ts">
/**
 * The desktop's editor window: one frame, a tab per file.
 *
 * A desktop that opened a frame per file would bury the desk the moment somebody compared two
 * configuration files, and what they want is a tab strip: the same surface, a row of names, one of
 * them in front. The tabs are the same idea `TabStrip.vue` draws for terminals, narrowed to what an
 * editor needs — a name, a dirty dot, a close button — because the rest of a workspace tab's
 * furniture (duplicate, reconnect, move to a browser) means nothing for a file.
 *
 * Three questions this window owns, in the order a person meets them:
 *
 * 1. **Switching.** A tab that is not in front keeps its buffer: the document lives in the tab's own
 *    pane component, and `v-show` rather than `v-if` is what keeps its undo history and its caret.
 * 2. **Closing.** A tab with unsaved text asks before it goes, with the same three answers the
 *    dialog uses. The last tab closing closes the window; the window's own close button goes through
 *    exactly the same question, because a frame is not something that may lose text quietly.
 * 3. **A stale save.** The far side moved on, and the window asks: overwrite, save a copy, or
 *    re-read. The question belongs here rather than in the tab because a question drawn inside a
 *    hidden tab is one nobody can answer.
 *
 * The title carries a dot while anything in the window is unsaved, which is the only way the desk
 * can say "this frame has work in it" without being opened.
 */
import { FileText, LoaderCircle, X } from "@lucide/vue";
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import WorkbenchEditorPane, { type EditorPaneSurface } from "@/components/workspace/WorkbenchEditorPane.vue";
import { baseName } from "@/lib/files/format";
import { useEditorDocumentsStore, type EditorDocument } from "@/stores/editorDocuments";

const props = defineProps<{
  /** Whether this window is in front, which is what decides where the keyboard starts. */
  active: boolean;
}>();

const emit = defineEmits<{
  /**
   * The window asked to close and had nothing left to lose.
   *
   * The pane owns the frame, so closing it is the pane's move — a window component that removed
   * itself would be reaching for a record it does not hold.
   */
  close: [];
  /** The window's title changed, so the desk's taskbar and title bar can follow the dot. */
  "update:title": [title: string];
}>();

const { t } = useI18n();
const documents = useEditorDocumentsStore();

/**
 * The panes, so a tab switch can put the keyboard back in the document.
 *
 * A plain map rather than a ref: this is an imperative handle collection, and writing it from the
 * `:ref` callback would put the render that just set it back in the reactive graph — which is a
 * render loop, not a live view of anything.
 */
const panes: Record<string, EditorPaneSurface | null> = {};

/** Which tab is being asked about, and why. */
const closingAsk = ref<EditorDocument | null>(null);
/** The document whose save was refused as stale. */
const conflictOf = ref<EditorDocument | null>(null);
/** Whether the window itself was asked to close over unsaved text. */
const windowAsking = ref(false);

/** Whether anything in this window is mid-read or mid-write, so the questions know to wait. */
const busy = computed(() => documents.anyBusy);

/**
 * The panes in this window, which is every open document: the window exists for the documents, and a
 * second window would be a second strip of the same tabs.
 */
const tabs = computed(() => documents.documents);

/** The name a tab wears: the file's own, with the path as the tooltip. */
function tabLabel(document: EditorDocument): string {
  return baseName(document.path);
}

/** Whether the tab is holding text that is not on the far side. */
function isDirty(document: EditorDocument): boolean {
  return documents.isUnsaved(document.id);
}

/**
 * What the frame is called.
 *
 * One file says its name; two or more say how many are open. The dot is not part of the title — it
 * is drawn beside it by the desk, which is where a title with a mark belongs — but the *fact* that
 * anything is unsaved is emitted so the desk can draw it.
 */
const title = computed(() => {
  if (tabs.value.length === 0) {
    return t("files.editor.windowTitle");
  }
  if (tabs.value.length === 1) {
    return tabLabel(tabs.value[0] as EditorDocument);
  }
  return t("files.editor.windowTabs", { count: tabs.value.length });
});

watch(
  () => [title.value, documents.anyUnsaved] as const,
  () => emit("update:title", title.value),
  { immediate: true },
);

/** Puts the keyboard in the tab in front, on a switch or the first draw. */
watch(
  () => documents.activeId,
  (id) => {
    if (id === null) {
      return;
    }
    void nextTick(() => panes[id]?.focus());
  },
);

watch(
  () => props.active,
  (active) => {
    if (!active || documents.activeId === null) {
      return;
    }
    void nextTick(() => {
      if (documents.activeId !== null) {
        panes[documents.activeId]?.focus();
      }
    });
  },
);

/**
 * Asking a tab to close.
 *
 * A dirty tab asks first; a clean one goes at once. The last tab taking the window with it is the
 * pane's decision, which is why this emits rather than removing the frame.
 */
function requestCloseTab(document: EditorDocument): void {
  if (documents.isUnsaved(document.id)) {
    closingAsk.value = document;
    return;
  }
  finishCloseTab(document);
}

/** Takes the tab away, and the window with it when it was the last. */
function finishCloseTab(document: EditorDocument): void {
  const wasLast = tabs.value.length === 1;
  documents.close(document.id);
  delete panes[document.id];
  if (wasLast) {
    emit("close");
  }
}

/** "Keep editing": nothing goes. */
function keepTab(): void {
  closingAsk.value = null;
}

/** "Discard changes": the tab goes with the buffer. */
function discardTab(): void {
  const document = closingAsk.value;
  closingAsk.value = null;
  if (document !== null) {
    finishCloseTab(document);
  }
}

/** "Save and close": a save that lands takes the tab; one that does not keeps it. */
async function saveAndCloseTab(): Promise<void> {
  const document = closingAsk.value;
  if (document === null) {
    return;
  }
  const pane = panes[document.id];
  if (pane === undefined || pane === null) {
    closingAsk.value = null;
    return;
  }
  const saved = await pane.file.save();
  if (!saved) {
    // A conflict or a failure keeps the tab, and whichever it was is what the window now shows.
    closingAsk.value = null;
    return;
  }
  closingAsk.value = null;
  finishCloseTab(document);
}

/**
 * The window's own close: the same question, once, for everything in the frame.
 *
 * A tab strip with four dirty tabs must not ask four times — the answer for the frame is one answer,
 * and "save and close" means every one of them.
 */
function requestCloseWindow(): void {
  if (documents.anyUnsaved) {
    windowAsking.value = true;
    return;
  }
  emit("close");
}

/** "Discard all": the frame goes, with every unsaved buffer. */
function discardWindow(): void {
  windowAsking.value = false;
  documents.closeAll();
  emit("close");
}

/** "Save all and close": each save is tried, and the first refusal keeps the window open. */
async function saveWindowAndClose(): Promise<void> {
  // A snapshot, because the loop awaits and the list is what those awaits are about: reading it
  // again mid-loop would be reading a list the saves themselves are changing.
  const snapshot = tabs.value;
  for (const document of snapshot) {
    const pane = panes[document.id];
    if (pane === undefined || pane === null || !documents.isUnsaved(document.id)) {
      continue;
    }
    const saved = await pane.file.save();
    if (!saved) {
      windowAsking.value = false;
      return;
    }
  }
  windowAsking.value = false;
  documents.closeAll();
  emit("close");
}

/**
 * What a pane says when its save was refused as stale.
 *
 * The three answers are the pane's own file: overwriting, copying and re-reading all belong to the
 * buffer that was refused, and the window is only the surface with room to ask.
 */
function conflictPaneOf(document: EditorDocument | null): EditorPaneSurface | null {
  if (document === null) {
    return null;
  }
  return panes[document.id] ?? null;
}

function noteConflict(documentId: string): void {
  const document = tabs.value.find((entry) => entry.id === documentId);
  if (document === undefined) {
    return;
  }
  conflictOf.value = document;
  // The notice centre hears about it too: the question is answered here, but the reason it was
  // asked is a fact about the file somebody may only discover after the frame is behind another.
  panes[document.id]?.announceConflict();
}

// Each pane reports its own conflict by id; the listener is wired in the template below.
function onPaneConflict(document: EditorDocument): void {
  noteConflict(document.id);
}

async function overwriteAndSettle(): Promise<void> {
  const pane = conflictPaneOf(conflictOf.value);
  conflictOf.value = null;
  if (pane !== null) {
    await pane.file.overwrite();
  }
}

async function copyAndSettle(): Promise<void> {
  const pane = conflictPaneOf(conflictOf.value);
  conflictOf.value = null;
  if (pane !== null) {
    await pane.writeCopyForNotice();
  }
}

async function reloadAndSettle(): Promise<void> {
  const pane = conflictPaneOf(conflictOf.value);
  conflictOf.value = null;
  if (pane !== null) {
    await pane.file.reload();
  }
}

/** Gives each pane its own ref key, which is what lets a switch put the keyboard back. */
function setPaneRef(documentId: string, pane: unknown): void {
  panes[documentId] = (pane as EditorPaneSurface | null) ?? null;
}

defineExpose({ requestCloseWindow, title, anyUnsaved: computed(() => documents.anyUnsaved) });
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col overflow-hidden" data-workbench-editor-window>
    <!--
      The tab strip. A window with one file still draws it: the row is where the close button and the
      dirty dot live, and a strip that appeared only at the second file would be a row nobody can
      find when they need it.
    -->
    <div class="flex shrink-0 items-stretch gap-0.5 overflow-x-auto border-b border-border bg-card/40 px-1">
      <div
        v-for="document in tabs"
        :key="document.id"
        class="flex shrink-0 items-center gap-1 border-b-2 px-2 py-1"
        :class="
          document.id === documents.activeId
            ? 'border-b-primary bg-background text-foreground'
            : 'border-b-transparent text-muted-foreground hover:bg-accent/60'
        "
        :data-tab="document.id"
      >
        <button
          type="button"
          class="flex min-w-0 items-center gap-1.5 text-xs"
          :title="document.path"
          :aria-current="document.id === documents.activeId ? 'true' : undefined"
          @click="documents.activate(document.id)"
        >
          <FileText :size="11" class="shrink-0" />
          <span class="max-w-40 truncate">{{ tabLabel(document) }}</span>
          <span
            v-if="isDirty(document)"
            class="size-1.5 shrink-0 rounded-full bg-warning"
            :aria-label="t('files.editor.dirty')"
            data-tab-dirty
          ></span>
        </button>
        <button
          type="button"
          class="grid size-4 shrink-0 place-items-center rounded-sm transition-colors hover:bg-accent hover:text-foreground"
          :title="t('files.editor.closeTab')"
          :aria-label="t('files.editor.closeTab', { name: tabLabel(document) })"
          data-tab-close
          @click="requestCloseTab(document)"
        >
          <X :size="10" />
        </button>
      </div>

      <!-- The window's own close, at the strip's end, because the frame's title bar is the desk's. -->
      <button
        type="button"
        class="ml-auto my-1 grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        :title="t('files.editor.closeWindow')"
        :aria-label="t('files.editor.closeWindow')"
        data-editor-window-close
        @click="requestCloseWindow()"
      >
        <X :size="12" />
      </button>
    </div>

    <!--
      The panes. `v-show` rather than `v-if`: a hidden tab keeps its document, its undo history and
      its caret, which is what switching back to it is supposed to find.
    -->
    <WorkbenchEditorPane
      v-for="document in tabs"
      :key="document.id"
      :ref="(pane) => setPaneRef(document.id, pane)"
      :document-id="document.id"
      :handle="document.handle"
      :path="document.path"
      :active="document.id === documents.activeId"
      @conflict="onPaneConflict(document)"
    />

    <div v-if="tabs.length === 0" class="grid flex-1 place-items-center text-xs text-muted-foreground">
      <span class="flex items-center gap-2">
        <LoaderCircle :size="12" class="animate-spin" />
        {{ t("files.editor.opening") }}
      </span>
    </div>

    <!-- "Save and close" for one tab: answered for that tab alone. -->
    <ConfirmDialog
      v-if="closingAsk !== null"
      :open="true"
      :title="t('files.editor.unsavedTitle')"
      :message="t('files.editor.unsavedMessage', { name: tabLabel(closingAsk) })"
      :cancel-label="t('files.editor.unsavedKeep')"
      :discard-label="t('files.editor.unsavedDiscard')"
      :confirm-label="t('files.editor.unsavedSave')"
      :loading="busy"
      @discard="discardTab()"
      @confirm="saveAndCloseTab()"
      @update:open="keepTab()"
    />

    <!-- The same question, for the frame: one answer covers every tab in it. -->
    <ConfirmDialog
      v-if="windowAsking"
      :open="true"
      :title="t('files.editor.unsavedWindowTitle')"
      :message="t('files.editor.unsavedWindowMessage', { count: documents.documents.length })"
      :cancel-label="t('files.editor.unsavedKeep')"
      :discard-label="t('files.editor.unsavedDiscardAll')"
      :confirm-label="t('files.editor.unsavedSave')"
      :loading="busy"
      @discard="discardWindow()"
      @confirm="saveWindowAndClose()"
      @update:open="windowAsking = false"
    />

    <!--
      The stale save, asked once for whichever pane was refused. Overwrite destroys the far side's
      version and is washed in red; the copy is the plain action; re-reading is the safe one that
      still loses the typed text, so it is named for what it does.
    -->
    <ConfirmDialog
      v-if="conflictOf !== null"
      :open="true"
      :title="t('files.editor.conflictTitle')"
      :message="t('files.editor.conflictMessage', { name: baseName(conflictOf.path) })"
      :cancel-label="t('files.editor.conflictReload')"
      :discard-label="t('files.editor.conflictOverwrite')"
      :confirm-label="t('files.editor.conflictCopy')"
      :loading="busy"
      danger
      @discard="overwriteAndSettle()"
      @confirm="copyAndSettle()"
      @update:open="reloadAndSettle()"
    />
  </section>
</template>
