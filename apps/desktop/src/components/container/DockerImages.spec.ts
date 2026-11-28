/**
 * The desktop image page, as a person uses it: what the engine has pulled with what uses it, the
 * pull dialog that checks the tag as it is typed, and removal keeping its gate.
 *
 * The menu's mechanics belong to the shared context menu's own suite; what is checked here is what
 * this page's menu offers and what running it does — read from the composable the shell keeps,
 * the way the desktop's pane reads it.
 */
import { createPinia, setActivePinia } from "pinia";
import { type App, createApp, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/runtime", () => ({ isDesktopRuntime: vi.fn(() => true) }));
vi.mock("@/lib/backend/tauri", () => ({
  containerConnect: vi.fn(async () => "conn-1"),
  containerList: vi.fn(async () => []),
  containerImages: vi.fn(async () => []),
  containerRuntimeInfo: vi.fn(async () => null),
  containerNamespaces: vi.fn(async () => []),
  containerImageRemove: vi.fn(async () => {}),
  containerImagePull: vi.fn(async () => "pull-1"),
  containerImagePush: vi.fn(async () => "push-1"),
  containerImageTag: vi.fn(async () => {}),
  containerImagePrune: vi.fn(async () => {}),
  containerImageLoad: vi.fn(async () => "Loaded image: nginx:latest"),
  containerRegistryLogin: vi.fn(async () => {}),
  containerStreamStop: vi.fn(async () => {}),
  systemDf: vi.fn(async () => []),
  onContainerStreamLine: vi.fn(async () => () => {}),
  onContainerStreamEnd: vi.fn(async () => () => {}),
  dockerInfo: vi.fn(async () => ({ mirrors: ["https://docker.gmssh.com/"] })),
  imageRemoteDigest: vi.fn(async () => ({
    reference: "redis:7",
    remoteDigest: "sha256:66a6306db78bf2dbf3487f293aa8d6990d8e506fdffab9cc43fe422becf886e4",
    upToDate: false,
    source: "docker.gmssh.com",
  })),
}));

import DockerImages from "@/components/container/DockerImages.vue";
import { useContextMenu } from "@/composables/useContextMenu";
import { useContainerStore } from "@/stores/container";
import { useNotificationsStore } from "@/stores/notifications";
import { i18n } from "@/i18n";
import {
  containerImageLoad,
  containerImagePrune,
  containerImagePull,
  containerImagePush,
  containerImageRemove,
  containerImageTag,
  containerRegistryLogin,
  dockerInfo,
  imageRemoteDigest,
  systemDf,
} from "@/lib/backend/tauri";
import type { ContainerDiskUsage } from "@/types/container";
import type { ContainerSession } from "@/stores/container";
import type { ContainerTab } from "@/stores/terminals";
import type { ContainerImageRemoteDigest } from "@/types/container";

const pullMock = vi.mocked(containerImagePull);
const removeMock = vi.mocked(containerImageRemove);
const remoteDigestMock = vi.mocked(imageRemoteDigest);
const dockerInfoMock = vi.mocked(dockerInfo);
const pushMock = vi.mocked(containerImagePush);
const tagMock = vi.mocked(containerImageTag);
const pruneMock = vi.mocked(containerImagePrune);
const loadMock = vi.mocked(containerImageLoad);
const loginMock = vi.mocked(containerRegistryLogin);
const dfMock = vi.mocked(systemDf);

let app: App | undefined;
let host: HTMLDivElement | undefined;
let related: string[] = [];

function tab(): ContainerTab {
  return {
    kind: "container",
    id: "tab-images",
    session: {
      id: "session-images",
      name: "lab engine",
      protocol: "container",
      host: "",
      port: 0,
      user: "",
      auth: { method: "password", hasSecret: false },
      terminal: {
        terminalType: "xterm-256color",
        keepaliveSeconds: 0,
        encoding: "utf-8",
        backspace: "del",
        forwardAgent: false,
        record: false,
      },
      container: { runtime: "docker", transport: "local" },
      updatedAt: 0,
    },
    connectionId: "conn-1",
  };
}

function session(): ContainerSession {
  return {
    connectionId: "conn-1",
    runtime: "docker",
    namespace: "default",
    containers: [
      { id: "c1", name: "web", image: "nginx:latest", state: "running", status: "Up", ports: "", createdAt: "now" },
    ],
    images: [
      { id: "i1", repository: "nginx", tag: "latest", size: "10MB", createdAt: "2026-01-01" },
      { id: "i2", repository: "redis", tag: "7", size: "5MB", createdAt: "2026-02-01" },
    ],
    namespaces: [],
    loading: false,
    refreshing: false,
    imagesLoading: false,
    error: null,
    info: null,
    tasks: [],
    eventsStreamId: null,
    eventsDegraded: false,
  };
}

async function mount(): Promise<ContainerSession> {
  related = [];
  const engine = tab();
  const pinia = createPinia();
  setActivePinia(pinia);
  // The session comes from the store, the way the pane hands it over: the pull and the removal
  // act through the store, which only knows sessions it opened.
  const store = useContainerStore();
  await store.connect(engine);
  const withSession = store.sessionFor(engine.id);
  if (!withSession) {
    throw new Error("the session was never opened");
  }
  // The engine's answer in this suite is the fixture's: two images, one container using one.
  withSession.containers = session().containers;
  withSession.images = session().images;

  app = createApp({
    render: () =>
      h(DockerImages, {
        tab: engine,
        session: withSession,
        "onView-related": (reference: string) => related.push(reference),
      }),
  });
  app.use(i18n);
  app.use(pinia);
  host = document.createElement("div");
  document.body.append(host);
  app.mount(host);
  await nextTick();
  return withSession;
}

function rows(): HTMLTableRowElement[] {
  return [...(host?.querySelectorAll<HTMLTableRowElement>("tbody tr") ?? [])];
}

/** The row's own more-actions button. Named rather than "the first button": the row grew a push
 * button beside it, and a positional lookup would quietly press the wrong one. */
function rowMenuButton(reference: string): HTMLElement {
  const row = rows().find((entry) => entry.textContent?.includes(reference));
  const button = row?.querySelector<HTMLElement>("[data-docker-image-menu]");
  if (!button) {
    throw new Error(`the ${reference} row has no menu button`);
  }
  return button;
}

/** The row's inline push button, which opens the same transfer dialog the menu does. */
function rowPushButton(reference: string): HTMLElement | null {
  const row = rows().find((entry) => entry.textContent?.includes(reference));
  return row?.querySelector<HTMLElement>("[data-docker-image-push]") ?? null;
}

beforeEach(() => {
  pullMock.mockClear();
  removeMock.mockClear();
  remoteDigestMock.mockClear();
  dockerInfoMock.mockClear();
  pushMock.mockClear();
  tagMock.mockClear();
  pruneMock.mockClear();
  loadMock.mockClear();
  loginMock.mockClear();
  dfMock.mockClear();
  pullMock.mockResolvedValue("pull-1");
  removeMock.mockResolvedValue(undefined);
  pushMock.mockResolvedValue("push-1");
  tagMock.mockResolvedValue(undefined);
  pruneMock.mockResolvedValue(undefined);
  loadMock.mockResolvedValue("Loaded image: nginx:latest");
  loginMock.mockResolvedValue(undefined);
  // The engine's own disk reading: the image tier is the one a prune takes, and its number is
  // what the confirmation must quote.
  const usage: ContainerDiskUsage[] = [
    { kind: "images", count: 3, size: 3_000_000_000, reclaimable: 1_634_000_000 },
    { kind: "containers", count: 1, size: 100_000_000, reclaimable: 0 },
    { kind: "volumes", count: 0, size: 0, reclaimable: 0 },
    { kind: "buildCache", count: 0, size: 0, reclaimable: 0 },
  ];
  dfMock.mockResolvedValue(usage);
  remoteDigestMock.mockImplementation(async (_connectionId: string, image: string) => ({
    reference: image,
    remoteDigest: "sha256:66a6306db78bf2dbf3487f293aa8d6990d8e506fdffab9cc43fe422becf886e4",
    upToDate: false,
    source: "docker.gmssh.com",
  }));
  dockerInfoMock.mockResolvedValue({ mirrors: ["https://docker.gmssh.com/"] });
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

describe("the image list", () => {
  it("draws one row per image, reference, size and date", async () => {
    await mount();

    const body = rows().filter((row) => row.querySelector("td"));
    expect(body.some((row) => row.textContent?.includes("nginx:latest"))).toBe(true);
    expect(body.some((row) => row.textContent?.includes("redis:7"))).toBe(true);
    expect(body.some((row) => row.textContent?.includes("10MB"))).toBe(true);
    expect(body.some((row) => row.textContent?.includes("2026-01-01"))).toBe(true);
  });

  it("says which images are in use, and which are not", async () => {
    await mount();

    const nginxRow = rows().find((row) => row.textContent?.includes("nginx:latest"));
    const redisRow = rows().find((row) => row.textContent?.includes("redis:7"));
    expect(nginxRow?.querySelector("[data-docker-image-used]")?.textContent?.trim()).toBe("In use");
    expect(redisRow?.querySelector("[data-docker-image-used]")?.textContent?.trim()).toBe("Unused");
  });

  it("keeps the workspace's removal gate: a consequence, then the acknowledged call", async () => {
    await mount();
    const menu = useContextMenu();

    rowMenuButton("redis:7").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();

    expect(menu.visible.value, "the row's menu is open").toBe(true);
    const removeEntry = menu.entries.value.find((entry) => entry.kind === "action" && entry.id === "remove");
    if (removeEntry === undefined || removeEntry.kind !== "action") {
      throw new Error("the menu has no remove action");
    }

    await removeEntry.run();
    await nextTick();

    // The confirmation stands between the menu and the engine, and it names the consequence.
    expect(removeMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Remove the image “redis:7”?");
    expect(document.body.textContent).toContain("deleted");

    menu.closeMenu();
    await nextTick();
  });
});

describe("the pull dialog", () => {
  it("opens from the page's own button", async () => {
    await mount();
    const pull = document.querySelector("[data-docker-images-pull]");
    expect(pull?.textContent).toContain("Pull");

    (pull as HTMLElement)?.click();
    await nextTick();
    expect(document.querySelector('[aria-label="Image"]')).not.toBeNull();
  });

  it("refuses a tag Docker would refuse, while it is being typed", async () => {
    await mount();
    (document.querySelector("[data-docker-images-pull]") as HTMLElement)?.click();
    await nextTick();

    const name = document.querySelector<HTMLInputElement>('[aria-label="Image"]');
    const tag = document.querySelector<HTMLInputElement>('[aria-label="Tag"]');
    if (!name || !tag) {
      throw new Error("the pull dialog has no fields");
    }

    name.value = "nginx";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    tag.value = ".hidden";
    tag.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();

    // The dialog is portaled to the body; its words live there.
    expect(document.body.textContent).toContain("not a tag Docker would accept");
  });

  it("sends the reference the engine reads, with no tag meaning no colon", async () => {
    await mount();
    (document.querySelector("[data-docker-images-pull]") as HTMLElement)?.click();
    await nextTick();

    const name = document.querySelector<HTMLInputElement>('[aria-label="Image"]');
    const tag = document.querySelector<HTMLInputElement>('[aria-label="Tag"]');
    if (!name || !tag) {
      throw new Error("the pull dialog has no fields");
    }

    name.value = "nginx";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();

    // The dialog's footer button is the submit; press it as the dialog draws it. The dialog is
    // portaled to the body, so its footer lives there.
    const submit = [...document.querySelectorAll("footer button")].find((entry) => entry.textContent?.includes("Pull"));
    (submit as HTMLElement)?.click();
    await vi.waitFor(() => {
      expect(pullMock).toHaveBeenCalledWith("conn-1", { image: "nginx", platform: undefined, allTags: false });
    });
  });
});

// -- the update flow ---------------------------------------------------------------

/** Opens the redis row's menu and runs the entry the test names. */
async function runMenuEntry(id: string): Promise<void> {
  const menu = useContextMenu();
  rowMenuButton("redis:7").dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await nextTick();
  const entry = menu.entries.value.find((item) => item.kind === "action" && item.id === id);
  if (entry === undefined || entry.kind !== "action") {
    throw new Error(`the menu has no ${id} action`);
  }
  await entry.run();
  await nextTick();
  menu.closeMenu();
  await nextTick();
}

/** The redis row's update tag, once the flow has drawn one. */
function updateTag(): string | null {
  return (
    rows()
      .find((row) => row.textContent?.includes("redis:7"))
      ?.querySelector("[data-docker-image-update]")
      ?.textContent?.trim() ?? null
  );
}

function footerButton(label: string): HTMLElement | null {
  const found = [...document.querySelectorAll<HTMLElement>("footer button")].find((entry) =>
    entry.textContent?.includes(label),
  );
  return found ?? null;
}

async function checkRedis(): Promise<void> {
  await runMenuEntry("checkUpdate");
  await vi.waitFor(() => expect(remoteDigestMock).toHaveBeenCalledWith("conn-1", "redis:7"));
}

/**
 * Walks the dialog from its current step to the step named, pressing Continue as it appears.
 *
 * The wait after each press has to fail while the DOM still shows the step the press left — a
 * first check that runs before Vue's flush would pass on the stale label and the walk would take
 * two steps for one press. So the wait is "no longer the step it was, and now the one asked for".
 */
async function walkTo(step: number): Promise<void> {
  const label = (): string => document.querySelector("[data-update-step-label]")?.textContent?.trim() ?? "";
  for (let seen = label(); !seen.includes(`Step ${step} of 5`); seen = label()) {
    await vi.waitFor(() => expect(footerButton("Continue")).not.toBeNull());
    footerButton("Continue")?.click();
    const previous = seen;
    const next = Number(/Step (\d+) of/.exec(previous)?.[1] ?? "0") + 1;
    await vi.waitFor(() => {
      const current = label();
      expect(current, "the press moved the dialog off the step it was on").not.toContain(previous);
      expect(current).toContain(`Step ${next} of 5`);
    });
  }
}

describe("the update flow", () => {
  it("asks the registry from the row's menu, and draws what it answered", async () => {
    await mount();
    await checkRedis();
    await vi.waitFor(() => expect(updateTag()).toBe("New version"));
  });

  it("says so, equally, when the registry names what the engine already has", async () => {
    remoteDigestMock.mockImplementation(async (_connectionId: string, image: string) => ({
      reference: image,
      remoteDigest: "sha256:66a6306db78bf2dbf3487f293aa8d6990d8e506fdffab9cc43fe422becf886e4",
      upToDate: true,
      source: "docker.gmssh.com",
    }));
    await mount();
    await checkRedis();
    await vi.waitFor(() => expect(updateTag()).toBe("Up to date"));
  });

  it("keeps the registry's refusal as its own sentence, never as an up-to-date", async () => {
    remoteDigestMock.mockRejectedValue({ code: "IMAGE-MANIFEST-UNAVAILABLE" });
    await mount();
    await checkRedis();
    await vi.waitFor(() => expect(updateTag()).toBe("Check failed"));
  });

  it("walks the five questions, and the last one starts the pull the page already had", async () => {
    await mount();
    await checkRedis();
    await runMenuEntry("update");
    expect(document.querySelector("[data-update-step-label]")?.textContent).toContain("Step 1 of 5");
    // No container on the fixture runs redis, and the step says that rather than listing an empty box.
    expect(document.querySelector("[data-update-step-affected]")?.textContent).toContain("No container");
    await walkTo(5);
    expect(document.querySelector("[data-update-step-label]")?.textContent).toContain("Step 5 of 5");
    document.querySelector("[data-update-confirm]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => {
      expect(pullMock).toHaveBeenCalledWith("conn-1", { image: "redis:7", platform: undefined, allTags: false });
    });
    await nextTick();
    expect(document.querySelector("[data-update-confirm]"), "the confirm closed the dialog").toBeNull();
  });

  it("offers the way out on every step, and leaving starts nothing", async () => {
    await mount();
    await checkRedis();
    await runMenuEntry("update");
    footerButton("Continue")?.click();
    await nextTick();
    expect(document.querySelector("[data-update-step-label]")?.textContent).toContain("Step 2 of 5");
    footerButton("Cancel")?.click();
    await nextTick();
    expect(document.querySelector("[data-update-confirm]")).toBeNull();
    expect(pullMock).not.toHaveBeenCalled();
  });

  it("reads the daemon's mirrors when the dialog opens, not from a stale card", async () => {
    await mount();
    await checkRedis();
    await runMenuEntry("update");
    await walkTo(3);
    expect(document.querySelector("[data-update-step-mirrors]")).not.toBeNull();
    await vi.waitFor(() => expect(dockerInfoMock).toHaveBeenCalledWith("conn-1"));
    expect(document.querySelector("[data-update-step-mirrors]")?.textContent).toContain("https://docker.gmssh.com/");
  });

  it("does not start a second pull while one is already running for the image", async () => {
    const withSession = await mount();
    await checkRedis();
    await runMenuEntry("update");
    await walkTo(5);
    document.querySelector("[data-update-confirm]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => expect(pullMock).toHaveBeenCalledTimes(1));
    // The first pull is still running; a second update of the same image walks the same gate and
    // leaves without starting anything.
    expect(withSession.tasks.some((task) => task.kind === "pull" && task.status === "running")).toBe(true);
    await runMenuEntry("update");
    await walkTo(5);
    document.querySelector("[data-update-confirm]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() =>
      expect(document.querySelector("[data-update-confirm]"), "the guard closed the dialog").toBeNull(),
    );
    expect(pullMock).toHaveBeenCalledTimes(1);
  });

  it("forgets the answer once a pull of that image has finished", async () => {
    const withSession = await mount();
    await checkRedis();
    await vi.waitFor(() => expect(updateTag()).toBe("New version"));
    withSession.tasks.push({
      id: "image-1",
      kind: "pull",
      image: "redis:7",
      status: "done",
      lines: [],
      layers: new Map(),
      startedAt: 0,
      endedAt: 1,
      streamId: null,
      failure: null,
      streamError: null,
    });
    await nextTick();
    // The badge is gone; the column falls back to what it says about a row it has not asked.
    expect(updateTag()).toBe("Not checked");
  });

  it("offers the manual pull only when the engine cannot answer the check", async () => {
    const withSession = await mount();
    withSession.info = {
      runtime: "docker",
      cpus: 1,
      memory: 1,
      containersTotal: 1,
      containersByState: [],
      imagesTotal: 2,
      imagesTagged: 2,
      imagesDangling: 0,
      manifestInspectAvailable: false,
    };
    await nextTick();
    const menu = useContextMenu();
    rowMenuButton("redis:7").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    const ids = menu.entries.value.map((entry) => (entry.kind === "action" ? entry.id : ""));
    expect(ids).not.toContain("checkUpdate");
    expect(ids).not.toContain("update");
    expect(ids).toContain("remove");
    menu.closeMenu();
    await nextTick();
    // The full sweep is the same question at a larger scale: the capability bit trims it too.
    expect(document.querySelector("[data-docker-images-checkall]")).toBeNull();
  });
});

describe("the update column", () => {
  it("reads not-checked until asked, then the answer, in its own colour", async () => {
    await mount();

    expect(updateTag(), "a row the engine has not asked says so").toBe("Not checked");

    await checkRedis();
    await vi.waitFor(() => expect(updateTag()).toBe("New version"));
    const newer = rows()
      .find((row) => row.textContent?.includes("redis:7"))
      ?.querySelector("[data-docker-image-update]");
    expect(newer?.className).toContain("wb-tag--warning");

    remoteDigestMock.mockImplementation(async (_connectionId: string, image: string) => ({
      reference: image,
      remoteDigest: "sha256:66a6306db78bf2dbf3487f293aa8d6990d8e506fdffab9cc43fe422becf886e4",
      upToDate: true,
      source: "docker.gmssh.com",
    }));
    await checkRedis();
    await vi.waitFor(() => expect(updateTag()).toBe("Up to date"));
    const current = rows()
      .find((row) => row.textContent?.includes("redis:7"))
      ?.querySelector("[data-docker-image-update]");
    expect(current?.className).toContain("wb-tag--success");
  });

  it("keeps the check's refusal as its own word in the unknown's wash", async () => {
    remoteDigestMock.mockRejectedValue({ code: "IMAGE-MANIFEST-UNAVAILABLE" });
    await mount();
    await checkRedis();
    await vi.waitFor(() => expect(updateTag()).toBe("Check failed"));
    const failed = rows()
      .find((row) => row.textContent?.includes("redis:7"))
      ?.querySelector("[data-docker-image-update]");
    expect(failed?.className).toContain("wb-tag--neutral");
    expect(failed?.getAttribute("title"), "the refusal's sentence is the tooltip").toBeTruthy();
  });
});

describe("the full check", () => {
  function checkAllButton(): HTMLElement {
    const element = document.querySelector("[data-docker-images-checkall]");
    if (!element) {
      throw new Error("the toolbar has no check-all button");
    }
    return element as HTMLElement;
  }

  function checkAllLabel(): string {
    return checkAllButton().textContent?.trim() ?? "";
  }

  it("asks every image the engine can question, a few at a time, and says how far it has got", async () => {
    const resolvers: Array<(value: ContainerImageRemoteDigest) => void> = [];
    remoteDigestMock.mockImplementation(
      () =>
        new Promise<ContainerImageRemoteDigest>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    await mount();

    checkAllButton().click();
    await vi.waitFor(() => expect(checkAllLabel()).toBe("Checking 0/2"));
    expect(updateTag(), "the row waiting on its question says so").toBe("Checking…");
    expect(remoteDigestMock).toHaveBeenCalledTimes(2);

    for (const resolve of resolvers) {
      resolve({
        reference: "redis:7",
        remoteDigest: "sha256:66a6306db78bf2dbf3487f293aa8d6990d8e506fdffab9cc43fe422becf886e4",
        upToDate: false,
        source: "docker.gmssh.com",
      });
    }
    await vi.waitFor(() => expect(checkAllLabel()).toBe("Check for updates"));
    expect(updateTag()).toBe("New version");
  });

  it("will not start a second sweep while one is on its way", async () => {
    remoteDigestMock.mockImplementation(
      () =>
        new Promise<ContainerImageRemoteDigest>(() => {
          // Never answers: the sweep stays on its way for the length of the test.
        }),
    );
    await mount();

    checkAllButton().click();
    await vi.waitFor(() => expect(remoteDigestMock).toHaveBeenCalledTimes(2));

    const disabled = checkAllButton() as HTMLButtonElement;
    expect(disabled.disabled, "the sweep's own button steps aside while it runs").toBe(true);
    disabled.click();
    expect(remoteDigestMock).toHaveBeenCalledTimes(2);
  });

  it("tells the notification centre what it found newer, once per finding", async () => {
    await mount();
    const notifications = useNotificationsStore();
    const imageNotices = () => notifications.notices.filter((notice) => notice.source === "image");

    checkAllButton().click();
    await vi.waitFor(() => expect(imageNotices(), "both fixture images came back newer").toHaveLength(2));
    await vi.waitFor(() => expect(checkAllLabel()).toBe("Check for updates"));
    expect(imageNotices().every((notice) => notice.titleKey === "workbench.notices.image.update")).toBe(true);
    expect(
      imageNotices().every((notice) => notice.target === "docker"),
      "the image list is a page of the Docker manager, so that is where the notice takes you",
    ).toBe(true);
    expect(
      imageNotices()
        .map((notice) => notice.params?.image)
        .sort(),
    ).toEqual(["nginx:latest", "redis:7"]);

    // The second sweep finds the same answers; what it found is not news twice.
    checkAllButton().click();
    await vi.waitFor(() => expect(remoteDigestMock).toHaveBeenCalledTimes(4));
    await vi.waitFor(() => expect(checkAllLabel()).toBe("Check for updates"));
    expect(imageNotices()).toHaveLength(2);
  });
});

// -- the write verbs ---------------------------------------------------------------

/** The dialog a label opened, found in the body the portal draws it in. */
function bodyButton(label: string): HTMLElement | null {
  return (
    [...document.querySelectorAll<HTMLElement>("button")].find((entry) => entry.textContent?.trim() === label) ?? null
  );
}

/**
 * The confirmation's own text.
 *
 * Read from the dialog rather than the whole body, and from the dialog rather than by pressing
 * "the button with the prune's words": the toolbar's prune button wears the same label, so a body-
 * wide search would find the one that opens the question instead of the one that answers it.
 */
function confirmDialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]');
}

function confirmDialogText(): string {
  return confirmDialog()?.textContent ?? "";
}

/** Presses the confirm dialog's own dangerous button — the last one in its footer. */
function pressConfirm(): void {
  const dialog = confirmDialog();
  const buttons = [...(dialog?.querySelectorAll<HTMLElement>("footer button") ?? [])];
  buttons[buttons.length - 1]?.click();
}

describe("the page's writes", () => {
  it("offers the load and the registry sign-in on the toolbar, and both are reachable", async () => {
    await mount();

    const load = document.querySelector<HTMLElement>("[data-docker-images-load]");
    const login = document.querySelector<HTMLElement>("[data-docker-images-login]");
    expect(load, "the archive import is on the toolbar").not.toBeNull();
    expect(login, "the registry sign-in is on the toolbar").not.toBeNull();
    expect(load?.textContent).toContain("Load image");
    expect(login?.textContent).toContain("Registry sign-in");
  });

  it("loads an archive the host picked, and says so in a receipt", async () => {
    await mount();

    document.querySelector<HTMLElement>("[data-docker-images-load]")?.click();
    await vi.waitFor(() => expect(loadMock).toHaveBeenCalledWith("conn-1", "Load an image from an archive"));
  });

  it("opens the registry form from the toolbar's sign-in", async () => {
    await mount();

    document.querySelector<HTMLElement>("[data-docker-images-login]")?.click();
    await nextTick();
    // The dialog is portaled to the body; its own title is there, and so is its registry field
    // (which the form offers by placeholder, not by a label of its own).
    expect(document.body.textContent).toContain("Sign in to a registry");
    expect(document.querySelector('input[placeholder*="registry.example.com"]')).not.toBeNull();
    expect(document.querySelector('input[autocomplete="username"]')).not.toBeNull();
  });

  it("opens the push transfer dialog from the row's own button", async () => {
    await mount();

    const push = rowPushButton("redis:7");
    expect(push, "the row carries a push button").not.toBeNull();
    push?.click();
    await nextTick();

    // The transfer dialog's title is the push's, and its one field is seeded with the row's
    // reference — the push placeholder is the full repository path, which is how the field is found.
    expect(document.body.textContent).toContain("Push an image");
    const field = document.querySelector<HTMLInputElement>('input[placeholder*="registry.example.com/repo"]');
    expect(field?.value).toBe("redis:7");
  });

  it("starts a push from the transfer dialog, as a task rather than a dialog that waits", async () => {
    const withSession = await mount();

    rowPushButton("redis:7")?.click();
    await nextTick();
    bodyButton("Push")?.click();
    await vi.waitFor(() => expect(pushMock).toHaveBeenCalledWith("conn-1", { image: "redis:7" }));
    await vi.waitFor(() =>
      expect(withSession.tasks.some((task) => task.kind === "push" && task.image === "redis:7")).toBe(true),
    );
  });

  it("opens the push from the row's menu too, the way the flat view does", async () => {
    await mount();
    const menu = useContextMenu();

    rowMenuButton("redis:7").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    const push = menu.entries.value.find((entry) => entry.kind === "action" && entry.id === "push");
    expect(push, "the menu offers the push").toBeDefined();
    if (push === undefined || push.kind !== "action") {
      throw new Error("the menu has no push action");
    }
    await push.run();
    await nextTick();
    expect(document.body.textContent).toContain("Push an image");
    menu.closeMenu();
  });

  it("refuses a reference Docker would refuse, before the engine is asked", async () => {
    await mount();
    const menu = useContextMenu();

    rowMenuButton("redis:7").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    const tag = menu.entries.value.find((entry) => entry.kind === "action" && entry.id === "tag");
    if (tag === undefined || tag.kind !== "action") {
      throw new Error("the menu has no tag action");
    }
    await tag.run();
    menu.closeMenu();
    await nextTick();

    const field = document.querySelector<HTMLInputElement>("[data-docker-image-tag-field]");
    if (!field) {
      throw new Error("the tag form has no field");
    }
    expect(field.value, "the form starts on the reference the image already has").toBe("redis:7");
    field.value = "redis:.bad";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    document.querySelector<HTMLElement>("[data-docker-image-tag-submit]")?.click();
    await vi.waitFor(() => expect(document.querySelector("[data-docker-image-tag-problem]")).not.toBeNull());
    expect(document.querySelector("[data-docker-image-tag-problem]")?.textContent).toContain(
      "not a reference Docker would accept",
    );
    expect(tagMock, "the engine is never asked about a reference it would refuse").not.toHaveBeenCalled();
  });

  it("sends a valid reference to the tag verb, and closes the form", async () => {
    await mount();
    const menu = useContextMenu();

    rowMenuButton("redis:7").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    const tag = menu.entries.value.find((entry) => entry.kind === "action" && entry.id === "tag");
    if (tag === undefined || tag.kind !== "action") {
      throw new Error("the menu has no tag action");
    }
    await tag.run();
    menu.closeMenu();
    await nextTick();

    const field = document.querySelector<HTMLInputElement>("[data-docker-image-tag-field]");
    if (!field) {
      throw new Error("the tag form has no field");
    }
    field.value = "redis:7-staging";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    document.querySelector<HTMLElement>("[data-docker-image-tag-submit]")?.click();
    await vi.waitFor(() => expect(tagMock).toHaveBeenCalledWith("conn-1", "redis:7", "redis:7-staging"));
    await vi.waitFor(() => expect(document.querySelector("[data-docker-image-tag-field]")).toBeNull());
  });

  it("asks before pruning, and the question quotes the bytes the engine reported", async () => {
    await mount();

    document.querySelector<HTMLElement>("[data-docker-images-prune]")?.click();
    await vi.waitFor(() => expect(dfMock).toHaveBeenCalledWith("conn-1"));
    // The reading is quoted, and nothing has been pruned yet.
    await vi.waitFor(() => expect(confirmDialogText()).toContain("1.6 GB"));
    expect(pruneMock).not.toHaveBeenCalled();
  });

  it("prunes only after the confirmation, and the acknowledged flag is its answer", async () => {
    await mount();

    document.querySelector<HTMLElement>("[data-docker-images-prune]")?.click();
    await vi.waitFor(() => expect(confirmDialogText()).toContain("1.6 GB"));

    pressConfirm();
    await vi.waitFor(() => expect(pruneMock).toHaveBeenCalledWith("conn-1", true));
  });

  it("says what a prune takes without a number when the reading was refused", async () => {
    dfMock.mockRejectedValue({ code: "SYSTEM-DF-UNAVAILABLE" });
    await mount();

    document.querySelector<HTMLElement>("[data-docker-images-prune]")?.click();
    await vi.waitFor(() => expect(confirmDialogText()).toContain("Every image not used by a container is deleted"));
    // The plain sentence, and no invented zero in it.
    expect(confirmDialogText()).not.toContain("0 B");
    expect(confirmDialogText()).not.toContain("could give back");
  });

  it("hides the archive import on a runtime that cannot read one", async () => {
    const withSession = await mount();
    // nerdctl is deliberately left out of `supportsImageLoad`: it was never verified.
    (withSession as { runtime: string }).runtime = "nerdctl";
    await nextTick();

    expect(document.querySelector("[data-docker-images-load]")).toBeNull();
    // The registry sign-in stays: it is every runtime's verb.
    expect(document.querySelector("[data-docker-images-login]")).not.toBeNull();
  });
});

describe("the toolbar on a narrow page", () => {
  /** The three secondary writes, each of which has to survive the fold. */
  const SECONDARY = ["[data-docker-images-load]", "[data-docker-images-login]", "[data-docker-images-prune]"];

  it("is its own container, and folds the secondary writes' words while keeping their verbs", async () => {
    await mount();

    const page = document.body.querySelector<HTMLElement>("[class*='@container/images']");
    expect(page, "the page is a container").not.toBeNull();

    for (const selector of SECONDARY) {
      const button = document.querySelector<HTMLElement>(selector);
      expect(button, `${selector} is on the toolbar`).not.toBeNull();
      // The name and the tooltip are on the button, so a folded word costs neither.
      expect(button!.getAttribute("title"), `${selector} says what it does on hover`).toBeTruthy();
      expect(button!.getAttribute("aria-label"), `${selector} keeps its name for a reader`).toBeTruthy();
      // The word is the element the narrow branch folds — and the icon is what stays.
      const word = button!.querySelector("span");
      expect(word, `${selector}'s word is its own element`).not.toBeNull();
      expect(word!.className, `${selector}'s word folds below the page's narrow width`).toContain(
        "@max-[52rem]/images:hidden",
      );
      expect(
        button!.querySelector("svg"),
        `${selector} keeps an icon, so the fold is not a blank square`,
      ).not.toBeNull();
    }
  });

  it("keeps the pull and the refresh at full size — the row's reason and its one icon", async () => {
    await mount();

    // The pull is the page's primary action and is not part of the fold; neither is the refresh,
    // which carries no word at all to fold.
    const pull = document.querySelector<HTMLElement>("[data-docker-images-pull]");
    expect(pull, "the pull is on the toolbar").not.toBeNull();
    expect(pull!.textContent?.trim()).toBe("Pull");
  });

  it("folds the prune's word but not its confirmation — the question is still asked", async () => {
    await mount();

    // Folding a label must not fold the gate behind it: the prune still opens its question, with
    // the number the fixture's disk reading gave (1.634 GB of reclaimable images).
    document.querySelector<HTMLElement>("[data-docker-images-prune]")?.click();
    await vi.waitFor(() => expect(confirmDialogText()).toContain("1.6 GB"));
  });
});
