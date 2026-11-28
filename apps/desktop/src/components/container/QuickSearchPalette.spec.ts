/**
 * The quick search palette, as a person drives it: the field, the arrows, Enter and Escape, and
 * the four jumps it hands up.
 *
 * The ranking itself belongs to `lib/container/quickSearch.spec.ts`; what is checked here is that
 * the component draws the hits that ranking produced, that the keyboard moves the highlight, and
 * that choosing a row emits the jump the pane knows how to make — including the volume jump, which
 * carries the ids of the containers mounting it rather than the volume's name.
 */
import { createPinia, setActivePinia } from "pinia";
import { type App, createApp, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/runtime", () => ({ isDesktopRuntime: vi.fn(() => true) }));
vi.mock("@/lib/backend/tauri", () => ({
  composeLs: vi.fn(async () => []),
  volumeList: vi.fn(async () => []),
}));

import QuickSearchPalette from "@/components/container/QuickSearchPalette.vue";
import { i18n } from "@/i18n";
import { composeLs, volumeList } from "@/lib/backend/tauri";
import type { ContainerSession } from "@/stores/container";
import type { ComposeProject, VolumeSummary } from "@/types/container";

const composeMock = vi.mocked(composeLs);
const volumesMock = vi.mocked(volumeList);

const PROJECTS: ComposeProject[] = [
  { name: "web-app", status: "running(2)", configFiles: "/opt/web-app/docker-compose.yml", services: 2, containers: 3 },
];
const VOLUMES: VolumeSummary[] = [
  {
    name: "web-data",
    driver: "local",
    mountpoint: "/var/lib/docker/volumes/web-data/_data",
    containers: ["aaa", "bbb"],
  },
];

function session(): ContainerSession {
  return {
    connectionId: "conn-1",
    runtime: "docker",
    namespace: "default",
    containers: [
      {
        id: "0123456789ab",
        name: "web",
        image: "nginx:1.27",
        state: "running",
        status: "Up 2 hours",
        ports: "0.0.0.0:80->80/tcp",
        createdAt: "2026-11-10 10:00:00 +0000 UTC",
      },
    ],
    images: [{ id: "sha256:aaa", repository: "nginx", tag: "1.27", size: "187MB", createdAt: "2026-11-10 10:00:00" }],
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

let app: App | undefined;
let host: HTMLDivElement | undefined;
const picks: [string, unknown][] = [];

async function mount(open = true): Promise<void> {
  const pinia = createPinia();
  setActivePinia(pinia);
  app = createApp({
    render: () =>
      h(QuickSearchPalette, {
        open,
        session: session(),
        onClose: () => picks.push(["close", null]),
        "onPick-container": (id: string) => picks.push(["container", id]),
        "onPick-image": (reference: string) => picks.push(["image", reference]),
        "onPick-project": (name: string) => picks.push(["project", name]),
        "onPick-volume": (ids: readonly string[]) => picks.push(["volume", ids]),
      }),
  });
  app.use(i18n);
  app.use(pinia);
  host = document.createElement("div");
  document.body.append(host);
  app.mount(host);
  await nextTick();
  await nextTick();
}

function field(): HTMLInputElement {
  const element = document.querySelector<HTMLInputElement>("[data-quick-search-field]");
  if (element === null) {
    throw new Error("the palette drew no field");
  }
  return element;
}

async function type(value: string): Promise<void> {
  const element = field();
  element.value = value;
  element.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
}

function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-quick-search-row]")];
}

function key(name: string): void {
  field().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
}

beforeEach(() => {
  composeMock.mockReset().mockResolvedValue(PROJECTS);
  volumesMock.mockReset().mockResolvedValue(VOLUMES);
  picks.length = 0;
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.body.innerHTML = "";
});

describe("the quick search palette", () => {
  it("reads the two lists the store does not keep when it opens", async () => {
    await mount();
    expect(composeMock).toHaveBeenCalledWith("conn-1");
    expect(volumesMock).toHaveBeenCalledWith("conn-1");
  });

  it("says how to drive it before anything is typed, and finds nothing to offer yet", async () => {
    await mount();
    expect(document.body.textContent).toContain("Arrows move");
    expect(rows()).toHaveLength(0);
  });

  it("draws the hits the query left, containers first and each with its own kind", async () => {
    await mount();
    await type("web");
    await vi.waitFor(() => {
      expect(rows().length).toBe(3);
    });
    const kinds = rows().map((row) => row.getAttribute("data-quick-search-kind"));
    expect(kinds).toEqual(["container", "project", "volume"]);
  });

  it("says so when nothing matches rather than drawing an empty list", async () => {
    await mount();
    await type("zzzz");
    await nextTick();
    expect(rows()).toHaveLength(0);
    expect(document.querySelector("[data-quick-search-empty]")).not.toBeNull();
  });

  it("moves the highlight with the arrows and takes the row with Enter", async () => {
    await mount();
    await type("web");
    await vi.waitFor(() => {
      expect(rows().length).toBe(3);
    });

    key("ArrowDown");
    await nextTick();
    key("Enter");
    await nextTick();
    // The second row of a "web" query is the Compose project, by the ranking the lib owns.
    expect(picks).toEqual([
      ["project", "web-app"],
      ["close", null],
    ]);
  });

  it("hands up the container's id, the image's reference and the volume's mounting containers", async () => {
    await mount();
    await type("web");
    await vi.waitFor(() => {
      expect(rows().length).toBe(3);
    });
    key("Enter");
    await nextTick();
    expect(picks[0]).toEqual(["container", "0123456789ab"]);

    picks.length = 0;
    await type("nginx");
    await nextTick();
    key("Enter");
    await nextTick();
    expect(picks[0]).toEqual(["image", "nginx:1.27"]);

    picks.length = 0;
    await type("web-data");
    await nextTick();
    key("Enter");
    await nextTick();
    // A volume jump carries the ids of what mounts it, which is the question the name was asking.
    expect(picks[0]).toEqual(["volume", ["aaa", "bbb"]]);
  });

  it("leaves on Escape without choosing anything", async () => {
    await mount();
    await type("web");
    await vi.waitFor(() => {
      expect(rows().length).toBe(3);
    });
    key("Escape");
    await nextTick();
    expect(picks).toEqual([["close", null]]);
  });

  it("opens without the two lists when the engine is not connected, and still searches what it has", async () => {
    const noLists = vi.fn(async () => []);
    volumesMock.mockImplementation(noLists);
    composeMock.mockImplementation(noLists);
    await mount();
    await type("web");
    await vi.waitFor(() => {
      expect(rows().length).toBe(1);
    });
    expect(rows()[0]?.getAttribute("data-quick-search-kind")).toBe("container");
  });
});
