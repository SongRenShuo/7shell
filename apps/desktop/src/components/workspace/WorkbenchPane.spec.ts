/**
 * The workbench pane, as a person meets it: a desktop with icons, a right-click menu where the
 * thing under the pointer can answer, a taskbar of this session's tabs, and the one question the
 * desktop still asks before the machine does what it is told.
 *
 * The stores' suites already say what opening and closing the tabs behind these doors does, and the
 * ContextMenu component's own suite says how a menu is drawn. What can only be seen here is the
 * wiring — that the icons are doors and not pages, that a shortcut is remembered where shortcuts
 * live, that the taskbar mirrors the session's tabs, and that the power action travels with the
 * acknowledgement the confirmation is.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createPinia, setActivePinia } from "pinia";
import { type App, createApp, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/runtime", () => ({ isDesktopRuntime: vi.fn(() => true) }));
vi.mock("@/lib/backend/tauri", () => ({
  sessionOpen: vi.fn(),
  sessionSystem: vi.fn(),
  terminalClose: vi.fn(async () => null),
  filesOpen: vi.fn(),
  filesList: vi.fn(async (_handle: string, path: string) => ({ path, entries: [] })),
  filesClose: vi.fn(async () => null),
  transfersOpen: vi.fn(async () => []),
  tunnelsOpen: vi.fn(async () => []),
  workbenchPower: vi.fn(),
  trashList: vi.fn(async () => []),
  systemOverview: vi.fn(),
  systemJournal: vi.fn(),
  tunnelRuntimeOpen: vi.fn(),
  tunnelRuntimeStop: vi.fn(async () => {}),
  trashRestore: vi.fn(),
  trashRemove: vi.fn(),
  trashEmpty: vi.fn(),
  settingsGet: vi.fn(),
  settingsSet: vi.fn(async () => {}),
  onDesktopResized: vi.fn(async () => () => {}),
  onDesktopClosed: vi.fn(async () => () => {}),
  onDesktopFailed: vi.fn(async () => () => {}),
  onContainerStreamEnd: vi.fn(async () => () => {}),
  // The engine's own surface, for the tests that carry a docker window far enough to draw the
  // workspace: the store's connect reads the engine through these, exactly as the window's own
  // suite does. The default refusal below stays for the tests that never reach the engine.
  containerConnect: vi.fn(async () => "conn-1"),
  containerDisconnect: vi.fn(async () => {}),
  containerList: vi.fn(async () => [
    {
      id: "0123456789abcdef0123456789abcdef",
      name: "web",
      image: "nginx:latest",
      state: "running",
      status: "Up",
      ports: "",
      createdAt: "now",
    },
  ]),
  containerImages: vi.fn(async () => []),
  containerRuntimeInfo: vi.fn(async () => ({
    runtime: "docker",
    cpus: 2,
    memory: 1024,
    containersTotal: 1,
    containersByState: [{ state: "running", count: 1 }],
    imagesTotal: 0,
    imagesTagged: 0,
    imagesDangling: 0,
  })),
  containerNamespaces: vi.fn(async () => []),
  containerSetNamespace: vi.fn(async () => {}),
  containerAction: vi.fn(async () => {}),
  containerRename: vi.fn(async () => {}),
  containerCreate: vi.fn(async () => {}),
  containerInspect: vi.fn(),
  containerLogsStart: vi.fn(async () => "log-1"),
  containerStreamStop: vi.fn(async () => {}),
  containerExecOpen: vi.fn(async () => "pty-1"),
  containerImageInspect: vi.fn(),
  containerImageHistory: vi.fn(async () => []),
  containerImagePull: vi.fn(async () => "pull-1"),
  containerImagePush: vi.fn(async () => "push-1"),
  containerImageRemove: vi.fn(async () => {}),
  containerImagePrune: vi.fn(async () => {}),
  containerImageTag: vi.fn(async () => {}),
  containerImageCommit: vi.fn(),
  containerRegistryLogin: vi.fn(async () => {}),
  onContainerStreamLine: vi.fn(async () => () => {}),
  // The Docker manager asks for its engine when a window draws it. The jump's whole claim is that
  // the window opens; the engine's answer is another suite's subject, so this one refuses.
  desktopEngineOpen: vi.fn(async () => {
    throw new Error("engine unavailable in this suite");
  }),
}));

import WorkbenchPane from "@/components/workspace/WorkbenchPane.vue";
import { useToast } from "@/composables/useToast";
import { useContextMenu } from "@/composables/useContextMenu";
import { i18n } from "@/i18n";
import {
  desktopEngineOpen,
  filesClose,
  filesList,
  filesOpen,
  onContainerStreamEnd,
  sessionOpen,
  systemOverview,
  trashList,
  tunnelRuntimeOpen,
  workbenchPower,
} from "@/lib/backend/tauri";
import {
  readDesktopShortcuts,
  writeDesktopShortcuts,
  WORKBENCH_DESKTOP_SHORTCUTS_KEY,
  type DesktopShortcut,
} from "@/lib/workbench/desktopIcons";
import { DESKTOP_SHORTCUTS } from "@/lib/workbench/desktopShortcuts";
import { iconOrderKey } from "@/lib/workbench/iconOrder";
import { hiddenDoorsKey } from "@/lib/workbench/hiddenDoors";
import { useFilesStore } from "@/stores/files";
import { useNotificationsStore, type WorkbenchNotice } from "@/stores/notifications";
import { useTerminalsStore } from "@/stores/terminals";
import type { Session, TransferInfo } from "@/types/session";

const trashListMock = vi.mocked(trashList);
const systemOverviewMock = vi.mocked(systemOverview);

const sessionOpenMock = vi.mocked(sessionOpen);
const filesOpenMock = vi.mocked(filesOpen);
const filesListMock = vi.mocked(filesList);
const filesCloseMock = vi.mocked(filesClose);
const workbenchPowerMock = vi.mocked(workbenchPower);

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

/** The session with a wallpaper chosen, for the one case that is about the backdrop. */
const deskWithWallpaper: Session = { ...desk, workbench: { wallpaper: "aurora" } };

let host: HTMLDivElement;
let app: App | undefined;

/** Mounts the pane over a workbench tab whose connection is up, or as failed as the case needs. */
async function render(session: Session = desk, handle: string | null = "w1", active = true): Promise<void> {
  const terminals = useTerminalsStore();
  terminals.tabs = [{ kind: "workbench", id: "tab-workbench", session, handle, failure: null }];
  terminals.openedOrder = ["tab-workbench"];
  terminals.activeTabId = "tab-workbench";

  const tab = terminals.tabs[0];
  if (!tab || tab.kind !== "workbench") {
    throw new Error("the workspace has no workbench tab to draw");
  }
  app = createApp({
    render: () => h(WorkbenchPane, { tab, active }),
  }).use(i18n);
  app.mount(host);
  await nextTick();
}

/** Every desktop icon, in the order the grid draws them. */
function icons(): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>("[data-workbench-icon]")];
}

/** Every icon's label, in the order the grid draws them. */
function iconLabels(): (string | undefined)[] {
  return icons().map((entry) => entry.textContent?.trim());
}

/** The order this desktop draws before anybody arranges or hides anything: every door visible. */
const DEFAULT_ICON_LABELS = [
  "Home",
  "Terminal",
  "Docker",
  "Monitor",
  "System information",
  "System panel",
  "Transfers",
  "Forwards",
  "Services",
  "Logs",
  "Batch",
  "Trash",
];

function iconByLabel(label: string): HTMLElement {
  const found = icons().find((entry) => entry.textContent?.trim() === label);
  if (!found) {
    throw new Error(`the desktop has no icon saying ${label}`);
  }
  return found;
}

function taskbarEntries(): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>("[data-workbench-taskbar-entry]")];
}

/** The application ids the starter offers, closed or not: the sheet keeps its tiles in the DOM. */
function starterAppIds(): string[] {
  return [...host.querySelectorAll<HTMLElement>("[data-workbench-starter-app]")].map(
    (entry) => entry.dataset.appId ?? "",
  );
}

/** Opens the desktop's own settings dialog the way its menu does, and waits for it to draw. */
async function openSettings(): Promise<void> {
  fire(host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement, "contextmenu");
  await runMenuEntry(lastMenu(), "desktop-settings");
  await nextTick();
}

/** The settings checkbox of one hideable door, pressed the way a person presses it. */
function settingDoor(id: string): HTMLInputElement {
  const found = document.body.querySelector<HTMLInputElement>(`[data-workbench-setting-door][data-door-id="${id}"]`);
  if (!found) {
    throw new Error(`the settings dialog has no checkbox for ${id}`);
  }
  return found;
}

/** The context menu the pane last opened, read where the composable keeps it. */
function lastMenu(): ReturnType<typeof useContextMenu> {
  return useContextMenu();
}

/** Runs the one entry of the open menu whose id is given, the way a click on its row would. */
async function runMenuEntry(menu: ReturnType<typeof useContextMenu>, id: string): Promise<void> {
  const entry = menu.entries.value.find((candidate) => candidate.kind === "action" && candidate.id === id);
  if (!entry || entry.kind !== "action") {
    throw new Error(`the menu has no entry called ${id}`);
  }
  entry.run();
  await nextTick();
}

/** The one button in a dialog whose text is given, pressed the way a person presses it. */
function dialogButton(label: string): HTMLElement {
  const found = [...document.body.querySelectorAll<HTMLElement>("button")].find(
    (entry) => entry.textContent?.trim() === label,
  );
  if (!found) {
    throw new Error(`no dialog button says ${label}`);
  }
  return found;
}

function fire(element: HTMLElement, type: string): void {
  element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
}

/**
 * A desk jsdom has no layout for, so the work area measures 0x0 and the desk's own geometry —
 * snapping, the zones — would answer "no room" to everything. Tests that need the geometry give
 * the elements the desk's own 800x600 for the duration; the pane measures on mount, so the patch
 * has to be in place before the first render. {@link takeTheDeskBack} must run afterwards, and
 * every user of these registers it in an afterEach.
 */
function giveTheDeskItsSize(): void {
  for (const property of ["clientWidth", "clientHeight"] as const) {
    Object.defineProperty(HTMLElement.prototype, property, {
      configurable: true,
      get() {
        return property === "clientWidth" ? 800 : 600;
      },
    });
  }
}

function takeTheDeskBack(): void {
  for (const property of ["clientWidth", "clientHeight"] as const) {
    delete (HTMLElement.prototype as unknown as Record<string, unknown>)[property];
  }
}

/**
 * Drags one icon onto another — or onto the wallpaper, when `onto` is left out — the way a browser
 * does it: dragstart on the source, dragover and drop on the target, then dragend on the source.
 *
 * The events are plain `Event`s: what this pane reads from a drag is which icon was picked up and
 * which one was dropped on, and the transfer itself is only the browser's own carriage.
 */
function drag(from: HTMLElement, onto: HTMLElement | null = null): void {
  const target = onto ?? (host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement);
  from.dispatchEvent(new Event("dragstart", { bubbles: true }));
  target.dispatchEvent(new Event("dragover", { bubbles: true, cancelable: true }));
  target.dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
  from.dispatchEvent(new Event("dragend", { bubbles: true }));
}

/** Takes the pane down the way closing its tab does, leaving storage exactly as it is. */
function unmount(): void {
  app?.unmount();
  app = undefined;
  host.remove();
}

beforeEach(() => {
  setActivePinia(createPinia());
  host = document.body.appendChild(document.createElement("div"));
  localStorage.clear();
  sessionOpenMock.mockReset();
  filesOpenMock.mockReset();
  filesOpenMock.mockResolvedValue({
    kind: "opened",
    handle: "f1",
    sessionId: desk.id,
    listing: { path: "/root", entries: [] },
    packed: true,
  });
  workbenchPowerMock.mockReset();
  useToast().visible.value = false;
  useContextMenu().closeMenu();
});

afterEach(() => {
  app?.unmount();
  host.remove();
  localStorage.clear();
  useContextMenu().closeMenu();
});

describe("the workbench desktop", () => {
  it("lays the fixed doors out from the top left, the trash among them and openable", async () => {
    await render();

    const labels = icons().map((entry) => entry.textContent?.trim());
    expect(labels).toEqual(DEFAULT_ICON_LABELS);

    const trash = iconByLabel("Trash");
    expect((trash as HTMLButtonElement).disabled, "the trash is a door now, not a placeholder").toBe(false);
    expect(trash.getAttribute("title"), "a door needs no apology in its title").toBeNull();
  });

  it("keeps the closed starter's layer out of the way of every icon", async () => {
    await render();

    const layer = host.querySelector<HTMLElement>("[data-workbench-starter-layer]");
    expect(layer, "the sheet is mounted in a layer of its own").not.toBeNull();
    // The layer sits above the desktop so the sheet can cover it; while the sheet is closed it must
    // pass presses through. A transparent box covering the desk that answers clicks is invisible and
    // total: every icon stops working, and nothing on the page looks wrong.
    expect(layer!.className, "a closed sheet's layer is click-through").toContain("pointer-events-none");
    expect(
      layer!.querySelector("[data-workbench-starter]")?.getAttribute("inert"),
      "and the closed sheet is inert as well",
    ).toBe("");
  });

  it("reserves the widgets' column on the desktop, so no door wraps under the cards", async () => {
    // Caught on the real machine: on a narrow desk (the monitor panel open beside it), the door
    // grid wrapped into the right edge and the system card covered a door — a door under glass is
    // a door nobody can press, and nothing on the page looks wrong.
    await render();
    expect(
      host.querySelector<HTMLElement>("[data-workbench-desktop]")?.className,
      "a connected desk with widgets reserves their column",
    ).toContain("pr-[14.5rem]");

    // Turn every widget off in the settings and the reservation goes with them.
    localStorage.setItem("sevenshell-workbench-widgets:" + desk.id, "[]");
    app?.unmount();
    host.remove();
    document.body.innerHTML = "";
    await render();
    expect(
      host.querySelector<HTMLElement>("[data-workbench-desktop]")?.className,
      "a desk without widgets needs no reservation",
    ).not.toContain("pr-[14.5rem]");
    localStorage.clear();
  });

  it("opens the trash panel from its icon, and the panel reads the machine's trash once", async () => {
    trashListMock.mockResolvedValue([
      { id: "notes.txt", name: "notes.txt", originalPath: "/root/notes.txt", deletedAt: 1, isDir: false },
    ]);
    await render();

    // A desktop opens on the second click; the first one only selects.
    iconByLabel("Trash").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    expect(trashListMock).toHaveBeenCalledWith("w1");
    expect(host.querySelector("[data-workbench-trash]"), "the panel is drawn over the desktop").not.toBeNull();
  });

  it("opens the system panel and the trash in windows of their own, side by side", async () => {
    systemOverviewMock.mockResolvedValue({
      services: [],
      disks: [],
      accounts: [],
      interfaces: [],
      routes: [],
      dns: [],
      crontab: [],
      logins: [],
      mounts: [],
      uptimeSeconds: 60,
    });
    await render();

    const panel = () => host.querySelector("[data-workbench-system]");
    const trash = () => host.querySelector("[data-workbench-trash]");

    iconByLabel("Trash").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(trash(), "the trash opened first").not.toBeNull();

    iconByLabel("System panel").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(panel(), "the system panel is drawn").not.toBeNull();
    expect(trash(), "a desktop puts each surface in its own window, so both stand").not.toBeNull();
    expect(host.querySelectorAll("[data-workbench-window]"), "two windows, one per surface").toHaveLength(2);
    expect(systemOverviewMock).toHaveBeenCalledWith("w1");
  });

  it("answers a dropped connection with the ended sentence instead of an empty frame, and offers the way back", async () => {
    // The connection is gone before the trash is opened: the window exists, its body does not.
    await render(desk, null);

    iconByLabel("Trash").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    const body = host.querySelector<HTMLElement>("[data-workbench-window-disconnected]");
    expect(body, "the window says why it is empty").not.toBeNull();
    expect(body?.textContent).toContain("not connected");

    sessionOpenMock.mockResolvedValue({
      kind: "opened",
      handle: "w2",
      sessionId: "desk-1",
      tunnels: [],
      tunnelFailures: [],
    });
    body?.querySelector<HTMLButtonElement>("button")?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    expect(sessionOpenMock, "the button asks the store to open the session again").toHaveBeenCalledWith("desk-1");
  });

  it("opens the services door onto the host's listeners, and a tunnel from a row rides the session's connection", async () => {
    systemOverviewMock.mockResolvedValue({
      services: [],
      disks: [],
      accounts: [],
      interfaces: [],
      routes: [],
      dns: [],
      crontab: [],
      logins: [],
      mounts: [],
      uptimeSeconds: 60,
      listeners: [{ port: 8080, address: "0.0.0.0", process: "nginx" }],
    });
    const tunnelOpenMock = vi.mocked(tunnelRuntimeOpen);
    tunnelOpenMock.mockReset().mockResolvedValue({
      id: "t-1",
      handle: "w1",
      sessionId: "desk-1",
      bindHost: "127.0.0.1",
      bindPort: 41233,
      mode: "local",
      targetHost: "127.0.0.1",
      targetPort: 8080,
      connections: 0,
    });
    await render();

    iconByLabel("Services").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await vi.waitFor(() => {
      expect(host.querySelectorAll("[data-workbench-services-row]")).toHaveLength(1);
    });

    const row = host.querySelector<HTMLElement>("[data-workbench-services-row]");
    expect(row?.textContent).toContain("0.0.0.0:8080");
    expect(row?.textContent).toContain("nginx");

    const openTunnel = [...(row?.querySelectorAll("button") ?? [])].find((entry) =>
      entry.textContent?.includes("Open a tunnel"),
    );
    openTunnel?.click();
    await vi.waitFor(() => {
      expect(tunnelOpenMock).toHaveBeenCalledWith(
        "desk-1",
        {
          mode: "local",
          bindHost: "127.0.0.1",
          bindPort: 0,
          targetHost: "127.0.0.1",
          targetPort: 8080,
        },
        false,
      );
    });
  });

  it("draws a disk tree whose leaves carry no children key, the shape the shell actually sends", async () => {
    // The Rust side omits an empty vector, so a leaf device arrives without `children` at all.
    // A mirror that typed it as always-present threw "not iterable" the first time this page met
    // a real machine; this fixture is that machine's shape.
    systemOverviewMock.mockResolvedValue({
      services: [],
      disks: [
        { name: "loop0", size: "61.9M", kind: "loop", mount: "/snap/core20/1434", filesystem: "squashfs" },
        {
          name: "sda",
          size: "200G",
          kind: "disk",
          children: [{ name: "sda1", size: "200G", kind: "part", mount: "/" }],
        },
      ],
      accounts: [],
      interfaces: [],
      routes: [],
      dns: [],
      crontab: [],
      logins: [],
      mounts: [],
      uptimeSeconds: 60,
    } as never);
    await render();

    iconByLabel("System panel").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    const disk = [...host.querySelectorAll("[data-workbench-system-tabs] button")].find((button) =>
      button.textContent?.includes("Disks"),
    );
    disk?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    expect(host.querySelector("[data-workbench-system]"), "the panel survives a leaf device").not.toBeNull();
    const text = [...host.querySelectorAll("[data-workbench-system] tbody tr")].map((row) => row.textContent ?? "");
    expect(
      text.some((line) => line.includes("loop0")),
      "the leaf is drawn",
    ).toBe(true);
    expect(
      text.some((line) => line.includes("sda1")),
      "the child is drawn",
    ).toBe(true);
  });

  it("keeps the system panel open while its sections are switched", async () => {
    systemOverviewMock.mockResolvedValue({
      services: [{ name: "sshd.service", load: "loaded", active: "active", sub: "running", description: "OpenSSH" }],
      disks: [
        {
          name: "sda",
          size: "20G",
          kind: "disk",
          children: [{ name: "sda1", size: "20G", kind: "part", mount: "/", children: [] }],
        },
      ],
      accounts: [],
      interfaces: [],
      routes: [],
      dns: [],
      crontab: [],
      logins: [],
      mounts: [],
      uptimeSeconds: 60,
    });
    await render();

    iconByLabel("System panel").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    const panel = () => host.querySelector("[data-workbench-system]");
    expect(panel(), "the panel opened").not.toBeNull();

    // Switching a section is a click on a tab, and it must leave the panel standing: it used to be
    // reported as closing the whole panel, which is the difference between a tab strip and a door.
    const disk = [...host.querySelectorAll("[data-workbench-system-tabs] button")].find((button) =>
      button.textContent?.includes("Disks"),
    );
    disk?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    expect(panel(), "the panel is still standing").not.toBeNull();
    const cells = [...host.querySelectorAll("[data-workbench-system] tbody tr")].map((row) => row.textContent ?? "");
    expect(
      cells.some((text) => text.includes("sda1")),
      "the disk tree is drawn",
    ).toBe(true);
  });

  it("keeps the panel standing when the host answers an older shape without the newer lists", async () => {
    // A browser host older than this build answers the overview without `crontab`, `logins` or
    // `mounts`. That is not a contract violation to crash over: the sections say they have nothing
    // to show. `overview?.crontab.length` reads `crontab` before it is known to exist, and Vue
    // unmounts the subtree when that throws — the panel disappears with no other symptom.
    systemOverviewMock.mockResolvedValue({
      services: [],
      disks: [],
      accounts: [],
      interfaces: [],
      routes: [],
      dns: [],
      uptimeSeconds: 60,
    } as never);
    await render();

    iconByLabel("System panel").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(host.querySelector("[data-workbench-system]"), "the panel opened").not.toBeNull();

    for (const label of ["Scheduled jobs", "Logins", "Disks"]) {
      const button = [...host.querySelectorAll("[data-workbench-system-tabs] button")].find(
        (tab) => tab.textContent?.trim() === label,
      );
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      await nextTick();
      expect(host.querySelector("[data-workbench-system]"), `the panel survives ${label}`).not.toBeNull();
    }
  });

  it("draws the backdrop the session chose over the whole tab, and the surface when it chose nothing", async () => {
    await render(deskWithWallpaper);
    expect(host.firstElementChild?.getAttribute("style")).toContain("var(--workbench-wallpaper-");

    app?.unmount();
    host.remove();
    const unknown: Session = { ...desk, workbench: { wallpaper: "something-else" } };
    await render(unknown);
    expect(host.firstElementChild?.getAttribute("style") ?? "").not.toContain("var(--workbench-wallpaper-");
  });

  it("draws a colour backdrop at the opacity the session carries", async () => {
    const coloured: Session = { ...desk, workbench: { wallpaper: "color:1e293bd9" } };
    await render(coloured);
    expect(host.firstElementChild?.getAttribute("style")).toContain("rgba(30, 41, 59, 0.851)");
  });

  it("falls back to the surface when the session names a picture this device does not hold", async () => {
    const pictured: Session = { ...desk, workbench: { wallpaper: "img:cover" } };
    await render(pictured);
    // The bytes live on the device that picked the picture; a session that moved without them
    // must not draw white chrome on a light surface, so it draws the interface's own surface.
    const style = host.firstElementChild?.getAttribute("style") ?? "";
    expect(style).not.toContain("background-image");
    expect(host.firstElementChild?.classList.contains("bg-background")).toBe(true);
  });

  it("dresses its chrome from the workbench tokens, with no literal colour left in the pane", () => {
    // The pane is the assembler of the desktop's chrome; the wallpaper gradients, the icon labels'
    // shadow and every surface colour are named in globals.css. The probe is the source itself.
    const source = readFileSync(resolve("apps/desktop/src/components/workspace/WorkbenchPane.vue"), "utf8");
    expect(source, "wallpapers come from the workbench tokens").toContain("var(--workbench-wallpaper-");
    expect(source, "icon labels carry the reference two-layer shadow").toContain("var(--wb-shadow-text-picture)");
    expect(source, "an icon selects on the brand's pale ground (D2)").toContain(
      "var(--semi-color-primary-light-default)",
    );
    expect(source, "no literal colour is left in the pane").not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  /*
   * The five-phase leftover: a light theme over a wallpaper left the door labels dimmer than they
   * needed to be. The fix has two halves and both are asserted here, because either alone would
   * look like it worked: the text goes to full white, and on a picture it stands on a plate whose
   * alpha is the measured one — `iconContrast.spec.ts` recomputes the ratio against pure white from
   * that number.
   */
  it("draws a door label in full white, on the measured plate, and only on a picture", async () => {
    const source = readFileSync(resolve("apps/desktop/src/components/workspace/WorkbenchPane.vue"), "utf8");
    expect(source, "the label is the wallpaper token at full strength").toContain(
      "text-[var(--workbench-on-wallpaper)]",
    );
    expect(source, "and the 95% it replaced is gone").not.toContain("var(--workbench-on-wallpaper)_95%");
    expect(source, "the plate is the measured constant, not a number typed here").toContain("LABEL_PLATE_BACKGROUND");
    // The plate is a picture's answer and nothing else: the binding must stay conditional, because a
    // dark pill behind a theme's own foreground on the theme's own surface is a second mistake.
    expect(source, "the plate is bound only while the desk is drawn on a picture").toMatch(
      /:style="onPicture \? \{ background: LABEL_PLATE_BACKGROUND \} : undefined"/,
    );

    // The two desks, and the marker the binding reads. jsdom drops a `color-mix` value from an
    // inline style outright, so the colour itself is asserted at the source above and the state it
    // hangs on here: a desk on a picture is marked, a desk on the surface is not.
    await render(deskWithWallpaper);
    expect(
      host.firstElementChild?.getAttribute("data-workbench-on-picture"),
      "a desk on a picture is marked, which is what turns the plate on",
    ).toBe("");
    expect(
      [...iconByLabel("Home").querySelectorAll("span")].some((span) => span.textContent?.trim() === "Home"),
      "the label is still its own element, so the plate has something to sit behind",
    ).toBe(true);

    app?.unmount();
    host.remove();
    await render(desk);
    expect(
      host.firstElementChild?.getAttribute("data-workbench-on-picture"),
      "and a desk on the surface is not marked, so no plate is drawn",
    ).toBeNull();
  });

  it("derives the desktop's accent from the Semi brand, one way only", () => {
    // The one-way rule the Semi layer is built on (开发计划 §七.2): `--workbench-*` names
    // `var(--semi-*)` and never restates a colour. The accent is the probe — its declaration must
    // still be a var() reference, and the brand step it names must still be a defined triplet, so
    // emptying the definition in globals.css turns this red rather than silently greying the
    // desktop (reverse-verified; LESSONS I7/I8).
    const sheet = readFileSync(resolve("apps/desktop/src/styles/globals.css"), "utf8");
    const accent = sheet.match(/--workbench-accent:\s*([^;]+);/);
    expect(accent, "the accent is declared once in the workbench layer").not.toBeNull();
    expect(accent![1], "the accent derives from the Semi brand step 5").toContain("var(--semi-brand-5)");
    expect(sheet, "the brand step is a defined triplet, not an emptied slot").toMatch(/--semi-brand-5:\s*\d/);
    expect(sheet, "danger flows from the Semi semantic layer").toMatch(
      /--workbench-danger:\s*var\(--semi-color-danger\)/,
    );
    expect(sheet, "warning flows from the Semi semantic layer").toMatch(
      /--workbench-warning:\s*var\(--semi-color-warning\)/,
    );
    expect(sheet, "the Semi layer exists ahead of the workbench layer it feeds").toMatch(/--semi-color-primary:/);
  });

  it("opens the session's own file browser in a window on a double-click of Home, not on a single click", async () => {
    filesOpenMock.mockResolvedValue({
      kind: "opened",
      handle: "f1",
      sessionId: desk.id,
      listing: { path: "/root", entries: [] },
      packed: true,
    });
    await render();

    fire(iconByLabel("Home"), "click");
    await nextTick();
    expect(host.querySelector("[data-workbench-window]"), "a click selects, it does not open").toBeNull();

    fire(iconByLabel("Home"), "dblclick");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(host.querySelector("[data-workbench-window]"), "the browser has a window").not.toBeNull();
    expect(filesOpenMock, "the browser is this window's own, opened for this session").toHaveBeenCalledWith(desk.id);
  });

  it("opens the file browser onto a shortcut's path when the shortcut opens", async () => {
    filesOpenMock.mockResolvedValue({
      kind: "opened",
      handle: "f1",
      sessionId: desk.id,
      listing: { path: "/root", entries: [] },
      packed: true,
    });
    writeDesktopShortcuts({ [desk.id]: [{ id: "s1", path: "/srv/data" }] });
    await render();

    fire(iconByLabel("data"), "dblclick");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    expect(host.querySelector("[data-workbench-window]"), "the shortcut opens a window").not.toBeNull();
    expect(
      filesListMock.mock.calls.some(([handle, path]) => handle === "f1" && path === "/srv/data"),
      "the window walks to the path the shortcut names",
    ).toBe(true);
  });

  it("opens a second connection from the Terminal icon, in a window rather than a tab of the strip", async () => {
    sessionOpenMock.mockResolvedValue({
      kind: "opened",
      handle: "t1",
      sessionId: desk.id,
      tunnels: [],
      tunnelFailures: [],
    });

    const terminals = useTerminalsStore();
    await render();

    fire(iconByLabel("Terminal"), "dblclick");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    expect(sessionOpenMock).toHaveBeenCalledWith(desk.id);
    expect(terminals.tabs).toHaveLength(2);
    const second = terminals.tabs[1];
    // The icon says terminal, so a terminal is what mounts — `open` would fork to another
    // workbench, which is why the pane asks the store for the terminal-only path. It is marked
    // windowed so the strip leaves it to the desktop.
    expect(second?.kind).toBe("terminal");
    expect(second && "windowed" in second ? second.windowed : undefined).toBe(true);
    expect(host.querySelector("[data-workbench-window]"), "the terminal is drawn in a window").not.toBeNull();
  });

  it("puts a second terminal in the same window as a second tab, not a second window", async () => {
    sessionOpenMock
      .mockResolvedValueOnce({ kind: "opened", handle: "t1", sessionId: desk.id, tunnels: [], tunnelFailures: [] })
      .mockResolvedValueOnce({ kind: "opened", handle: "t2", sessionId: desk.id, tunnels: [], tunnelFailures: [] });

    const terminals = useTerminalsStore();
    await render();

    /** Two opens deep: the double-click, then the strip the frame draws once it has a shell. */
    async function openAndSettle(): Promise<void> {
      for (let hop = 0; hop < 20; hop += 1) {
        await nextTick();
        await Promise.resolve();
      }
    }

    fire(iconByLabel("Terminal"), "dblclick");
    await openAndSettle();
    expect(host.querySelectorAll("[data-workbench-window]"), "the first shell has a window").toHaveLength(1);

    fire(iconByLabel("Terminal"), "dblclick");
    await openAndSettle();

    expect(
      terminals.tabs.filter((entry) => entry.kind === "terminal"),
      "two shells are open",
    ).toHaveLength(2);
    const windows = host.querySelectorAll("[data-workbench-window]");
    expect(windows, "but they live in one window").toHaveLength(1);
    expect(sessionOpenMock, "the second ask did open a connection of its own").toHaveBeenCalledTimes(2);
    // The strip the frame drew carries both, which is what makes the second one a tab.
    const rows = windows[0]?.querySelectorAll("[data-terminal-tab]") ?? [];
    expect(rows.length, "one row per shell").toBe(2);
  });

  it("closes one shell's tab without closing the window, and the window with the last one", async () => {
    sessionOpenMock
      .mockResolvedValueOnce({ kind: "opened", handle: "t1", sessionId: desk.id, tunnels: [], tunnelFailures: [] })
      .mockResolvedValueOnce({ kind: "opened", handle: "t2", sessionId: desk.id, tunnels: [], tunnelFailures: [] });

    const terminals = useTerminalsStore();
    await render();

    async function settle(): Promise<void> {
      for (let hop = 0; hop < 20; hop += 1) {
        await nextTick();
        await Promise.resolve();
      }
    }

    fire(iconByLabel("Terminal"), "dblclick");
    await settle();
    fire(iconByLabel("Terminal"), "dblclick");
    await settle();
    expect(terminals.tabs.filter((entry) => entry.kind === "terminal")).toHaveLength(2);

    // One shell goes: the frame stays, with one row left.
    const shells = terminals.tabs.filter((entry) => entry.kind === "terminal");
    const first = shells[0];
    const second = shells[1];
    host.querySelector<HTMLElement>(`[data-terminal-tab-close="${first?.id ?? ""}"]`)?.click();
    await settle();
    expect(
      terminals.tabs.filter((entry) => entry.kind === "terminal"),
      "one shell is left",
    ).toHaveLength(1);
    expect(host.querySelectorAll("[data-workbench-window]"), "and the window is still there").toHaveLength(1);

    // The last one goes: the frame folds away with it.
    host.querySelector<HTMLElement>(`[data-terminal-tab-close="${second?.id ?? ""}"]`)?.click();
    await new Promise((resolve) => setTimeout(resolve, 320));
    await settle();
    expect(
      terminals.tabs.filter((entry) => entry.kind === "terminal"),
      "no shell is left",
    ).toHaveLength(0);
    expect(host.querySelector("[data-workbench-window]"), "and neither is the window").toBeNull();
  });

  it("reuses the one home window on a second double-click, and opens a second only with Shift", async () => {
    filesOpenMock.mockResolvedValue({
      kind: "opened",
      handle: "f1",
      sessionId: desk.id,
      listing: { path: "/root", entries: [] },
      packed: true,
    });
    await render();

    async function settle(): Promise<void> {
      for (let hop = 0; hop < 20; hop += 1) {
        await nextTick();
        await Promise.resolve();
      }
    }

    fire(iconByLabel("Home"), "dblclick");
    await settle();
    expect(host.querySelectorAll("[data-workbench-window]"), "the home has a window").toHaveLength(1);
    const openedOnce = filesOpenMock.mock.calls.length;

    fire(iconByLabel("Home"), "dblclick");
    await settle();
    expect(host.querySelectorAll("[data-workbench-window]"), "a second ask raises it").toHaveLength(1);
    expect(filesOpenMock.mock.calls.length, "and opens no second browser").toBe(openedOnce);

    iconByLabel("Home").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, shiftKey: true }));
    await settle();
    expect(host.querySelectorAll("[data-workbench-window]"), "Shift asks for a second frame").toHaveLength(2);
    expect(filesOpenMock.mock.calls.length, "with a browser of its own").toBe(openedOnce + 1);
  });

  it("opens one window per shortcut path, whatever the order its icons are pressed in", async () => {
    filesOpenMock.mockResolvedValue({
      kind: "opened",
      handle: "f1",
      sessionId: desk.id,
      listing: { path: "/root", entries: [] },
      packed: true,
    });
    writeDesktopShortcuts({ [desk.id]: [{ id: "s1", path: "/srv/data" }] });
    await render();

    async function settle(): Promise<void> {
      for (let hop = 0; hop < 20; hop += 1) {
        await nextTick();
        await Promise.resolve();
      }
    }

    fire(iconByLabel("data"), "dblclick");
    await settle();
    fire(iconByLabel("data"), "dblclick");
    await settle();

    expect(host.querySelectorAll("[data-workbench-window]"), "one path, one window").toHaveLength(1);
  });

  it("opens the monitor's system page from both monitor doors, in a single window", async () => {
    await render();

    fire(iconByLabel("Monitor"), "dblclick");
    await nextTick();
    expect(host.querySelectorAll("[data-workbench-window]"), "the system page has a window").toHaveLength(1);

    fire(iconByLabel("System information"), "dblclick");
    await nextTick();
    expect(
      host.querySelectorAll("[data-workbench-window]"),
      "a second ask raises the window that is already there",
    ).toHaveLength(1);
  });

  it("opens the selected icon with the Enter key, the way a desktop's keyboard works", async () => {
    await render();

    fire(iconByLabel("Home"), "click");
    await nextTick();
    iconByLabel("Home").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    expect(
      host.querySelector("[data-workbench-window]"),
      "Enter opens the same door a double-click does",
    ).not.toBeNull();
  });

  /*
   * Choosing more than one icon. The geometry's own suite (`lib/workbench/iconMarquee.spec.ts`)
   * says what a rectangle covers; what is only visible here is the wiring — that a press on the
   * wallpaper measures the icons as they are drawn, that letting go keeps the choice, that a plain
   * click still means "none of these", and that Ctrl adds rather than replaces.
   */
  describe("choosing several icons", () => {
    /** Gives every icon a cell of its own, since jsdom lays nothing out. 84px cells, 4px gutters. */
    function layTheGridOut(): void {
      icons().forEach((element, index) => {
        const column = index % 3;
        const row = Math.floor(index / 3);
        element.getBoundingClientRect = () =>
          ({
            left: 8 + column * 88,
            top: 8 + row * 88,
            width: 84,
            height: 84,
            right: 8 + column * 88 + 84,
            bottom: 8 + row * 88 + 84,
            x: 8 + column * 88,
            y: 8 + row * 88,
            toJSON: () => ({}),
          }) as DOMRect;
      });
    }

    function press(
      type: "pointerdown" | "pointermove" | "pointerup",
      at: { x: number; y: number },
      ctrl = false,
    ): void {
      const target =
        type === "pointerdown" ? (host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement) : window;
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX: at.x,
          clientY: at.y,
          ctrlKey: ctrl,
          button: 0,
        }),
      );
    }

    /** The icons drawn as chosen, in grid order. */
    function chosen(): string[] {
      return icons()
        .filter((entry) => entry.dataset.selected === "true")
        .map((entry) => entry.textContent?.trim() ?? "");
    }

    afterEach(() => {
      takeTheDeskBack();
    });

    it("takes every icon a rectangle dragged over the wallpaper covers", async () => {
      giveTheDeskItsSize();
      await render();
      layTheGridOut();

      press("pointerdown", { x: 2, y: 2 });
      press("pointermove", { x: 100, y: 90 });
      await nextTick();
      expect(host.querySelector("[data-workbench-marquee]"), "the rectangle is drawn while it lasts").not.toBeNull();
      press("pointerup", { x: 100, y: 90 });
      await nextTick();

      expect(host.querySelector("[data-workbench-marquee]"), "and goes when the hand lets go").toBeNull();
      expect(chosen(), "the two cells the rectangle covered, in the grid's order").toEqual(["Home", "Terminal"]);
    });

    it("keeps the rectangle a drawing rather than a surface", async () => {
      giveTheDeskItsSize();
      await render();
      layTheGridOut();

      press("pointerdown", { x: 2, y: 2 });
      press("pointermove", { x: 100, y: 100 });
      await nextTick();

      const box = host.querySelector("[data-workbench-marquee]");
      expect(box?.className, "a rectangle that caught a press would eat the desk under it").toContain(
        "pointer-events-none",
      );
    });

    it("leaves the choice standing for the click that ends a rectangle", async () => {
      giveTheDeskItsSize();
      await render();
      layTheGridOut();

      press("pointerdown", { x: 2, y: 2 });
      press("pointermove", { x: 100, y: 90 });
      press("pointerup", { x: 100, y: 90 });
      // Browsers follow a pointerup with a click; a rectangle's click must not mean "none of these".
      fire(host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement, "click");
      await nextTick();

      expect(chosen(), "the drag's choice survives its own click").toEqual(["Home", "Terminal"]);
    });

    it("clears the choice on a click that went nowhere", async () => {
      giveTheDeskItsSize();
      await render();
      layTheGridOut();

      fire(iconByLabel("Home"), "click");
      await nextTick();
      expect(chosen()).toEqual(["Home"]);

      press("pointerdown", { x: 600, y: 500 });
      press("pointerup", { x: 600, y: 500 });
      fire(host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement, "click");
      await nextTick();

      expect(chosen(), "on a desktop, clicking nowhere means none of these").toEqual([]);
    });

    it("adds with Ctrl and takes an icon back out with a second Ctrl-click", async () => {
      await render();

      fire(iconByLabel("Home"), "click");
      await nextTick();
      iconByLabel("Terminal").dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }),
      );
      await nextTick();
      expect(chosen(), "Ctrl-click adds rather than replacing").toEqual(["Home", "Terminal"]);

      iconByLabel("Home").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
      await nextTick();
      expect(chosen(), "and a second Ctrl-click on a chosen icon takes it back out").toEqual(["Terminal"]);
    });

    it("adds the rectangle's catch to a choice already made when Ctrl was held", async () => {
      giveTheDeskItsSize();
      await render();
      layTheGridOut();

      fire(iconByLabel("Trash"), "click");
      await nextTick();

      press("pointerdown", { x: 2, y: 2 }, true);
      press("pointermove", { x: 100, y: 90 }, true);
      press("pointerup", { x: 100, y: 90 }, true);
      await nextTick();

      expect(chosen(), "the click's choice plus the rectangle's, in the grid's order").toEqual([
        "Home",
        "Terminal",
        "Trash",
      ]);
    });

    it("opens every chosen icon from the batch menu", async () => {
      filesOpenMock.mockResolvedValue({
        kind: "opened",
        handle: "f1",
        sessionId: desk.id,
        listing: { path: "/root", entries: [] },
        packed: true,
      });
      sessionOpenMock.mockResolvedValue({
        kind: "opened",
        handle: "t1",
        sessionId: desk.id,
        tunnels: [],
        tunnelFailures: [],
      });
      await render();

      fire(iconByLabel("Home"), "click");
      await nextTick();
      iconByLabel("Terminal").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
      await nextTick();

      fire(iconByLabel("Terminal"), "contextmenu");
      await nextTick();
      expect(
        lastMenu().entries.value.flatMap((entry) => (entry.kind === "action" ? [entry.id] : [])),
        "a choice of several offers the batch verbs, not one icon's — and two doors leave nothing to remove",
      ).toEqual(["selection-open"]);

      await runMenuEntry(lastMenu(), "selection-open");
      await new Promise((resolve) => setTimeout(resolve, 0));
      await nextTick();

      const entries = taskbarEntries().map((entry) => entry.dataset.entryId ?? "");
      expect(
        entries.some((id) => id.startsWith("files:")),
        "the Home door opened",
      ).toBe(true);
      expect(
        entries.some((id) => id.startsWith("terminal:")),
        "and the Terminal door opened",
      ).toBe(true);
    });

    it("removes only the shortcuts in a choice, and leaves the doors standing", async () => {
      writeDesktopShortcuts({ [desk.id]: [{ id: "s1", path: "/srv/one" }] });
      await render();

      fire(iconByLabel("Trash"), "click");
      await nextTick();
      iconByLabel("one").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
      await nextTick();

      fire(iconByLabel("Trash"), "contextmenu");
      await nextTick();
      const removal = lastMenu().entries.value.find(
        (entry) => entry.kind === "action" && entry.id === "selection-remove",
      );
      expect(removal?.kind === "action" ? removal.params?.count : undefined, "the count is of shortcuts").toBe("1");

      await runMenuEntry(lastMenu(), "selection-remove");
      await nextTick();

      expect(iconLabels(), "the shortcut is gone from the desk").not.toContain("one");
      expect(iconLabels(), "and the door it was chosen beside is still there").toContain("Trash");
      expect(readDesktopShortcuts()[desk.id] ?? [], "the shortcut left storage too").toEqual([]);
    });

    it("refuses to remove a choice of system doors, and says nothing about a verb it cannot run", async () => {
      await render();

      fire(iconByLabel("Home"), "click");
      await nextTick();
      iconByLabel("Trash").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
      await nextTick();

      fire(iconByLabel("Trash"), "contextmenu");
      await nextTick();

      const ids = lastMenu().entries.value.flatMap((entry) => (entry.kind === "action" ? [entry.id] : []));
      expect(ids, "no door is somebody's to delete, so there is no removal to offer").toEqual(["selection-open"]);
      expect(iconLabels(), "and nothing was taken off the desk").toContain("Home");
    });
  });

  it("offers what the desktop can do from its own right-click, and refresh rereads storage", async () => {
    writeDesktopShortcuts({ [desk.id]: [{ id: "s1", path: "/srv/a" }] });
    await render();
    expect(iconByLabel("a")).toBeDefined();

    // Somebody else — an earlier close, another pane — changed what storage holds since the desktop
    // was drawn; refresh is how the desktop catches up.
    writeDesktopShortcuts({
      [desk.id]: [
        { id: "s1", path: "/srv/a" },
        { id: "s2", path: "/srv/b" },
      ],
    });

    const menu = lastMenu();
    fire(host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement, "contextmenu");
    await nextTick();
    expect(menu.visible.value, "the desktop's own menu is up").toBe(true);
    expect(menu.title.value.key).toBe("workbench.desktop.title");

    const ids = menu.entries.value.map((entry) => (entry.kind === "action" ? entry.id : entry.kind));
    expect(ids).toContain("desktop-refresh");
    expect(ids).toContain("desktop-new-shortcut");
    expect(ids, "the desktop's settings entry is offered").toContain("desktop-settings");
    const settings = menu.entries.value.find((entry) => entry.kind === "action" && entry.id === "desktop-settings");
    expect(
      settings && settings.kind === "action" ? (settings.disabled ?? false) : false,
      "settings is a door now",
    ).toBe(false);
    if (settings && settings.kind === "action") {
      settings.run();
      await nextTick();
      expect(document.body.querySelector("[data-workbench-settings]"), "the settings dialog is drawn").not.toBeNull();
    }
    await runMenuEntry(menu, "desktop-refresh");
    expect(iconByLabel("b"), "the shortcut added elsewhere is now on the desktop").toBeDefined();
  });

  it("moves an icon onto another by dragging, and keeps the arrangement for the next visit", async () => {
    const terminals = useTerminalsStore();
    await render();

    drag(iconByLabel("Trash"), iconByLabel("Home"));
    await nextTick();

    const arranged = [
      "Trash",
      "Home",
      "Terminal",
      "Docker",
      "Monitor",
      "System information",
      "System panel",
      "Transfers",
      "Forwards",
      "Services",
      "Logs",
      "Batch",
    ];
    expect(iconLabels()).toEqual(arranged);
    expect(terminals.tabs, "a drag opens nothing").toHaveLength(1);
    expect(iconByLabel("Trash").className, "and it does not select what it picked up, either").not.toContain(
      "bg-[var(--semi-color-primary-light-default)]",
    );

    // What storage holds is ids, not slots: the same icon stays the same entry when the list grows.
    expect(JSON.parse(localStorage.getItem(iconOrderKey(desk.id)) ?? "null")).toEqual([
      "system-trash",
      "system-home",
      "system-terminal",
      "system-docker",
      "system-monitor",
      "system-info",
      "system-panel",
      "system-transfers",
      "system-forwards",
      "system-services",
      "system-tail",
      "system-batch",
    ]);

    // A later visit draws the arrangement storage holds.
    unmount();
    await render();
    expect(iconLabels()).toEqual(arranged);
  });

  it("moves an icon to the end when it is dropped on the wallpaper", async () => {
    await render();

    drag(iconByLabel("Home"));
    await nextTick();

    expect(iconLabels()).toEqual([
      "Terminal",
      "Docker",
      "Monitor",
      "System information",
      "System panel",
      "Transfers",
      "Forwards",
      "Services",
      "Logs",
      "Batch",
      "Trash",
      "Home",
    ]);
  });

  it("drops an id whose icon is gone, and puts a newly added icon at the end", async () => {
    writeDesktopShortcuts({ [desk.id]: [{ id: "s1", path: "/srv/data" }] });
    localStorage.setItem(iconOrderKey(desk.id), JSON.stringify(["system-trash", "system-home", "shortcut:gone"]));

    await render();

    expect(iconLabels()).toEqual([
      "Trash",
      "Home",
      "Terminal",
      "Docker",
      "Monitor",
      "System information",
      "System panel",
      "Transfers",
      "Forwards",
      "Services",
      "Logs",
      "Batch",
      "data",
    ]);
  });

  it("falls back to the default order when the stored arrangement is unreadable", async () => {
    localStorage.setItem(iconOrderKey(desk.id), "not json at all");
    await render();
    expect(iconLabels()).toEqual(DEFAULT_ICON_LABELS);

    unmount();
    localStorage.setItem(iconOrderKey(desk.id), JSON.stringify({ order: ["system-trash"] }));
    await render();
    expect(iconLabels()).toEqual(DEFAULT_ICON_LABELS);
  });

  it("draws the settings card as its own container, so the two checklists reflow by the card's width", async () => {
    // The card is 22rem wide on a full desk and takes whatever the window can give it on a narrow
    // one; ten door names in two columns there would truncate, and in one column on a wide desk
    // would waste half the card. The container is the card, not the window, which is why the
    // reflow is the card's own — a dialog that answered to the window would draw differently
    // depending on a window it is not sized against.
    await render();
    await openSettings();

    const card = document.body.querySelector<HTMLElement>("[data-workbench-settings]");
    expect(card, "the settings card is drawn").not.toBeNull();
    expect(card!.className, "the card is the container its checklists answer to").toContain("@container/settings");
    expect(card!.className, "and it never outgrows the window it is centred in").toContain(
      "w-[min(22rem,calc(100vw-2rem))]",
    );

    const lists = [...document.body.querySelectorAll<HTMLElement>("[data-workbench-settings] .grid")].filter(
      (list) => list.querySelector("[data-workbench-setting-door], [data-workbench-setting-widget]") !== null,
    );
    expect(lists.length, "the hidden-door list and the widget list").toBe(2);
    for (const list of lists) {
      expect(list.className, "one column until the card has room for two").toContain("grid-cols-1");
      expect(list.className, "and two once it does").toContain("@[16rem]/settings:grid-cols-2");
    }

    // Nothing was taken away to make room: every door and every widget is still a checkbox.
    expect(document.body.querySelectorAll("[data-workbench-setting-door]").length).toBe(10);
    expect(document.body.querySelectorAll("[data-workbench-setting-widget]").length).toBe(4);
  });

  it("draws the shortcut and properties cards as their own containers, so their footers reflow by the card", async () => {
    // Both cards are 26rem on a full desk and shrink with the window; their two-button footers were
    // the last pair of viewport breakpoints left in this file (`sm:flex-row`), which is the one
    // thing the narrow-window decision rules out: a dialog is sized against the card it sits in, not
    // against a window the card is merely centred in. Each footer now answers to its own card.
    await render();

    const menu = lastMenu();
    fire(host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement, "contextmenu");
    await runMenuEntry(menu, "desktop-new-shortcut");
    await nextTick();

    const shortcutCard = document.body.querySelector<HTMLElement>("[data-workbench-shortcut-card]");
    expect(shortcutCard, "the shortcut card is drawn").not.toBeNull();
    expect(shortcutCard!.className, "the card is the container its footer answers to").toContain(
      "@container/shortcut-card",
    );
    expect(shortcutCard!.className, "and it never outgrows the window it is centred in").toContain(
      "w-[min(26rem,calc(100vw-2rem))]",
    );

    const shortcutFooter = shortcutCard!.querySelector<HTMLElement>("footer");
    expect(shortcutFooter, "the card has its footer").not.toBeNull();
    expect(shortcutFooter!.className, "stacked until the card is wide enough for a row").toContain("flex-col-reverse");
    expect(shortcutFooter!.className, "a row once the card has 20rem of its own").toContain(
      "@[20rem]/shortcut-card:flex-row",
    );
    expect(shortcutFooter!.className, "and no viewport breakpoint is left in it").not.toMatch(
      /(^|\s)(sm|md|lg|xl|2xl):/,
    );
    // Re-stacking is not removal: both buttons are still there, still labelled.
    const shortcutButtons = [...shortcutCard!.querySelectorAll("button")].map((button) => button.textContent?.trim());
    expect(shortcutButtons).toContain("Cancel");
    expect(shortcutButtons).toContain("Create shortcut");

    // The properties card is the same shape, reached from an icon's own menu rather than the desk's.
    fire(iconByLabel("Home"), "contextmenu");
    await nextTick();
    await runMenuEntry(menu, "icon-properties");
    await nextTick();

    const propertiesCard = document.body.querySelector<HTMLElement>("[data-workbench-icon-properties]");
    expect(propertiesCard, "the properties card is drawn").not.toBeNull();
    expect(propertiesCard!.className, "the card is the container its footer answers to").toContain(
      "@container/properties-card",
    );
    const propertiesFooter = propertiesCard!.querySelector<HTMLElement>("footer");
    expect(propertiesFooter, "the card has its footer").not.toBeNull();
    expect(propertiesFooter!.className, "the same re-stack, by this card's own width").toContain(
      "@[20rem]/properties-card:flex-row",
    );
    expect(propertiesFooter!.className, "and no viewport breakpoint either").not.toMatch(/(^|\s)(sm|md|lg|xl|2xl):/);
  });

  it("hides a door from the grid and the starter when the settings ask, and remembers the choice", async () => {
    await render();

    await openSettings();
    expect(
      document.body.querySelectorAll("[data-workbench-setting-door]").length,
      "the mutable doors can be checked off; home and the trash are not anybody's to hide",
    ).toBe(10);

    settingDoor("system-docker").click();
    await nextTick();

    const withoutDocker = DEFAULT_ICON_LABELS.filter((label) => label !== "Docker");
    expect(iconLabels(), "the door is off the grid").toEqual(withoutDocker);
    expect(starterAppIds(), "and off the starter — two places saying one thing").not.toContain("docker");
    expect(iconByLabel("Trash"), "home and the trash stay, whatever else leaves").toBeDefined();
    expect(localStorage.getItem(hiddenDoorsKey(desk.id)), "and the choice is written down").toBe(
      JSON.stringify(["system-docker"]),
    );

    unmount();
    await render();
    expect(iconLabels(), "the next visit opens a desktop without it too").toEqual(withoutDocker);
    expect(starterAppIds()).not.toContain("docker");
  });

  it("falls back to every door visible when the stored choice is unreadable", async () => {
    localStorage.setItem(hiddenDoorsKey(desk.id), "not json at all");
    await render();
    expect(iconLabels()).toEqual(DEFAULT_ICON_LABELS);

    unmount();
    localStorage.setItem(hiddenDoorsKey(desk.id), JSON.stringify({ hidden: ["system-docker"] }));
    await render();
    expect(iconLabels()).toEqual(DEFAULT_ICON_LABELS);

    unmount();
    localStorage.setItem(hiddenDoorsKey(desk.id), JSON.stringify(["system-gone", "system-docker"]));
    await render();
    expect(iconLabels(), "an id this build cannot hide is dropped; the rest of the choice stands").toEqual(
      DEFAULT_ICON_LABELS.filter((label) => label !== "Docker"),
    );
  });

  it("puts a hidden door back where the arrangement left it when it is shown again", async () => {
    await render();

    // The arrangement first: Batch takes Home's slot, and the stored order keeps every id it saw,
    // whether the door is on the wall or not.
    drag(iconByLabel("Batch"), iconByLabel("Home"));
    await nextTick();
    const arranged = [
      "Batch",
      "Home",
      "Terminal",
      "Docker",
      "Monitor",
      "System information",
      "System panel",
      "Transfers",
      "Forwards",
      "Services",
      "Logs",
      "Trash",
    ];
    expect(iconLabels()).toEqual(arranged);

    await openSettings();
    settingDoor("system-docker").click();
    await nextTick();
    expect(iconLabels(), "the door leaves the grid, the arrangement untouched").toEqual(
      arranged.filter((label) => label !== "Docker"),
    );

    settingDoor("system-docker").click();
    await nextTick();
    expect(
      iconLabels(),
      "shown again, it is exactly where somebody dragged it to be — not appended at the end",
    ).toEqual(arranged);
  });

  it("moves the taskbar to the middle when the settings ask, and remembers the choice", async () => {
    await render();
    expect(host.querySelector("[data-workbench-taskbar]")?.classList.contains("is-centered")).toBe(false);

    await openSettings();
    const center = document.body.querySelector<HTMLElement>('[data-workbench-setting-align][data-align="center"]');
    if (!center) {
      throw new Error("the settings dialog has no centre choice for the taskbar");
    }
    center.click();
    await nextTick();

    expect(host.querySelector("[data-workbench-taskbar]")?.classList.contains("is-centered")).toBe(true);
    expect(localStorage.getItem("sevenshell-workbench-taskbar-align")).toBe("center");

    unmount();
    await render();
    expect(
      host.querySelector("[data-workbench-taskbar]")?.classList.contains("is-centered"),
      "the next visit draws it centred too",
    ).toBe(true);
  });

  it("puts the default order back from the desktop's menu, and forgets the arrangement", async () => {
    localStorage.setItem(iconOrderKey(desk.id), JSON.stringify(["system-trash", "system-home"]));
    await render();
    expect(iconLabels()[0]).toBe("Trash");

    const menu = lastMenu();
    fire(host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement, "contextmenu");
    await nextTick();
    const ids = menu.entries.value.map((entry) => (entry.kind === "action" ? entry.id : entry.kind));
    expect(ids, "the desktop offers to put its icons back in their place").toContain("desktop-reset-layout");

    await runMenuEntry(menu, "desktop-reset-layout");
    expect(iconLabels()).toEqual(DEFAULT_ICON_LABELS);
    expect(localStorage.getItem(iconOrderKey(desk.id)), "and storage holds no arrangement").toBeNull();
  });

  it("asks for a path, remembers the shortcut, and refuses to send a draft that is not a path", async () => {
    const terminals = useTerminalsStore();
    await render();

    const menu = lastMenu();
    fire(host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement, "contextmenu");
    await runMenuEntry(menu, "desktop-new-shortcut");
    await nextTick();

    const field = document.body.querySelector<HTMLInputElement>("input");
    expect(field, "the dialog has one field").not.toBeNull();

    // A control character is refused before it is remembered, and the confirm button stays out
    // of reach while the draft is not a path. (A newline never reaches this check: an input of
    // this kind sanitizes those away, which is the browser's own rule, not ours.)
    field!.value = "/srv/a\tb";
    field!.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    expect(dialogButton("Create shortcut").getAttribute("disabled")).not.toBeNull();

    field!.value = "/srv/data";
    field!.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    dialogButton("Create shortcut").click();
    await nextTick();

    expect(iconByLabel("data"), "the icon is on the desktop").toBeDefined();
    expect(terminals.tabs, "creating a shortcut opens nothing").toHaveLength(1);
    const stored = readDesktopShortcuts();
    expect(stored[desk.id]?.map((shortcut) => shortcut.path)).toEqual(["/srv/data"]);
    expect(localStorage.getItem(WORKBENCH_DESKTOP_SHORTCUTS_KEY), "and it is written down").toContain("/srv/data");
  });

  it("adds nothing for a path already on the desktop, instead of stacking a second icon", async () => {
    await render();

    const menu = lastMenu();
    fire(host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement, "contextmenu");
    await runMenuEntry(menu, "desktop-new-shortcut");
    await nextTick();

    const field = document.body.querySelector<HTMLInputElement>("input") as HTMLInputElement;
    field.value = "/srv/data";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    dialogButton("Create shortcut").click();
    await nextTick();

    fire(host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement, "contextmenu");
    await runMenuEntry(menu, "desktop-new-shortcut");
    await nextTick();
    const fieldAgain = document.body.querySelector<HTMLInputElement>("input") as HTMLInputElement;
    fieldAgain.value = "/srv/data";
    fieldAgain.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    dialogButton("Create shortcut").click();
    await nextTick();

    expect(icons().filter((entry) => entry.textContent?.trim() === "data")).toHaveLength(1);
  });

  it("offers a shortcut's removal on its own right-click, and takes it off the desktop", async () => {
    const stored: Record<string, DesktopShortcut[]> = { [desk.id]: [{ id: "s1", path: "/srv/data" }] };
    writeDesktopShortcuts(stored);
    await render();

    const shortcut = iconByLabel("data");
    fire(shortcut, "contextmenu");
    await nextTick();

    const menu = lastMenu();
    expect(menu.visible.value).toBe(true);
    const ids = menu.entries.value.map((entry) => (entry.kind === "action" ? entry.id : entry.kind));
    expect(ids, "a shortcut can be opened and removed").toEqual(
      expect.arrayContaining(["icon-open", "icon-remove", "icon-properties"]),
    );

    await runMenuEntry(menu, "icon-remove");
    expect(
      icons().some((entry) => entry.textContent?.trim() === "data"),
      "the icon is gone",
    ).toBe(false);
    expect(readDesktopShortcuts()[desk.id], "and so is its memory").toBeUndefined();
  });

  it("opens a system door's properties for real, and offers no removal from there", async () => {
    await render();

    const menu = lastMenu();
    fire(iconByLabel("Home"), "contextmenu");
    await nextTick();

    const ids = menu.entries.value.map((entry) => (entry.kind === "action" ? entry.id : entry.kind));
    expect(ids).toContain("icon-open");
    expect(ids, "a door every desktop has is not somebody's to remove").not.toContain("icon-remove");

    const properties = menu.entries.value.find((entry) => entry.kind === "action" && entry.id === "icon-properties");
    expect(
      properties && properties.kind === "action" ? properties.disabled : undefined,
      "properties is a door too",
    ).not.toBe(true);
    await runMenuEntry(menu, "icon-properties");

    const dialog = document.body.querySelector<HTMLElement>("[data-workbench-icon-properties]");
    expect(dialog, "the card is drawn").not.toBeNull();
    expect(dialog?.querySelector("[data-properties-name]")?.textContent?.trim()).toBe("Home");
    expect(dialog?.textContent, "and it says what the door opens").toContain("file browser");
    expect(
      [...dialog!.querySelectorAll("button")].some(
        (button) => button.textContent?.trim() === "Remove from the desktop",
      ),
      "a door that is not a shortcut cannot be removed from its own properties",
    ).toBe(false);
  });

  it("shows a shortcut's path in its properties, and copies it", async () => {
    writeDesktopShortcuts({ [desk.id]: [{ id: "s1", path: "/srv/data" }] });
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    });
    await render();

    const menu = lastMenu();
    fire(iconByLabel("data"), "contextmenu");
    await nextTick();
    await runMenuEntry(menu, "icon-properties");
    await nextTick();

    const dialog = document.body.querySelector<HTMLElement>("[data-workbench-icon-properties]");
    expect(dialog?.querySelector("[data-properties-path]")?.textContent?.trim()).toBe("/srv/data");

    const copy = [...dialog!.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Copy path");
    copy?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(written, "the path went to the clipboard").toEqual(["/srv/data"]);
    expect(useToast().message.value).toContain("clipboard");
  });

  it("folds a window away before removing it, and takes the tab with it", async () => {
    sessionOpenMock.mockResolvedValue({
      kind: "opened",
      handle: "t1",
      sessionId: desk.id,
      tunnels: [],
      tunnelFailures: [],
    });
    const terminals = useTerminalsStore();
    await render();

    fire(iconByLabel("Terminal"), "dblclick");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(terminals.tabs).toHaveLength(2);

    host.querySelector<HTMLElement>("[data-workbench-window-close]")!.click();
    await nextTick();
    expect(
      host.querySelector("[data-workbench-window]"),
      "the window is still on screen while the collapse runs",
    ).not.toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 320));
    await nextTick();
    expect(host.querySelector("[data-workbench-window]"), "and is gone once it has folded").toBeNull();
    expect(terminals.tabs, "the tab underneath went with it").toHaveLength(1);
  });

  it("mirrors the open windows in the taskbar, and raises the one that is clicked", async () => {
    sessionOpenMock.mockResolvedValue({
      kind: "opened",
      handle: "t1",
      sessionId: desk.id,
      tunnels: [],
      tunnelFailures: [],
    });

    await render();

    expect(taskbarEntries(), "an empty desktop has an empty bar").toHaveLength(0);

    fire(iconByLabel("Terminal"), "dblclick");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    fire(iconByLabel("Home"), "dblclick");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    const entries = taskbarEntries();
    expect(entries).toHaveLength(2);
    const homeEntry = entries.find((entry) => entry.dataset.entryId?.startsWith("files:"));
    expect(homeEntry?.dataset.active, "the window opened last is the one in front").toBe("true");

    const terminalEntry = entries.find((entry) => entry.dataset.entryId?.startsWith("terminal:"));
    terminalEntry?.click();
    await nextTick();

    const raised = taskbarEntries().find((entry) => entry.dataset.entryId?.startsWith("terminal:"));
    expect(raised?.dataset.active, "the bar raises the window it names").toBe("true");
  });

  it("empties the desk on the desktop button, and brings everything back on the next press", async () => {
    sessionOpenMock.mockResolvedValue({
      kind: "opened",
      handle: "t1",
      sessionId: desk.id,
      tunnels: [],
      tunnelFailures: [],
    });

    await render();

    fire(iconByLabel("Terminal"), "dblclick");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    fire(iconByLabel("Home"), "dblclick");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    const desktop = host.querySelector<HTMLElement>("[data-workbench-taskbar-desktop]");
    expect(desktop, "the bar carries a desktop cell").not.toBeNull();

    desktop!.click();
    await nextTick();
    expect(
      taskbarEntries().every((entry) => entry.dataset.active === undefined),
      "an emptied desk has no front",
    ).toBe(true);

    desktop!.click();
    await nextTick();
    expect(taskbarEntries(), "the second press brings the windows back").toHaveLength(2);
  });

  /*
   * The cell's menu: the three verbs a launch dock puts on a window. The bar's own suite says the
   * press is announced; what is only visible here is that the entries are the window record's
   * business — that each one runs the same handler the window's chrome runs, and that the middle
   * verb is the window's mode said out loud rather than a fixed label.
   */
  function entryOf(idPrefix: string): HTMLElement {
    const found = taskbarEntries().find((entry) => entry.dataset.entryId?.startsWith(idPrefix));
    if (!found) {
      throw new Error(`the taskbar has no cell for ${idPrefix}`);
    }
    return found;
  }

  /** Right-clicks a cell and answers the menu id of the row it offers, if it offers one. */
  function menuIdsOf(cell: HTMLElement): string[] {
    fire(cell, "contextmenu");
    return lastMenu().entries.value.flatMap((entry) => (entry.kind === "action" ? [entry.id] : []));
  }

  it("offers minimize, maximize and close on a window's cell, and each one runs", async () => {
    sessionOpenMock.mockResolvedValue({
      kind: "opened",
      handle: "t1",
      sessionId: desk.id,
      tunnels: [],
      tunnelFailures: [],
    });
    await render();
    fire(iconByLabel("Terminal"), "dblclick");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    const cell = entryOf("terminal:");
    expect(menuIdsOf(cell), "a window's menu is the three verbs, in the chrome's order").toEqual([
      "taskbar-minimize",
      "taskbar-maximize",
      "taskbar-close",
    ]);

    await runMenuEntry(lastMenu(), "taskbar-minimize");
    await nextTick();
    expect(
      taskbarEntries().find((entry) => entry.dataset.entryId?.startsWith("terminal:"))?.dataset.active,
      "a minimised window is no longer the front",
    ).toBeUndefined();

    // The same cell, now offering the window back: maximizing a minimised window shows it, which
    // is the record's own rule and the reason this menu does not need a fourth verb.
    menuIdsOf(entryOf("terminal:"));
    await runMenuEntry(lastMenu(), "taskbar-maximize");
    await nextTick();
    expect(
      host.querySelector<HTMLElement>('[data-workbench-window][data-window-state="max"]'),
      "maximize fills the desk with the window it names",
    ).not.toBeNull();

    // A maximised window's middle verb is the way back, worded from its mode rather than fixed.
    menuIdsOf(entryOf("terminal:"));
    const restoreRow = lastMenu().entries.value.find(
      (entry) => entry.kind === "action" && entry.id === "taskbar-maximize",
    );
    expect(
      restoreRow?.kind === "action" ? restoreRow.labelKey : undefined,
      "a maximised window offers to give the desk its size back",
    ).toBe("workbench.desktop.shell.restore");
    await runMenuEntry(lastMenu(), "taskbar-maximize");
    await nextTick();
    expect(
      host.querySelector<HTMLElement>("[data-workbench-window]")?.dataset.windowState,
      "and running it puts the window back",
    ).toBe("normal");

    menuIdsOf(entryOf("terminal:"));
    await runMenuEntry(lastMenu(), "taskbar-close");
    await new Promise((resolve) => setTimeout(resolve, 320));
    await nextTick();
    expect(taskbarEntries(), "close takes the window, and the tab under it, away").toHaveLength(0);
    expect(useTerminalsStore().tabs, "the terminal's own tab went with the window").toHaveLength(1);
  });

  it("stands the minimize verb down on a window that is already away", async () => {
    sessionOpenMock.mockResolvedValue({
      kind: "opened",
      handle: "t1",
      sessionId: desk.id,
      tunnels: [],
      tunnelFailures: [],
    });
    await render();
    fire(iconByLabel("Terminal"), "dblclick");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    menuIdsOf(entryOf("terminal:"));
    await runMenuEntry(lastMenu(), "taskbar-minimize");
    await nextTick();

    menuIdsOf(entryOf("terminal:"));
    const row = lastMenu().entries.value.find((entry) => entry.kind === "action" && entry.id === "taskbar-minimize");
    expect(
      row?.kind === "action" ? row.disabled : undefined,
      "a verb that would do nothing is drawn out of reach, not answered with nothing",
    ).toBe(true);
  });

  it("draws a clock at the far end of the taskbar, and clicking it opens the system panel", async () => {
    systemOverviewMock.mockResolvedValue({
      services: [],
      disks: [],
      accounts: [],
      interfaces: [],
      routes: [],
      dns: [],
      crontab: [],
      logins: [],
      mounts: [],
      uptimeSeconds: 60,
    });
    await render();

    const clock = host.querySelector<HTMLElement>("[data-workbench-taskbar-clock]");
    expect(clock, "the bar carries a clock").not.toBeNull();
    expect(clock!.textContent, "the time is on it").toMatch(/\d{2}:\d{2}/);
    expect(clock!.getAttribute("aria-label"), "and it is named for a reader").toBeTruthy();

    // The trash first, so the clock's door has another window to stand beside.
    iconByLabel("Trash").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(host.querySelector("[data-workbench-trash]"), "the trash opened first").not.toBeNull();

    clock!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(host.querySelector("[data-workbench-system]"), "the clock is a door to the system panel").not.toBeNull();
    expect(systemOverviewMock).toHaveBeenCalledWith("w1");
  });

  it("reads the clock again on the next minute", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 10, 18, 9, 5, 0));
      await render();
      expect(host.querySelector("[data-workbench-taskbar-clock]")?.textContent).toContain("09:05");

      // The timers and the wall clock move together: one minute later the tick has to say so.
      vi.advanceTimersByTime(60_000);
      await nextTick();
      expect(
        host.querySelector("[data-workbench-taskbar-clock]")?.textContent,
        "a minute later the bar says so",
      ).toContain("09:06");
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks about a shutdown before sending anything, and sends the acknowledgement with it", async () => {
    workbenchPowerMock.mockResolvedValue({ issued: true });

    await render();
    host.querySelector<HTMLElement>("[data-workbench-taskbar-power]")!.click();
    await nextTick();
    const menu = lastMenu();
    expect(menu.visible.value, "the power control opens the machine's own menu").toBe(true);
    await runMenuEntry(menu, "power-shutdown");

    expect(workbenchPowerMock, "a question first, and no command behind it").not.toHaveBeenCalled();
    // The confirmation is a dialog on the portal, outside the pane's own host element.
    const confirm = dialogButton("Shut down machine");
    confirm.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    expect(workbenchPowerMock).toHaveBeenCalledWith(desk.id, "w1", "shutdown", true);
    expect(useToast().message.value).toContain("The command was issued");
  });

  it("says why when the power action was refused", async () => {
    workbenchPowerMock.mockRejectedValue({
      version: 1,
      code: "POLICY-DENIED",
      messageKey: "errors.policy.denied",
      messageParams: { action: "workbench.shutdown" },
      origin: { subsystem: "policy" },
      outcome: "refused",
    });

    await render();
    host.querySelector<HTMLElement>("[data-workbench-taskbar-power]")!.click();
    await nextTick();
    await runMenuEntry(lastMenu(), "power-shutdown");
    dialogButton("Shut down machine").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    expect(useToast().message.value).toContain("policy");
    expect(useToast().tier.value).toBe("failure");
  });

  it("leaves the power actions out of reach while there is no connection to send through", async () => {
    await render(desk, null);

    host.querySelector<HTMLElement>("[data-workbench-taskbar-power]")!.click();
    await nextTick();

    const menu = lastMenu();
    const shutdown = menu.entries.value.find((entry) => entry.kind === "action" && entry.id === "power-shutdown");
    const restart = menu.entries.value.find((entry) => entry.kind === "action" && entry.id === "power-reboot");
    expect(shutdown?.kind === "action" ? shutdown.disabled : undefined).toBe(true);
    expect(restart?.kind === "action" ? restart.disabled : undefined).toBe(true);
  });
});

/*
 * The snap preview. The arithmetic is the window list's suite and the gesture is the chrome's; what
 * can only be seen here is the wiring — that a drag whose hand crosses an edge zone draws the ghost
 * rectangle, that the ghost is a drawing and not a surface (the desktop underneath stays clickable,
 * the lesson the starter's wrapper already taught), and that letting go lands the window and takes
 * the preview away.
 */
describe("the snap preview", () => {
  function pointer(type: string, clientX: number, clientY: number): PointerEvent {
    return new PointerEvent(type, { clientX, clientY, button: 0, pointerId: 1, bubbles: true, cancelable: true });
  }

  /** Opens one window (the trash) and drags its title bar through the given pointer positions. */
  async function draggedTitle(positions: { x: number; y: number }[]): Promise<void> {
    giveTheDeskItsSize();
    await render();
    fire(iconByLabel("Trash"), "dblclick");
    await nextTick();
    const title = host.querySelector<HTMLElement>("[data-workbench-window-title]");
    if (!title) {
      throw new Error("the window has no title bar");
    }
    title.dispatchEvent(pointer("pointerdown", 100, 10));
    for (const at of positions) {
      title.dispatchEvent(pointer("pointermove", at.x, at.y));
      await nextTick();
    }
  }

  afterEach(takeTheDeskBack);

  it("draws the zone's ghost while the hand is in an edge zone", async () => {
    await draggedTitle([{ x: 5, y: 300 }]);

    const preview = host.querySelector<HTMLElement>("[data-workbench-snap-preview]");
    expect(preview, "the hand is at the desk's left edge, so the half-screen ghost is drawn").not.toBeNull();
    expect(preview?.dataset.snapZone).toBe("left");
  });

  it("draws nothing while the hand is in the middle of the desk", async () => {
    await draggedTitle([{ x: 400, y: 300 }]);

    expect(host.querySelector("[data-workbench-snap-preview]")).toBeNull();
  });

  it("takes the ghost away, and lands the window, when the hand lets go", async () => {
    await draggedTitle([
      { x: 5, y: 300 },
      { x: 400, y: 300 },
    ]);
    const title = host.querySelector<HTMLElement>("[data-workbench-window-title]");
    title?.dispatchEvent(pointer("pointerup", 400, 300));
    await nextTick();

    expect(host.querySelector("[data-workbench-snap-preview]")).toBeNull();
    expect(host.querySelector("[data-workbench-window]")).not.toBeNull();
  });

  it("is a drawing, never a surface: the preview passes presses through", async () => {
    await draggedTitle([{ x: 5, y: 300 }]);

    const preview = host.querySelector<HTMLElement>("[data-workbench-snap-preview]");
    expect(preview?.className, "the ghost itself is click-through").toContain("pointer-events-none");
    const atGhost = document.elementFromPoint(5, 300);
    expect(atGhost, "nothing answers a press at the ghost but what sits under it").not.toBe(preview);
  });
});

/*
 * The desktop's own keys. The starter answers the launcher key, the windows answer Alt+Tab, and
 * neither answers anything while this desktop is not the tab on screen. A terminal that holds the
 * focus is the one place the desktop must stay out of: its keystrokes belong to the shell.
 */
describe("the desktop's own keys", () => {
  function key(type: "keydown" | "keyup", init: KeyboardEventInit): void {
    window.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
  }

  /** Whether the starter sheet is open, by whether it is still inert. */
  function starterOpen(): boolean {
    const sheet = host.querySelector("[data-workbench-starter]");
    return sheet !== null && sheet.getAttribute("inert") === null;
  }

  /** Opens two windows and leaves the second one in front, the way two clicks would. */
  async function twoWindows(): Promise<void> {
    await render();
    fire(iconByLabel("Trash"), "dblclick");
    await nextTick();
    fire(iconByLabel("Monitor"), "dblclick");
    await nextTick();
  }

  afterEach(() => {
    takeTheDeskBack();
  });

  it("opens the starter on the launcher key, and closes it on the next one", async () => {
    giveTheDeskItsSize();
    await render();

    key("keydown", { key: "Meta" });
    key("keyup", { key: "Meta" });
    await nextTick();
    expect(starterOpen(), "Meta alone is the launcher").toBe(true);

    key("keydown", { key: "Meta" });
    key("keyup", { key: "Meta" });
    await nextTick();
    expect(starterOpen(), "Meta again is the way out").toBe(false);
  });

  it("does not open the starter when the key was part of a chord", async () => {
    giveTheDeskItsSize();
    await render();

    key("keydown", { key: "Meta" });
    key("keydown", { key: "s" });
    key("keyup", { key: "Meta" });
    await nextTick();

    expect(starterOpen()).toBe(false);
  });

  it("opens the starter on a lone Alt as well, because a browser tab never sees a lone Meta", async () => {
    giveTheDeskItsSize();
    await render();

    key("keydown", { key: "Alt" });
    key("keyup", { key: "Alt" });
    await nextTick();

    expect(starterOpen(), "Alt alone is the launcher in a hosted tab").toBe(true);

    key("keydown", { key: "Alt" });
    key("keyup", { key: "Alt" });
    await nextTick();
    expect(starterOpen(), "and Alt again is the way out").toBe(false);
  });

  it("does not treat an Alt chord as the launcher", async () => {
    giveTheDeskItsSize();
    await render();

    key("keydown", { key: "Alt" });
    key("keydown", { key: "s", altKey: true });
    key("keyup", { key: "Alt" });
    await nextTick();

    expect(starterOpen()).toBe(false);
  });

  it("cycles the windows on Alt+Tab, and walks back with Shift", async () => {
    giveTheDeskItsSize();
    await twoWindows();

    key("keydown", { key: "Tab", altKey: true });
    await nextTick();
    const active = () =>
      [...host.querySelectorAll<HTMLElement>("[data-workbench-taskbar-entry]")].find(
        (entry) => entry.dataset.active === "true",
      )?.dataset.entryId;
    expect(active(), "the window focused just before the front one takes over").not.toBe(undefined);

    const afterForward = active();
    key("keydown", { key: "Tab", altKey: true, shiftKey: true });
    await nextTick();
    expect(active(), "Shift walks the other way, back to the front window").not.toBe(afterForward);
  });

  it("stays out of a terminal that holds the focus", async () => {
    giveTheDeskItsSize();
    await twoWindows();

    const surface = document.createElement("div");
    surface.className = "terminal-surface";
    surface.tabIndex = 0;
    host.append(surface);
    surface.focus();

    const before = [...host.querySelectorAll<HTMLElement>("[data-workbench-taskbar-entry]")].find(
      (entry) => entry.dataset.active === "true",
    )?.dataset.entryId;
    key("keydown", { key: "Tab", altKey: true });
    await nextTick();
    const after = [...host.querySelectorAll<HTMLElement>("[data-workbench-taskbar-entry]")].find(
      (entry) => entry.dataset.active === "true",
    )?.dataset.entryId;

    expect(after, "the keystroke belonged to the shell, not to the desk").toBe(before);
  });

  it("answers nothing while this desktop is not the tab on screen", async () => {
    giveTheDeskItsSize();
    await render(undefined, "w1", false);

    key("keydown", { key: "Meta" });
    key("keyup", { key: "Meta" });
    await nextTick();

    expect(starterOpen()).toBe(false);
  });

  /*
   * The reference sheet. The table's own suite says what each key means; what can only be seen here
   * is that the sheet is a view of that same table — every row it draws is an entry the pane's key
   * handling asks — and that the key handling answers the table's spelling rather than its own.
   */
  describe("the keyboard reference sheet", () => {
    function sheet(): HTMLElement | null {
      return host.querySelector<HTMLElement>("[data-workbench-shortcuts]");
    }

    it("is nothing in the DOM until ?, and lists every key in the table when it is", async () => {
      giveTheDeskItsSize();
      await render();
      expect(sheet(), "a closed sheet is not a layer lying over the desk").toBeNull();

      key("keydown", { key: "?", shiftKey: true });
      await nextTick();

      expect(sheet()).not.toBeNull();
      const drawn = [...host.querySelectorAll<HTMLElement>("[data-workbench-shortcut-row]")].map(
        (row) => row.dataset.shortcutId,
      );
      expect(drawn, "one row per table entry, in the table's order").toEqual(
        DESKTOP_SHORTCUTS.map((entry) => entry.id),
      );
    });

    it("prints the keys from the table, spelled for a person", async () => {
      giveTheDeskItsSize();
      await render();

      key("keydown", { key: "?", shiftKey: true });
      await nextTick();

      const keysOf = (id: string) =>
        [...host.querySelectorAll<HTMLElement>(`[data-shortcut-id="${id}"] kbd`)].map((kbd) => kbd.textContent?.trim());
      // The platform the mock reports, so the modifier is the word and not a glyph: "Alt + Tab".
      expect(keysOf("launcher"), "both keys the launcher answers to, said side by side").toEqual(["Meta", "Alt"]);
      expect(keysOf("cycleForward"), "a combination is spaced the way a menu spaces it").toEqual(["Alt + Tab"]);
      expect(keysOf("help"), "the character somebody aims for, not Shift and the slash key").toEqual(["?"]);
      expect(keysOf("dismiss"), "spelled the way a menu spells it").toEqual(["Esc"]);
    });

    it("closes on ?, on Escape, on its button and on a press on the mask", async () => {
      giveTheDeskItsSize();
      await render();

      for (const close of [
        () => key("keydown", { key: "?", shiftKey: true }),
        () => key("keydown", { key: "Escape" }),
        () => {
          host.querySelector<HTMLElement>("[data-workbench-shortcuts-close]")?.click();
        },
        () => {
          fire(host.querySelector<HTMLElement>("[data-workbench-shortcuts-mask]") as HTMLElement, "click");
        },
      ]) {
        key("keydown", { key: "?", shiftKey: true });
        await nextTick();
        expect(sheet(), "the sheet is up before the close is asked").not.toBeNull();
        close();
        await nextTick();
        expect(sheet(), "and gone after it").toBeNull();
      }
    });

    it("answers the table's keys, not a copy of them: every entry is live", async () => {
      giveTheDeskItsSize();
      await render();

      // The launcher entry, pressed the way the table spells it.
      key("keydown", { key: "Meta" });
      key("keyup", { key: "Meta" });
      await nextTick();
      expect(starterOpen(), "launcher: Meta alone").toBe(true);
      key("keydown", { key: "Meta" });
      key("keyup", { key: "Meta" });
      await nextTick();

      // The help entry.
      key("keydown", { key: "?", shiftKey: true });
      await nextTick();
      expect(sheet(), "help: ?").not.toBeNull();
      key("keydown", { key: "Escape" });
      await nextTick();
      expect(sheet(), "dismiss: Escape").toBeNull();

      // The two cycle entries, over two windows.
      fire(iconByLabel("Trash"), "dblclick");
      await new Promise((resolve) => setTimeout(resolve, 0));
      await nextTick();
      fire(iconByLabel("Monitor"), "dblclick");
      await new Promise((resolve) => setTimeout(resolve, 0));
      await nextTick();
      const front = () => taskbarEntries().find((entry) => entry.dataset.active === "true")?.dataset.entryId;

      const before = front();
      key("keydown", { key: "Tab", altKey: true });
      await nextTick();
      const forward = front();
      expect(forward, "cycleForward: Alt+Tab").not.toBe(before);
      key("keydown", { key: "Tab", altKey: true, shiftKey: true });
      await nextTick();
      expect(front(), "cycleBackward: Alt+Shift+Tab").toBe(before);
      expect(forward).not.toBe(undefined);
    });

    it("keeps ? a character for a terminal that has the focus", async () => {
      giveTheDeskItsSize();
      await render();

      const surface = document.createElement("div");
      surface.className = "terminal-surface";
      surface.tabIndex = 0;
      host.append(surface);
      surface.focus();

      key("keydown", { key: "?", shiftKey: true });
      await nextTick();

      expect(sheet(), "a prompt waiting for ? must get it, not a sheet").toBeNull();
    });

    it("stays out of the desk's way while this desktop is not the tab on screen", async () => {
      giveTheDeskItsSize();
      await render(undefined, "w1", false);

      key("keydown", { key: "?", shiftKey: true });
      await nextTick();

      expect(sheet(), "a hidden desk does not open a sheet over the tab somebody is on").toBeNull();
    });
  });
});

/*
 * The notification centre. The store's suite says what joins the ledger; the panel's says how the
 * rows are read. What can only be seen here is the wiring — that the bell wears the session's
 * unread count, that opening the panel is the act of reading it, that a transfer row's click is
 * the jump it promises, and that a closed centre is nothing in the DOM at all (the wrapper lesson:
 * an empty layer that could catch a click would eat the desk under it).
 */
describe("the notification centre", () => {
  /** Two notices the store holds, as a transfer finishing and a tail ending would leave them. */
  function seedNotices(centre: ReturnType<typeof useNotificationsStore>): void {
    const first: Omit<WorkbenchNotice, "id" | "at"> = {
      source: "transfer",
      titleKey: "workbench.notices.transfer.doneUpload",
      bodyKey: "workbench.notices.transfer.detail",
      params: { name: "backup.tar" },
      target: "transfers",
    };
    centre.push(first);
    centre.push({ source: "tail", titleKey: "workbench.notices.tail.ended" });
  }

  /** Opens the bell's panel the way a person does, and hands back the store behind it. */
  async function openCentre(): Promise<ReturnType<typeof useNotificationsStore>> {
    await render();
    const centre = useNotificationsStore();
    seedNotices(centre);
    const bell = host.querySelector<HTMLElement>("[data-workbench-taskbar-notices]");
    if (!bell) {
      throw new Error("the taskbar has no bell");
    }
    fire(bell, "click");
    await nextTick();
    return centre;
  }

  it("is nothing in the DOM while it is closed", async () => {
    await render();

    expect(host.querySelector("[data-workbench-notices-layer]")).toBeNull();
  });

  it("wears the unread count on the bell, and opening the panel is the act of reading it", async () => {
    await render();
    const centre = useNotificationsStore();
    seedNotices(centre);
    await nextTick();

    const badge = host.querySelector<HTMLElement>("[data-workbench-taskbar-notices-badge]");
    expect(badge?.textContent?.trim(), "two unread, said on the badge").toBe("2");

    fire(host.querySelector<HTMLElement>("[data-workbench-taskbar-notices]") as HTMLElement, "click");
    await nextTick();

    expect(host.querySelector("[data-workbench-notices]")).not.toBeNull();
    expect(host.querySelector("[data-workbench-taskbar-notices-badge]"), "an open centre has no badge").toBeNull();
    expect(centre.unreadCount("desk-1")).toBe(0);
  });

  it("groups the rows by source with the count at each head", async () => {
    await openCentre();

    const heads = [...host.querySelectorAll<HTMLElement>(".notices-group-head")];
    expect(heads.length).toBeGreaterThanOrEqual(2);
    expect(host.querySelectorAll("[data-notice-id]").length).toBe(2);
  });

  it("says nothing has happened when the ledger is empty, in the shared empty drawing", async () => {
    await render();
    fire(host.querySelector<HTMLElement>("[data-workbench-taskbar-notices]") as HTMLElement, "click");
    await nextTick();

    expect(host.querySelector("[data-wb-empty]")?.getAttribute("data-scenario")).toBe("noData");
    expect(host.textContent).toContain("Nothing has happened.");
  });

  it("jumps a transfer notice to the transfers window, and takes the panel away", async () => {
    await openCentre();
    const row = host.querySelector<HTMLElement>('[data-notice-source="transfer"]');
    if (!row) {
      throw new Error("the panel has no transfer row");
    }
    fire(row, "click");
    await nextTick();

    expect(host.querySelector("[data-workbench-notices-layer]"), "the panel went with the jump").toBeNull();
    const entries = [...host.querySelectorAll<HTMLElement>("[data-workbench-taskbar-entry]")];
    expect(
      entries.some((entry) => entry.dataset.entryId === "transfers"),
      "the transfers window is open",
    ).toBe(true);
  });

  it("closes from the mask, the way a sheet over the desk closes", async () => {
    await openCentre();

    fire(host.querySelector<HTMLElement>("[data-workbench-notices-mask]") as HTMLElement, "click");
    await nextTick();

    expect(host.querySelector("[data-workbench-notices-layer]")).toBeNull();
  });

  /*
   * The two targets phase six added. Each is checked the same way the transfer jump is: the click
   * takes the panel away and leaves the window the notice named open in the taskbar — a target the
   * pane does not know would close the panel and go nowhere, which is worse than no jump at all.
   */
  const TARGET_JUMPS = [
    {
      source: "service" as const,
      titleKey: "workbench.notices.service.issued",
      target: "system" as const,
      windowId: "system",
    },
    {
      source: "forward" as const,
      titleKey: "workbench.notices.forward.opened",
      target: "forwards" as const,
      windowId: "forwards",
    },
  ];

  it.each(TARGET_JUMPS)("jumps a notice whose target is $target", async ({ source, titleKey, target, windowId }) => {
    await render();
    const centre = useNotificationsStore();
    centre.push({
      source,
      titleKey,
      params: { unit: "nginx.service", verb: "restart", bind: "127.0.0.1:41233" },
      target,
    });
    await nextTick();

    fire(host.querySelector<HTMLElement>("[data-workbench-taskbar-notices]") as HTMLElement, "click");
    await nextTick();
    const row = host.querySelector<HTMLElement>(`[data-notice-source="${source}"]`);
    if (!row) {
      throw new Error(`the panel has no ${source} row`);
    }
    fire(row, "click");
    await nextTick();

    expect(host.querySelector("[data-workbench-notices-layer]"), "the panel went with the jump").toBeNull();
    const entries = [...host.querySelectorAll<HTMLElement>("[data-workbench-taskbar-entry]")];
    expect(
      entries.some((entry) => entry.dataset.entryId === windowId),
      `the ${windowId} window is open`,
    ).toBe(true);
  });

  /*
   * The two targets phase six's second half added: the Docker manager for containers and images,
   * and the log window for a follow that ended. Each is checked the way the older jumps are — the
   * panel goes, the window is open — plus the one thing that makes these two different: the tail
   * jump raises a window that is already there instead of opening a second one.
   */
  const PHASE_SIX_JUMPS = [
    { source: "container" as const, titleKey: "workbench.notices.container.ended", target: "docker" as const },
    { source: "image" as const, titleKey: "workbench.notices.image.update", target: "docker" as const },
    { source: "tail" as const, titleKey: "workbench.notices.tail.ended", target: "tail" as const },
  ];

  it.each(PHASE_SIX_JUMPS)("jumps a $source notice to its window", async ({ source, titleKey, target }) => {
    await render();
    const centre = useNotificationsStore();
    centre.push({ source, titleKey, target });
    await nextTick();

    fire(host.querySelector<HTMLElement>("[data-workbench-taskbar-notices]") as HTMLElement, "click");
    await nextTick();
    const row = host.querySelector<HTMLElement>(`[data-notice-source="${source}"]`);
    if (!row) {
      throw new Error(`the panel has no ${source} row`);
    }
    fire(row, "click");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    expect(host.querySelector("[data-workbench-notices-layer]"), "the panel went with the jump").toBeNull();
    // Every window id starts with its kind (`docker:<tab>`, `tail`, `transfers`); a kind that names
    // a single window is the whole id, which is why the prefix match answers both shapes.
    const opened = [...host.querySelectorAll<HTMLElement>("[data-workbench-window]")].map(
      (window) => window.dataset.windowId ?? "",
    );
    expect(
      opened.some((id) => id === target || id.startsWith(`${target}:`)),
      `the ${target} window is open`,
    ).toBe(true);
  });

  it("raises the log window the notice names instead of opening a second one", async () => {
    await render();
    // The follow is already on the desk, which is what a notice about it implies.
    fire(iconByLabel("Logs"), "dblclick");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    const before = host.querySelectorAll("[data-workbench-window]").length;

    const centre = useNotificationsStore();
    centre.push({ source: "tail", titleKey: "workbench.notices.tail.ended", target: "tail" });
    await nextTick();
    fire(host.querySelector<HTMLElement>("[data-workbench-taskbar-notices]") as HTMLElement, "click");
    await nextTick();
    fire(host.querySelector<HTMLElement>('[data-notice-source="tail"]') as HTMLElement, "click");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    expect(host.querySelectorAll("[data-workbench-window]").length, "one log window, raised").toBe(before);
  });

  it("leaves the panel up for a notice that names no window", async () => {
    await render();
    const centre = useNotificationsStore();
    // The power receipt is the source that has no window to name: the sentence is the whole of what
    // it can say about a command that has already left.
    centre.push({ source: "power", titleKey: "workbench.notices.power.issuedShutdown", params: { name: desk.name } });
    await nextTick();

    fire(host.querySelector<HTMLElement>("[data-workbench-taskbar-notices]") as HTMLElement, "click");
    await nextTick();
    const row = host.querySelector<HTMLElement>('[data-notice-source="power"]');
    if (!row) {
      throw new Error("the panel has no power row");
    }
    fire(row, "click");
    await nextTick();

    // Nothing to open means the click is a read and nothing more: closing the panel would be a
    // jump to nowhere, which reads as a broken click.
    expect(host.querySelector("[data-workbench-notices-layer]")).not.toBeNull();
    expect(centre.notices).toHaveLength(1);
  });

  /*
   * The container stream end, dispatched the way the backend says it: through the store's own
   * subscription, which is what the notification centre is fed by. A task end is about a pull or
   * push — a thing the manager's images page draws — so its jump must open the docker window with
   * that page in front, not the zero-progress overview; a yielded end is the events stream giving
   * its channel up, which is about no page at all, so it promises no jump.
   */

  /** The stream-end listener the centre subscribed on mount, or a failure that says so. */
  function streamEndListener(): (payload: { streamId: string; error?: string; yielded?: string }) => void {
    // The last registration, not the first: every earlier test in this file mounted a pane of its
    // own, and each of those subscriptions belongs to a store this test cannot see.
    const listener = vi.mocked(onContainerStreamEnd).mock.calls.at(-1)?.[0];
    if (!listener) {
      throw new Error("the centre never subscribed to container stream ends");
    }
    return listener;
  }

  /** Waits until the docker window's workspace is drawn and hands back the rail's current page. */
  async function dockerRailPage(): Promise<string | null> {
    let current: string | null = null;
    await vi.waitFor(() => {
      const row = [...document.querySelectorAll<HTMLElement>("[data-side-nav-item]")].find(
        (entry) => entry.getAttribute("aria-current") === "page",
      );
      if (!row) {
        throw new Error("the workspace rail has no current page yet");
      }
      current = row.dataset.sideNavItem ?? null;
    });
    return current;
  }

  it("jumps a container task end to the docker window with the images page in front", async () => {
    vi.mocked(desktopEngineOpen).mockResolvedValue("conn-1");
    await render();
    streamEndListener()({ streamId: "pull-1", error: "manifest unknown" });
    await nextTick();

    fire(host.querySelector<HTMLElement>("[data-workbench-taskbar-notices]") as HTMLElement, "click");
    await nextTick();
    const row = host.querySelector<HTMLElement>('[data-notice-source="container"]');
    if (!row) {
      throw new Error("the panel has no container row");
    }
    fire(row, "click");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    expect(host.querySelector("[data-workbench-notices-layer]"), "the panel went with the jump").toBeNull();
    const opened = [...host.querySelectorAll<HTMLElement>("[data-workbench-window]")].map(
      (window) => window.dataset.windowId ?? "",
    );
    expect(
      opened.some((id) => id.startsWith("docker:")),
      "the docker window is open",
    ).toBe(true);

    // The workspace draws once the engine answers, and it draws on the page the notice was about:
    // the images page, where the task that ended is one deterministic click from the rows.
    expect(await dockerRailPage(), "the images page is the one in front").toBe("images");
  });

  it("keeps a yielded stream end a sentence: the panel stays and no window is promised", async () => {
    await render();
    streamEndListener()({ streamId: "events-1", yielded: "events" });
    await nextTick();

    fire(host.querySelector<HTMLElement>("[data-workbench-taskbar-notices]") as HTMLElement, "click");
    await nextTick();
    const row = host.querySelector<HTMLElement>('[data-notice-source="container"]');
    if (!row) {
      throw new Error("the panel has no container row");
    }
    // The yield is the events stream giving its channel up — nothing finished, nothing to look at
    // — so the notice says that, not a task's end.
    expect(row.textContent).toContain("Event following paused");

    fire(row, "click");
    await nextTick();

    expect(host.querySelector("[data-workbench-notices-layer]"), "no jump, so the panel stays").not.toBeNull();
    expect(host.querySelector("[data-workbench-window]"), "and no window opened").toBeNull();
  });

  it("opens the Docker icon's manager on the overview, the way the icon always has", async () => {
    vi.mocked(desktopEngineOpen).mockResolvedValue("conn-1");
    await render();
    fire(iconByLabel("Docker"), "dblclick");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    const opened = [...host.querySelectorAll<HTMLElement>("[data-workbench-window]")].map(
      (window) => window.dataset.windowId ?? "",
    );
    expect(
      opened.some((id) => id.startsWith("docker:")),
      "the manager window is open",
    ).toBe(true);
    expect(await dockerRailPage(), "the icon names no page, so the overview is in front").toBe("overview");
  });
});

/*
 * Files from outside the window. The reference's dragged-batch behaviour, said on the desk: while
 * real files hover over it, the desk tells what letting go would do and where; letting go sends
 * them through the same upload engine every other door uses — a file window's own directory when
 * the drop lands there, the session's home when it lands on the desk — and while anything is still
 * moving, closing the window is a question.
 */
describe("files from outside the window", () => {
  /** A transfer as the polled list answers it, with only the fields the guard reads varying. */
  function transfer(kind: TransferInfo["state"]["kind"]): TransferInfo {
    return {
      id: "t1",
      direction: "upload",
      name: "backup.tar",
      remotePath: "/root/backup.tar",
      sessionId: "desk-1",
      size: 100,
      transferred: 0,
      state: kind === "failed" ? { kind: "failed", detail: "broken" } : { kind },
      hasLocalPath: false,
      packed: false,
      pausable: true,
    };
  }

  /** A drag event with files, built by hand: jsdom has no DataTransfer to dispatch. */
  function fileDragEvent(type: string, files: readonly File[]): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: {
        types: ["Files"],
        items: { length: files.length },
        files: [...files],
      },
    });
    return event;
  }

  /** Opens one file window (Home) so the desk has a browser to name the home through. */
  async function withFileWindow(): Promise<void> {
    await render();
    fire(iconByLabel("Home"), "dblclick");
    // The open is a few awaits deep; the window is what everything after this reads.
    for (let hop = 0; hop < 20 && host.querySelector("[data-workbench-window]") === null; hop += 1) {
      await nextTick();
      await Promise.resolve();
    }
    await nextTick();
    if (host.querySelector("[data-workbench-window]") === null) {
      throw new Error("the file window did not open");
    }
  }

  it("says what letting go would do, and where, while the files hover over the desk", async () => {
    await withFileWindow();

    const desk = host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement;
    desk.dispatchEvent(fileDragEvent("dragover", [new File(["a"], "a.txt"), new File(["b"], "b.txt")]));
    await nextTick();

    const hint = host.querySelector<HTMLElement>("[data-workbench-drop-hint]");
    expect(hint, "the desk answers a dragged batch").not.toBeNull();
    expect(host.querySelector("[data-workbench-drop-hint-text]")?.textContent?.trim()).toBe(
      "Release to upload 2 files to the home directory",
    );
    expect(hint?.className, "the hover is a drawing, not a surface").toContain("pointer-events-none");
    expect(document.elementFromPoint(200, 200), "nothing answers a press but what sits under it").not.toBe(hint);
  });

  it("does not answer the desk's own icon drags with the upload hover", async () => {
    await withFileWindow();

    const icon = iconByLabel("Terminal");
    icon.dispatchEvent(new Event("dragstart", { bubbles: true }));
    const desk = host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement;
    const plain = new Event("dragover", { bubbles: true, cancelable: true });
    desk.dispatchEvent(plain);
    await nextTick();

    expect(host.querySelector("[data-workbench-drop-hint]")).toBeNull();
  });

  it("uploads what is let go on the desk to the session's home", async () => {
    await withFileWindow();
    const store = useFilesStore();
    const upload = vi.spyOn(store, "uploadBrowserFiles").mockResolvedValue(undefined);

    const desk = host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement;
    const files = [new File(["a"], "a.txt")];
    desk.dispatchEvent(fileDragEvent("dragover", files));
    desk.dispatchEvent(fileDragEvent("drop", files));
    for (let hop = 0; hop < 20 && upload.mock.calls.length === 0; hop += 1) {
      await nextTick();
      await Promise.resolve();
    }
    await nextTick();

    expect(upload, "the home directory is where the desk sends them").toHaveBeenCalledWith(
      expect.any(String),
      "/root",
      files,
      false,
    );
    expect(host.querySelector("[data-workbench-drop-hint]"), "the hover went with the drop").toBeNull();
  });

  it("opens the browser it needs for the home, and closes it again when none is open", async () => {
    await render();
    const store = useFilesStore();
    const upload = vi.spyOn(store, "uploadBrowserFiles").mockResolvedValue(undefined);

    const desk = host.querySelector<HTMLElement>("[data-workbench-desktop]") as HTMLElement;
    const files = [new File(["a"], "a.txt")];
    desk.dispatchEvent(fileDragEvent("drop", files));
    for (let hop = 0; hop < 20 && upload.mock.calls.length === 0; hop += 1) {
      await nextTick();
      await Promise.resolve();
    }
    await nextTick();

    expect(filesOpenMock, "a browser was opened just for this listing").toHaveBeenCalledWith("desk-1");
    expect(upload).toHaveBeenCalledWith(expect.any(String), "/root", files, false);
    expect(filesCloseMock, "the temporary browser went away again").toHaveBeenCalledWith(expect.any(String));
  });

  it("sends a drop that lands on a file window to that window's own directory", async () => {
    await withFileWindow();
    const store = useFilesStore();
    const upload = vi.spyOn(store, "uploadBrowserFiles").mockResolvedValue(undefined);
    await store.navigate("f1", "/root/logs");
    await nextTick();

    const windowBody = host.querySelector<HTMLElement>("[data-workbench-window]");
    const files = [new File(["a"], "a.txt")];
    windowBody?.dispatchEvent(fileDragEvent("drop", files));
    for (let hop = 0; hop < 20 && upload.mock.calls.length === 0; hop += 1) {
      await nextTick();
      await Promise.resolve();
    }
    await nextTick();

    expect(upload).toHaveBeenCalledWith("f1", "/root/logs", files, false);
  });

  it("asks before the window goes away while an upload is still moving", async () => {
    await render();
    const store = useFilesStore();

    store.transfers = [transfer("running")];
    await nextTick();
    let event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented, "bytes are still moving").toBe(true);

    store.transfers = [transfer("done")];
    await nextTick();
    event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented, "nothing is moving any more").toBe(false);
  });
});
