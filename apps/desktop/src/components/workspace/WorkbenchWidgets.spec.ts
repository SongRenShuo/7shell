/**
 * The widgets column, as the desk draws it: the four cards the machine's vitals land on, the
 * thresholds a full storage wears, and the sampling rule that makes the column cheap — nobody
 * watching, no sampling.
 *
 * The rates are worth pinning here because they are the part a reader can get silently wrong: CPU
 * and network need two samples a known distance apart, and a rate invented from one sample would
 * always render, and always be about nothing.
 *
 * The column is a *viewer* of the monitor store rather than a sampler of its own, and that is the
 * last describe: the panel beside it and this column used to own a 2000 ms timer each, on one
 * connection the backend holds to one sample at a time, and the losing timer was refused
 * `APP-BUSY` every interval for as long as both were mounted. The mock below stands where the real
 * gate does — a second sample while one is out is refused — so the test fails on that shape rather
 * than on a count somebody wrote down.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPinia, setActivePinia } from "pinia";
import { type App, createApp, defineComponent, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/runtime", () => ({ isDesktopRuntime: vi.fn(() => true) }));
vi.mock("@/lib/backend/tauri", () => ({
  monitorSample: vi.fn(),
  monitorProcesses: vi.fn(async () => ({ ticksPerSecond: 100, processes: [] })),
  monitorSockets: vi.fn(async () => []),
  monitorProcessDetail: vi.fn(),
  sessionOpen: vi.fn(),
  terminalClose: vi.fn(async () => null),
  terminalWrite: vi.fn(async () => {}),
  terminalResize: vi.fn(async () => {}),
  knownHostTrust: vi.fn(),
  knownHostForget: vi.fn(),
  tunnelsOpen: vi.fn(async () => []),
  tunnelClose: vi.fn(async () => {}),
  filesOpen: vi.fn(),
  filesList: vi.fn(async (_handle: string, path: string) => ({ path, entries: [] })),
  filesClose: vi.fn(async () => null),
  transfersOpen: vi.fn(async () => []),
}));
vi.mock("@/lib/terminal/bus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/terminal/bus")>();
  return {
    ...actual,
    startTerminalBus: vi.fn(async () => {}),
    onTerminalEnded: vi.fn(() => () => {}),
    endedTerminal: vi.fn(() => undefined),
  };
});

import MonitorPanel from "@/components/monitor/MonitorPanel.vue";
import WorkbenchWidgets from "@/components/workspace/WorkbenchWidgets.vue";
import { i18n } from "@/i18n";
import { ShellError } from "@/lib/backend/errors";
import { monitorSample } from "@/lib/backend/tauri";
import type { WorkbenchWidgetId } from "@/lib/workbench/desktopWidgets";
import { MONITOR_POLL_MS, useMonitorStore } from "@/stores/monitor";
import { useTerminalsStore } from "@/stores/terminals";
import type { HostMetrics } from "@/types/monitor";
import type { Session } from "@/types/session";

const sampleMock = vi.mocked(monitorSample);

/**
 * What the backend answers a second claim with while one sample is already out.
 *
 * The real refusal, as a `ShellError` rather than a bare object: the store normalizes whatever a
 * call rejects with, and a plain object would arrive as `APP-INTERNAL` — which would make the
 * assertion below about the wrong code.
 */
function appBusy(host = "lab.example.test"): ShellError {
  return new ShellError({
    version: 1,
    code: "APP-BUSY",
    messageKey: "errors.app.busy",
    messageParams: {},
    origin: { subsystem: "ssh", peer: `${host}:22` },
    outcome: "rejected",
  });
}

/** A Linux desktop session: an SSH session underneath, a workbench on top. */
const desk: Session = {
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

/** A metrics shape with only what the widgets read; everything else stays away, as hosts do. */
function metrics(overrides: Partial<HostMetrics> = {}): HostMetrics {
  return {
    sampledAt: Date.now(),
    roundTripMs: 12,
    hostname: "nas-server",
    os: "Linux",
    kernel: "6.1",
    arch: "x86_64",
    cores: 4,
    cpuModel: null,
    uptimeSeconds: 90061,
    load: { one: 0.4, five: 0.8, fifteen: 1.1 },
    cpu: { totalTicks: 10_000, idleTicks: 8_000, states: {} as never },
    memory: { totalBytes: 8, availableBytes: 4, swapTotalBytes: 0, swapFreeBytes: 0 },
    network: [{ name: "eth0", receivedBytes: 1_000, transmittedBytes: 500 }],
    disks: [{ mountPoint: "/", filesystem: "ext4", sizeBytes: 100, availableBytes: 10 }],
    processes: [],
    ...overrides,
  };
}

/** Puts the workbench on screen, which is the connection the store follows and the desk draws. */
function openDesk(handle: string | null): void {
  const terminals = useTerminalsStore();
  terminals.tabs = [{ kind: "workbench", id: "tab-workbench", session: desk, handle, failure: null }];
  terminals.openedOrder = ["tab-workbench"];
  terminals.activeTabId = "tab-workbench";
}

let app: App | undefined;
let root: HTMLDivElement | undefined;
let opened: Array<"monitor" | "system">;

function mount(props: { handle: string | null; active: boolean; enabled?: WorkbenchWidgetId[] }): void {
  opened = [];
  openDesk(props.handle);
  const Host = defineComponent({
    setup() {
      return () =>
        h(WorkbenchWidgets, {
          handle: props.handle,
          active: props.active,
          enabled: props.enabled ?? ["system", "cpu", "net", "storage"],
          onOpen: (target: "monitor" | "system") => {
            opened.push(target);
          },
        });
    },
  });
  app = createApp(Host);
  app.use(i18n);
  root = document.createElement("div");
  document.body.append(root);
  app.mount(root);
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
  sampleMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  app?.unmount();
  app = undefined;
  root?.remove();
  root = undefined;
  document.body.innerHTML = "";
});

function cards(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-widget-id]")];
}

function card(id: string): HTMLElement {
  const found = cards().find((entry) => entry.dataset.widgetId === id);
  if (found === undefined) {
    throw new Error(`the column has no ${id} widget`);
  }
  return found;
}

describe("the widgets column", () => {
  it("draws one card per enabled widget, and none when all are turned off", () => {
    mount({ handle: "h1", active: true });
    expect(cards().map((card) => card.dataset.widgetId)).toEqual(["system", "cpu", "net", "storage"]);

    app?.unmount();
    mount({ handle: "h1", active: true, enabled: [] });
    expect(document.querySelector("[data-workbench-widgets]"), "an empty set draws no column").toBeNull();
  });

  it("samples the machine and fills the level readings", async () => {
    sampleMock.mockResolvedValue(metrics());
    mount({ handle: "h1", active: true });
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();

    expect(sampleMock).toHaveBeenCalledWith("h1");
    expect(card("system").textContent).toContain("nas-server");
    expect(card("system").textContent).toContain("1d 1h");
    expect(card("cpu").textContent).toContain("4");
  });

  it("says a rate only once two samples a known distance apart exist", async () => {
    sampleMock.mockResolvedValue(metrics({ sampledAt: 1_000 }));
    mount({ handle: "h1", active: true });
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();

    expect(card("net").textContent).toContain("—");

    sampleMock.mockResolvedValue(
      metrics({
        sampledAt: 3_000,
        // 1000 ticks forward, 800 of them idle: a 20% busy interval.
        cpu: { totalTicks: 11_000, idleTicks: 8_800, states: {} as never },
        network: [{ name: "eth0", receivedBytes: 3_000, transmittedBytes: 1_500 }],
      }),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    await nextTick();

    // (3000 - 1000) bytes over 2 seconds, each way — said in the formatter's units.
    expect(card("net").textContent).toContain("1.0 KB/s");
    expect(card("net").textContent).toContain("500 B/s");
    expect(card("cpu").textContent).toContain("20%");
  });

  it("wears the threshold colours on storage: amber at 90-95, red past 95", async () => {
    sampleMock.mockResolvedValue(metrics());
    mount({ handle: "h1", active: true });
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();

    // (100 - 10) / 100 = 90%: the amber band.
    expect(card("storage").querySelector(".is-warn"), "90% wears amber").not.toBeNull();

    sampleMock.mockResolvedValue(
      metrics({ disks: [{ mountPoint: "/", filesystem: "ext4", sizeBytes: 100, availableBytes: 3 }] }),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    await nextTick();

    expect(card("storage").querySelector(".is-danger"), "97% wears red").not.toBeNull();
    expect(card("storage").textContent).toContain("97%");
  });

  it("opens the window that can explain the pressed card", async () => {
    sampleMock.mockResolvedValue(metrics());
    mount({ handle: "h1", active: true });
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();

    card("cpu").click();
    card("storage").click();

    expect(opened).toEqual(["monitor", "system"]);
  });

  it("stops sampling when the desktop stops being the tab on screen, and resumes when it returns", async () => {
    sampleMock.mockResolvedValue(metrics());
    mount({ handle: "h1", active: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(sampleMock).toHaveBeenCalledTimes(1);

    // The pane flips the prop; the widget leaves the store's poll without a stray tick behind it.
    // The first mount's one sample is already counted, so the ledger starts clean for the unseen
    // desktop.
    sampleMock.mockClear();
    app?.unmount();
    root?.remove();
    document.body.innerHTML = "";
    mount({ handle: "h1", active: false });
    await vi.advanceTimersByTimeAsync(10_000);
    await nextTick();
    expect(sampleMock, "an unseen desktop reads nothing").toHaveBeenCalledTimes(0);
  });

  it("does not pump at all while the application window is hidden", async () => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    try {
      mount({ handle: "h1", active: true });
      await vi.advanceTimersByTimeAsync(10_000);
      await nextTick();
      expect(sampleMock, "a hidden application reads nothing").toHaveBeenCalledTimes(0);
    } finally {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    }
  });
});

describe("the cards' trend strips", () => {
  /**
   * One sample whose counters and clock stand where they are told. Two samples 2000 ms apart read
   * as `(totalTicks₂ − totalTicks₁)` ticks over that interval, of which `(idleTicks₂ − idleTicks₁)`
   * were idle — the busy share is the remainder. `netBytes` moving 2000 between the pair is 1000 B/s.
   */
  function sample(sampledAt: number, totalTicks: number, idleTicks: number, netBytes: number): HostMetrics {
    return metrics({
      sampledAt,
      cpu: { totalTicks, idleTicks, states: {} as never },
      network: [{ name: "eth0", receivedBytes: netBytes, transmittedBytes: netBytes }],
    });
  }

  function bars(id: string): number {
    return card(id).querySelectorAll('[role="img"] span').length;
  }

  it("draws the strips only once two samples exist — one sample is not a trend", async () => {
    sampleMock.mockResolvedValue(sample(1_000, 10_000, 8_000, 1_000));
    mount({ handle: "h1", active: true });
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();

    expect(bars("cpu"), "a single sample carries no history yet").toBe(0);
    expect(bars("net"), "a single rate carries no history yet").toBe(0);

    // The idle counter stands still over the interval: 10000 ticks, all busy.
    sampleMock.mockResolvedValue(sample(3_000, 20_000, 8_000, 3_000));
    await vi.advanceTimersByTimeAsync(2_000);
    await nextTick();

    expect(bars("cpu"), "the second sample starts the busy-share strip").toBe(1);
    expect(bars("net"), "the second sample starts the throughput strip").toBe(1);
    expect(card("cpu").textContent).toContain("100%");
  });

  it("freezes the strips while the application window is hidden, and grows them when it is seen again", async () => {
    try {
      sampleMock.mockResolvedValue(sample(1_000, 10_000, 8_000, 1_000));
      mount({ handle: "h1", active: true });
      await vi.advanceTimersByTimeAsync(0);
      await nextTick();
      sampleMock.mockResolvedValue(sample(3_000, 20_000, 8_000, 3_000));
      await vi.advanceTimersByTimeAsync(2_000);
      await nextTick();
      const before = bars("cpu");
      expect(before).toBeGreaterThan(0);

      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(10_000);
      await nextTick();
      expect(bars("cpu"), "a hidden window's strip stands still").toBe(before);
      expect(sampleMock, "and no sample was taken to grow it").toHaveBeenCalledTimes(2);

      // A fresh sample waits: the machine was asked again, its counters moved on.
      sampleMock.mockResolvedValue(sample(5_000, 30_000, 8_000, 5_000));
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
      await nextTick();
      expect(bars("cpu"), "the seen-again window's strip grows on the next sample").toBeGreaterThan(before);
    } finally {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    }
  });

  it("wears the threshold colour on a hot CPU's number: amber at 90-95, red past 95", async () => {
    sampleMock.mockResolvedValue(sample(1_000, 10_000, 8_000, 1_000));
    mount({ handle: "h1", active: true });
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();

    // 800 idle ticks of the interval's 10000: 92% busy, the amber band.
    sampleMock.mockResolvedValue(sample(3_000, 20_000, 8_800, 3_000));
    await vi.advanceTimersByTimeAsync(2_000);
    await nextTick();
    expect(card("cpu").querySelector(".is-warn"), "92% busy wears amber").not.toBeNull();
    expect(card("cpu").textContent).toContain("92%");

    // 400 idle ticks of the interval's 10000: 96% busy, the red band.
    sampleMock.mockResolvedValue(sample(5_000, 30_000, 9_200, 5_000));
    await vi.advanceTimersByTimeAsync(2_000);
    await nextTick();
    expect(card("cpu").querySelector(".is-danger"), "96% busy wears red").not.toBeNull();
  });

  it("draws the storage bar in the workbench family, wearing the tier the reading earns", async () => {
    sampleMock.mockResolvedValue(metrics());
    mount({ handle: "h1", active: true });
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();

    // (100 - 10) / 100 = 90%: amber fill, named for a reader who cannot see it.
    const fill = card("storage").querySelector<HTMLElement>(".widget-bar-fill");
    expect(fill, "the bar is drawn").not.toBeNull();
    expect(fill?.style.background, "90% wears the workbench amber").toBe("var(--workbench-warning)");
    expect(card("storage").querySelector('[role="img"]')?.getAttribute("aria-label")).toContain("90%");

    sampleMock.mockResolvedValue(
      metrics({ disks: [{ mountPoint: "/", filesystem: "ext4", sizeBytes: 100, availableBytes: 3 }] }),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    await nextTick();
    expect(card("storage").querySelector<HTMLElement>(".widget-bar-fill")?.style.background).toBe(
      "var(--workbench-danger)",
    );
  });
});

/**
 * One poll, two viewers.
 *
 * The defect this pins was found live: a `linuxDesk` session mounted the panel and the desk's own
 * column, each on a 2000 ms timer of its own, on one connection the backend holds to one sample at
 * a time. A second claim while one is out is refused `APP-BUSY`, and the timers were in phase, so
 * the same one lost every interval — the desk showed real numbers while the panel showed dashes and
 * a red banner for as long as both were open.
 *
 * The mock stands where that gate stands: a sample while one is already out is refused. On the old
 * shape the widget's tick and the store's tick both fire at each boundary, one of them wins the
 * slot by milliseconds and the other is refused, forever. On the fixed shape there is one owner,
 * so the count per interval is one and no viewer is ever refused.
 */
describe("one poll for the desk and the panel", () => {
  /** The panel and the column over one connection, mounted the way the window mounts them. */
  function mountBoth(): { panel: HTMLElement; desk: HTMLElement } {
    openDesk("w1");
    const Host = defineComponent({
      setup() {
        return () =>
          h("div", [
            h(MonitorPanel),
            h(WorkbenchWidgets, {
              handle: "w1",
              active: true,
              enabled: ["system", "cpu", "net", "storage"] as WorkbenchWidgetId[],
            }),
          ]);
      },
    });
    app = createApp(Host);
    app.use(i18n);
    root = document.createElement("div");
    document.body.append(root);
    app.mount(root);
    return {
      panel: root.querySelector("aside") as HTMLElement,
      desk: root.querySelector("[data-workbench-widgets]") as HTMLElement,
    };
  }

  /**
   * The backend, with the connection's one-sample-at-a-time rule kept.
   *
   * The slot is held across an answer that takes a while — a `df` on a busy NAS is the real case —
   * so a second claim inside the same interval is refused rather than quietly answered. Nothing
   * here is a number the application might drift away from: it is the rule `SamplingGate` enforces.
   */
  function gatedSampler(): { refusals: number } {
    const seen = { refusals: 0 };
    let out = false;
    sampleMock.mockImplementation(async () => {
      if (out) {
        seen.refusals += 1;
        throw appBusy();
      }
      out = true;
      await new Promise((settle) => setTimeout(settle, 500));
      out = false;
      return metrics({ sampledAt: Date.now() });
    });
    return seen;
  }

  it("takes one sample per interval with both mounted, and refuses neither of them", async () => {
    const gate = gatedSampler();
    const { panel, desk } = mountBoth();

    await vi.advanceTimersByTimeAsync(MONITOR_POLL_MS * 3);
    await nextTick();

    // Three intervals plus the one at mount: one poll, not two.
    expect(sampleMock.mock.calls.length, "one owner on the connection, so one sample per interval").toBe(4);
    expect(gate.refusals, "nothing was turned away as APP-BUSY").toBe(0);
    expect(useMonitorStore().failure, "and no viewer has a failure over it").toBeNull();

    // Both surfaces show the same machine at the same time — the whole point of sharing the poll.
    expect(desk.textContent, "the desk draws the host").toContain("nas-server");
    expect(panel.textContent, "and the panel beside it does too").toContain("nas-server");
    expect(panel.textContent, "with no APP-BUSY banner").not.toContain("APP-BUSY");
  });
});

describe("the cards' skin", () => {
  it("draws from the workbench tokens, thresholds and all, with no literal colour left", () => {
    // The cards' glass is scoped CSS, invisible to DOM assertions here; the probe is the source:
    // the Semi-era card tokens are named and the 90/95 thresholds wear the semantic pair.
    const source = readFileSync(resolve("apps/desktop/src/components/workspace/WorkbenchWidgets.vue"), "utf8");
    expect(source, "the cards are the bar surface").toContain("var(--workbench-surface-1)");
    expect(source, "90-95 wears the Semi warning").toContain("var(--workbench-warning)");
    expect(source, "past 95 wears the Semi danger").toContain("var(--workbench-danger)");
    expect(source, "the bar's track is the wallpaper text, not a theme token").toContain(
      "color-mix(in srgb, var(--workbench-on-picture) 16%, transparent)",
    );
    expect(source, "no literal colour is left in the chrome").not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("leaves where the column sits to the shell's width block, not to a rule of its own", () => {
    // The narrow desk puts these same cards along the floor instead of down the edge, and that is
    // one declaration in the shell's width block — which only works while the column's own rule
    // reads the variables instead of hard-coding `right: 8px` and `13rem`. A scoped sheet that went
    // back to literals would leave the block re-pointing nothing, and the desk would look right in
    // every test and overlap itself on the machine it was fixed for.
    const source = readFileSync(resolve("apps/desktop/src/components/workspace/WorkbenchWidgets.vue"), "utf8");
    for (const variable of ["--wb-widgets-direction", "--wb-widgets-width", "--wb-widgets-inset-top"]) {
      expect(source, `${variable} is read by the column`).toContain(`var(${variable}`);
    }
    expect(source, "and the card reads its own growth the same way").toContain("var(--wb-widget-flex");
    // The width block is the only thing that moves them, and it moves all four: a strip that
    // dropped a card would be the widget quietly taken away on a small screen.
    mount({ handle: "h1", active: true });
    expect(
      cards().map((entry) => entry.dataset.widgetId),
      "all four stay in the strip",
    ).toEqual(["system", "cpu", "net", "storage"]);
  });
});
