<script setup lang="ts">
/**
 * The desktop's terminal window: one frame, a shell per tab.
 *
 * The terminal door used to open a frame per shell, so three terminals were three frames, three
 * places to look and three rectangles to arrange. What somebody wants instead is the strip every
 * terminal emulator has taught them: the same surface, a row of names, one of them in front. The
 * tabs are the same idea `TabStrip.vue` draws for workspace tabs and the editor window draws for
 * files, narrowed to what a terminal needs — a name, a status dot, a close button — because the rest
 * of a workspace tab's furniture (duplicate, reconnect, move to a browser) means nothing for a
 * shell drawn inside a frame.
 *
 * Three questions this window owns:
 *
 * 1. **Switching.** A tab that is not in front keeps its terminal: the pane component lives in the
 *    tab's own slot and `v-show` rather than `v-if` is what keeps xterm's buffer, its scrollback and
 *    its running PTY. A switch is a refit, never a reconnect.
 * 2. **Closing.** A tab's cross removes that tab and nothing else; the last one takes the frame with
 *    it, because a terminal window with no shell in it is an empty frame. The frame's own close is
 *    the pane's move — it closes every tab the window carries — which is why this component asks
 *    rather than removes the record it does not hold.
 * 3. **Growing.** The `+` at the strip's end asks the desk for another shell, and the desk appends it
 *    to this same window: the whole point of the change is that a second terminal is a second tab.
 *
 * The title is the tab in front, which is the one thing the desk cannot work out for itself: it
 * draws the title bar and the taskbar cell, and neither can look inside the frame.
 */
import { Plus, RotateCw, Terminal, X } from "@lucide/vue";
import { computed, watch } from "vue";
import { useI18n } from "vue-i18n";

import TerminalPane from "@/components/terminal/TerminalPane.vue";
import { sessionTabTitle } from "@/lib/sessions/reopen";
import { type TerminalTab, useTerminalsStore } from "@/stores/terminals";

const props = defineProps<{
  /** The windowed terminal tabs this window carries, in the order the strip draws them. */
  tabIds: readonly string[];
  /** The tab in front, as the desk recorded it. A stale id falls back to the first tab. */
  activeId: string | null;
  /** Whether this window is the one in front, which is what decides where the keyboard starts. */
  active: boolean;
}>();

const emit = defineEmits<{
  /** A tab was clicked: bring it to the front. The desk writes it down; this file holds no record. */
  activate: [tabId: string];
  /** A tab's cross was pressed. The desk closes the tab, and the window when it was the last. */
  "close-tab": [tabId: string];
  /** The strip's `+` was pressed: another shell, appended to this same window. */
  "new-tab": [];
  /** The tab in front changed, so the desk's title bar and taskbar cell can follow it. */
  "update:title": [title: string];
}>();

const { t } = useI18n();
const terminals = useTerminalsStore();

/**
 * The tabs as the store draws them: the ids are the desk's, the rows are the store's.
 *
 * An id the store no longer has is dropped rather than drawn as a blank row — the desk may still be
 * holding a tab that ended and was closed from the strip, and a strip that showed a name for
 * nothing would be worse than a strip with one fewer name.
 */
const tabs = computed<TerminalTab[]>(() =>
  props.tabIds.flatMap((id) => {
    const tab = terminals.tabs.find((entry): entry is TerminalTab => entry.kind === "terminal" && entry.id === id);
    return tab === undefined ? [] : [tab];
  }),
);

/** What a tab wears: the session's name, numbered the way every other copy of it is. */
function tabLabel(tab: TerminalTab): string {
  return sessionTabTitle(tab.session.name, terminals.copyOf(tab.id));
}

/**
 * The tab in front.
 *
 * Derived rather than stored: a desk that closed the tab in front has already moved on to the next
 * one, and a component that insisted on its own idea would draw a strip with nothing in front.
 */
const front = computed<TerminalTab | null>(() => {
  const wanted = props.activeId;
  const found = wanted === null ? undefined : tabs.value.find((tab) => tab.id === wanted);
  return found ?? tabs.value[0] ?? null;
});

const frontId = computed(() => front.value?.id ?? null);

/** Whether the tab is the one in front *and* the window is not behind another one. */
function isFront(tab: TerminalTab): boolean {
  return tab.id === frontId.value && props.active;
}

/** The dot a tab wears: open wears the running colour, ended warns, failed refuses. */
function dotClass(tab: TerminalTab): string {
  switch (tab.status) {
    case "failed":
      return "bg-destructive";
    case "ended":
      return "bg-warning";
    default:
      return "bg-success";
  }
}

/**
 * What the frame is called: the tab in front, or the word for the window when there is none.
 *
 * A frame with three shells is still one application, and what a title bar names is what is in
 * front — the same rule a browser window follows with three pages.
 */
const title = computed(() => {
  const tab = front.value;
  return tab === null ? t("terminal.window.title") : tabLabel(tab);
});

watch(title, (value) => emit("update:title", value), { immediate: true });
</script>

<template>
  <section class="flex h-full min-h-0 flex-col overflow-hidden" data-workbench-terminal-window>
    <!--
      The strip. A window with one shell still draws it: the row is where the close cross and the
      `+` live, and a strip that appeared only at the second shell would be a row nobody can find
      when they need it.
    -->
    <div class="flex shrink-0 items-stretch gap-0.5 overflow-x-auto border-b border-border bg-card/40 px-1">
      <div
        v-for="tab in tabs"
        :key="tab.id"
        class="flex shrink-0 items-center gap-1 border-b-2 px-2 py-1"
        :class="
          tab.id === frontId
            ? 'border-b-primary bg-background text-foreground'
            : 'border-b-transparent text-muted-foreground hover:bg-accent/60'
        "
      >
        <button
          type="button"
          class="flex min-w-0 items-center gap-1.5 text-xs"
          :title="tabLabel(tab)"
          :aria-current="tab.id === frontId ? 'true' : undefined"
          :data-terminal-tab="tab.id"
          @click="emit('activate', tab.id)"
        >
          <Terminal :size="11" class="shrink-0" />
          <span class="max-w-40 truncate">{{ tabLabel(tab) }}</span>
          <span class="size-1.5 shrink-0 rounded-full" :class="dotClass(tab)" :data-tab-status="tab.status"></span>
        </button>
        <button
          type="button"
          class="grid size-4 shrink-0 place-items-center rounded-sm transition-colors hover:bg-accent hover:text-foreground"
          :title="t('terminal.tab.close')"
          :aria-label="t('terminal.tab.close')"
          :data-terminal-tab-close="tab.id"
          @click="emit('close-tab', tab.id)"
        >
          <X :size="10" />
        </button>
      </div>

      <!-- Another shell, appended to this window rather than opened beside it. -->
      <button
        type="button"
        class="my-1 grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        :title="t('terminal.tab.newTab')"
        :aria-label="t('terminal.tab.newTab')"
        data-terminal-new-tab
        @click="emit('new-tab')"
      >
        <Plus :size="12" />
      </button>
    </div>

    <!--
      The shells. `v-show` rather than `v-if`: a hidden tab keeps its xterm, its scrollback and the
      pty behind it, which is what switching back is supposed to find. The wrapper is what carries
      the display switch, so the pane inside it is mounted once and stays mounted.
    -->
    <div
      v-for="tab in tabs"
      v-show="tab.id === frontId"
      :key="tab.id"
      class="flex min-h-0 min-w-0 flex-1 flex-col"
      :data-terminal-pane="tab.id"
    >
      <TerminalPane
        v-if="tab.handle !== null"
        :handle="tab.handle"
        :active="isFront(tab)"
        :interactive="tab.status === 'open'"
        class="flex-1"
      />
      <!--
        A shell that never got a handle has no screen to draw: the open itself failed, or the
        connection ended and was let go. The frame says so and offers the way back, which is the one
        answer a tab may never leave blank.
      -->
      <div v-else class="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
        <p class="text-xs text-muted-foreground">{{ t("workbench.tab.ended") }}</p>
        <button
          type="button"
          class="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs transition-colors hover:bg-accent"
          :data-terminal-reconnect="tab.id"
          @click="terminals.reconnect(tab.id)"
        >
          <RotateCw :size="12" />
          {{ t("workbench.tab.retry") }}
        </button>
      </div>
    </div>
  </section>
</template>
