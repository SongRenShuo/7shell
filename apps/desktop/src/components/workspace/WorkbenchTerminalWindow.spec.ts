/**
 * The desktop's terminal window: a strip of shells in one frame.
 *
 * The store's own suite says what opening and closing a terminal tab does, and
 * `WorkbenchPane.spec.ts` says how a door reaches it. What can only be seen here is the frame's own
 * three answers — which tab is in front, what a switch keeps alive, and what a close takes with it —
 * because none of them is a store rule: they are the strip's.
 *
 * The pane inside is replaced by a stub. A real one needs xterm and a laid-out document to exist at
 * all, and the question here is not how a terminal draws a screen — it is whether the frame keeps
 * that screen mounted when the tab goes behind another one.
 */
import { createPinia, setActivePinia } from "pinia";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Every pane the frame instantiated, so a switch can be proved not to rebuild one. */
const mountedPanes: string[] = [];
let disposedPanes = 0;

vi.mock("@/components/terminal/TerminalPane.vue", () => ({
  default: defineComponent({
    props: {
      handle: { type: String, required: true },
      active: { type: Boolean, required: true },
      interactive: { type: Boolean, required: true },
    },
    setup(props) {
      mountedPanes.push(props.handle);
      return () => h("div", { class: "terminal-surface", "data-stub-handle": props.handle });
    },
    unmounted() {
      disposedPanes += 1;
    },
  }),
}));

import { i18n } from "@/i18n";
import WorkbenchTerminalWindow from "@/components/workspace/WorkbenchTerminalWindow.vue";
import { useTerminalsStore, type TerminalTab } from "@/stores/terminals";
import type { Session } from "@/types/session";

const session: Session = {
  id: "desk-1",
  name: "lab desk",
  protocol: "linuxDesk",
  host: "lab.example.test",
  port: 22,
  user: "root",
  auth: { method: "password", hasSecret: true },
  terminal: {
    terminalType: "xterm-256color",
    keepaliveSeconds: 30,
    encoding: "utf-8",
    backspace: "del",
    forwardAgent: false,
    record: false,
  },
  updatedAt: 1_700_000_000,
};

function terminalTab(id: string, handle: string | null, status: TerminalTab["status"] = "open"): TerminalTab {
  return {
    kind: "terminal",
    id,
    session,
    handle,
    status,
    failure: null,
    panel: null,
    windowed: true,
  };
}

let app: App | undefined;
let host: HTMLDivElement;
let titles: string[];
let activated: string[];
let closed: string[];
let newTabs: number;

async function render(tabIds: readonly string[], activeId: string | null, active = true): Promise<void> {
  app = createApp({
    render: () =>
      h(WorkbenchTerminalWindow, {
        tabIds,
        activeId,
        active,
        onActivate: (id: string) => activated.push(id),
        "onClose-tab": (id: string) => closed.push(id),
        "onNew-tab": () => {
          newTabs += 1;
        },
        "onUpdate:title": (title: string) => titles.push(title),
      }),
  }).use(i18n);

  host = document.createElement("div");
  document.body.append(host);
  app.mount(host);
  await nextTick();
}

/** The rows the strip drew, in the order it drew them. */
function tabRows(): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>("[data-terminal-tab]")];
}

/** Every shell's wrapper, hidden ones included — the hidden ones are what keep their screens. */
function panes(): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>("[data-terminal-pane]")];
}

function visiblePane(): HTMLElement | null {
  return panes().find((pane) => pane.style.display !== "none") ?? null;
}

beforeEach(() => {
  setActivePinia(createPinia());
  mountedPanes.length = 0;
  disposedPanes = 0;
  titles = [];
  activated = [];
  closed = [];
  newTabs = 0;
  localStorage.clear();

  const terminals = useTerminalsStore();
  terminals.tabs = [terminalTab("t1", "h1"), terminalTab("t2", "h2")];
  terminals.openedOrder = ["t1", "t2"];
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
  document.body.innerHTML = "";
  localStorage.clear();
});

describe("the strip", () => {
  it("draws one row per shell the frame carries", async () => {
    await render(["t1", "t2"], "t1");

    expect(tabRows().map((row) => row.textContent?.trim())).toEqual(["lab desk", "lab desk (1)"]);
    expect(host.querySelector("[data-terminal-new-tab]"), "the strip offers another shell").not.toBeNull();
  });

  it("marks the tab in front, and only that one", async () => {
    await render(["t1", "t2"], "t2");

    expect(tabRows().map((row) => row.getAttribute("aria-current"))).toEqual([null, "true"]);
  });

  it("says which tab a click asked for", async () => {
    await render(["t1", "t2"], "t1");

    tabRows()[1]?.click();
    await nextTick();

    expect(activated).toEqual(["t2"]);
  });

  it("says which tab a cross asked to close", async () => {
    await render(["t1", "t2"], "t1");

    host.querySelector<HTMLElement>('[data-terminal-tab-close="t2"]')?.click();
    await nextTick();

    expect(closed).toEqual(["t2"]);
  });

  it("asks the desk for another shell from the plus", async () => {
    await render(["t1"], "t1");

    host.querySelector<HTMLElement>("[data-terminal-new-tab]")?.click();
    await nextTick();

    expect(newTabs).toBe(1);
  });

  it("drops a tab the store no longer has instead of drawing a blank row", async () => {
    useTerminalsStore().tabs = [terminalTab("t1", "h1")];
    await render(["t1", "t2"], "t1");

    expect(tabRows()).toHaveLength(1);
  });
});

describe("the shells behind the strip", () => {
  it("keeps every shell mounted, and shows only the one in front", async () => {
    await render(["t1", "t2"], "t1");

    expect(panes(), "both shells are on the page").toHaveLength(2);
    expect(mountedPanes).toEqual(["h1", "h2"]);
    expect(visiblePane()?.querySelector("[data-stub-handle]")?.getAttribute("data-stub-handle")).toBe("h1");
  });

  it("switches the visible shell without rebuilding either of them", async () => {
    const front = ref<string | null>("t1");
    app = createApp({
      render: () =>
        h(WorkbenchTerminalWindow, {
          tabIds: ["t1", "t2"],
          activeId: front.value,
          active: true,
          onActivate: (id: string) => activated.push(id),
          "onClose-tab": (id: string) => closed.push(id),
          "onNew-tab": () => {
            newTabs += 1;
          },
          "onUpdate:title": (title: string) => titles.push(title),
        }),
    }).use(i18n);
    host = document.createElement("div");
    document.body.append(host);
    app.mount(host);
    await nextTick();

    expect(visiblePane()?.querySelector("[data-stub-handle]")?.getAttribute("data-stub-handle")).toBe("h1");

    // The desk moves the front tab, which is what a click on the second row does.
    front.value = "t2";
    await nextTick();

    expect(mountedPanes, "no shell was instantiated a second time").toEqual(["h1", "h2"]);
    expect(visiblePane()?.querySelector("[data-stub-handle]")?.getAttribute("data-stub-handle")).toBe("h2");
    expect(disposedPanes, "and neither of them was torn down").toBe(0);
  });

  it("falls back to the first tab when the desk named one that has gone", async () => {
    await render(["t1", "t2"], "t9");

    expect(visiblePane()?.querySelector("[data-stub-handle]")?.getAttribute("data-stub-handle")).toBe("h1");
  });

  it("offers the way back for a shell that never got a handle", async () => {
    useTerminalsStore().tabs = [terminalTab("t1", null, "ended")];
    await render(["t1"], "t1");

    expect(host.querySelector('[data-terminal-reconnect="t1"]'), "an ended shell keeps its place").not.toBeNull();
    expect(mountedPanes, "and draws no screen for a handle that is gone").toEqual([]);
  });

  it("disposes every shell when the frame goes", async () => {
    await render(["t1", "t2"], "t1");

    app?.unmount();
    app = undefined;

    expect(disposedPanes).toBe(2);
  });
});

describe("the title", () => {
  it("names the shell in front, which is what the desk's title bar reads", async () => {
    await render(["t1", "t2"], "t2");

    expect(titles.at(-1)).toBe("lab desk (1)");
  });

  it("says the window's own name when it carries nothing", async () => {
    await render([], null);

    expect(titles.at(-1)).toBe("Terminal");
  });
});
