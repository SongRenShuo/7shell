<script setup lang="ts">
/**
 * The containers on one engine, and what can be done to one.
 *
 * A table rather than cards, because the question this view answers is "which of these is not
 * running" — asked across rows, by comparing one column. Everything destructive is asked about
 * first: stop removes processes, remove removes the container, and restarting ends whatever was in
 * flight. Those three answers are also what tells the backend it may act (`acknowledged`), so the
 * dialog is not decoration — it is the gate.
 *
 * The row's low-frequency actions live under one menu, built from the shared context menu, so the
 * table keeps its width for the columns people read. What the menu offers depends on the runtime:
 * see the `supports*` predicates in the store.
 *
 * Two layouts share this list, and the prop picks between them. `flat` — the default — is the
 * application tab's table exactly as it has always been drawn. `desktop` is the desktop window's:
 * the state column draws as a light-wash tag carrying the state's colour, every row action gathers
 * under the one menu, a write in flight names itself on the row it is working on, and the removal
 * confirmation carries the consequence the reference Docker manager states plainly — the
 * container's data goes with it. The rows, the filters and the dialogs are the same in both.
 *
 * Rows can be ticked, and a ticked list is a batch: start runs at once, stop and remove are asked
 * about once with the consequence said for the lot, and the engine's answers come back sorted —
 * done, already-satisfied, refused — into one summary line the toast says out loud. The batch is
 * this view's own orchestration over the same one-container action the rows use; the engine gains
 * no batch verb, and every destructive answer still travels with its `acknowledged`.
 */
import {
  Activity,
  ArrowUpCircle,
  Blocks,
  Camera,
  Columns3,
  Copy,
  Ellipsis,
  FolderOpen,
  Pencil,
  Play,
  RotateCw,
  ScrollText,
  Square,
  SquareTerminal,
  Trash2,
  X,
} from "@lucide/vue";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";

import {
  CONTAINER_LOADING_KEYS,
  containerStateLabel,
  containerStateStyle,
} from "@/components/container/containerStates";
import {
  isColumnShown,
  readColumnChoices,
  shownColumnCount,
  useNarrowViewport,
  writeColumnChoices,
  type ColumnChoices,
} from "@/components/container/listColumns";
import MiniBar from "@/components/charts/MiniBar.vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import Select from "@/components/ui/Select.vue";
import WbEmpty from "@/components/ui/WbEmpty.vue";
import WbTag, { type WbTagTone } from "@/components/ui/WbTag.vue";
import { useContextMenu } from "@/composables/useContextMenu";
import { useToast } from "@/composables/useToast";
import { describeShellError } from "@/i18n/errors";
import { asShellError } from "@/lib/backend/errors";
import { backend } from "@/lib/backend/api";
import type { MenuEntry } from "@/lib/menu/types";
import { runLimited } from "@/lib/concurrency";
import { TABLE, rowClass } from "@/lib/table";
import { cn } from "@/lib/utils";
import {
  CONTAINER_ACTIONS,
  type ContainerActionName,
  type ContainerSession,
  filterContainers,
  shortId,
  supportsCommit,
  supportsRename,
  supportsRestart,
  useContainerStore,
} from "@/stores/container";
import { useTerminalsStore, type ContainerTab } from "@/stores/terminals";
import type { ContainerSummary } from "@/types/container";
import type { ContainerStats } from "@/types/container";

import ContainerCommitDialog from "./ContainerCommitDialog.vue";
import ContainerCreateDialog from "./ContainerCreateDialog.vue";
import ContainerDetailDrawer from "./ContainerDetailDrawer.vue";
import ContainerDialog from "./ContainerDialog.vue";
import ComposeConvertDialog from "./ComposeConvertDialog.vue";

const props = withDefaults(
  defineProps<{
    tab: ContainerTab;
    session: ContainerSession;
    layout?: "desktop" | "flat";
    imageFilter: string | null;
    stateFilter: string | null;
    /**
     * The containers a network's or a volume's drawer named. Null is "no jump"; an empty list is
     * "the jump named nothing", which narrows the list to nothing rather than widening it.
     */
    idsFilter?: readonly string[] | null;
  }>(),
  { layout: "flat", idsFilter: null },
);

const desktop = computed(() => props.layout === "desktop");

const emit = defineEmits<{
  "clear-image-filter": [];
  "clear-state-filter": [];
  "clear-ids-filter": [];
  "filter-state": [state: string | null];
  /** The row's "clone" ask: the pane inspects the container and opens the wizard pre-filled from it. */
  clone: [container: ContainerSummary];
  /** The row's "monitor" ask: the pane opens the per-container charts over this container. */
  monitor: [container: ContainerSummary];
  /** The row's "upgrade" ask: the pane opens the upgrade transaction over this container. */
  upgrade: [container: ContainerSummary];
}>();

const { t } = useI18n();
const containers = useContainerStore();
const terminals = useTerminalsStore();
const { openMenu } = useContextMenu();
const { toast } = useToast();

const text = ref("");
const filterField = ref<HTMLInputElement | null>(null);

/**
 * Puts the filter back to showing every container, with the caret where the text was.
 */
function clearFilter(): void {
  text.value = "";
  filterField.value?.focus();
}
/**
 * Running only, by default: an engine that has been up for a while accumulates exited containers
 * nobody is going to look at, and they are what buries the ones that are alive.
 */
const runningOnly = ref(true);

const rows = computed(() =>
  filterContainers(props.session.containers, {
    text: text.value,
    runningOnly: runningOnly.value,
    state: props.stateFilter,
    image: props.imageFilter,
    ids: props.idsFilter,
  }),
);

/*
 * The memory column's numbers: one engine call answers for every container on the connection, so
 * the list samples it on a slow clock instead of asking per row. While the engine is not answering
 * (or between samples) the column quietly holds its last answer rather than flashing empty.
 */
const statsByContainer = ref<Record<string, ContainerStats>>({});
let statsTimer: ReturnType<typeof setInterval> | null = null;

async function sampleStats(): Promise<void> {
  // The connection may not be open yet (or any more); without it there is nothing to sample.
  const connection = props.session.connectionId;
  if (connection === null) {
    return;
  }
  try {
    const rows = await backend.containers.stats(connection);
    const map: Record<string, ContainerStats> = {};
    for (const row of rows) {
      map[row.id] = row;
      map[row.name] = row;
    }
    statsByContainer.value = map;
  } catch {
    // The engine hiccups or the connection drops; the column keeps what it had.
  }
}

function statsFor(container: ContainerSummary): ContainerStats | null {
  return statsByContainer.value[container.id] ?? statsByContainer.value[container.name] ?? null;
}

onMounted(() => {
  void sampleStats();
  statsTimer = setInterval(() => void sampleStats(), 10_000);
});

onBeforeUnmount(() => {
  if (statsTimer !== null) {
    clearInterval(statsTimer);
    statsTimer = null;
  }
});

const stateOptions = computed(() => {
  const states = new Set(props.session.containers.map((container) => container.state));
  return [
    { value: "", label: t("container.filters.allStates") },
    ...[...states].sort().map((state) => ({ value: state, label: state })),
  ];
});

function chooseState(state: string): void {
  emit("filter-state", state === "" ? null : state);
}

function translate(key: string, params?: Record<string, string>): string {
  return params ? t(key, params) : t(key);
}

/** How a state is drawn: a dot with the colour of the thing it says. The word stays the runtime's. */
function stateDotClass(state: string): string {
  switch (state) {
    case "running":
      return "bg-success";
    case "paused":
      return "bg-warning";
    case "dead":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/50";
  }
}

/**
 * The healthcheck verdict's tone, in the same family the state tags use. A word nobody named is
 * drawn neutral rather than guessed at a colour — the same fallback the state table keeps.
 */
function healthTone(health: string): WbTagTone {
  switch (health) {
    case "healthy":
      return "success";
    case "unhealthy":
      return "danger";
    case "starting":
      return "warning";
    default:
      return "neutral";
  }
}

/**
 * The healthcheck verdict's word. The three the engine reports are named; anything else stays the
 * engine's own word, untranslated rather than mistranslated.
 */
function healthLabel(health: string): string {
  const key = `container.healthCheck.${health}`;
  const translated = t(key);
  return translated === key ? health : translated;
}

// -- the columns the table draws -------------------------------------------------

/**
 * The container table's columns, and who decides which of them it keeps. The name, the image, the
 * state and the actions are the floor the rows are read by; the id, the memory, the ports and the
 * created-at are the columns a choice or a narrow window takes away (see `listColumns.ts` for the
 * whole rule). The tick column is the selection's, and no list is drawn without it.
 */
const CONTAINER_COLUMNS = [
  { id: "select", primary: true },
  { id: "name", primary: true },
  { id: "image", primary: true },
  { id: "id", primary: false },
  { id: "state", primary: true },
  { id: "memory", primary: false },
  { id: "ports", primary: false },
  { id: "created", primary: false },
  { id: "actions", primary: true },
] as const;

const narrow = useNarrowViewport();
const columnChoices = ref<ColumnChoices>(readColumnChoices("containers"));

function columnShown(id: string): boolean {
  const column = CONTAINER_COLUMNS.find((entry) => entry.id === id);
  return column !== undefined && isColumnShown(column, columnChoices.value, narrow.value);
}

const columnSpan = computed(() => shownColumnCount(CONTAINER_COLUMNS, columnChoices.value, narrow.value));

function columnLabel(id: string): string {
  return t(`container.col.${id}`);
}

/** One column's menu: hide the column it opened from, and the way back for everything trimmed. */
function openColumnsMenu(event: MouseEvent, hideId?: string): void {
  const entries: MenuEntry[] = [];
  if (hideId !== undefined) {
    entries.push({
      kind: "action",
      id: `column-hide-${hideId}`,
      labelKey: "container.columns.hideColumn",
      params: { column: columnLabel(hideId) },
      run: () => setColumn(hideId, "hidden"),
    });
    entries.push({ kind: "separator", id: "column-separator" });
  }
  for (const column of CONTAINER_COLUMNS) {
    if (column.primary) {
      continue;
    }
    entries.push({
      kind: "action",
      id: `column-${column.id}`,
      labelKey: `container.col.${column.id}`,
      checked: isColumnShown(column, columnChoices.value, narrow.value),
      run: () => setColumn(column.id, columnShown(column.id) ? "hidden" : "shown"),
    });
  }
  openMenu(event, { key: "container.columns.menu" }, entries);
}

function setColumn(id: string, choice: "shown" | "hidden"): void {
  columnChoices.value = { ...columnChoices.value, [id]: choice };
  writeColumnChoices("containers", columnChoices.value);
}

// -- drawers and dialogs -----------------------------------------------------

const drawerMode = ref<"detail" | "logs" | null>(null);
const drawerTarget = ref<ContainerSummary | null>(null);
const creating = ref(false);
const committing = ref<ContainerSummary | null>(null);
/** The container whose inspect the run→compose dialog is reading. */
const converting = ref<ContainerSummary | null>(null);
const renaming = ref<ContainerSummary | null>(null);
const renameText = ref("");
const renameProblem = ref<string | null>(null);
const renameBusy = ref(false);
const confirming = ref<{ kind: "stop" | "restart" | "remove"; container: ContainerSummary } | null>(null);

/**
 * The writes in flight, named on the rows they are working on. The desktop's row says what it is
 * waiting for — starting, stopping, removing — instead of a spinner that could mean anything. A
 * map rather than a single slot, because a batch has several rows waiting at once and each of
 * them is owed its own word.
 */
const pendingActions = ref(new Map<string, (typeof CONTAINER_LOADING_KEYS)[ContainerActionName]>());

function setPending(containerId: string, key: (typeof CONTAINER_LOADING_KEYS)[ContainerActionName]): void {
  pendingActions.value.set(containerId, key);
}

function clearPending(containerId: string): void {
  pendingActions.value.delete(containerId);
}

/** The loading words for a row's write in flight, in the desktop's own phrasing. */
function loadingText(containerId: string): string | null {
  const key = pendingActions.value.get(containerId);
  return key === undefined ? null : t(key);
}

function openDetail(container: ContainerSummary): void {
  drawerTarget.value = container;
  drawerMode.value = "detail";
}

function openLogs(container: ContainerSummary): void {
  drawerTarget.value = container;
  drawerMode.value = "logs";
}

function closeDrawer(): void {
  drawerMode.value = null;
  drawerTarget.value = null;
}

function closeCommit(): void {
  committing.value = null;
}

function closeRename(): void {
  renaming.value = null;
}

// -- exec --------------------------------------------------------------------

async function openShell(container: ContainerSummary): Promise<void> {
  try {
    const handle = await containers.exec(props.tab.id, container.id);
    if (handle === null) {
      return;
    }
    // An ordinary terminal from here on: resize, write and close all go through its handle, so the
    // term pane needs no second code path for a shell that runs inside a container.
    terminals.openHandle({ ...props.tab.session, name: container.name }, handle);
  } catch (error) {
    containers.reportError(props.tab.id, error, "container_exec_open");
  }
}

/**
 * Opens the container's files in a tab of their own.
 *
 * The tab is the engine's, not the container's: it browses through the connection this workspace
 * already holds, so a container has to be running for there to be a file system to list — the
 * button says so rather than failing after the click.
 */
async function openFiles(container: ContainerSummary): Promise<void> {
  const connectionId = props.session.connectionId;
  if (connectionId === null) {
    return;
  }
  await terminals.openContainerFiles(props.tab.session, connectionId, container.id, container.name, props.tab.id);
}

// -- actions ------------------------------------------------------------------

/** Whether the row can be acted on at all; a fresh list is the only way to find out about the rest. */
function runAction(container: ContainerSummary, name: "start" | "stop" | "restart" | "remove"): void {
  if (name === "start") {
    void perform(CONTAINER_ACTIONS.start, container, false);
    return;
  }
  if (name === "stop") {
    confirming.value = { kind: "stop", container };
    return;
  }
  if (name === "restart") {
    confirming.value = { kind: "restart", container };
    return;
  }
  confirming.value = { kind: "remove", container };
}

/**
 * Carries out what the confirmation was about.
 *
 * Stopping and removing are the two the policy matrix calls destructive, so they travel with
 * `acknowledged` — the person answered the question. Restart is merely a change of state and does
 * not need the flag; it is still asked about, because it ends running processes.
 */
async function perform(
  name: (typeof CONTAINER_ACTIONS)[keyof typeof CONTAINER_ACTIONS],
  container: ContainerSummary,
  acknowledged: boolean,
): Promise<void> {
  setPending(container.id, CONTAINER_LOADING_KEYS[name]);
  try {
    await containers.action(props.tab.id, container.id, name, acknowledged);
  } catch {
    // The store kept the envelope and the pane's banner is showing it; nothing more to say here.
  } finally {
    clearPending(container.id);
  }
}

const confirmTitle = computed(() => {
  const pending = confirming.value;
  if (!pending) {
    return "";
  }
  switch (pending.kind) {
    case "stop":
      return t("container.confirm.stop", { name: pending.container.name });
    case "restart":
      return t("container.confirm.restart", { name: pending.container.name });
    case "remove":
      return t("container.confirm.remove", { name: pending.container.name });
  }
});

const confirmMessage = computed(() => {
  const pending = confirming.value;
  if (!pending) {
    return "";
  }
  switch (pending.kind) {
    case "stop":
      return t("container.confirm.stopMessage");
    case "restart":
      return t("container.confirm.restartMessage");
    case "remove":
      // The desktop window states the consequence the reference Docker manager states plainly:
      // the data inside goes with the container. The flat layout keeps its own sentence.
      return desktop.value
        ? `${t("container.confirm.removeMessage")} ${t("container.confirm.dataLoss")}`
        : t("container.confirm.removeMessage");
  }
});

const confirmLabel = computed(() => {
  const pending = confirming.value;
  if (!pending) {
    return "";
  }
  switch (pending.kind) {
    case "stop":
      return t("container.action.stopVerb");
    case "restart":
      return t("container.action.restart");
    case "remove":
      return t("container.action.removeVerb");
  }
});

async function confirmAction(): Promise<void> {
  const pending = confirming.value;
  if (!pending) {
    return;
  }
  confirming.value = null;
  if (pending.kind === "stop") {
    await perform(CONTAINER_ACTIONS.stop, pending.container, true);
    return;
  }
  if (pending.kind === "restart") {
    await perform(CONTAINER_ACTIONS.restart, pending.container, false);
    return;
  }
  await perform(CONTAINER_ACTIONS.remove, pending.container, true);
}

// -- multi-select and batch actions ---------------------------------------------

/**
 * The rows the person has ticked, by container id.
 *
 * Only rows on screen carry a checkbox — the select-all answers for exactly those — but a tick
 * survives a refresh: a re-read that lands mid-choice must not wipe the choice, and a container
 * that left the list while ticked is reported as such when the batch runs, not dropped silently.
 */
const selectedIds = ref(new Set<string>());

const selectedCount = computed(() => selectedIds.value.size);

const allVisibleSelected = computed(
  () => rows.value.length > 0 && rows.value.every((container) => selectedIds.value.has(container.id)),
);

function onRowCheck(container: ContainerSummary, event: Event): void {
  const checked = (event.target as HTMLInputElement | null)?.checked === true;
  const next = new Set(selectedIds.value);
  if (checked) {
    next.add(container.id);
  } else {
    next.delete(container.id);
  }
  selectedIds.value = next;
}

function toggleSelectAll(): void {
  const next = new Set(selectedIds.value);
  if (allVisibleSelected.value) {
    for (const container of rows.value) {
      next.delete(container.id);
    }
  } else {
    for (const container of rows.value) {
      next.add(container.id);
    }
  }
  selectedIds.value = next;
}

function clearSelection(): void {
  selectedIds.value = new Set();
}

/**
 * How many rows one batch keeps in flight at once. A daemon answers one write at a time faster
 * than four would queue them, but four is where a hundred-row sweep stops crawling; the store's
 * per-container in-flight dedup makes the overlap safe.
 */
const BATCH_CONCURRENCY = 4;

const batchBusy = ref(false);
/** The destructive batch that is being asked about, or null while none is. */
const batchConfirming = ref<"stop" | "remove" | null>(null);

/** One container's answer inside a batch, kept apart for the summary. */
interface BatchItemResult {
  readonly name: string;
  readonly ok: boolean;
  readonly alreadySatisfied: boolean;
  readonly message: string;
}

function beginBatch(name: "start" | "stop" | "remove"): void {
  if (batchBusy.value || selectedCount.value === 0) {
    return;
  }
  if (name === "start") {
    // Starting is not destructive: nothing is asked about, the batch just runs.
    void runBatch(CONTAINER_ACTIONS.start);
    return;
  }
  batchConfirming.value = name;
}

/**
 * Runs one action over the whole selection, a few rows at a time.
 *
 * The gate stays per-batch, not per-row: the destructive verbs are asked about once, with the
 * consequence said for the lot, and each answer the engine gives is sorted into the summary —
 * `done`, `alreadySatisfied` (a race the engine settled first, still a success) or a refusal.
 * The toast is where the summary lives because a finished batch leaves no other trace: rows
 * change state under the person's eyes and the list re-reads itself.
 */
async function runBatch(name: ContainerActionName): Promise<void> {
  batchConfirming.value = null;
  if (batchBusy.value || selectedCount.value === 0) {
    return;
  }
  const acknowledged = name !== CONTAINER_ACTIONS.start;
  batchBusy.value = true;
  const results = await runLimited([...selectedIds.value], BATCH_CONCURRENCY, async (id): Promise<BatchItemResult> => {
    const container = props.session.containers.find((entry) => entry.id === id);
    if (container === undefined) {
      return { name: shortId(id), ok: false, alreadySatisfied: false, message: t("container.batch.gone") };
    }
    try {
      setPending(container.id, CONTAINER_LOADING_KEYS[name]);
      const outcome = await containers.action(props.tab.id, container.id, name, acknowledged);
      return { name: container.name, ok: true, alreadySatisfied: outcome === "alreadySatisfied", message: "" };
    } catch (error) {
      return {
        name: container.name,
        ok: false,
        alreadySatisfied: false,
        message: describeShellError(translate, asShellError(error, "container_action")).message,
      };
    } finally {
      clearPending(container.id);
    }
  });
  batchBusy.value = false;
  clearSelection();
  summarizeBatch(results);
}

/** Says the batch's outcome in one line, with the first ten refusals named after it. */
function summarizeBatch(results: BatchItemResult[]): void {
  const succeeded = results.filter((result) => result.ok);
  const already = succeeded.filter((result) => result.alreadySatisfied).length;
  const failed = results.filter((result) => !result.ok);
  const head =
    t("container.batch.summary", { ok: String(succeeded.length), failed: String(failed.length) }) +
    (already > 0 ? ` ${t("container.batch.already", { count: String(already) })}` : "");
  const lines = failed
    .slice(0, 10)
    .map((result) => t("container.batch.failureLine", { name: result.name, message: result.message }));
  toast([head, ...lines].join("\n"), failed.length > 0 ? "failure" : "result");
}

const batchConfirmTitle = computed(() =>
  batchConfirming.value === "stop"
    ? t("container.batch.stopTitle", { count: String(selectedCount.value) })
    : t("container.batch.removeTitle", { count: String(selectedCount.value) }),
);

const batchConfirmMessage = computed(() =>
  batchConfirming.value === "stop"
    ? t("container.batch.stopMessage", { count: String(selectedCount.value) })
    : t("container.batch.removeMessage", { count: String(selectedCount.value) }),
);

const batchConfirmLabel = computed(() =>
  batchConfirming.value === "stop" ? t("container.action.stopVerb") : t("container.action.removeVerb"),
);

async function confirmBatch(): Promise<void> {
  const kind = batchConfirming.value;
  if (kind === null) {
    return;
  }
  await runBatch(kind === "stop" ? CONTAINER_ACTIONS.stop : CONTAINER_ACTIONS.remove);
}

// -- rename -------------------------------------------------------------------

function startRename(container: ContainerSummary): void {
  renaming.value = container;
  renameText.value = container.name;
  renameProblem.value = null;
}

async function submitRename(): Promise<void> {
  const target = renaming.value;
  const name = renameText.value.trim();
  if (!target || renameBusy.value) {
    return;
  }
  if (name === "") {
    renameProblem.value = t("container.rename.required");
    return;
  }
  if (name === target.name) {
    renaming.value = null;
    return;
  }
  renameBusy.value = true;
  try {
    await containers.rename(props.tab.id, target.id, name);
    renaming.value = null;
  } catch (error) {
    renameProblem.value = describeShellError(translate, asShellError(error, "container_rename")).message;
  } finally {
    renameBusy.value = false;
  }
}

// -- the row's menu -------------------------------------------------------------

function openRowMenu(event: MouseEvent, container: ContainerSummary): void {
  const runtime = props.session.runtime;
  const entries: MenuEntry[] = [];

  // The desktop gathers the row's whole vocabulary under this menu — start or stop first, then the
  // ways into the container. The flat layout keeps those on the row itself and the menu for the
  // rest, exactly as it has always offered them.
  if (desktop.value) {
    entries.push(
      container.state === "running"
        ? {
            kind: "action",
            id: "stop",
            labelKey: "container.action.stop",
            params: { name: container.name },
            icon: Square,
            run: () => runAction(container, "stop"),
          }
        : {
            kind: "action",
            id: "start",
            labelKey: "container.action.start",
            params: { name: container.name },
            icon: Play,
            run: () => runAction(container, "start"),
          },
      {
        kind: "action",
        id: "exec",
        labelKey: "container.action.exec",
        params: { name: container.name },
        icon: SquareTerminal,
        disabled: container.state !== "running",
        run: () => void openShell(container),
      },
      {
        kind: "action",
        id: "logs",
        labelKey: "container.action.logs",
        params: { name: container.name },
        icon: ScrollText,
        run: () => openLogs(container),
      },
      {
        kind: "action",
        id: "monitor",
        labelKey: "container.action.monitor",
        params: { name: container.name },
        icon: Activity,
        disabled: container.state !== "running",
        run: () => emit("monitor", container),
      },
      {
        kind: "action",
        id: "files",
        labelKey: "container.action.files",
        params: { name: container.name },
        icon: FolderOpen,
        disabled: container.state !== "running",
        run: () => void openFiles(container),
      },
    );
  }

  if (supportsRestart(runtime)) {
    entries.push({
      kind: "action",
      id: "restart",
      labelKey: "container.action.restart",
      icon: RotateCw,
      run: () => runAction(container, "restart"),
    });
  }
  if (supportsRename(runtime)) {
    entries.push({
      kind: "action",
      id: "rename",
      labelKey: "container.action.rename",
      icon: Pencil,
      run: () => startRename(container),
    });
  }
  if (supportsCommit(runtime)) {
    entries.push({
      kind: "action",
      id: "commit",
      labelKey: "container.action.commit",
      icon: Camera,
      run: () => {
        committing.value = container;
      },
    });
  }
  // The clone ask: the pane answers it by inspecting this container and opening the create wizard
  // pre-filled from what it finds — the default not started, the way the reference manager copies.
  entries.push({
    kind: "action",
    id: "clone",
    labelKey: "container.action.clone",
    icon: Copy,
    run: () => emit("clone", container),
  });
  // The run→compose ask: the dialog inspects the container and turns its parameters into a Compose
  // service snippet, reading only — what the inspect could not express is listed, not dropped.
  entries.push({
    kind: "action",
    id: "compose",
    labelKey: "container.action.compose",
    params: { name: container.name },
    icon: Blocks,
    run: () => {
      converting.value = container;
    },
  });
  // The upgrade ask: the pane inspects the container, asks the registry whether the image's tag
  // moved, and walks the pull→stop→remove→create→start transaction behind its own confirm. The
  // row only offers it; the dialog is where the consequences are said and the gate is answered.
  entries.push({
    kind: "action",
    id: "upgrade",
    labelKey: "container.action.upgrade",
    params: { name: container.name },
    icon: ArrowUpCircle,
    run: () => emit("upgrade", container),
  });
  entries.push({
    kind: "action",
    id: "remove",
    labelKey: "container.action.remove",
    icon: Trash2,
    danger: true,
    run: () => runAction(container, "remove"),
  });

  openMenu(event, { key: "container.action.menu", params: { name: container.name } }, entries);
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <!--
      The flat workspace's toolbar exactly as it has always been drawn. The desktop window's is the
      reference's page head: the page's name bold, the 300px search — which is why the input's
      classes are the layout's choice.
    -->
    <div class="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-2.5 py-1.5">
      <h2 v-if="desktop" class="shrink-0 text-lg font-bold leading-none" :aria-label="t('container.rail.containers')">
        {{ t("container.rail.containers") }}
      </h2>
      <div class="relative flex items-center">
        <input
          ref="filterField"
          v-model="text"
          type="text"
          spellcheck="false"
          :class="
            desktop
              ? 'h-7 w-[300px] rounded-sm border border-border bg-background pr-7 pl-2.5 text-xs focus:outline-none'
              : 'h-6 w-52 rounded-md border border-border bg-background pr-7 pl-2 text-[11px] focus:outline-none'
          "
          :placeholder="t('container.filters.text')"
          :aria-label="t('container.filters.text')"
        />
        <button
          v-if="text !== ''"
          type="button"
          class="absolute top-1/2 right-1 grid size-5 -translate-y-1/2 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          :title="t('container.filters.clear')"
          :aria-label="t('container.filters.clear')"
          @click="clearFilter()"
        >
          <X :size="11" />
        </button>
      </div>

      <label class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <input v-model="runningOnly" type="checkbox" class="size-3 accent-[var(--primary)]" />
        {{ t("container.filters.runningOnly") }}
      </label>

      <Select
        :model-value="props.stateFilter ?? ''"
        :options="stateOptions"
        size="compact"
        class="w-28"
        :aria-label="t('container.filters.state')"
        @update:model-value="chooseState"
      />

      <span
        v-if="props.imageFilter"
        class="flex max-w-56 items-center gap-1 rounded-sm border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground"
      >
        <span class="truncate">{{ t("container.filters.image", { name: props.imageFilter }) }}</span>
        <button
          type="button"
          class="grid size-4 shrink-0 place-items-center rounded-sm hover:bg-accent hover:text-foreground"
          :title="t('container.filters.clearImage')"
          :aria-label="t('container.filters.clearImage')"
          @click="emit('clear-image-filter')"
        >
          <X :size="10" />
        </button>
      </span>

      <span
        v-if="props.stateFilter"
        class="flex items-center gap-1 rounded-sm border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground"
      >
        <span class="truncate">{{ t("container.filters.stateValue", { name: props.stateFilter }) }}</span>
        <button
          type="button"
          class="grid size-4 shrink-0 place-items-center rounded-sm hover:bg-accent hover:text-foreground"
          :title="t('container.filters.clearState')"
          :aria-label="t('container.filters.clearState')"
          @click="emit('clear-state-filter')"
        >
          <X :size="10" />
        </button>
      </span>

      <span
        v-if="props.idsFilter"
        class="flex items-center gap-1 rounded-sm border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground"
        data-container-ids-filter
      >
        <span class="truncate">{{ t("container.filters.ids", { count: String(props.idsFilter.length) }) }}</span>
        <button
          type="button"
          class="grid size-4 shrink-0 place-items-center rounded-sm hover:bg-accent hover:text-foreground"
          :title="t('container.filters.clearIds')"
          :aria-label="t('container.filters.clearIds')"
          @click="emit('clear-ids-filter')"
        >
          <X :size="10" />
        </button>
      </span>

      <div class="min-w-0 flex-1"></div>

      <!--
        The batch bar, both layouts: what is ticked, and the three verbs a ticked list is for.
        Starting just runs; stopping and removing ask once, together, and the answers are what
        carries `acknowledged` for every row the batch touches.
      -->
      <span v-if="selectedCount > 0" data-container-batch-bar class="flex flex-wrap items-center gap-1.5">
        <span class="text-[11px] text-muted-foreground" data-container-batch-count>
          {{ t("container.batch.selected", { count: String(selectedCount) }) }}
        </span>
        <button
          type="button"
          data-container-batch-start
          class="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
          :disabled="batchBusy"
          @click="beginBatch('start')"
        >
          {{ t("container.batch.start") }}
        </button>
        <button
          type="button"
          data-container-batch-stop
          class="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
          :disabled="batchBusy"
          @click="beginBatch('stop')"
        >
          {{ t("container.batch.stop") }}
        </button>
        <button
          type="button"
          data-container-batch-remove
          class="flex items-center gap-1 rounded-md border border-destructive/40 px-2 py-1 text-[11px] text-destructive transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-60"
          :disabled="batchBusy"
          @click="beginBatch('remove')"
        >
          {{ t("container.batch.remove") }}
        </button>
        <button
          type="button"
          data-container-batch-clear
          class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          :title="t('container.batch.clear')"
          :aria-label="t('container.batch.clear')"
          :disabled="batchBusy"
          @click="clearSelection()"
        >
          <X :size="11" />
        </button>
      </span>

      <!--
        The desktop layout's create entry arrives through `toolbar-end` (the pane's wizard); the
        flat workspace keeps its own dialog, which is the only create it has ever had.
      -->
      <button
        v-if="!desktop"
        type="button"
        class="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] transition-colors hover:bg-accent"
        @click="creating = true"
      >
        {{ t("container.create.title") }}
      </button>
      <slot name="toolbar-end"></slot>
      <button
        type="button"
        class="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        :title="t('container.columns.toolbar')"
        :aria-label="t('container.columns.toolbar')"
        data-container-columns
        @click="openColumnsMenu($event)"
      >
        <Columns3 :size="12" />
      </button>
      <button
        type="button"
        class="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        :title="t('container.refresh')"
        :aria-label="t('container.refresh')"
        @click="containers.refresh(props.tab.id)"
      >
        <RotateCw :size="12" />
      </button>
    </div>

    <div class="min-h-0 flex-1 overflow-auto px-3">
      <table
        :class="cn(TABLE.page.table, 'table-fixed')"
        :style="{ minWidth: '760px' }"
        :aria-label="t('container.rail.containers')"
      >
        <thead :class="TABLE.page.head">
          <tr :class="TABLE.page.headRow">
            <th class="w-[2rem]" :class="TABLE.page.headCell">
              <input
                type="checkbox"
                data-container-select-all
                class="size-3 accent-[var(--primary)]"
                :aria-label="t('container.select.all')"
                :checked="allVisibleSelected"
                @click.stop
                @change="toggleSelectAll()"
              />
            </th>
            <th class="w-[16%]" :class="TABLE.page.headCell">{{ t("container.col.name") }}</th>
            <th class="w-[22%]" :class="TABLE.page.headCell">{{ t("container.col.image") }}</th>
            <th v-if="columnShown('id')" class="w-[8%]" :class="TABLE.page.headCell">
              <span class="flex items-center gap-0.5">
                {{ t("container.col.id") }}
                <button
                  type="button"
                  class="grid size-4 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  :title="t('container.columns.menu')"
                  :aria-label="t('container.columns.menu')"
                  data-container-column="id"
                  @click="openColumnsMenu($event, 'id')"
                >
                  <Columns3 :size="10" />
                </button>
              </span>
            </th>
            <th class="w-[9%]" :class="TABLE.page.headCell">{{ t("container.col.state") }}</th>
            <th v-if="columnShown('memory')" class="w-[12%]" :class="TABLE.page.headCell">
              <span class="flex items-center gap-0.5">
                {{ t("container.col.memory") }}
                <button
                  type="button"
                  class="grid size-4 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  :title="t('container.columns.menu')"
                  :aria-label="t('container.columns.menu')"
                  data-container-column="memory"
                  @click="openColumnsMenu($event, 'memory')"
                >
                  <Columns3 :size="10" />
                </button>
              </span>
            </th>
            <th v-if="columnShown('ports')" class="w-[13%]" :class="TABLE.page.headCell">
              <span class="flex items-center gap-0.5">
                {{ t("container.col.ports") }}
                <button
                  type="button"
                  class="grid size-4 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  :title="t('container.columns.menu')"
                  :aria-label="t('container.columns.menu')"
                  data-container-column="ports"
                  @click="openColumnsMenu($event, 'ports')"
                >
                  <Columns3 :size="10" />
                </button>
              </span>
            </th>
            <th v-if="columnShown('created')" class="w-[11%]" :class="TABLE.page.headCell">
              <span class="flex items-center gap-0.5">
                {{ t("container.col.created") }}
                <button
                  type="button"
                  class="grid size-4 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  :title="t('container.columns.menu')"
                  :aria-label="t('container.columns.menu')"
                  data-container-column="created"
                  @click="openColumnsMenu($event, 'created')"
                >
                  <Columns3 :size="10" />
                </button>
              </span>
            </th>
            <th class="w-[10rem]" :class="TABLE.page.headCell">{{ t("container.col.actions") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="container in rows"
            :key="container.id"
            :class="cn(rowClass('page', { clickable: true, striped: desktop }))"
            @click="openDetail(container)"
          >
            <!-- The tick is the row's first cell; the click that chooses stays out of the click
                 that opens the container, which is why the cell stops the row's own handler. -->
            <td :class="TABLE.page.cell" @click.stop>
              <input
                type="checkbox"
                data-container-select
                class="size-3 accent-[var(--primary)]"
                :aria-label="t('container.select.row', { name: container.name })"
                :checked="selectedIds.has(container.id)"
                @change="onRowCheck(container, $event)"
              />
            </td>
            <td :class="TABLE.page.cell">
              <span class="block truncate" :title="container.name">{{ container.name }}</span>
            </td>
            <td :class="TABLE.page.cell">
              <span class="block truncate font-mono text-[11px]" :title="container.image">{{ container.image }}</span>
            </td>
            <td v-if="columnShown('id')" :class="TABLE.page.cell">
              <span class="block truncate font-mono text-[11px]" :title="container.id">{{
                shortId(container.id)
              }}</span>
            </td>
            <td :class="TABLE.page.cell">
              <!-- The desktop draws the state as the light-wash tag its colour names; the flat
                   table keeps the dot and the engine's own word. A container with a healthcheck
                   carries the verdict beside the state — only when the engine said one. -->
              <span v-if="desktop" class="flex items-center gap-1">
                <WbTag :tone="containerStateStyle(container.state).tone">
                  {{ containerStateLabel(container.state, (key) => t(key)) }}
                </WbTag>
                <WbTag v-if="container.health" :tone="healthTone(container.health)" data-container-health-badge>
                  {{ healthLabel(container.health) }}
                </WbTag>
              </span>
              <span v-else class="flex items-center gap-1.5">
                <span class="size-1.5 shrink-0 rounded-full" :class="stateDotClass(container.state)"></span>
                <span class="truncate">{{ container.state }}</span>
              </span>
            </td>
            <td v-if="columnShown('memory')" :class="TABLE.page.cell">
              <!-- The engine answers stats for the whole connection in one call; between samples
                   the column holds its last answer rather than flashing empty. The bar and the
                   number read together, the way the reference manager draws a memory share. -->
              <span v-if="statsFor(container)" class="flex items-center gap-1.5">
                <MiniBar :percent="statsFor(container)!.memoryPercent" class="w-16 shrink-0" />
                <span class="nums font-mono text-[11px] text-muted-foreground">
                  {{ statsFor(container)!.memoryPercent.toFixed(1) }}%
                </span>
              </span>
              <span v-else class="block text-[11px] text-muted-foreground">—</span>
            </td>
            <td v-if="columnShown('ports')" :class="TABLE.page.cell">
              <span class="block truncate font-mono text-[11px]" :title="container.ports">{{ container.ports }}</span>
            </td>
            <td v-if="columnShown('created')" :class="TABLE.page.cell">
              <span class="block truncate text-[11px] text-muted-foreground" :title="container.createdAt">
                {{ container.createdAt }}
              </span>
            </td>
            <td :class="TABLE.page.cell" @click.stop>
              <!--
                The desktop's row is waiting on a write: it says so, in the loading words, and the
                menu button steps aside while the engine works.
              -->
              <span
                v-if="desktop && loadingText(container.id) !== null"
                class="flex items-center gap-1 text-[11px] text-muted-foreground"
                data-container-row-loading
              >
                {{ loadingText(container.id) }}
              </span>
              <span v-else-if="desktop" class="flex items-center gap-0.5">
                <button
                  type="button"
                  class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-[color-mix(in_srgb,var(--workbench-on-picture)_6%,transparent)] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
                  :title="t('container.action.exec', { name: container.name })"
                  :aria-label="t('container.action.exec', { name: container.name })"
                  :disabled="container.state !== 'running'"
                  @click="openShell(container)"
                >
                  <SquareTerminal :size="12" />
                </button>
                <button
                  type="button"
                  class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-[color-mix(in_srgb,var(--workbench-on-picture)_6%,transparent)] hover:text-foreground"
                  :title="t('container.action.logs', { name: container.name })"
                  :aria-label="t('container.action.logs', { name: container.name })"
                  @click="openLogs(container)"
                >
                  <ScrollText :size="12" />
                </button>
                <button
                  type="button"
                  class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-[color-mix(in_srgb,var(--workbench-on-picture)_6%,transparent)] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
                  :title="t('container.action.files', { name: container.name })"
                  :aria-label="t('container.action.files', { name: container.name })"
                  :disabled="container.state !== 'running'"
                  @click="openFiles(container)"
                >
                  <FolderOpen :size="12" />
                </button>
                <button
                  v-if="container.state !== 'running'"
                  type="button"
                  class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-[color-mix(in_srgb,var(--workbench-on-picture)_6%,transparent)] hover:text-foreground"
                  :title="t('container.action.start', { name: container.name })"
                  :aria-label="t('container.action.start', { name: container.name })"
                  @click="runAction(container, 'start')"
                >
                  <Play :size="12" />
                </button>
                <button
                  v-else
                  type="button"
                  class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-[color-mix(in_srgb,var(--workbench-on-picture)_6%,transparent)] hover:text-foreground"
                  :title="t('container.action.stop', { name: container.name })"
                  :aria-label="t('container.action.stop', { name: container.name })"
                  @click="runAction(container, 'stop')"
                >
                  <Square :size="11" />
                </button>
                <button
                  type="button"
                  class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-[color-mix(in_srgb,var(--workbench-on-picture)_6%,transparent)] hover:text-foreground"
                  :title="t('container.action.more', { name: container.name })"
                  :aria-label="t('container.action.more', { name: container.name })"
                  @click="openRowMenu($event, container)"
                >
                  <Ellipsis :size="12" />
                </button>
              </span>
              <span v-else class="flex items-center gap-0.5">
                <button
                  type="button"
                  class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
                  :title="t('container.action.exec', { name: container.name })"
                  :aria-label="t('container.action.exec', { name: container.name })"
                  :disabled="container.state !== 'running'"
                  @click="openShell(container)"
                >
                  <SquareTerminal :size="12" />
                </button>
                <button
                  type="button"
                  class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  :title="t('container.action.logs', { name: container.name })"
                  :aria-label="t('container.action.logs', { name: container.name })"
                  @click="openLogs(container)"
                >
                  <ScrollText :size="12" />
                </button>
                <button
                  type="button"
                  class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
                  :title="t('container.action.files', { name: container.name })"
                  :aria-label="t('container.action.files', { name: container.name })"
                  :disabled="container.state !== 'running'"
                  @click="openFiles(container)"
                >
                  <FolderOpen :size="12" />
                </button>
                <button
                  v-if="container.state !== 'running'"
                  type="button"
                  class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  :title="t('container.action.start', { name: container.name })"
                  :aria-label="t('container.action.start', { name: container.name })"
                  @click="runAction(container, 'start')"
                >
                  <Play :size="12" />
                </button>
                <button
                  v-else
                  type="button"
                  class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  :title="t('container.action.stop', { name: container.name })"
                  :aria-label="t('container.action.stop', { name: container.name })"
                  @click="runAction(container, 'stop')"
                >
                  <Square :size="11" />
                </button>
                <button
                  type="button"
                  class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  :title="t('container.action.more', { name: container.name })"
                  :aria-label="t('container.action.more', { name: container.name })"
                  @click="openRowMenu($event, container)"
                >
                  <Ellipsis :size="12" />
                </button>
              </span>
            </td>
          </tr>
          <tr v-if="rows.length === 0">
            <td :colspan="columnSpan" :class="cn(TABLE.page.cell, TABLE.page.emptyCell)">
              <WbEmpty scenario="noData" size="sm" :description="t('container.filters.none')" class="mx-auto" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <ContainerDetailDrawer :mode="drawerMode" :tab-id="props.tab.id" :target="drawerTarget" @close="closeDrawer()" />

    <ContainerCreateDialog
      :open="creating"
      :tab-id="props.tab.id"
      :runtime="props.session.runtime"
      @update:open="creating = $event"
    />

    <ContainerCommitDialog
      :open="committing !== null"
      :tab-id="props.tab.id"
      :target="committing"
      @update:open="closeCommit"
    />

    <ComposeConvertDialog
      :open="converting !== null"
      :session="props.session"
      :target="converting"
      @update:open="converting = null"
    />

    <ContainerDialog
      :open="renaming !== null"
      :title="t('container.rename.title')"
      :description="t('container.rename.message', { name: renaming?.name ?? '' })"
      :busy="renameBusy"
      @update:open="closeRename"
    >
      <label class="flex flex-col gap-1">
        <span class="text-[11px] text-muted-foreground">{{ t("container.rename.label") }}</span>
        <input
          v-model="renameText"
          type="text"
          spellcheck="false"
          class="rounded-md border border-border bg-background px-2 py-1 font-mono text-xs focus:outline-none"
          @keydown.enter.prevent="submitRename()"
        />
      </label>
      <p v-if="renameProblem" class="mt-2 text-[11px] text-destructive">{{ renameProblem }}</p>
      <template #footer>
        <button
          type="button"
          class="rounded-md border border-border px-3 py-1.5 text-xs transition-colors hover:bg-accent"
          @click="renaming = null"
        >
          {{ t("common.action.cancel") }}
        </button>
        <button
          type="button"
          class="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
          :disabled="renameBusy"
          @click="submitRename()"
        >
          {{ renameBusy ? t("container.loadingActions.renaming") : t("container.rename.submit") }}
        </button>
      </template>
    </ContainerDialog>

    <ConfirmDialog
      :open="confirming !== null"
      :title="confirmTitle"
      :message="confirmMessage"
      :confirm-label="confirmLabel"
      danger
      @confirm="confirmAction()"
      @update:open="confirming = null"
    />

    <!--
      The batch's own gate, for the two destructive verbs: asked once for the whole selection, with
      the consequence said for the lot — one answer is what every row's `acknowledged` travels on.
    -->
    <ConfirmDialog
      :open="batchConfirming !== null"
      :title="batchConfirmTitle"
      :message="batchConfirmMessage"
      :confirm-label="batchConfirmLabel"
      danger
      @confirm="confirmBatch()"
      @update:open="batchConfirming = null"
    />
  </div>
</template>
