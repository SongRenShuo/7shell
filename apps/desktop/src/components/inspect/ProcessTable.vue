<script setup lang="ts">
/**
 * Every process the host would tell us about: what it is, what it is using, and — for the ones
 * somebody opens — how it was started and with what.
 *
 * Two things here are quietly different from the panel beside it, and both are deliberate:
 *
 * 1. **The CPU column is an interval.** The panel shows the host's own column, which is an average
 *    over each process's whole life; this page shows what the process used since the last read,
 *    because a table that refreshes and never changes is a table nobody believes. Both readings are
 *    true, and each says which it is.
 * 2. **The table is ordered here, not by the host.** The host cuts its answer before sending it — a
 *    full table with command lines is not something to ask for every few seconds — and what arrives
 *    is ordered by the host's own measure. Sorting that is a redraw rather than another command on
 *    somebody's server.
 *
 * Opening a process adds a tab under the table rather than replacing what is there: comparing two
 * processes is the reason to open this page at all, and a panel that replaced its own contents
 * would make that two visits.
 */
import { LoaderCircle, RefreshCw, X } from "@lucide/vue";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import ColumnResizeHandle from "@/components/ui/ColumnResizeHandle.vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import SortHeader from "@/components/ui/SortHeader.vue";
import { useColumnWidths } from "@/composables/useColumnWidths";
import { useContextMenu } from "@/composables/useContextMenu";
import { describeShellError } from "@/i18n/errors";
import { backend } from "@/lib/backend/api";
import { asShellError } from "@/lib/backend/errors";
import { NO_CHROME, type ColumnWidth } from "@/lib/columns";
import { formatSize } from "@/lib/files/format";
import { environmentMenu, processDetailMenu, processRowMenu } from "@/lib/menu/inspect";
import { MENU_TITLES } from "@/lib/menu/titles";
import { UNKNOWN } from "@/lib/monitor/format";
import type { ProcessSortKey } from "@/lib/monitor/processes";
import { type SortDirection, startsDescending } from "@/lib/sort";
import { TABLE, rowClass } from "@/lib/table";
import { cn } from "@/lib/utils";
import { useMonitorStore } from "@/stores/monitor";
import { useToast } from "@/composables/useToast";
import type { EnvironmentEntry, ProcessSample } from "@/types/monitor";

const props = defineProps<{ active: boolean }>();

/**
 * The table's columns, and what each of them may be.
 *
 * Every column carries a width and an edge, the command line included: what a drag means does not
 * depend on which column it is. The command line is the one this page is read for — a process is
 * identified by what it was started with, not by its number — so it is given the widest default of
 * the seven, and a panel with room to spare hands it the same share as the rest.
 *
 * The table is drawn with a fixed layout, which is what makes a width a width: under the automatic
 * layout the widths are suggestions the widest cell overrules, and a suggestion is not something an
 * edge can be dragged to. That is also why the two long columns below no longer carry `max-w-0` —
 * that was the automatic layout's way of asking for truncation, and a fixed layout truncates where
 * it is told to by the cell's own width.
 */
const PROCESS_COLUMNS: readonly ColumnWidth[] = [
  { key: "pid", defaultPx: 80, minPx: 64 },
  { key: "user", defaultPx: 80, minPx: 56 },
  { key: "memory", defaultPx: 96, minPx: 72 },
  { key: "cpu", defaultPx: 80, minPx: 56 },
  { key: "name", defaultPx: 160, minPx: 96 },
  { key: "command", defaultPx: 260, minPx: 200 },
  { key: "executable", defaultPx: 224, minPx: 120 },
];

/** The line the columns are drawn on: the table's own width, spent on nothing but them. */
const TABLE_LINE = NO_CHROME;

const { t } = useI18n();
const monitor = useMonitorStore();
const { openMenu } = useContextMenu();
const { toast } = useToast();

/** The table itself, whose width is the room the columns have. */
const columnsLine = ref<HTMLTableElement | null>(null);
const {
  vars: columnVars,
  minWidth: columnsMinWidth,
  edge: columnEdge,
  move: moveColumn,
  reset: resetColumn,
} = useColumnWidths({ table: "processes", columns: PROCESS_COLUMNS, line: TABLE_LINE, element: columnsLine });

/** One process somebody opened, with the name it had when they opened it. */
interface OpenProcess {
  readonly pid: number;
  readonly name: string;
}

const opened = ref<OpenProcess[]>([]);

/**
 * The process the panel under the table is about. One at a time: the tab strip and the detail
 * panel are singular, and a table cannot be showing two command lines.
 */
const selected = ref<number | null>(null);

/**
 * The rows somebody has picked out, which is a different question from which one is open.
 *
 * A table of processes is read to find one, or to end a handful, and the two are not the same act:
 * opening reads a command line and an environment, so it is one process and one read, while ending
 * several is one decision about several rows. Keeping the picks in the table rather than in the
 * store follows the store's own rule — nothing is kept that is not a reading.
 *
 * A plain click both picks the row and opens it, because that is what clicking a row in this table
 * has always meant. Ctrl (or Cmd) toggles a row without opening it, and Shift extends from the row
 * last picked to this one in the order on screen — the rows as the table is sorted, not as the host
 * sent them, since a range is a gesture about what somebody sees.
 */
const picked = ref<number[]>([]);
/** Where a Shift-click range starts: the last row picked on its own, or toggled into the set. */
let anchor: number | null = null;

function isPicked(pid: number): boolean {
  return picked.value.includes(pid);
}

function pick(pid: number, event: MouseEvent): void {
  if (event.shiftKey && anchor !== null) {
    const order = rows.value.map((row) => row.sample.pid);
    const from = order.indexOf(anchor);
    const to = order.indexOf(pid);
    if (from >= 0 && to >= 0) {
      const [low, high] = from <= to ? [from, to] : [to, from];
      picked.value = order.slice(low, high + 1);
      return;
    }
  }

  if (event.ctrlKey || event.metaKey) {
    picked.value = isPicked(pid) ? picked.value.filter((entry) => entry !== pid) : [...picked.value, pid];
    anchor = pid;
    return;
  }

  picked.value = [pid];
  anchor = pid;
}

function clearPick(): void {
  picked.value = [];
  anchor = null;
}

function translate(key: string, params?: Record<string, string>): string {
  return params ? t(key, params) : t(key);
}

const rows = computed(() => monitor.processes);

/** Pressing a heading orders by it, and pressing the one in use turns the table around. */
function orderBy(key: ProcessSortKey, first: SortDirection): void {
  const chosen = monitor.processSort === key;
  monitor.sortProcesses(key, chosen ? !monitor.processDescending : startsDescending(first));
}

/** Opens a process under the table, or brings the tab that is already there forward. */
function open(pid: number, name: string): void {
  if (!opened.value.some((entry) => entry.pid === pid)) {
    opened.value = [...opened.value, { pid, name }];
    // Read once, when somebody asks about this process — never as part of the poll.
    void monitor.readProcessDetail(pid);
  }
  selected.value = pid;
}

/**
 * The row's click: pick it, and open it unless a modifier says the click was about the set.
 *
 * A modified click is about which rows have been picked — a range, or one row toggled in or out —
 * and opening a process on it would be reading a command line nobody asked to read, one per row of
 * a Shift-range.
 */
function pickAndOpen(pid: number, name: string, event: MouseEvent): void {
  pick(pid, event);
  if (!event.shiftKey && !event.ctrlKey && !event.metaKey) {
    open(pid, name);
  }
}

function close(pid: number): void {
  opened.value = opened.value.filter((entry) => entry.pid !== pid);
  monitor.forgetProcess(pid);
  if (selected.value === pid) {
    selected.value = opened.value[opened.value.length - 1]?.pid ?? null;
  }
}

const detail = computed(() => (selected.value === null ? null : (monitor.details[selected.value] ?? null)));
const detailFailure = computed(() =>
  selected.value === null ? null : (monitor.detailFailures[selected.value] ?? null),
);
const opening = computed(() => selected.value !== null && monitor.readingDetail === selected.value);

/** A percentage, or a dash for a process that was not in the previous read to compare with. */
function cpu(row: (typeof rows.value)[number]): string {
  return row.cpuPercent === null ? UNKNOWN : row.cpuPercent.toFixed(1);
}

/**
 * The page's menus: the row's, the open process's, and one variable's.
 *
 * The row's menu offers the same thing clicking it does, and then the fields somebody came here for.
 * The variables are inside the detail panel, and their menu stops the event on the way up — otherwise
 * a variable would offer the process's own entries, and "Copy command line" under a right-clicked
 * `PATH=` would be answering a question nobody asked.
 */
function openRowMenu(event: MouseEvent, process: ProcessSample): void {
  openMenu(event, { key: MENU_TITLES.process }, processRowMenu(process, { open, kill: askKill }));
}

/**
 * The process page's one write, and the questions in front of it.
 *
 * Ending a process is `Destructive` in the policy matrix, so the shell would refuse an
 * unacknowledged attempt anyway; asking here is what turns that refusal into a conversation. The
 * confirmation names the process rather than its number, because the number is what somebody
 * copied from a table a minute ago and the name is what they meant.
 *
 * A batch is asked about one process at a time and sent one process at a time. That is the gate's
 * own requirement rather than a preference: the acknowledgement is a person's answer to a question
 * about a particular subject, and a single `true` covering nine rows would be eight answers nobody
 * gave. So the question names each process as it comes up — with a count beside it, because a
 * person who picked twelve rows needs to know this is the third — and a no ends the batch rather
 * than skipping to the next one, which is what somebody who has changed their mind asked for.
 *
 * A failure does not stop the batch. Each kill is its own command with its own outcome, and the
 * ones that failed are collected and reported once at the end: a row that failed and a row that was
 * ended are both facts, and a summary that reported nine receipts for eight endings would be the
 * wrong count about the wrong thing.
 */
const askingKill = ref<{ pid: number; name: string } | null>(null);

/** The rows still to be asked about, first to last. The one on screen has already left this list. */
const killQueue = ref<readonly { pid: number; name: string }[]>([]);
/** How many targets the batch started with and how many are behind it, for the count on the dialog. */
const killTotal = ref(0);
/** What failed, as one line each, kept until the batch ends rather than interrupting it. */
const killFailures = ref<readonly string[]>([]);
const killing = ref(false);

/** One row's own question: no batch behind it. */
function askKill(pid: number, name: string): void {
  startKill([{ pid, name }]);
}

/** Puts the picked rows to the question, one at a time, in the order the table shows them. */
function askKillPicked(): void {
  const names = new Map(rows.value.map((row) => [row.sample.pid, row.sample.name]));
  const targets = picked.value.flatMap((pid) => {
    const name = names.get(pid);
    return name === undefined ? [] : [{ pid, name }];
  });
  startKill(targets);
}

/**
 * Begins a run of questions.
 *
 * A batch is asked about one process at a time and sent one at a time, which is the gate's own
 * requirement rather than a preference: the acknowledgement is a person's answer to a question
 * about a particular subject, and one `true` covering nine rows would be eight answers nobody gave.
 * Given a queue, each answer is carried out and the next question follows it; a no ends the run,
 * because somebody who has changed their mind has said so.
 */
function startKill(targets: readonly { pid: number; name: string }[]): void {
  const [first, ...rest] = targets;
  if (!first) {
    return;
  }
  killQueue.value = rest;
  killTotal.value = targets.length;
  killFailures.value = [];
  askingKill.value = first;
}

/** The dialog's yes: end the one on screen, then ask about the next, or finish. */
async function confirmKill(): Promise<void> {
  const target = askingKill.value;
  askingKill.value = null;
  if (!target) {
    return;
  }
  killing.value = true;
  try {
    await killOne(target);
  } finally {
    killing.value = false;
  }
  advanceKill();
}

/** The dialog's no: end the run here, and say what failed before the person changed their mind. */
function cancelKill(): void {
  askingKill.value = null;
  killQueue.value = [];
  finishKill();
}

/** Moves to the next question, or reports the run's outcome when there is none. */
function advanceKill(): void {
  const [next, ...rest] = killQueue.value;
  if (next) {
    killQueue.value = rest;
    askingKill.value = next;
    return;
  }
  finishKill();
}

/** One kill, its receipt or its failure collected rather than thrown. */
async function killOne(target: { pid: number; name: string }): Promise<void> {
  const connection = monitor.target;
  if (!connection) {
    return;
  }
  try {
    await backend.processKill(connection.sessionId, connection.handle, target.pid, true);
    toast(t("inspect.process.killIssued", { name: target.name }), "receipt");
  } catch (error) {
    const described = describeShellError(translate, asShellError(error, "process_kill"));
    killFailures.value = [...killFailures.value, `${target.pid} ${target.name}: ${described.message}`];
  }
}

/**
 * The run's end: one line when something failed, nothing when every row was ended.
 *
 * A failure does not stop the batch — each kill is its own command with its own outcome — and the
 * ones that failed are reported together, because a receipt per row would leave the count of
 * failures to be assembled by reading nine toasts.
 */
function finishKill(): void {
  killQueue.value = [];
  killTotal.value = 0;
  const failures = killFailures.value;
  killFailures.value = [];
  // The table is a poll, not an event stream: ask for the next reading now rather than waiting for
  // the clock, so the rows that were ended stop being drawn as if they were still running.
  void monitor.readProcesses();
  if (failures.length > 0) {
    toast(t("inspect.process.killBatchFailed", { count: failures.length, detail: failures.join("; ") }), "failure");
  }
}

function openDetailMenu(event: MouseEvent): void {
  const current = detail.value;
  if (!current) {
    return;
  }
  openMenu(
    event,
    { key: MENU_TITLES.detail },
    processDetailMenu(current, { refresh: () => void monitor.readProcessDetail(current.pid) }),
  );
}

function openEnvironmentMenu(event: MouseEvent, entry: EnvironmentEntry): void {
  openMenu(event, { key: MENU_TITLES.environment }, environmentMenu(entry));
}

// The list is read while this page is the tab on screen, and not otherwise.
watch(
  () => props.active,
  (active) => (active ? monitor.startProcesses() : monitor.stopProcesses()),
  { immediate: true },
);

onBeforeUnmount(() => {
  if (props.active) {
    monitor.stopProcesses();
  }
});

// A process that has gone cannot be the one the panel below is about: its tab is dropped rather
// than left showing the last thing it said under a name that is no longer running.
watch(rows, (current) => {
  const alive = new Set(current.map((row) => row.sample.pid));
  // Walking the list while closing tabs in it is safe here because closing assigns a new array
  // rather than removing from this one: the loop is over the array it started with.
  for (const entry of opened.value) {
    if (!alive.has(entry.pid)) {
      close(entry.pid);
    }
  }
});
</script>

<template>
  <!--
    The page is its own container: the process table is drawn in the workspace's tab beside whatever
    the sidebar, the monitor panel and the assistant have already taken, and that width is never the
    window's. The one place that answers to it is the detail view, whose two-column split becomes a
    stack below this page's own wide width — five `rem` columns and the environment beside them is a
    split that needs room, and a split given none draws two slivers.
  -->
  <div class="@container/processes flex min-h-0 flex-1 flex-col gap-2">
    <p
      v-if="monitor.processFailure"
      class="shrink-0 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2"
    >
      <span class="text-xs">{{ describeShellError(translate, monitor.processFailure).message }}</span>
      <span class="mt-0.5 block font-mono text-[10px] text-muted-foreground">
        {{ describeShellError(translate, monitor.processFailure).code }}
      </span>
    </p>

    <div class="min-h-0 flex-1 overflow-auto">
      <table
        ref="columnsLine"
        :class="cn(TABLE.page.table, 'table-fixed')"
        :style="{ ...columnVars, minWidth: `${columnsMinWidth}px` }"
        :aria-label="t('inspect.processes.title')"
      >
        <thead :class="TABLE.page.head">
          <tr :class="TABLE.page.headRow">
            <th class="relative w-[var(--col-pid)] text-center" :class="TABLE.page.headCell">
              <span class="flex items-center justify-center gap-1">
                PID
                <LoaderCircle v-if="monitor.readingProcesses" :size="10" class="animate-spin" />
              </span>
              <ColumnResizeHandle
                v-bind="columnEdge('pid', 'PID')"
                data-column="pid"
                @move="moveColumn('pid', $event)"
                @reset="resetColumn('pid')"
              />
            </th>
            <th class="relative w-[var(--col-user)] text-center" :class="TABLE.page.headCell">
              {{ t("inspect.process.user") }}
              <ColumnResizeHandle
                v-bind="columnEdge('user', t('inspect.process.user'))"
                data-column="user"
                @move="moveColumn('user', $event)"
                @reset="resetColumn('user')"
              />
            </th>
            <th class="relative w-[var(--col-memory)] text-center" :class="TABLE.page.headCell">
              <SortHeader
                :label="t('monitor.processes.memory')"
                :sorted="monitor.processSort === 'memory'"
                :descending="monitor.processDescending"
                :hint="t('inspect.process.sortBy', { column: t('monitor.processes.memory') })"
                @sort="orderBy('memory', 'descending')"
              />
              <ColumnResizeHandle
                v-bind="columnEdge('memory', t('monitor.processes.memory'))"
                data-column="memory"
                @move="moveColumn('memory', $event)"
                @reset="resetColumn('memory')"
              />
            </th>
            <th
              class="relative w-[var(--col-cpu)] text-center"
              :class="TABLE.page.headCell"
              :title="t('inspect.process.cpuSinceRead')"
              :aria-sort="
                monitor.processSort === 'cpu' ? (monitor.processDescending ? 'descending' : 'ascending') : 'none'
              "
            >
              <SortHeader
                :label="t('monitor.processes.cpu')"
                :sorted="monitor.processSort === 'cpu'"
                :descending="monitor.processDescending"
                :hint="t('inspect.process.sortBy', { column: t('monitor.processes.cpu') })"
                @sort="orderBy('cpu', 'descending')"
              />
              <ColumnResizeHandle
                v-bind="columnEdge('cpu', t('monitor.processes.cpu'))"
                data-column="cpu"
                @move="moveColumn('cpu', $event)"
                @reset="resetColumn('cpu')"
              />
            </th>
            <th
              class="relative w-[var(--col-name)] text-center"
              :class="TABLE.page.headCell"
              :aria-sort="
                monitor.processSort === 'name' ? (monitor.processDescending ? 'descending' : 'ascending') : 'none'
              "
            >
              <SortHeader
                :label="t('inspect.process.name')"
                :sorted="monitor.processSort === 'name'"
                :descending="monitor.processDescending"
                :hint="t('inspect.process.sortBy', { column: t('inspect.process.name') })"
                @sort="orderBy('name', 'ascending')"
              />
              <ColumnResizeHandle
                v-bind="columnEdge('name', t('inspect.process.name'))"
                data-column="name"
                @move="moveColumn('name', $event)"
                @reset="resetColumn('name')"
              />
            </th>
            <th class="relative w-[var(--col-command)] text-center" :class="TABLE.page.headCell">
              {{ t("inspect.process.command") }}
              <ColumnResizeHandle
                v-bind="columnEdge('command', t('inspect.process.command'))"
                data-column="command"
                @move="moveColumn('command', $event)"
                @reset="resetColumn('command')"
              />
            </th>
            <th class="relative w-[var(--col-executable)] text-center" :class="TABLE.page.headCell">
              {{ t("inspect.process.executable") }}
              <ColumnResizeHandle
                v-bind="columnEdge('executable', t('inspect.process.executable'))"
                data-column="executable"
                @move="moveColumn('executable', $event)"
                @reset="resetColumn('executable')"
              />
            </th>
          </tr>
        </thead>
        <tbody>
          <!--
            A plain click opens the process and picks it; Ctrl (or Cmd) toggles a row into the set
            without opening it; Shift extends the set from the row last picked. The three keys are
            the three gestures a list of rows has, and they are kept apart because opening a row
            costs a read of that process and picking a row costs nothing.
          -->
          <tr
            v-for="row in rows"
            :key="row.sample.pid"
            :class="
              rowClass('page', {
                clickable: true,
                selected: selected === row.sample.pid || isPicked(row.sample.pid),
              })
            "
            tabindex="0"
            :aria-selected="isPicked(row.sample.pid)"
            :data-process-pid="row.sample.pid"
            :data-process-picked="isPicked(row.sample.pid) ? 'true' : undefined"
            @click="pickAndOpen(row.sample.pid, row.sample.name, $event)"
            @contextmenu="openRowMenu($event, row.sample)"
            @keydown.enter.prevent="open(row.sample.pid, row.sample.name)"
            @keydown.space.prevent="open(row.sample.pid, row.sample.name)"
          >
            <td class="text-right font-mono" :class="TABLE.page.cell">{{ row.sample.pid }}</td>
            <td class="truncate font-mono" :class="TABLE.page.cell">{{ row.sample.user }}</td>
            <td class="text-right font-mono" :class="TABLE.page.cell">{{ formatSize(row.sample.residentBytes) }}</td>
            <td class="text-right font-mono" :class="TABLE.page.cell">{{ cpu(row) }}</td>
            <td class="truncate font-mono" :class="TABLE.page.cell" :title="row.sample.name">
              {{ row.sample.name }}
            </td>
            <td class="truncate font-mono text-muted-foreground" :class="TABLE.page.cell" :title="row.sample.command">
              {{ row.sample.command }}
            </td>
            <td
              class="truncate font-mono text-muted-foreground"
              :class="TABLE.page.cell"
              :title="row.sample.executable ?? ''"
            >
              {{ row.sample.executable ?? UNKNOWN }}
            </td>
          </tr>
          <tr v-if="rows.length === 0">
            <td colspan="7" :class="TABLE.page.emptyCell">{{ t("inspect.process.empty") }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <!--
      What the picks are, and the one verb a set of them has. Below the table rather than in a
      toolbar because the set is a moment — picked to be ended, then gone — and a bar that took a
      row of the page for the whole visit would be furniture for the one visit in twenty.
    -->
    <div
      v-if="picked.length > 0"
      class="flex shrink-0 flex-wrap items-center gap-2 rounded-md border border-border bg-card px-2 py-1 text-[11px]"
      data-process-selection
    >
      <span class="nums text-muted-foreground">{{ t("inspect.process.picked", { count: picked.length }) }}</span>
      <span class="flex-1" />
      <button
        type="button"
        class="rounded-md px-1.5 py-0.5 transition-colors hover:bg-accent"
        data-process-clear-picks
        @click="clearPick()"
      >
        {{ t("inspect.process.clearPicks") }}
      </button>
      <button
        type="button"
        class="rounded-md px-1.5 py-0.5 text-destructive transition-colors hover:bg-destructive/10"
        data-process-kill-picked
        @click="askKillPicked()"
      >
        {{ t("inspect.process.killPicked", { count: picked.length }) }}
      </button>
    </div>

    <!--
      The processes somebody opened, one tab each. The strip says which of them the panel is about,
      because a panel that appeared under a table without saying which row would be a panel nobody
      could trust — and it is also what closes one.
    -->
    <section v-if="opened.length > 0" class="flex min-h-0 flex-1 flex-col border-t border-border pt-1">
      <div class="flex shrink-0 items-center gap-1 overflow-x-auto">
        <div
          v-for="entry in opened"
          :key="entry.pid"
          class="flex shrink-0 items-center gap-1 rounded-t-md border border-b-0 px-2 py-1 text-[11px]"
          :class="selected === entry.pid ? 'border-border bg-background' : 'border-transparent text-muted-foreground'"
        >
          <button type="button" class="max-w-48 truncate font-mono" @click="selected = entry.pid">
            {{ entry.pid }}-{{ entry.name }}
          </button>
          <button
            type="button"
            class="grid size-4 shrink-0 place-items-center rounded-sm transition-colors hover:bg-accent"
            :title="t('inspect.process.close')"
            :aria-label="t('inspect.process.close')"
            @click="close(entry.pid)"
          >
            <X :size="10" />
          </button>
        </div>

        <span class="flex-1"></span>
        <button
          v-if="selected !== null"
          type="button"
          class="flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          :title="t('inspect.process.refresh')"
          :aria-label="t('inspect.process.refresh')"
          @click="selected !== null && monitor.readProcessDetail(selected)"
        >
          <RefreshCw :size="11" :class="opening ? 'animate-spin' : ''" />
          {{ t("inspect.process.refresh") }}
        </button>
      </div>

      <div class="min-h-0 flex-1 overflow-auto pt-2">
        <p v-if="detailFailure" class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2">
          <span class="text-xs">{{ describeShellError(translate, detailFailure).message }}</span>
          <span class="mt-0.5 block font-mono text-[10px] text-muted-foreground">
            {{ describeShellError(translate, detailFailure).code }}
          </span>
        </p>

        <p v-else-if="opening || !detail" class="text-xs text-muted-foreground">{{ t("common.status.loading") }}</p>

        <div v-else class="flex flex-col gap-4 @[56rem]/processes:flex-row" @contextmenu="openDetailMenu">
          <dl class="grid min-w-0 flex-1 grid-cols-[7rem_1fr] gap-x-4 gap-y-1 text-xs">
            <dt class="text-muted-foreground">PID</dt>
            <dd class="font-mono">{{ detail.pid }}</dd>

            <dt class="text-muted-foreground">{{ t("inspect.process.name") }}</dt>
            <dd class="font-mono">{{ detail.name || UNKNOWN }}</dd>

            <dt class="text-muted-foreground">{{ t("inspect.process.executable") }}</dt>
            <dd class="min-w-0 truncate font-mono" :title="detail.executable">
              {{ detail.executable || UNKNOWN }}
            </dd>

            <dt class="text-muted-foreground">{{ t("inspect.process.workingDirectory") }}</dt>
            <dd class="min-w-0 truncate font-mono" :title="detail.workingDirectory">
              {{ detail.workingDirectory || UNKNOWN }}
            </dd>

            <dt class="text-muted-foreground">{{ t("inspect.process.command") }}</dt>
            <dd class="min-w-0 font-mono break-all">{{ detail.commandLine || UNKNOWN }}</dd>
          </dl>

          <div class="min-w-0 flex-1">
            <h3 class="mb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
              {{ t("inspect.process.environment") }}
            </h3>
            <table
              v-if="detail.environment.length > 0"
              :class="TABLE.page.table"
              :aria-label="t('inspect.process.environment')"
            >
              <tbody>
                <tr
                  v-for="entry in detail.environment"
                  :key="entry.name"
                  :class="rowClass('page')"
                  @contextmenu="openEnvironmentMenu($event, entry)"
                >
                  <td
                    class="max-w-48 truncate align-top font-mono text-muted-foreground"
                    :class="TABLE.page.cell"
                    :title="entry.name"
                  >
                    {{ entry.name }}
                  </td>
                  <td class="font-mono break-all" :class="TABLE.page.cell">{{ entry.value }}</td>
                </tr>
              </tbody>
            </table>
            <p v-else class="text-xs text-muted-foreground">{{ t("inspect.process.environmentEmpty") }}</p>
          </div>
        </div>
      </div>
    </section>
  </div>

  <!--
    One question per process, never one for a set. The message changes when there is a batch behind
    this one, because the count is what tells the person how much further the run goes — and the
    dialog's no ends the run rather than skipping to the next row.
  -->
  <ConfirmDialog
    :open="askingKill !== null"
    :title="t('inspect.process.killTitle', { name: askingKill?.name ?? '' })"
    :message="
      killQueue.length > 0
        ? t('inspect.process.killMessageBatch', { remaining: killQueue.length, total: killTotal })
        : t('inspect.process.killMessage')
    "
    :confirm-label="t('inspect.process.killConfirm')"
    danger
    @confirm="confirmKill()"
    @update:open="(open: boolean) => (open ? undefined : cancelKill())"
  />
</template>
