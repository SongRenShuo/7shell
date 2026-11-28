<script setup lang="ts">
/**
 * The machine's own details, as a panel inside the desktop.
 *
 * The monitor beside the workspace answers "how busy is this machine" with a sample every couple
 * of seconds. This is the slower, wider read underneath it: which services exist and what state
 * they are in, how the disks are carved up, who can log in, how the network is addressed, and what
 * the journal has said lately. All five are fixed read-only commands with nothing anybody typed —
 * the same rule the monitor's four constants live by.
 *
 * Three decisions are worth knowing:
 *
 * 1. **One read on open, then a refresh somebody asks for.** Nothing here is a live meter, and a
 *    panel that re-read five remote commands on a clock would be a cost paid by the machine for a
 *    page that is mostly not being looked at. The first read draws the shape the content will
 *    take — a skeleton, and only then — because a structure that is known before its data is the
 *    one case a skeleton is honest about.
 * 2. **A section the host could not answer is empty with a sentence, never a zero.** A container
 *    without systemd has no services and no journal; saying so is the honest reading.
 * 3. **The journal can be asked for more, and asks once each time.** It is a tail of fixed size,
 *    and the button that grows it is a person's decision rather than a stream.
 *
 * The services section opens onto a summary — how many units run, how many failed, how many are
 * neither — with the failed count the one that acts, narrowing the table to the failures. Two
 * further narrowings sit under it: a count of the units that are not running, which is the other
 * subset worth a press, and a keyword field over the unit's name and description. The three
 * compose rather than replace one another, and all of them filter locally — the overview already
 * carried every unit, so a search box that ran `systemctl` per keystroke would be a command per
 * letter on somebody's server. The
 * machine's own facts (distribution, kernel, uptime, timezone) draw on a line of their own under
 * the tabs and wrap rather than truncate: a timezone cut at the margin is a fact the panel was
 * showing and hiding at once.
 */
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  Boxes,
  CalendarClock,
  HardDrive,
  History,
  Network,
  RefreshCw,
  ScrollText,
  Search,
  Users,
  X,
} from "@lucide/vue";

import { describeShellError } from "@/i18n/errors";
import { useToast } from "@/composables/useToast";
import RingGauge from "@/components/charts/RingGauge.vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import { backend } from "@/lib/backend/api";
import { asShellError, type ShellError } from "@/lib/backend/errors";
import { formatSize } from "@/lib/files/format";
import { TABLE, rowClass } from "@/lib/table";
import { cn } from "@/lib/utils";
import { useNotificationsStore } from "@/stores/notifications";
import type { DiskUsage } from "@/types/monitor";
import type { DiskDevice, JournalTail, ServiceEntry, SystemOverview } from "@/types/sysinfo";

const props = defineProps<{
  /** The session a policy decision about a service names. */
  sessionId: string;
  /** The SSH connection the reads ride on — the desktop tab's own, as every file surface does. */
  handle: string;
  /** Whether the panel is the one on screen; a hidden panel does not re-read. */
  active: boolean;
  /**
   * Whether the panel is drawn inside a desktop window.
   *
   * A window already carries a title bar with its own close button, so the panel leaves its name
   * and its cross out and keeps only the refresh: two titles stacked on one another is the one
   * thing a frame and its content must not both draw.
   */
  embedded?: boolean;
}>();

const emit = defineEmits<{ close: [] }>();

type Section = "services" | "disks" | "accounts" | "network" | "crontab" | "logins" | "journal";

const { t } = useI18n();

const section = ref<Section>("services");
const overview = ref<SystemOverview | null>(null);
const journal = ref<JournalTail | null>(null);
const reading = ref(false);
const { toast } = useToast();
const notifications = useNotificationsStore();
const busyUnit = ref<string | null>(null);

/**
 * The stop question, which is the one verb the panel asks about.
 *
 * The other verbs are sent with no acknowledgement: under the default matrix they are `Caution`
 * and simply run, and where a group or host layer raises an `Ask`, the shell refuses with the rule
 * named rather than the panel answering the question behind the person's back. Interrupting a
 * service is the one the panel asks in its own words first, so its answer travels with the call.
 */
const askingStop = ref<{ unit: string } | null>(null);
const failure = ref<ShellError | null>(null);
const journalLines = ref(200);

/**
 * The journal's two narrowings, and the keyword that narrows what they returned.
 *
 * The first two go to the host: `journalctl` can filter by unit and by level, and letting it do
 * that is both cheaper and more honest than reading the whole journal and hiding most of it here —
 * a 500-line tail that was narrowed on the far side is 500 relevant lines rather than the handful
 * that survived a local filter. The keyword is the opposite case: it is free text over messages, it
 * changes per keystroke, and a command per keystroke on somebody's server is exactly what the
 * panel's rule against typed values in commands exists to prevent. So it filters the lines already
 * held, and the field says so.
 *
 * Both narrowings are judged on the far side before the command is built. A unit name outside the
 * whitelist and a level outside the fixed set come back refused, and the refusal is drawn where
 * every other read failure is.
 */
const journalUnit = ref("");
const journalPriority = ref("");
const journalKeyword = ref("");

/** The levels the panel offers, which is the set the far side accepts. */
const JOURNAL_PRIORITIES = ["err", "warn", "info", "debug"] as const;
const journalLevels = computed(() =>
  JOURNAL_PRIORITIES.map((level) => ({ value: level, label: t(`workbench.system.journal.levels.${level}`) })),
);

/** What the tail draws: the host's narrowing, then the keyword over the lines it returned. */
const shownJournalLines = computed(() => {
  const lines = journal.value?.lines ?? [];
  const wanted = journalKeyword.value.trim().toLowerCase();
  if (wanted === "") {
    return lines;
  }
  return lines.filter(
    (line) => line.message.toLowerCase().includes(wanted) || line.unit.toLowerCase().includes(wanted),
  );
});

/**
 * Asks again with whatever narrowings are set. Each change is one read rather than a read per
 * keystroke, which is what the two dropdowns are: a closed set has no intermediate values.
 */
function rejournal(): void {
  void readJournal();
}

const sections = computed(() => [
  { id: "services" as const, label: t("workbench.system.sections.services"), icon: Boxes },
  { id: "disks" as const, label: t("workbench.system.sections.disks"), icon: HardDrive },
  { id: "accounts" as const, label: t("workbench.system.sections.accounts"), icon: Users },
  { id: "network" as const, label: t("workbench.system.sections.network"), icon: Network },
  { id: "crontab" as const, label: t("workbench.system.sections.crontab"), icon: CalendarClock },
  { id: "logins" as const, label: t("workbench.system.sections.logins"), icon: History },
  { id: "journal" as const, label: t("workbench.system.sections.journal"), icon: ScrollText },
]);

const readable = computed(() => (failure.value ? describeShellError(t, failure.value).message : null));

/** What the header says about the machine, from the overview's own four scalars. */
const facts = computed(() => {
  const o = overview.value;
  if (!o) {
    return [];
  }
  const rows: { label: string; value: string }[] = [];
  if (o.distribution) rows.push({ label: t("workbench.system.facts.distribution"), value: o.distribution });
  if (o.kernel) rows.push({ label: t("workbench.system.facts.kernel"), value: o.kernel });
  rows.push({ label: t("workbench.system.facts.uptime"), value: uptime(o.uptimeSeconds) });
  if (o.timezone) rows.push({ label: t("workbench.system.facts.timezone"), value: o.timezone });
  return rows;
});

function uptime(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return t("workbench.system.uptime.days", { days, hours });
  if (hours > 0) return t("workbench.system.uptime.hours", { hours, minutes });
  return t("workbench.system.uptime.minutes", { minutes });
}

/** A device and its partitions, flattened for the table, in the host's own order. */
function flatten(devices: readonly DiskDevice[] | undefined, depth = 0): { device: DiskDevice; depth: number }[] {
  const rows: { device: DiskDevice; depth: number }[] = [];
  for (const device of devices ?? []) {
    rows.push({ device, depth });
    // A leaf device carries no `children` key at all rather than an empty list.
    rows.push(...flatten(device.children, depth + 1));
  }
  return rows;
}

const diskRows = computed(() => flatten(overview.value?.disks ?? []));

/** Services worth reading first: failed ones, then the ones running. */
const services = computed(() => {
  const list = overview.value?.services ?? [];
  return [...list].sort((left, right) => {
    const rank = (service: { active: string }) =>
      service.active === "failed" ? 0 : service.active === "active" ? 1 : 2;
    return rank(left) - rank(right) || left.name.localeCompare(right.name);
  });
});

/**
 * The summary a first screen reads instead of the whole table: how many units are running, how
 * many failed, how many are in neither state. The failed count is the one that can act — pressing
 * it narrows the table to the failures, which is the only subset worth a click.
 */
const servicesRunning = computed(() => services.value.filter((service) => service.active === "active").length);
const servicesFailed = computed(() => services.value.filter((service) => service.active === "failed").length);
const servicesInactive = computed(() => services.value.length - servicesRunning.value - servicesFailed.value);

const failedOnly = ref(false);

/** The filter stands only while there is something to narrow to: a refresh that clears every
 * failure widens the table back rather than drawing an empty room behind a pressed button. */
const failedFilterOn = computed(() => failedOnly.value && servicesFailed.value > 0);

/**
 * The other subset worth a press: the units that are not running.
 *
 * It is not the same question as the failures — a failed unit is not running, but so is one that
 * was stopped on purpose, and "what is not up right now" is what a person asks while looking for
 * the thing they expected to be up. Like the failed count, it only stands while there is
 * something in it.
 */
const notRunningOnly = ref(false);
const servicesNotRunning = computed(() => services.value.length - servicesRunning.value);
const notRunningFilterOn = computed(() => notRunningOnly.value && servicesNotRunning.value > 0);

/**
 * The filter field, over the unit's name and its description.
 *
 * Filtered here rather than on the host: the overview already carried every unit, and a search
 * box that ran `systemctl` again for every keystroke would be a command per letter on somebody's
 * server. Case and surrounding space are ignored because neither is something a person means to
 * type.
 */
const search = ref("");
const needle = computed(() => search.value.trim().toLowerCase());

function matchesSearch(service: ServiceEntry): boolean {
  const wanted = needle.value;
  if (wanted === "") {
    return true;
  }
  return service.name.toLowerCase().includes(wanted) || (service.description ?? "").toLowerCase().includes(wanted);
}

/**
 * What the table draws: the three narrowings, combined.
 *
 * They compose rather than replace one another — "failed" and "not running" happen to overlap,
 * while a keyword narrows either of them further — because a person who pressed a filter and then
 * typed is asking about the intersection, and a filter that silently dropped the other one would
 * be showing rows they had already said no to.
 */
const shownServices = computed(() =>
  services.value.filter(
    (service) =>
      (!failedFilterOn.value || service.active === "failed") &&
      (!notRunningFilterOn.value || service.active !== "active") &&
      matchesSearch(service),
  ),
);

/** Whether anything is narrowing the table at all, which decides whether the count line is drawn. */
const servicesFiltered = computed(() => failedFilterOn.value || notRunningFilterOn.value || needle.value !== "");

function toggleFailedFilter(): void {
  failedOnly.value = !failedOnly.value;
}

function toggleNotRunningFilter(): void {
  notRunningOnly.value = !notRunningOnly.value;
}

function clearSearch(): void {
  search.value = "";
}

/**
 * The row's status light, in the shape-and-colour pair the desktop's lists share: a hollow dot is
 * a unit that is not running, a filled one is — and the fill's tone says whether that is fine.
 * The word beside it already says the state; the dot is for the scan down the column.
 */
function lightFor(service: ServiceEntry): string {
  if (service.active === "failed") {
    return "bg-destructive";
  }
  if (service.active === "active") {
    return "bg-success";
  }
  return "border border-muted-foreground/60";
}

const accounts = computed(() => {
  const list = overview.value?.accounts ?? [];
  return [...list].sort((left, right) => left.uid - right.uid);
});

/**
 * The boot states a person may flip.
 *
 * `enabled` and `disabled` are the two the unit file says about a choice somebody made. `static`,
 * `masked`, `alias`, `indirect`, `generated` and the rest describe how systemd got the unit, not
 * what a switch could change: there is no unit file to enable, or enabling it is refused by the
 * host. The column says the state for those and offers no switch, because a switch that cannot
 * move is a lie about the unit.
 */
const BOOT_TOGGLEABLE = new Set(["enabled", "disabled"]);

function canToggleBoot(service: ServiceEntry): boolean {
  return service.enabled !== undefined && BOOT_TOGGLEABLE.has(service.enabled);
}

function bootOn(service: ServiceEntry): boolean {
  return service.enabled === "enabled";
}

/**
 * The mounts worth a ring: the root file system and real devices.
 *
 * `df` lists tmpfs, `overlay` layers and container roots as mounts, and on a machine running a
 * container runtime that is a dozen rings with the same numbers — noise around the two that mean
 * something. The wire still carries every row; this is only what the page draws.
 */
const ringMounts = computed<DiskUsage[]>(() =>
  (overview.value?.mounts ?? []).filter((mount) => mount.mountPoint === "/" || mount.filesystem.startsWith("/dev/")),
);

function usedPercent(mount: DiskUsage): number {
  if (mount.sizeBytes === 0) {
    return 0;
  }
  const used = mount.sizeBytes - Math.min(mount.availableBytes, mount.sizeBytes);
  return Math.round((used / mount.sizeBytes) * 100);
}

/**
 * One verb on one unit. The acknowledgement is only for the verb the panel asked about — sending
 * `true` for the rest would answer a layer-raised `Ask` nobody saw, so those go unacknowledged
 * and the shell's refusal names the rule where a stricter matrix wants a question.
 */
async function act(unit: string, verb: "start" | "restart" | "stop" | "enable" | "disable"): Promise<void> {
  if (verb === "stop") {
    askingStop.value = { unit };
    return;
  }
  await issue(unit, verb, false);
}

async function issue(unit: string, verb: string, acknowledged: boolean): Promise<void> {
  busyUnit.value = unit;
  try {
    await backend.system.serviceAction(props.sessionId, props.handle, unit, verb, acknowledged);
    toast(t("workbench.system.serviceActions.issued", { unit, verb }), "receipt");
    // The receipt is also the notification centre's service source: the toast is gone in a
    // moment, and "somebody restarted that unit" is what the person wants to find an hour later.
    // Nothing is sampled for this — the panel was already looking when the answer came back.
    notifications.push({
      source: "service",
      titleKey: "workbench.notices.service.issued",
      params: { unit, verb },
      target: "system",
    });
    // The list is a read, so it is read again — the unit somebody just touched should show the
    // state it is actually in rather than the one it was in a moment ago.
    await read();
  } catch (error) {
    toast(describeShellError(t, asShellError(error, "system_service_action")).message, "failure");
  } finally {
    busyUnit.value = null;
  }
}

/** The stop question answered yes. */
async function confirmStop(): Promise<void> {
  const target = askingStop.value;
  askingStop.value = null;
  if (target) {
    await issue(target.unit, "stop", true);
  }
}

async function read(): Promise<void> {
  if (!props.active) {
    return;
  }
  reading.value = true;
  try {
    overview.value = await backend.system.overview(props.handle);
    failure.value = null;
  } catch (error) {
    failure.value = asShellError(error, "system_overview");
  } finally {
    reading.value = false;
  }
  if (section.value === "journal") {
    await readJournal();
  }
}

async function readJournal(): Promise<void> {
  try {
    journal.value = await backend.system.journal(
      props.handle,
      journalLines.value,
      journalUnit.value === "" ? undefined : journalUnit.value,
      journalPriority.value === "" ? undefined : journalPriority.value,
    );
  } catch (error) {
    failure.value = asShellError(error, "system_journal");
  }
}

function choose(next: Section): void {
  section.value = next;
  if (next === "journal" && journal.value === null) {
    void readJournal();
  }
}

function moreJournal(): void {
  journalLines.value = Math.min(500, journalLines.value + 200);
  void readJournal();
}

// Read when the panel becomes the one on screen, and when the connection under it changes. Never
// on a clock: none of these answers changes by itself in a way anybody is watching for.
watch(
  () => [props.active, props.handle] as const,
  () => void read(),
  { immediate: true },
);
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col" data-workbench-system>
    <header class="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
      <template v-if="!embedded">
        <Boxes :size="13" class="text-muted-foreground" />
        <span class="text-xs font-medium">{{ t("workbench.system.title") }}</span>
      </template>
      <span class="flex-1" />
      <button
        type="button"
        class="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        :title="t('workbench.system.refresh')"
        :disabled="reading"
        @click="read()"
      >
        <RefreshCw :size="12" :class="reading ? 'animate-spin' : ''" />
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

    <p
      v-if="readable"
      class="flex shrink-0 items-center gap-2 border-b border-destructive/40 bg-destructive/10 px-3 py-1.5 text-[11px]"
    >
      <span class="min-w-0 flex-1">{{ readable }}</span>
      <button
        type="button"
        class="shrink-0 rounded-md px-1.5 py-0.5 transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="reading"
        @click="read()"
      >
        {{ t("common.action.retry") }}
      </button>
    </p>

    <!--
      The seven sections, in one row.

      A row of seven labels is the first thing a narrow panel runs out of room for: the buttons are
      `shrink-0` and `whitespace-nowrap`, so they do not compress — they run off the edge of a panel
      that clips, and the last two sections become unreachable. Below the panel's own narrow width
      the labels step aside and the row becomes the icon strip it can afford, every button keeping
      its name on the element (and in the tooltip) for whoever needs it. That is a re-stack, not a
      removal: the same seven tabs, all pressable, at any width.

      The container is the panel, not the window: this panel is drawn in a floating window of its
      own on a desktop, and in the workspace's tab where the monitor panel and the sidebar have
      already taken their share — two very different widths, and neither of them the window's.
    -->
    <nav
      class="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-2 py-1 @container/tabs"
      data-workbench-system-tabs
    >
      <button
        v-for="entry in sections"
        :key="entry.id"
        type="button"
        class="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[11px] transition-colors"
        :class="
          section === entry.id
            ? 'bg-accent text-foreground'
            : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
        "
        :title="entry.label"
        :aria-label="entry.label"
        @click.stop="choose(entry.id)"
      >
        <component :is="entry.icon" :size="11" />
        <span class="@max-[40rem]/tabs:hidden">{{ entry.label }}</span>
      </button>
    </nav>

    <!--
      The machine's own facts, on a line of their own under the tabs. They used to share the tab
      row's tail, and a long value — a timezone like `Asia/Shanghai` — was truncated to keep the row
      on one line, which hid exactly the fact it was standing for. Here the row wraps instead:
      nothing is cut, and a narrow window pushes a fact to the next line rather than out of the
      panel.
    -->
    <p
      v-if="facts.length > 0"
      class="flex flex-wrap items-center gap-x-4 gap-y-0.5 shrink-0 border-b border-border px-3 py-1 text-[11px] text-muted-foreground"
      data-workbench-system-facts
    >
      <span v-for="fact in facts" :key="fact.label" class="whitespace-nowrap">
        {{ fact.label }} <span class="text-foreground/80">{{ fact.value }}</span>
      </span>
    </p>

    <div class="min-h-0 flex-1 overflow-auto px-3 py-2">
      <!--
        The first read, drawn as the shape it is about to become: a summary line and a table, the
        form the panel opens onto. A skeleton is the promise of a structure that is known before
        its data is — which is the first read of this panel and nothing else — and it steps aside
        the moment the overview lands, in the same render, so nothing flashes between.
      -->
      <div v-if="reading && !overview" class="space-y-2" data-workbench-system-skeleton aria-hidden="true">
        <div class="skeleton h-3 w-56"></div>
        <div class="skeleton h-4 w-full"></div>
        <div v-for="row in 9" :key="row" class="skeleton h-7 w-full"></div>
      </div>

      <!-- Services: what is running, what failed, and what is not running at all. -->
      <div v-else-if="section === 'services'" class="flex flex-col gap-2">
        <!--
          The summary the first screen reads instead of the whole table. The failed count is the
          one that acts: pressing it narrows the table to the failures, and it wears the
          destructive tone exactly while there is a failure to press about.
        -->
        <p
          class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground"
          data-workbench-system-summary
        >
          <span class="nums">{{ t("workbench.system.servicesSummary.running", { count: servicesRunning }) }}</span>
          <button
            type="button"
            class="nums inline-flex items-center gap-1 rounded-md px-1 py-0.5 transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
            :class="servicesFailed > 0 ? 'text-destructive' : ''"
            :aria-pressed="failedFilterOn"
            :title="t('workbench.system.servicesSummary.filterHint')"
            :disabled="servicesFailed === 0"
            data-workbench-system-failed-filter
            @click="toggleFailedFilter()"
          >
            <span
              aria-hidden="true"
              class="size-1.5 shrink-0 rounded-full"
              :class="servicesFailed > 0 ? 'bg-destructive' : 'border border-muted-foreground/60'"
            ></span>
            {{ t("workbench.system.servicesSummary.failed", { count: servicesFailed }) }}
          </button>
          <span class="nums">{{ t("workbench.system.servicesSummary.inactive", { count: servicesInactive }) }}</span>
          <button
            type="button"
            class="nums inline-flex items-center gap-1 rounded-md px-1 py-0.5 transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
            :aria-pressed="notRunningFilterOn"
            :title="t('workbench.system.servicesSummary.notRunningHint')"
            :disabled="servicesNotRunning === 0"
            data-workbench-system-not-running-filter
            @click="toggleNotRunningFilter()"
          >
            <span
              aria-hidden="true"
              class="size-1.5 shrink-0 rounded-full"
              :class="notRunningFilterOn ? 'border border-muted-foreground' : 'border border-muted-foreground/60'"
            ></span>
            {{ t("workbench.system.servicesSummary.notRunning", { count: servicesNotRunning }) }}
          </button>
        </p>

        <!--
          The keyword field, over the unit's name and its description. It sits above the table and
          beneath the summary because it narrows whatever the summary's two counts already chose:
          the counts say how many there are, the field says which, and the line under it says how
          many the two together left.
        -->
        <div class="flex items-center gap-2">
          <label class="relative flex min-w-0 flex-1 items-center">
            <Search :size="11" class="pointer-events-none absolute left-2 shrink-0 text-muted-foreground" />
            <input
              v-model="search"
              type="search"
              class="h-6 w-full rounded-md border border-border bg-background pr-2 pl-6 text-[11px] placeholder:text-muted-foreground focus:border-[var(--workbench-accent)] focus:outline-none"
              :placeholder="t('workbench.system.servicesSearch.placeholder')"
              :aria-label="t('workbench.system.servicesSearch.placeholder')"
              data-workbench-system-search
            />
          </label>
          <button
            v-if="needle !== ''"
            type="button"
            class="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            :title="t('workbench.system.servicesSearch.clear')"
            :aria-label="t('workbench.system.servicesSearch.clear')"
            data-workbench-system-search-clear
            @click="clearSearch()"
          >
            <X :size="10" />
          </button>
          <!-- How many the filters left, only while something is narrowing: a total beside no
               filter is a number nobody asked for. -->
          <span
            v-if="servicesFiltered"
            class="nums shrink-0 text-[11px] text-muted-foreground"
            data-workbench-system-matched
          >
            {{ t("workbench.system.servicesSearch.matched", { count: shownServices.length, total: services.length }) }}
          </span>
        </div>

        <!--
          The floor is the table's, not the panel's (the `caa9f8e` rule: a table scrolls inside its
          own surface rather than being squeezed into unreadable columns). A service name, a
          description and seven headings need about this much; below it the table keeps its columns
          and the section's scroller scrolls sideways, with the tabs and the facts left where they
          are because they are outside it.
        -->
        <table
          :class="TABLE.page.table"
          :style="{ minWidth: '780px' }"
          :aria-label="t('workbench.system.sections.services')"
        >
          <thead :class="TABLE.page.head">
            <tr :class="TABLE.page.headRow">
              <th :class="cn(TABLE.page.headCell, 'text-left')">{{ t("workbench.system.services.name") }}</th>
              <th :class="cn(TABLE.page.headCell, 'w-20 text-left')">{{ t("workbench.system.services.load") }}</th>
              <th :class="cn(TABLE.page.headCell, 'w-20 text-left')">{{ t("workbench.system.services.active") }}</th>
              <th :class="cn(TABLE.page.headCell, 'w-20 text-left')">{{ t("workbench.system.services.sub") }}</th>
              <th :class="cn(TABLE.page.headCell, 'w-24 text-left')">{{ t("workbench.system.services.boot") }}</th>
              <th :class="cn(TABLE.page.headCell, 'text-left')">{{ t("workbench.system.services.description") }}</th>
              <th :class="cn(TABLE.page.headCell, 'w-32 text-right')">{{ t("workbench.system.services.actions") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="service in shownServices" :key="service.name" :class="rowClass('page')">
              <td :class="cn(TABLE.page.cell, 'truncate font-mono text-[11px]')" :title="service.name">
                {{ service.name }}
              </td>
              <td :class="cn(TABLE.page.cell, 'text-muted-foreground')">{{ service.load }}</td>
              <td
                :class="
                  cn(
                    TABLE.page.cell,
                    service.active === 'failed'
                      ? 'text-destructive'
                      : service.active === 'active'
                        ? 'text-foreground'
                        : 'text-muted-foreground',
                  )
                "
              >
                <span class="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    class="size-1.5 shrink-0 rounded-full"
                    :class="lightFor(service)"
                    data-workbench-system-service-light
                    :data-service-state="service.active"
                  ></span>
                  {{ service.active }}
                </span>
              </td>
              <td :class="cn(TABLE.page.cell, 'text-muted-foreground')">{{ service.sub }}</td>
              <td :class="cn(TABLE.page.cell, 'whitespace-nowrap')">
                <button
                  v-if="canToggleBoot(service)"
                  type="button"
                  role="switch"
                  :aria-checked="bootOn(service)"
                  :aria-label="t('workbench.system.services.boot')"
                  :title="
                    bootOn(service)
                      ? t('workbench.system.serviceActions.disable')
                      : t('workbench.system.serviceActions.enable')
                  "
                  :disabled="busyUnit === service.name"
                  class="inline-flex h-4 w-7 shrink-0 items-center rounded-full px-0.5 transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                  :class="bootOn(service) ? 'bg-emerald-500/80' : 'bg-accent'"
                  @click="act(service.name, bootOn(service) ? 'disable' : 'enable')"
                >
                  <span
                    class="size-3 rounded-full bg-white shadow-sm transition-transform"
                    :class="bootOn(service) ? 'translate-x-3' : 'translate-x-0'"
                  />
                </button>
                <span v-else class="font-mono text-[11px] text-muted-foreground" :title="service.enabled ?? ''">
                  {{ service.enabled ?? "-" }}
                </span>
              </td>
              <td :class="cn(TABLE.page.cell, 'truncate text-muted-foreground')" :title="service.description">
                {{ service.description }}
              </td>
              <td :class="cn(TABLE.page.cell, 'whitespace-nowrap text-right')">
                <span class="inline-flex items-center gap-1">
                  <button
                    type="button"
                    class="rounded-md px-1.5 py-0.5 text-[11px] transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
                    :disabled="busyUnit === service.name || service.active === 'active'"
                    :title="t('workbench.system.serviceActions.start')"
                    @click="act(service.name, 'start')"
                  >
                    {{ t("workbench.system.serviceActions.start") }}
                  </button>
                  <button
                    type="button"
                    class="rounded-md px-1.5 py-0.5 text-[11px] transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
                    :disabled="busyUnit === service.name || service.active !== 'active'"
                    :title="t('workbench.system.serviceActions.restart')"
                    @click="act(service.name, 'restart')"
                  >
                    {{ t("workbench.system.serviceActions.restart") }}
                  </button>
                  <button
                    type="button"
                    class="rounded-md px-1.5 py-0.5 text-[11px] text-destructive transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-40"
                    :disabled="busyUnit === service.name || service.active !== 'active'"
                    :title="t('workbench.system.serviceActions.stop')"
                    @click="act(service.name, 'stop')"
                  >
                    {{ t("workbench.system.serviceActions.stop") }}
                  </button>
                </span>
              </td>
            </tr>
            <tr v-if="shownServices.length === 0">
              <td :colspan="7" :class="TABLE.page.emptyCell" data-workbench-system-empty>
                {{
                  services.length === 0
                    ? t("workbench.system.services.empty")
                    : t("workbench.system.servicesSearch.noMatch")
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Disks: the mount usage a person actually watches, then the whole block-device tree. -->
      <div v-else-if="section === 'disks'" class="flex flex-col gap-2">
        <div v-if="ringMounts.length > 0" class="flex flex-wrap gap-x-4 gap-y-2" data-workbench-system-mounts>
          <figure
            v-for="mount in ringMounts"
            :key="`${mount.filesystem}-${mount.mountPoint}`"
            class="flex items-center gap-2"
          >
            <RingGauge :percent="usedPercent(mount)" />
            <figcaption class="text-[11px] leading-tight">
              <span class="block font-mono" :title="mount.filesystem">{{ mount.mountPoint }}</span>
              <span class="nums text-muted-foreground">
                {{ formatSize(mount.sizeBytes - mount.availableBytes) }} / {{ formatSize(mount.sizeBytes) }} ·
                {{ usedPercent(mount) }}%
              </span>
            </figcaption>
          </figure>
        </div>

        <!-- The disks' floor, the same rule: six headings and a mount path that is not truncated
             by the column's width but by the cell's own `truncate`. -->
        <table
          :class="TABLE.page.table"
          :style="{ minWidth: '720px' }"
          :aria-label="t('workbench.system.sections.disks')"
        >
          <thead :class="TABLE.page.head">
            <tr :class="TABLE.page.headRow">
              <th :class="cn(TABLE.page.headCell, 'text-left')">{{ t("workbench.system.disks.name") }}</th>
              <th :class="cn(TABLE.page.headCell, 'w-24 text-right')">{{ t("workbench.system.disks.size") }}</th>
              <th :class="cn(TABLE.page.headCell, 'w-20 text-left')">{{ t("workbench.system.disks.kind") }}</th>
              <th :class="cn(TABLE.page.headCell, 'w-24 text-left')">{{ t("workbench.system.disks.filesystem") }}</th>
              <th :class="cn(TABLE.page.headCell, 'text-left')">{{ t("workbench.system.disks.mount") }}</th>
              <th :class="cn(TABLE.page.headCell, 'text-left')">{{ t("workbench.system.disks.model") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in diskRows" :key="row.device.name" :class="rowClass('page')">
              <td :class="cn(TABLE.page.cell, 'font-mono text-[11px]')">
                <span :style="{ paddingLeft: `${row.depth * 14}px` }">{{ row.device.name }}</span>
              </td>
              <td :class="cn(TABLE.page.cell, 'nums text-right text-[11px]')">{{ row.device.size }}</td>
              <td :class="cn(TABLE.page.cell, 'text-muted-foreground')">{{ row.device.kind }}</td>
              <td :class="cn(TABLE.page.cell, 'font-mono text-[11px] text-muted-foreground')">
                {{ row.device.filesystem ?? "-" }}
              </td>
              <td :class="cn(TABLE.page.cell, 'truncate font-mono text-[11px]')" :title="row.device.mount ?? ''">
                {{ row.device.mount ?? "-" }}
              </td>
              <td :class="cn(TABLE.page.cell, 'truncate text-muted-foreground')" :title="row.device.model ?? ''">
                {{ row.device.model ?? "-" }}
              </td>
            </tr>
            <tr v-if="diskRows.length === 0">
              <td :colspan="6" :class="TABLE.page.emptyCell">{{ t("workbench.system.disks.empty") }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Accounts: who can log in, and who is logged in now. -->
      <table
        v-else-if="section === 'accounts'"
        :class="TABLE.page.table"
        :style="{ minWidth: '620px' }"
        :aria-label="t('workbench.system.sections.accounts')"
      >
        <thead :class="TABLE.page.head">
          <tr :class="TABLE.page.headRow">
            <th :class="cn(TABLE.page.headCell, 'text-left')">{{ t("workbench.system.accounts.user") }}</th>
            <th :class="cn(TABLE.page.headCell, 'w-16 text-right')">{{ t("workbench.system.accounts.uid") }}</th>
            <th :class="cn(TABLE.page.headCell, 'w-16 text-right')">{{ t("workbench.system.accounts.gid") }}</th>
            <th :class="cn(TABLE.page.headCell, 'text-left')">{{ t("workbench.system.accounts.home") }}</th>
            <th :class="cn(TABLE.page.headCell, 'text-left')">{{ t("workbench.system.accounts.shell") }}</th>
            <th :class="cn(TABLE.page.headCell, 'w-24 text-left')">{{ t("workbench.system.accounts.loggedIn") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="account in accounts" :key="account.user" :class="rowClass('page')">
            <td :class="cn(TABLE.page.cell, 'font-mono text-[11px]')">
              {{ account.user }}
              <span v-if="account.isRoot" class="ml-1 rounded bg-destructive/15 px-1 text-[10px] text-destructive"
                >root</span
              >
            </td>
            <td :class="cn(TABLE.page.cell, 'nums text-right text-[11px] text-muted-foreground')">
              {{ account.uid }}
            </td>
            <td :class="cn(TABLE.page.cell, 'nums text-right text-[11px] text-muted-foreground')">
              {{ account.gid }}
            </td>
            <td :class="cn(TABLE.page.cell, 'truncate font-mono text-[11px]')">{{ account.home }}</td>
            <td :class="cn(TABLE.page.cell, 'truncate font-mono text-[11px] text-muted-foreground')">
              {{ account.shell }}
            </td>
            <td :class="cn(TABLE.page.cell, account.loggedIn ? 'text-foreground' : 'text-muted-foreground')">
              {{ account.loggedIn ? t("workbench.system.accounts.online") : "-" }}
            </td>
          </tr>
          <tr v-if="accounts.length === 0">
            <td :colspan="6" :class="TABLE.page.emptyCell">{{ t("workbench.system.accounts.empty") }}</td>
          </tr>
        </tbody>
      </table>

      <!-- Network: interfaces with their addresses, then routes, then resolvers. -->
      <div v-else-if="section === 'network'" class="flex flex-col gap-5">
        <div>
          <h3 class="mb-1 text-[11px] font-medium text-muted-foreground">
            {{ t("workbench.system.network.interfaces") }}
          </h3>
          <table :class="TABLE.page.table" :aria-label="t('workbench.system.network.interfaces')">
            <thead :class="TABLE.page.head">
              <tr :class="TABLE.page.headRow">
                <th :class="cn(TABLE.page.headCell, 'text-left')">{{ t("workbench.system.network.name") }}</th>
                <th :class="cn(TABLE.page.headCell, 'w-20 text-left')">{{ t("workbench.system.network.state") }}</th>
                <th :class="cn(TABLE.page.headCell, 'text-left')">{{ t("workbench.system.network.addresses") }}</th>
                <th :class="cn(TABLE.page.headCell, 'w-40 text-right')">{{ t("workbench.system.network.traffic") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="iface in overview?.interfaces ?? []" :key="iface.name" :class="rowClass('page')">
                <td :class="cn(TABLE.page.cell, 'font-mono text-[11px]')">{{ iface.name }}</td>
                <td :class="cn(TABLE.page.cell, iface.state === 'UP' ? 'text-foreground' : 'text-muted-foreground')">
                  {{ iface.state }}
                </td>
                <td :class="cn(TABLE.page.cell, 'font-mono text-[11px]')">
                  <span v-if="iface.addresses.length === 0" class="text-muted-foreground">-</span>
                  <span v-for="address in iface.addresses" :key="address.address" class="mr-3 whitespace-nowrap">
                    {{ address.address }}/{{ address.prefix }}
                  </span>
                </td>
                <td :class="cn(TABLE.page.cell, 'nums text-right text-[11px] text-muted-foreground')">
                  ↑{{ formatSize(iface.txBytes) }} ↓{{ formatSize(iface.rxBytes) }}
                </td>
              </tr>
              <tr v-if="(overview?.interfaces.length ?? 0) === 0">
                <td :colspan="4" :class="TABLE.page.emptyCell">{{ t("workbench.system.network.empty") }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div>
          <h3 class="mb-1 text-[11px] font-medium text-muted-foreground">{{ t("workbench.system.network.routes") }}</h3>
          <table :class="TABLE.page.table" :aria-label="t('workbench.system.network.routes')">
            <tbody>
              <tr
                v-for="route in overview?.routes ?? []"
                :key="`${route.destination}-${route.device}`"
                :class="rowClass('page')"
              >
                <td :class="cn(TABLE.page.cell, 'w-40 font-mono text-[11px]')">{{ route.destination }}</td>
                <td :class="cn(TABLE.page.cell, 'font-mono text-[11px] text-muted-foreground')">
                  {{ route.gateway ?? t("workbench.system.network.direct") }}
                </td>
                <td :class="cn(TABLE.page.cell, 'w-24 font-mono text-[11px]')">{{ route.device }}</td>
              </tr>
              <tr v-if="(overview?.routes.length ?? 0) === 0">
                <td colspan="3" :class="TABLE.page.emptyCell">{{ t("workbench.system.network.noRoutes") }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div>
          <h3 class="mb-1 text-[11px] font-medium text-muted-foreground">{{ t("workbench.system.network.dns") }}</h3>
          <p class="font-mono text-[11px]">
            <span v-if="(overview?.dns.length ?? 0) === 0" class="text-muted-foreground">{{
              t("workbench.system.network.noDns")
            }}</span>
            <span v-for="server in overview?.dns ?? []" :key="server" class="mr-3">{{ server }}</span>
          </p>
        </div>

        <div>
          <h3 class="mb-1 text-[11px] font-medium text-muted-foreground">
            {{ t("workbench.system.network.firewall") }}
          </h3>
          <p class="text-[11px]">
            <template v-if="overview?.firewall?.installed">
              <span class="font-mono">{{ overview.firewall.backend }}</span>
              <span class="ml-2" :class="overview.firewall.active ? 'text-emerald-500' : 'text-muted-foreground'">
                {{
                  overview.firewall.active
                    ? t("workbench.system.network.firewallOn")
                    : t("workbench.system.network.firewallOff")
                }}
              </span>
              <span class="ml-2 font-mono text-muted-foreground">{{ overview.firewall.detail }}</span>
            </template>
            <span v-else class="text-muted-foreground">{{ t("workbench.system.network.firewallMissing") }}</span>
          </p>
        </div>
      </div>

      <!-- Cron: the jobs this account has scheduled, exactly as the host stores them. -->
      <div v-else-if="section === 'crontab'" class="flex h-full flex-col gap-2">
        <p class="text-[11px] text-muted-foreground">{{ t("workbench.system.crontab.hint") }}</p>
        <div class="min-h-0 flex-1 overflow-auto rounded-md border border-border bg-background/40 p-2">
          <p
            v-for="(job, index) in overview?.crontab ?? []"
            :key="`${index}-${job}`"
            class="whitespace-pre font-mono text-[11px] leading-relaxed"
          >
            {{ job }}
          </p>
          <p v-if="(overview?.crontab?.length ?? 0) === 0" class="text-xs text-muted-foreground">
            {{ t("workbench.system.crontab.empty") }}
          </p>
        </div>
      </div>

      <!-- Logins: who has been on this machine lately, and who is on it now. -->
      <table
        v-else-if="section === 'logins'"
        :class="TABLE.page.table"
        :style="{ minWidth: '720px' }"
        :aria-label="t('workbench.system.sections.logins')"
      >
        <thead :class="TABLE.page.head">
          <tr :class="TABLE.page.headRow">
            <th :class="cn(TABLE.page.headCell, 'text-left')">{{ t("workbench.system.logins.user") }}</th>
            <th :class="cn(TABLE.page.headCell, 'w-32 text-left')">{{ t("workbench.system.logins.tty") }}</th>
            <th :class="cn(TABLE.page.headCell, 'text-left')">{{ t("workbench.system.logins.from") }}</th>
            <th :class="cn(TABLE.page.headCell, 'w-44 text-left')">{{ t("workbench.system.logins.start") }}</th>
            <th :class="cn(TABLE.page.headCell, 'w-40 text-left')">{{ t("workbench.system.logins.status") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(login, index) in overview?.logins ?? []"
            :key="`${login.user}-${login.start}-${index}`"
            :class="rowClass('page')"
          >
            <td :class="cn(TABLE.page.cell, 'font-mono text-[11px]')">{{ login.user }}</td>
            <td :class="cn(TABLE.page.cell, 'font-mono text-[11px] text-muted-foreground')">{{ login.tty }}</td>
            <td :class="cn(TABLE.page.cell, 'truncate font-mono text-[11px]')" :title="login.from">
              {{ login.from === "" ? "-" : login.from }}
            </td>
            <td :class="cn(TABLE.page.cell, 'whitespace-nowrap font-mono text-[11px] text-muted-foreground')">
              {{ login.start }}
            </td>
            <td
              :class="
                cn(
                  TABLE.page.cell,
                  'whitespace-nowrap text-[11px]',
                  login.stillLoggedIn ? 'text-emerald-500' : 'text-muted-foreground',
                )
              "
            >
              {{ login.duration }}
            </td>
          </tr>
          <tr v-if="(overview?.logins?.length ?? 0) === 0">
            <td :colspan="5" :class="TABLE.page.emptyCell">{{ t("workbench.system.logins.empty") }}</td>
          </tr>
        </tbody>
      </table>

      <!--
        Journal: the tail the host keeps, growable by one ask at a time and narrowable two ways.

        The unit and the level go to the host — `journalctl` filters by both, and a narrowed tail is
        a page of relevant lines rather than a page of mostly-hidden ones. The keyword stays here:
        it is free text over the messages already held, and a search over messages that ran a
        command per keystroke would be exactly the typed-value-in-a-command the panel does not have.
      -->
      <div v-else class="flex h-full flex-col gap-1.5">
        <div class="flex flex-wrap items-center gap-1.5" data-workbench-system-journal-filters>
          <input
            v-model="journalUnit"
            type="text"
            spellcheck="false"
            class="h-6 w-40 min-w-0 rounded-md border border-border bg-background px-2 font-mono text-[11px] placeholder:text-muted-foreground focus:border-[var(--workbench-accent)] focus:outline-none"
            :placeholder="t('workbench.system.journal.unitPlaceholder')"
            :aria-label="t('workbench.system.journal.unitPlaceholder')"
            data-workbench-system-journal-unit
            @keydown.enter.prevent="rejournal()"
          />
          <select
            v-model="journalPriority"
            class="h-6 rounded-md border border-border bg-background px-1 text-[11px] focus:border-[var(--workbench-accent)] focus:outline-none"
            :aria-label="t('workbench.system.journal.level')"
            data-workbench-system-journal-priority
            @change="rejournal()"
          >
            <option value="">{{ t("workbench.system.journal.anyLevel") }}</option>
            <option v-for="level in journalLevels" :key="level.value" :value="level.value">
              {{ level.label }}
            </option>
          </select>
          <button
            type="button"
            class="rounded-md border border-border px-2 py-0.5 text-[11px] transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
            :title="t('workbench.system.journal.apply')"
            data-workbench-system-journal-apply
            @click="rejournal()"
          >
            {{ t("workbench.system.journal.apply") }}
          </button>
          <label class="relative flex min-w-0 flex-1 items-center">
            <Search :size="11" class="pointer-events-none absolute left-2 shrink-0 text-muted-foreground" />
            <input
              v-model="journalKeyword"
              type="search"
              class="h-6 w-full rounded-md border border-border bg-background pr-2 pl-6 text-[11px] placeholder:text-muted-foreground focus:border-[var(--workbench-accent)] focus:outline-none"
              :placeholder="t('workbench.system.journal.keyword')"
              :aria-label="t('workbench.system.journal.keyword')"
              data-workbench-system-journal-search
            />
          </label>
        </div>

        <div class="flex items-center gap-2">
          <span class="text-[11px] text-muted-foreground">{{
            t("workbench.system.journal.tail", { count: journalLines })
          }}</span>
          <!-- How many the keyword left, only while it is narrowing: the tail's own size already
               says the other number. -->
          <span
            v-if="journalKeyword.trim() !== '' && journal?.lines"
            class="nums text-[11px] text-muted-foreground"
            data-workbench-system-journal-matched
          >
            {{
              t("workbench.system.journal.matched", {
                count: shownJournalLines.length,
                total: journal?.lines.length ?? 0,
              })
            }}
          </span>
          <span class="flex-1" />
          <button
            type="button"
            class="rounded-md border border-border px-2 py-0.5 text-[11px] transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
            :disabled="journalLines >= 500"
            @click="moreJournal()"
          >
            {{ t("workbench.system.journal.more") }}
          </button>
        </div>
        <p v-if="journal && !journal.available" class="text-xs text-muted-foreground">
          {{ t("workbench.system.journal.unavailable") }}
        </p>
        <div v-else class="min-h-0 flex-1 overflow-auto rounded-md border border-border bg-background/40 p-2">
          <p
            v-for="(line, index) in shownJournalLines"
            :key="`${line.at}-${index}`"
            class="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed"
            data-workbench-system-journal-line
          >
            <span class="text-muted-foreground">{{ line.at }}</span>
            <span v-if="line.unit" class="ml-2 text-foreground/70">{{ line.unit }}</span>
            <span class="ml-2">{{ line.message }}</span>
          </p>
          <p v-if="shownJournalLines.length === 0" class="text-xs text-muted-foreground">
            {{
              (journal?.lines.length ?? 0) === 0
                ? t("workbench.system.journal.empty")
                : t("workbench.system.journal.noMatch")
            }}
          </p>
        </div>
      </div>
    </div>
    <ConfirmDialog
      :open="askingStop !== null"
      :title="t('workbench.system.serviceActions.stopTitle', { unit: askingStop?.unit ?? '' })"
      :message="t('workbench.system.serviceActions.stopMessage')"
      :confirm-label="t('workbench.system.serviceActions.stopConfirm')"
      danger
      @confirm="confirmStop()"
      @update:open="askingStop = null"
    />
  </section>
</template>
