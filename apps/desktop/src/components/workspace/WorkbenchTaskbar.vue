<script setup lang="ts">
/**
 * The floating pill along the bottom of the desktop: the starter, the desktop, the running
 * applications, the clock and the power control.
 *
 * Like the rest of the desktop's chrome it carries no state. The entries are handed in — one per
 * window the session has open, with the one in front already marked — and the things a person can
 * do here are announced rather than performed: open the starter, show the desktop, bring an
 * application forward, ask about one of its windows, open the clock, ask about power. Whoever
 * assembled the desktop decides what those mean.
 *
 * The bar reads in three segments — getting around, what is open, the system end — with a hairline
 * between each, and the window in front is marked the way a launch dock marks it: a short bar at
 * the cell's left edge, not a dot under it. The system end's bell opens the notification centre;
 * its badge is the reference's unread count, capped at 9+, because a two-digit count on a 49px cell
 * is a number nobody reads.
 *
 * A window's cell answers a right-click as well as a click. What the menu holds is a launch dock's
 * three verbs on a window — put it away, fill the desk with it (or give the desk its size back),
 * close it — and the *choice* of the middle verb depends on the window's mode, which the bar is not
 * told. So the cell announces the press and names the window; whoever assembled the bar, the same
 * one that owns the windows, decides. That keeps the bar as stateless as the rest of the chrome
 * here, and it is why the middle verb is worded by the owner rather than by this file.
 *
 * The metrics are the reference's, not the theme's: a 57px pill inset 73px from either side and 15px
 * off the floor, a 5px blur under a glass wash, and 49px cells. The wash and the colours are the
 * desktop's own tokens — `--workbench-surface-1` behind, `--workbench-surface-3` under the pointer,
 * `--workbench-accent` (the Semi brand) for the running mark — named in `globals.css`, so the bar
 * draws no literal colour of its own. Since the Semi re-skin the pill and its cells round at the
 * control radius (6px at the default corner style, `--wb-radius-control`), the way Semi's own
 * controls do. The blur and the wash are what let the wallpaper show through without making the
 * labels unreadable, which is the whole reason the bar is glass rather than a solid strip.
 */
import { Bell, LayoutGrid, Monitor, Power } from "@lucide/vue";
import type { Component } from "vue";

defineProps<{
  /** The windows this session has open, in the order the bar draws them. */
  entries: {
    id: string;
    label: string;
    icon: Component;
    /** The colour of the plate behind the icon. */
    tone: string;
    /** Whether this is the window in front. */
    active: boolean;
    /**
     * Whether the window holds work that is not on the far side.
     *
     * Drawn as a mark beside the label, the way the window's own title bar carries a dot: the
     * taskbar is where somebody looks to find the window they left an edit in, and a cell that says
     * only the file's name says nothing about the edit.
     */
    unsaved?: boolean;
  }[];
  /** The time, already formatted by the owner; the bar adds no clock of its own. */
  clock: string;
  /** Where the bar sits: at the reference's insets, or shrunk to its contents and centred. */
  align?: "left" | "center";
  /** What the power control is called. */
  power: string;
  /** How many notifications this session has not read; the badge is drawn only above zero. */
  unread?: number;
  labels: {
    /** What the grid button is called. */
    starter: string;
    /** What the desktop button is called: it empties the desk, or brings everything back. */
    desktop: string;
    /** What the desktop button says on an empty desk, where the press would be a no-op. */
    desktopEmpty: string;
    /** What the clock button is called, since the time alone does not say what it opens. */
    clock: string;
    /** What the bell is called. */
    notices: string;
  };
}>();

const emit = defineEmits<{
  /** An application's cell was clicked: bring this window forward. */
  launch: [id: string];
  /**
   * A window's cell was right-clicked: draw its menu at the pointer.
   *
   * The event travels with the id because the menu is placed where the pointer was, and the id
   * travels because the entries a menu holds are a decision about a window — the bar knows how to
   * announce the press, not what can be done to the thing it names.
   */
  entryMenu: [id: string, event: MouseEvent];
  /** The clock was clicked. */
  clock: [];
  /** The power control was clicked. */
  power: [];
  /** The starter cell was clicked. */
  starter: [];
  /** The desktop cell was clicked: empty the desk, or bring everything back. */
  desktop: [];
  /** The bell was clicked: open the notification centre. */
  notices: [];
}>();
</script>

<template>
  <!--
    The bar is its own container: how much room its cells have is a question about the strip it sits
    in, not about the window — the same desk loses a third of its width when the monitor panel and
    the sidebar are both open, and a bar that answered to the window would keep its words long after
    they stopped fitting.

    The container is this wrapper rather than the pill, and that is deliberate: `container-type:
    inline-size` sizes an element as if it had no contents, and `is-centered`'s `width: fit-content`
    is a question about contents — the pill would collapse to nothing in the one mode that measures
    itself against its own cells. The wrapper takes its width from the desk and contains nothing
    that measures itself.
  -->
  <div class="taskbar-host @container/taskbar">
    <div data-workbench-taskbar class="taskbar" :class="align === 'center' ? 'is-centered' : undefined">
      <!--
        The wash and the blur are one layer of their own so the contents stay crisp: a backdrop
        filter on the same element that holds the text also blurs the text in some engines.
      -->
      <div class="taskbar-mask" aria-hidden="true"></div>

      <div class="taskbar-content">
        <button
          type="button"
          data-workbench-taskbar-starter
          class="taskbar-cell"
          :title="labels.starter"
          :aria-label="labels.starter"
          @click="emit('starter')"
        >
          <LayoutGrid :size="30" />
        </button>

        <!--
          The desktop cell answers only when there is something on the desk to put away or bring
          back: on an empty desk the press would be a silent no-op, and a control that does nothing
          without saying so reads as broken. Disabled says it: the tooltip names the empty desk.
        -->
        <button
          type="button"
          data-workbench-taskbar-desktop
          class="taskbar-cell"
          :class="entries.length === 0 ? 'is-idle' : undefined"
          :disabled="entries.length === 0"
          :title="entries.length === 0 ? labels.desktopEmpty : labels.desktop"
          :aria-label="entries.length === 0 ? labels.desktopEmpty : labels.desktop"
          @click="emit('desktop')"
        >
          <Monitor :size="26" />
        </button>

        <span class="taskbar-divider" aria-hidden="true"></span>

        <button
          v-for="entry in entries"
          :key="entry.id"
          type="button"
          data-workbench-taskbar-entry
          :data-entry-id="entry.id"
          :data-active="entry.active ? 'true' : undefined"
          class="taskbar-cell taskbar-entry"
          :class="entry.active ? 'is-active' : undefined"
          :title="entry.label"
          :aria-label="entry.label"
          @click="emit('launch', entry.id)"
          @contextmenu.prevent.stop="emit('entryMenu', entry.id, $event)"
        >
          <!-- The running mark: a bar at the cell's left edge, the way a launch dock marks the front. -->
          <span class="taskbar-mark" aria-hidden="true"></span>
          <span class="taskbar-plate relative" :style="{ background: entry.tone }">
            <component :is="entry.icon" :size="20" />
            <!--
              The unsaved dot, on the plate's corner: the cell's face says the application, and this
              says the application has something in it nobody has written out.
            -->
            <span
              v-if="entry.unsaved"
              class="absolute -top-0.5 -right-0.5 size-2 rounded-full border border-[var(--workbench-surface-1)] bg-warning"
              data-taskbar-unsaved
            ></span>
          </span>
        </button>

        <span class="taskbar-spacer"></span>

        <span class="taskbar-divider" aria-hidden="true"></span>

        <button
          type="button"
          data-workbench-taskbar-notices
          class="taskbar-cell taskbar-bell"
          :title="labels.notices"
          :aria-label="labels.notices"
          @click="emit('notices')"
        >
          <Bell :size="26" />
          <!--
            The unread badge, the reference's own: a count over the bell, capped at 9+ — a
            two-digit count on a 49px cell is a number nobody reads.
          -->
          <span v-if="unread !== undefined && unread > 0" data-workbench-taskbar-notices-badge class="taskbar-badge">
            {{ unread > 9 ? "9+" : unread }}
          </span>
        </button>

        <button
          type="button"
          data-workbench-taskbar-clock
          class="taskbar-clock"
          :title="labels.clock"
          :aria-label="labels.clock"
          @click="emit('clock')"
        >
          {{ clock }}
        </button>

        <button
          type="button"
          data-workbench-taskbar-power
          class="taskbar-power"
          :title="power"
          :aria-label="power"
          @click="emit('power')"
        >
          <Power :size="16" />
          <!--
            The word, as its own element: below the bar's own narrow width it goes, because a
            57px bar that clips cannot show a label *and* the clock beside it. What a screen
            reader and a tooltip hear is the button's own name, which does not go.
          -->
          <span data-workbench-taskbar-power-label class="@max-[52rem]/taskbar:hidden">{{ power }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/*
 * The host the container query measures: a block across the desk. It draws nothing of its own —
 * the pill inside it is the surface, and it keeps its own insets and its own floor gap — so the
 * row the desk stacks is the row it always was.
 */
.taskbar-host {
  flex: none;
}

/*
 * One step above the starter's 20, which is the reference's ordering said locally: the bar stays
 * reachable while the sheet is open, so the starter's own cell can close it again.
 */
.taskbar {
  position: relative;
  z-index: 30;
  display: flex;
  height: 57px;
  flex: none;
  /* The reference's 73px each side on a full-width desk; narrowed with the desk, because a fixed
     73px on a 212px pane leaves a 66px bar with a starter button in it. */
  margin: 0 clamp(0.5rem, 6vw, 73px) 15px;
  overflow: hidden;
  border-radius: var(--wb-radius-control);
  box-shadow: var(--wb-shadow-app);
  user-select: none;
}

/*
 * Centred: the bar shrinks to fit its contents and sits in the middle of the desk instead of
 * spanning it. `fit-content` keeps the pill a pill — a bar stretched to half the desk would read
 * as a strip with too much air in it — and the floor inset stays where the reference puts it.
 */
.taskbar.is-centered {
  width: fit-content;
  min-width: 50%;
  margin: 0 auto 15px;
}

.taskbar-mask {
  position: absolute;
  inset: 0;
  background: var(--workbench-surface-1);
  backdrop-filter: blur(5px);
  -webkit-backdrop-filter: blur(5px);
}

.taskbar-content {
  position: relative;
  z-index: 1;
  display: flex;
  height: 100%;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  color: var(--workbench-on-picture);
}

.taskbar-cell {
  display: flex;
  width: 49px;
  height: 49px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--wb-radius-control);
  transition: background-color var(--wb-dur-base);
  cursor: pointer;
}

.taskbar-cell:hover,
.taskbar-clock:hover,
.taskbar-power:hover {
  background: var(--workbench-surface-3);
}

/* The empty-desk state: nothing to put away, so the cell stands down instead of eating presses. */
.taskbar-cell.is-idle {
  opacity: 0.45;
  cursor: default;
}

.taskbar-cell.is-idle:hover {
  background: transparent;
}

.taskbar-cell:focus-visible,
.taskbar-clock:focus-visible,
.taskbar-power:focus-visible {
  outline: 1px solid var(--workbench-focus-outline);
  outline-offset: -1px;
}

.taskbar-entry {
  position: relative;
}

/* The bell's cell carries the badge, so it is the positioning parent for it. */
.taskbar-bell {
  position: relative;
}

.taskbar-badge {
  position: absolute;
  top: 6px;
  right: 6px;
  min-width: 16px;
  padding: 0 4px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
  text-align: center;
  color: var(--workbench-on-wallpaper);
  background: var(--workbench-danger);
}

/* The plate is the entry's 32px picture: the icon inside it is smaller so the colour still reads. */
.taskbar-plate {
  display: flex;
  width: 32px;
  height: 32px;
  align-items: center;
  justify-content: center;
  border-radius: 7px;
  color: var(--workbench-on-picture);
}

/*
 * The front window's mark: a 3px bar at the cell's left edge, the launch-dock convention. It grows
 * vertically into place rather than reflowing the cell, and the front window's cell carries the
 * wash the hover state uses, so the front reads by two cues — the bar and the brighter ground.
 */
.taskbar-mark {
  position: absolute;
  top: 14px;
  bottom: 14px;
  left: 3px;
  width: 3px;
  border-radius: 2px;
  background: var(--workbench-accent);
  transform: scaleY(0);
  transition: transform var(--wb-dur-slow);
}

.taskbar-entry.is-active {
  background: var(--workbench-surface-3);
}

.taskbar-entry.is-active .taskbar-mark {
  transform: scaleY(1);
}

/* The hairline between segments: the glass border the launch docks draw their sections with. */
.taskbar-divider {
  width: 1px;
  height: 26px;
  flex: none;
  margin: 0 4px;
  background: var(--workbench-glass-border);
}

.taskbar-spacer {
  flex: 1;
}

.taskbar-clock {
  display: flex;
  height: 49px;
  flex: none;
  align-items: center;
  padding: 0 10px;
  border-radius: var(--wb-radius-control);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  transition: background-color var(--wb-dur-base);
  cursor: pointer;
}

.taskbar-power {
  display: flex;
  height: 49px;
  flex: none;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  border-radius: var(--wb-radius-control);
  font-size: 13px;
  transition: background-color var(--wb-dur-base);
  cursor: pointer;
}
</style>
