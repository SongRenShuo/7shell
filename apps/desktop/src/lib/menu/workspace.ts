/**
 * What can be done to a tab in the workspace strip.
 *
 * A terminal's menu is about its connection as much as about its tab: a duplicate is one more
 * connection to the same machine, reconnecting is the same thing again, and disconnecting leaves the
 * tab where it is so the place can be reconnected. A browser and the pages have no connection of
 * their own, so those entries are not offered there at all rather than offered disabled.
 *
 * Closing the others, closing the ones to the right and closing everything are words rather than
 * modifier keys: this strip has no place to print a shortcut, and a menu that is only reachable with
 * the mouse should not need one.
 */
import {
  CircleX,
  Columns2,
  Copy,
  ExternalLink,
  PanelBottom,
  PanelLeft,
  PanelLeftClose,
  PanelRight,
  PanelRightClose,
  Plug,
  Power,
  Plus,
  RotateCw,
  Rows2,
  SquareX,
  X,
} from "@lucide/vue";

import type { DockedPanelPlacement, TerminalPanelPlacement } from "@/types/app";

import type { MenuEntry } from "./types";

export interface TabMenuState {
  /** Which half of the workspace this is: neither page has a stream to reconnect. */
  readonly kind:
    | "terminal"
    | "files"
    | "workbench"
    | "inspect"
    | "settings"
    | "batch"
    | "container"
    | "kubernetes"
    | "vmware";
  /** `null` for a page, which has no stream of its own to have ended. */
  readonly status: "open" | "ended" | "failed" | null;
  /** Whether it is already drawing a browser: one with a handle must not be opened a second time. */
  readonly hasHandle: boolean;
  /** Where it sits in the strip, and how many there are — what "the others" and "the right" mean. */
  readonly index: number;
  readonly total: number;
  /** How many terminal tabs in the strip are not open, which is what "connect all" would reach. */
  readonly reconnectable: number;
  /**
   * Whether handing this desktop to the system browser is a move the running host can make: only
   * the desktop shell carries the embedded host, so a browser never sees the entry at all rather
   * than seeing one that can only answer with an error.
   */
  readonly browserOpenable?: boolean;
  /** Whether the tab's shell can be split: a terminal still authenticating has no pane to split. */
  readonly canSplit?: boolean;
}

export interface TabMenuActions {
  readonly duplicate: () => void;
  readonly close: () => void;
  readonly closeOthers: () => void;
  readonly closeToTheLeft: () => void;
  readonly closeToTheRight: () => void;
  readonly closeAll: () => void;
  readonly reconnect: () => void;
  readonly reconnectAll: () => void;
  readonly disconnect: () => void;
  /** Hands the desktop to the system browser; present only where the state may ask for it. */
  readonly openInBrowser?: () => void;
  /** Splits the terminal beside or below itself; present only for a terminal's own menu. */
  readonly splitRight?: () => void;
  readonly splitDown?: () => void;
  readonly chooseSplit?: () => void;
}

/** Whether this tab is one the interface would offer a retry for. */
export function canReconnect(state: TabMenuState): boolean {
  if (state.kind === "inspect" || state.kind === "settings" || state.kind === "batch") {
    return false;
  }
  if (state.kind === "files") {
    return !state.hasHandle;
  }
  // A workbench has no stream to end, so the handle is its whole answer: one there means the
  // connection is up and there is nothing to retry, one gone means the open is the retry.
  if (state.kind === "workbench") {
    return !state.hasHandle;
  }
  if (state.kind === "container" || state.kind === "kubernetes") {
    return false;
  }
  return state.status !== "open";
}

/** Where the file panel may sit, as one menu with a tick on the remembered answer. */
export interface PanelPlacementActions {
  readonly choose: (placement: TerminalPanelPlacement) => void;
}

export function panelPlacementMenu(current: TerminalPanelPlacement, actions: PanelPlacementActions): MenuEntry[] {
  return [
    {
      kind: "action",
      id: "panel-bottom",
      labelKey: "terminal.panel.placeBottom",
      icon: PanelBottom,
      checked: current === "bottom",
      run: () => actions.choose("bottom"),
    },
    {
      kind: "action",
      id: "panel-left",
      labelKey: "terminal.panel.placeLeft",
      icon: PanelLeft,
      checked: current === "left",
      run: () => actions.choose("left"),
    },
    {
      kind: "action",
      id: "panel-right",
      labelKey: "terminal.panel.placeRight",
      icon: PanelRight,
      checked: current === "right",
      run: () => actions.choose("right"),
    },
    {
      kind: "action",
      id: "panel-tab",
      labelKey: "terminal.panel.placeTab",
      icon: ExternalLink,
      checked: current === "tab",
      run: () => actions.choose("tab"),
    },
  ];
}

/** The commands half moves the same way, but has no standalone tab to move to. */
export interface CommandPanelPlacementActions {
  readonly choose: (placement: DockedPanelPlacement) => void;
}

export function commandPanelPlacementMenu(
  current: DockedPanelPlacement,
  actions: CommandPanelPlacementActions,
): MenuEntry[] {
  return [
    {
      kind: "action",
      id: "command-panel-bottom",
      labelKey: "terminal.panel.placeBottom",
      icon: PanelBottom,
      checked: current === "bottom",
      run: () => actions.choose("bottom"),
    },
    {
      kind: "action",
      id: "command-panel-left",
      labelKey: "terminal.panel.placeLeft",
      icon: PanelLeft,
      checked: current === "left",
      run: () => actions.choose("left"),
    },
    {
      kind: "action",
      id: "command-panel-right",
      labelKey: "terminal.panel.placeRight",
      icon: PanelRight,
      checked: current === "right",
      run: () => actions.choose("right"),
    },
  ];
}

export function tabMenu(state: TabMenuState, actions: TabMenuActions): MenuEntry[] {
  const others = state.total - 1;
  const closing: MenuEntry[] = [
    { kind: "action", id: "close", labelKey: "common.action.close", icon: X, run: () => actions.close() },
    {
      kind: "action",
      id: "close-others",
      labelKey: "menu.closeOthers",
      icon: SquareX,
      disabled: others === 0,
      run: () => actions.closeOthers(),
    },
    {
      kind: "action",
      id: "close-left",
      labelKey: "menu.closeLeft",
      icon: PanelLeftClose,
      disabled: state.index === 0,
      run: () => actions.closeToTheLeft(),
    },
    {
      kind: "action",
      id: "close-right",
      labelKey: "menu.closeRight",
      icon: PanelRightClose,
      disabled: state.index >= others,
      run: () => actions.closeToTheRight(),
    },
    {
      kind: "action",
      id: "close-all",
      labelKey: "menu.closeAll",
      icon: CircleX,
      run: () => actions.closeAll(),
    },
  ];

  if (state.kind === "terminal") {
    return [
      {
        kind: "action",
        id: "duplicate",
        labelKey: "menu.duplicateTab",
        icon: Copy,
        run: () => actions.duplicate(),
      },
      ...(actions.splitRight && actions.splitDown && actions.chooseSplit
        ? ([
            { kind: "separator", id: "sep-split" },
            {
              kind: "action",
              id: "split-right",
              labelKey: "terminal.split.right",
              icon: Columns2,
              disabled: state.canSplit === false,
              run: actions.splitRight,
            },
            {
              kind: "action",
              id: "split-down",
              labelKey: "terminal.split.down",
              icon: Rows2,
              disabled: state.canSplit === false,
              run: actions.splitDown,
            },
            {
              kind: "action",
              id: "choose-split",
              labelKey: "terminal.split.choose",
              icon: Plus,
              run: actions.chooseSplit,
            },
          ] satisfies MenuEntry[])
        : []),
      { kind: "separator", id: "sep-connection" },
      {
        kind: "action",
        id: "reconnect",
        labelKey: "menu.reconnect",
        icon: RotateCw,
        disabled: !canReconnect(state),
        run: () => actions.reconnect(),
      },
      {
        kind: "action",
        id: "reconnect-all",
        labelKey: "menu.connectAll",
        icon: Plug,
        disabled: state.reconnectable === 0,
        run: () => actions.reconnectAll(),
      },
      {
        kind: "action",
        id: "disconnect",
        labelKey: "menu.disconnect",
        icon: Power,
        disabled: state.status !== "open",
        run: () => actions.disconnect(),
      },
      { kind: "separator", id: "sep-close" },
      ...closing,
    ];
  }

  if (state.kind === "files") {
    return [
      {
        kind: "action",
        id: "reconnect",
        labelKey: "menu.reconnect",
        icon: RotateCw,
        disabled: !canReconnect(state),
        run: () => actions.reconnect(),
      },
      { kind: "separator", id: "sep-close" },
      ...closing,
    ];
  }

  // A desktop tab is the one shape whose face can be drawn somewhere else: the desktop shell hands
  // it to the system browser, the application's own tab collapses to a stub, and "open in browser"
  // again just re-asks — the shell reuses its host or starts it again.
  if (state.kind === "workbench" && state.browserOpenable === true) {
    return [
      {
        kind: "action",
        id: "open-in-browser",
        labelKey: "menu.openInBrowser",
        icon: ExternalLink,
        run: () => actions.openInBrowser?.(),
      },
      { kind: "separator", id: "sep-browser" },
      ...closing,
    ];
  }

  return closing;
}
