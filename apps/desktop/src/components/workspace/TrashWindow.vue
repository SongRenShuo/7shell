<script setup lang="ts">
/**
 * The machine's trash, as a panel inside the desktop.
 *
 * A freedesktop trash is two directories (`files/` and `info/`, each entry paired with a sidecar
 * naming where it came from), and this panel is the window onto it: list what is there, search it,
 * put one — or several — back where they were, delete one for good, or empty the lot.
 *
 * Five decisions are worth knowing before reading the rest:
 *
 * 1. **An entry with no original path can be removed but not restored.** A sidecar that could not
 *    be paired, or whose Path line failed the judgement, leaves the file listable — deleting it is
 *    somebody's decision — but restoring it would be a guess at where it used to live, and a guess
 *    that writes to the wrong place is worse than a disabled button. A batch restore therefore takes
 *    the restorable ones and says how many it left alone, rather than failing as a whole.
 * 2. **Both destructive verbs ask first, and the shell's gate decides.** The panel puts a question
 *    in front of each — emptying names the count, deleting names the entry — and passes the answer
 *    along; the policy matrix and the audit line live in `Core::trash_empty` and `Core::trash_remove`,
 *    not here.
 * 3. **A batch is a loop of single acts, never one bulk call.** `trash_remove` judges each entry on
 *    its own, so a batch that passed one acknowledgement for many entries would be answering a
 *    question the gate asked per entry. Each removal carries its own answer, and the question the
 *    panel put on screen is the batch's — named by count — so nobody is asked the same thing five
 *    times for five rows.
 * 4. **The selection is the listing's own model.** `lib/files/selection.ts` already says what a
 *    click, a ctrl-click, a shift-click and Ctrl-A mean, and the trash is a listing whose rows
 *    happen to be trash entries; reusing it is the only way the two surfaces cannot drift. Its rows
 *    are keyed by entry id here, because that is this listing's identity.
 * 5. **The list is read on open and after every change.** There is no poll: the trash changes when
 *    somebody changes it, and a background read of a remote directory every few seconds would be a
 *    cost paid by the machine for a panel that is mostly not on screen. The search is a filter over
 *    what that read brought, not another round trip.
 */
import { LoaderCircle, RefreshCw, RotateCcw, Search, Trash2, X } from "@lucide/vue";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import WbEmpty from "@/components/ui/WbEmpty.vue";
import { describeShellError } from "@/i18n/errors";
import { backend } from "@/lib/backend/api";
import { asShellError } from "@/lib/backend/errors";
import { formatSize } from "@/lib/files/format";
import {
  NOTHING_SELECTED,
  type Selection,
  clear as clearSelection,
  retain,
  selectAll,
  selectOne,
  selectRange,
  toggle,
} from "@/lib/files/selection";
import { TABLE, rowClass } from "@/lib/table";
import { cn } from "@/lib/utils";
import { useToast } from "@/composables/useToast";
import { useAppStore } from "@/stores/app";
import type { TrashEntry } from "@/types/session";

const props = defineProps<{
  /** The session the trash belongs to, which is what a policy decision about emptying names. */
  sessionId: string;
  /** The SSH connection the reads ride on, the way every other file surface reaches the host. */
  handle: string;
  /** Whether the panel is the one on screen; a hidden panel does not keep a list fresh. */
  active: boolean;
  /** Whether the panel is drawn inside a desktop window, which already carries its title and close. */
  embedded?: boolean;
}>();

const emit = defineEmits<{ close: [] }>();

const { t } = useI18n();
const { toast } = useToast();
const app = useAppStore();

const entries = ref<TrashEntry[]>([]);
const reading = ref(false);
const failure = ref<ReturnType<typeof asShellError> | null>(null);
const busy = ref<string | null>(null);
const working = ref(false);
const askingEmpty = ref(false);
const askingRemove = ref<TrashEntry | null>(null);
const askingRemoveMany = ref(false);

/** What the search field holds: a filter over the read list, not a question for the host. */
const query = ref("");
const selection = ref<Selection>(NOTHING_SELECTED);

const readable = computed(() => describe(failure.value));
const count = computed(() => entries.value.length);

/** The needle the listing is filtered by, lowercased once. */
const needle = computed(() => query.value.trim().toLowerCase());

/** Whether one entry answers the search: its name or the path it came from. */
function matches(entry: TrashEntry): boolean {
  const wanted = needle.value;
  return entry.name.toLowerCase().includes(wanted) || (entry.originalPath ?? "").toLowerCase().includes(wanted);
}

/** What the table draws: the read list, narrowed by the search. */
const shown = computed(() => (needle.value === "" ? entries.value : entries.value.filter(matches)));

/** The shown rows' ids, in the order the table draws them: what the selection is made of. */
const rows = computed(() => shown.value.map((entry) => entry.id));

/** The selected entries, in table order — what both batch verbs are about. */
const chosen = computed(() => shown.value.filter((entry) => selection.value.paths.includes(entry.id)));

/** How many of the chosen rows have somewhere to go back to. */
const restorable = computed(() => chosen.value.filter((entry) => entry.originalPath !== undefined).length);

const everythingSelected = computed(() => rows.value.length > 0 && chosen.value.length === rows.value.length);

/**
 * Whether a row is selected.
 *
 * A row that is in the selection but has been filtered out of the table is not drawn, so the table
 * never says a hidden row is selected; the selection is trimmed to the shown rows by the watch
 * below, which is the same rule the file listing lives by.
 */
function isSelected(entry: TrashEntry): boolean {
  return selection.value.paths.includes(entry.id);
}

function describe(error: ReturnType<typeof asShellError> | null): string | null {
  return error ? describeShellError(t as unknown as Parameters<typeof describeShellError>[0], error).message : null;
}

async function read(): Promise<void> {
  if (!props.active) {
    return;
  }
  reading.value = true;
  try {
    entries.value = await backend.files.trashList(props.handle);
    failure.value = null;
  } catch (error) {
    failure.value = asShellError(error, "trash_list");
  } finally {
    reading.value = false;
  }
}

/** Where an entry came from, or a sentence saying nobody knows. */
function origin(entry: TrashEntry): string {
  return entry.originalPath ?? t("workbench.trash.unknownOrigin");
}

/** A size a person can read, or nothing when the host did not say. */
function size(entry: TrashEntry): string {
  return entry.size === undefined ? "-" : formatSize(entry.size);
}

// -- the selection ------------------------------------------------------------

/**
 * Cmd on a Mac, Ctrl everywhere else.
 *
 * The same rule the file listing follows, and for the same reason: on a Mac Ctrl-click is the
 * secondary click, and a listing that took it would take the context menu away.
 */
function modifies(event: MouseEvent | KeyboardEvent): boolean {
  return app.platform.startsWith("macos") ? event.metaKey : event.ctrlKey;
}

/** A click on a row, in whichever of the three shapes the modifiers make. */
function clickRow(event: MouseEvent, entry: TrashEntry): void {
  if (event.shiftKey) {
    selection.value = selectRange(selection.value, rows.value, entry.id);
  } else if (modifies(event)) {
    selection.value = toggle(selection.value, entry.id);
  } else {
    selection.value = selectOne(entry.id);
  }
}

/** The header checkbox: everything the table is showing, or nothing. */
function toggleEverything(): void {
  selection.value = everythingSelected.value ? clearSelection() : selectAll(rows.value);
}

/**
 * The listing's keyboard.
 *
 * Ctrl-A takes everything the search left, Escape lets go. Typing in the search field is not the
 * listing's keyboard — Ctrl-A there selects the text — so a key whose target is a field is left
 * alone.
 */
function onListingKeydown(event: KeyboardEvent): void {
  if ((event.target as HTMLElement | null)?.closest("input") !== null) {
    return;
  }
  if ((event.key === "a" || event.key === "A") && modifies(event)) {
    event.preventDefault();
    selection.value = selectAll(rows.value);
    return;
  }
  if (event.key === "Escape") {
    selection.value = clearSelection();
  }
}

// -- the verbs ----------------------------------------------------------------

async function restore(entry: TrashEntry): Promise<void> {
  busy.value = entry.id;
  try {
    const landed = await backend.files.trashRestore(props.handle, entry.id);
    toast(t("workbench.trash.restored", { name: entry.name, path: landed }), "receipt");
    await read();
  } catch (error) {
    toast(describe(asShellError(error, "trash_restore")) ?? t("workbench.trash.failed"), "failure");
  } finally {
    busy.value = null;
  }
}

async function remove(entry: TrashEntry): Promise<void> {
  askingRemove.value = null;
  busy.value = entry.id;
  try {
    await backend.files.trashRemove(props.handle, props.sessionId, entry.id, true);
    toast(t("workbench.trash.removed", { name: entry.name }), "receipt");
    await read();
  } catch (error) {
    toast(describe(asShellError(error, "trash_remove")) ?? t("workbench.trash.failed"), "failure");
  } finally {
    busy.value = null;
  }
}

/**
 * Putting the selection back, one entry at a time.
 *
 * Each restore is its own call for the same reason each removal is: the shell decides per entry,
 * and the ones with no original path are left alone rather than guessed at. The summary says both
 * numbers, because "three back" and "three back out of five" are different sentences.
 */
async function restoreSelected(): Promise<void> {
  const targets = chosen.value.filter((entry) => entry.originalPath !== undefined);
  if (targets.length === 0 || working.value) {
    return;
  }
  // The counts are taken before the selection is let go: the summary is about the batch as it was
  // chosen, not about what is left selected after it.
  const asked = chosen.value.length;
  const skipped = asked - targets.length;
  working.value = true;
  let restored = 0;
  let failed = 0;
  for (const entry of targets) {
    busy.value = entry.id;
    try {
      await backend.files.trashRestore(props.handle, entry.id);
      restored += 1;
    } catch {
      failed += 1;
    }
  }
  busy.value = null;
  working.value = false;
  selection.value = clearSelection();
  await read();

  if (failed > 0) {
    toast(t("workbench.trash.restoredBatchPartial", { restored, failed }), "failure");
  } else if (skipped > 0) {
    toast(t("workbench.trash.restoredBatchSkipped", { count: restored, skipped }), "result");
  } else {
    toast(t("workbench.trash.restoredBatch", { count: restored }), "result");
  }
}

/** The batch's delete question, asked once and naming the count. */
function askRemoveSelected(): void {
  if (chosen.value.length > 0 && !working.value) {
    askingRemoveMany.value = true;
  }
}

/**
 * Deleting the selection for good.
 *
 * The question named the batch; the answer travels with every removal, because `trash_remove`
 * judges one entry at a time and an acknowledgement that covered the whole batch would be answering
 * a question the gate asked row by row. A row that fails does not stop the rest — the summary says
 * how many went and how many did not, which is what a person needs to decide about the remainder.
 */
async function removeSelected(): Promise<void> {
  askingRemoveMany.value = false;
  const targets = [...chosen.value];
  if (targets.length === 0) {
    return;
  }
  working.value = true;
  let removed = 0;
  let failed = 0;
  for (const entry of targets) {
    busy.value = entry.id;
    try {
      await backend.files.trashRemove(props.handle, props.sessionId, entry.id, true);
      removed += 1;
    } catch {
      failed += 1;
    }
  }
  busy.value = null;
  working.value = false;
  selection.value = clearSelection();
  await read();
  if (failed > 0) {
    toast(t("workbench.trash.removedBatchPartial", { removed, failed }), "failure");
  } else {
    toast(t("workbench.trash.removedBatch", { count: removed }), "result");
  }
}

async function emptyTrash(): Promise<void> {
  askingEmpty.value = false;
  try {
    const outcome = await backend.files.trashEmpty(props.handle, props.sessionId, true);
    toast(t("workbench.trash.emptied", { count: outcome.removed }), "receipt");
    await read();
  } catch (error) {
    toast(describe(asShellError(error, "trash_empty")) ?? t("workbench.trash.failed"), "failure");
  }
}

// The panel reads when it becomes the one on screen and when it is first drawn on screen — never
// while hidden, and never on a clock.
watch(
  () => [props.active, props.handle] as const,
  () => void read(),
  { immediate: true },
);

// A selection that outlived its rows would let "delete these three" name something that is no longer
// drawn — a re-read drops what left the trash, and the search drops what it filtered out.
watch(rows, (current) => {
  selection.value = retain(selection.value, current);
});
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col" data-workbench-trash>
    <header class="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
      <template v-if="!embedded">
        <Trash2 :size="13" class="text-muted-foreground" />
        <span class="text-xs font-medium">{{ t("workbench.trash.title") }}</span>
      </template>
      <span v-if="count > 0" class="nums text-[11px] text-muted-foreground">{{ count }}</span>
      <div class="relative ml-1 flex shrink-0 items-center">
        <Search :size="11" class="pointer-events-none absolute left-2 text-muted-foreground" />
        <input
          v-model="query"
          data-workbench-trash-search
          type="text"
          spellcheck="false"
          class="h-6 w-32 rounded-md bg-muted/40 py-0.5 pl-6 pr-5 text-[11px] placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary/40"
          :aria-label="t('workbench.trash.searchLabel')"
          :placeholder="t('workbench.trash.searchPlaceholder')"
          @keydown.escape.prevent="query = ''"
        />
        <button
          v-if="query !== ''"
          type="button"
          data-workbench-trash-search-clear
          class="absolute right-1 grid size-4 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          :title="t('workbench.trash.searchClear')"
          :aria-label="t('workbench.trash.searchClear')"
          @click="query = ''"
        >
          <X :size="10" />
        </button>
      </div>
      <span
        v-if="needle !== ''"
        data-workbench-trash-matches
        class="shrink-0 text-[10px] whitespace-nowrap text-muted-foreground"
        role="status"
      >
        {{ t("workbench.trash.matches", { count: shown.length }) }}
      </span>
      <span class="flex-1" />
      <button
        type="button"
        class="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        :title="t('workbench.trash.refresh')"
        :disabled="reading"
        @click="read()"
      >
        <RefreshCw :size="12" :class="reading ? 'animate-spin' : ''" />
      </button>
      <button
        type="button"
        class="rounded-md px-2 py-1 text-[11px] text-destructive transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="count === 0"
        @click="askingEmpty = true"
      >
        {{ t("workbench.trash.empty") }}
      </button>
      <button
        v-if="!embedded"
        type="button"
        class="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        :title="t('common.action.close')"
        @click="emit('close')"
      >
        <X :size="12" />
      </button>
    </header>

    <div
      v-if="readable"
      class="flex shrink-0 items-center gap-2 border-b border-destructive/40 bg-destructive/10 px-3 py-1.5"
    >
      <p class="min-w-0 flex-1 text-[11px]">{{ readable }}</p>
      <button
        type="button"
        class="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="reading"
        @click="read()"
      >
        {{ t("common.action.retry") }}
      </button>
    </div>

    <div class="min-h-0 flex-1 overflow-auto outline-none" tabindex="0" @keydown="onListingKeydown">
      <table
        v-if="shown.length > 0"
        :class="TABLE.page.table"
        :aria-label="t('workbench.trash.title')"
        :aria-multiselectable="true"
      >
        <thead :class="TABLE.page.head">
          <tr :class="TABLE.page.headRow">
            <th :class="cn(TABLE.page.headCell, 'w-6')">
              <input
                type="checkbox"
                data-workbench-trash-select-all
                class="size-3 align-middle accent-[var(--workbench-accent)]"
                :checked="everythingSelected"
                :aria-label="t('workbench.trash.selectAll')"
                @change="toggleEverything()"
              />
            </th>
            <th :class="cn(TABLE.page.headCell, 'w-[28%] text-left')">{{ t("workbench.trash.name") }}</th>
            <th :class="cn(TABLE.page.headCell, 'text-left')">{{ t("workbench.trash.origin") }}</th>
            <th :class="cn(TABLE.page.headCell, 'w-24 text-right')">{{ t("workbench.trash.size") }}</th>
            <th :class="cn(TABLE.page.headCell, 'w-40 text-right')">{{ t("workbench.trash.actions") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="entry in shown"
            :key="entry.id"
            :data-trash-entry="entry.id"
            :aria-selected="isSelected(entry)"
            :class="rowClass('page', { selected: isSelected(entry), clickable: true })"
            @click="clickRow($event, entry)"
          >
            <td :class="cn(TABLE.page.cell, 'w-6')">
              <input
                type="checkbox"
                data-workbench-trash-select
                class="size-3 align-middle accent-[var(--workbench-accent)]"
                :checked="isSelected(entry)"
                :aria-label="t('workbench.trash.selectRow', { name: entry.name })"
                @click.stop
                @change="selection = toggle(selection, entry.id)"
              />
            </td>
            <td :class="cn(TABLE.page.cell, 'truncate')" :title="entry.name">
              {{ entry.name }}<span v-if="entry.isDir" class="text-muted-foreground">/</span>
            </td>
            <td
              :class="cn(TABLE.page.cell, 'truncate font-mono text-[11px] text-muted-foreground')"
              :title="origin(entry)"
            >
              {{ origin(entry) }}
            </td>
            <td :class="cn(TABLE.page.cell, 'nums text-right text-[11px] text-muted-foreground')">
              {{ size(entry) }}
            </td>
            <td :class="cn(TABLE.page.cell, 'text-right')">
              <span class="inline-flex items-center gap-1">
                <button
                  type="button"
                  class="rounded-md px-2 py-0.5 text-[11px] transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
                  :disabled="entry.originalPath === undefined || busy === entry.id"
                  :title="
                    entry.originalPath === undefined ? t('workbench.trash.cannotRestore') : t('workbench.trash.restore')
                  "
                  @click.stop="restore(entry)"
                >
                  <RotateCcw :size="11" />
                </button>
                <button
                  type="button"
                  class="rounded-md px-2 py-0.5 text-[11px] text-destructive transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-40"
                  :disabled="busy === entry.id"
                  :title="t('workbench.trash.deleteForever')"
                  @click.stop="askingRemove = entry"
                >
                  <Trash2 :size="11" />
                </button>
              </span>
            </td>
          </tr>
        </tbody>
      </table>

      <div v-else-if="count === 0" class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <LoaderCircle v-if="reading" :size="16" class="animate-spin text-muted-foreground" />
        <p v-if="reading" class="text-xs text-muted-foreground">{{ t("workbench.trash.reading") }}</p>
        <!--
          The empty state is the shared one: the same drawing every empty list in the desktop and the
          panels draws, saying what this panel says an empty trash means. It yields to a failed
          read — a read that did not answer is not an empty trash, and the banner above already
          says so with its retry.
        -->
        <WbEmpty
          v-else-if="!readable"
          scenario="noData"
          size="sm"
          :title="t('workbench.trash.emptyState')"
          :description="t('workbench.trash.emptyHint')"
          class="text-muted-foreground"
        />
      </div>

      <!-- A search that found nothing is not an empty trash: the entries are there, the filter is not. -->
      <p v-else class="px-3 py-6 text-center text-xs text-muted-foreground" data-workbench-trash-no-matches>
        {{ t("workbench.trash.noMatches", { query: query.trim() }) }}
      </p>
    </div>

    <!--
      The footer is about the selection, and it stays put while the list scrolls under it: the count
      and the two batch verbs are what a person reaches for after picking rows, wherever in the list
      those rows were.
    -->
    <footer
      v-if="count > 0"
      data-workbench-trash-footer
      class="flex shrink-0 items-center gap-2 border-t border-border px-3 py-1.5 text-[11px]"
    >
      <span class="text-muted-foreground" data-workbench-trash-selected>
        {{ t("workbench.trash.selected", { count: chosen.length }) }}
      </span>
      <span class="flex-1" />
      <button
        type="button"
        data-workbench-trash-restore-selected
        class="rounded-md px-2 py-0.5 transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="restorable === 0 || working"
        :title="
          chosen.length > 0 && restorable === 0
            ? t('workbench.trash.cannotRestore')
            : t('workbench.trash.restoreSelected')
        "
        @click="restoreSelected()"
      >
        {{ t("workbench.trash.restoreSelected") }}
      </button>
      <button
        type="button"
        data-workbench-trash-remove-selected
        class="rounded-md px-2 py-0.5 text-destructive transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="chosen.length === 0 || working"
        @click="askRemoveSelected()"
      >
        {{ t("workbench.trash.deleteSelected") }}
      </button>
    </footer>

    <ConfirmDialog
      :open="askingEmpty"
      :title="t('workbench.trash.emptyTitle')"
      :message="t('workbench.trash.emptyMessage', { count })"
      :confirm-label="t('workbench.trash.empty')"
      danger
      @confirm="emptyTrash()"
      @update:open="askingEmpty = false"
    />

    <ConfirmDialog
      :open="askingRemove !== null"
      :title="t('workbench.trash.removeTitle')"
      :message="t('workbench.trash.removeMessage', { name: askingRemove?.name ?? '' })"
      :confirm-label="t('workbench.trash.deleteForever')"
      danger
      @confirm="remove(askingRemove as TrashEntry)"
      @update:open="askingRemove = null"
    />

    <!--
      The batch's question, with the rows it names listed under it: "delete these five" is a count,
      and the five are what somebody wants to look over before saying yes.
    -->
    <ConfirmDialog
      :open="askingRemoveMany"
      :title="t('workbench.trash.removeSelectedTitle', { count: chosen.length })"
      :message="t('workbench.trash.removeSelectedMessage', { count: chosen.length })"
      :confirm-label="t('workbench.trash.deleteForever')"
      :details="chosen.map((entry) => entry.name)"
      danger
      @confirm="removeSelected()"
      @update:open="askingRemoveMany = false"
    />
  </section>
</template>
