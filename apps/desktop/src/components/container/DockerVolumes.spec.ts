/**
 * The volumes page, as a person uses it: the engine's volumes named, and the one way a person
 * loses one.
 *
 * What is checked here is the page's own discipline: a read on open and on refresh and never
 * otherwise; a removal that carries its confirmation; and — the guardrail — a volume the engine
 * refuses because a container still mounts it draws the daemon's own sentence on the strip, beside
 * the catalog's rendering of it.
 */
import { type App, createApp, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/runtime", () => ({ isDesktopRuntime: vi.fn(() => true) }));
vi.mock("@/lib/backend/tauri", () => ({
  volumeList: vi.fn(async () => []),
  volumeRemove: vi.fn(async () => {}),
}));

import DockerVolumes from "@/components/container/DockerVolumes.vue";
import { useContextMenu } from "@/composables/useContextMenu";
import { i18n } from "@/i18n";
import { volumeList, volumeRemove } from "@/lib/backend/tauri";
import { normalizeShellError } from "@/lib/backend/errors";
import type { ContainerSession } from "@/stores/container";
import type { VolumeSummary } from "@/types/container";

const listMock = vi.mocked(volumeList);
const removeMock = vi.mocked(volumeRemove);

const NAMED: VolumeSummary = {
  name: "site-data",
  driver: "local",
  mountpoint: "/var/lib/docker/volumes/site-data/_data",
  size: "1.5GB",
  createdAt: "2026-11-10T10:00:00+08:00",
};
const UNSIZED: VolumeSummary = {
  name: "legacy",
  driver: "local",
  mountpoint: "/var/lib/docker/volumes/legacy/_data",
};

let app: App | undefined;
let host: HTMLDivElement | undefined;

function session(): ContainerSession {
  return {
    connectionId: "conn-1",
    runtime: "docker",
    namespace: "default",
    containers: [],
    images: [],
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

async function mount(onViewContainers?: (ids: readonly string[]) => void): Promise<void> {
  app = createApp({
    render: () =>
      h(DockerVolumes, {
        session: session(),
        "onView-containers": (ids: readonly string[]) => onViewContainers?.(ids),
      }),
  });
  app.use(i18n);
  host = document.createElement("div");
  document.body.append(host);
  app.mount(host);
}

function rows(): HTMLTableRowElement[] {
  // A row that names a volume, not the table's empty-state row.
  return [...document.querySelectorAll("tbody tr")].filter((row) =>
    row.querySelector("[data-volumes-name]"),
  ) as HTMLTableRowElement[];
}

function body(): string {
  return document.body.textContent ?? "";
}

beforeEach(() => {
  listMock.mockReset().mockResolvedValue([NAMED, UNSIZED]);
  removeMock.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.body.innerHTML = "";
});

describe("the volume list", () => {
  it("draws one row per volume: name, driver, mountpoint, and the size only when the engine gave one", async () => {
    await mount();
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(2);
    });

    const named = rows().find((row) => row.textContent?.includes("site-data"));
    expect(named?.textContent).toContain("local");
    expect(named?.textContent).toContain("/var/lib/docker/volumes/site-data/_data");
    expect(named?.querySelector("[data-volumes-size]")?.textContent?.trim()).toBe("1.5GB");

    // A listing that prints no sizes is a row with a dash, never a zero that would read as
    // "nothing stored" when nobody said that.
    const unsized = rows().find((row) => row.textContent?.includes("legacy"));
    expect(unsized?.querySelector("[data-volumes-size]")?.textContent?.trim()).toBe("—");
  });

  it("is read once when the page opens and again only when the refresh is pressed", async () => {
    await mount();
    await vi.waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
    });

    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(listMock, "no polling").toHaveBeenCalledTimes(1);

    (document.querySelector("[data-volumes-refresh]") as HTMLElement)?.click();
    await vi.waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(2);
    });
  });

  it("narrows to the names the filter carries", async () => {
    await mount();
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(2);
    });

    const field = document.querySelector("[data-volumes-refresh]")?.parentElement?.querySelector("input");
    expect(field, "the page head carries the filter").not.toBeNull();
    (field as HTMLInputElement).value = "site";
    field?.dispatchEvent(new Event("input"));
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(1);
    });
    expect(rows()[0]?.textContent).toContain("site-data");
  });
});

/**
 * A channel budget refusal is not the generic "the server refused a channel" sentence: this build
 * refused the open before the server ever saw it, and the envelope carries the held/limit
 * arithmetic. The dedicated sentence says both the count and the way out, and the budget's own
 * detail stays on the strip beside it rather than being lost to the better wording.
 */
describe("a channel budget refusal on the list", () => {
  it("shows the held/limit and the way out, and keeps the detail on the strip", async () => {
    // A detail with its own marker, distinct from the way-out sentence, so that seeing the way out
    // cannot be mistaken for seeing the detail (I7: fixture values must not collide).
    const detail = "this build's own channel budget refused volume_list: 8 of 8 held (exec:6, logs:2)";
    listMock.mockRejectedValueOnce(
      normalizeShellError(
        {
          code: "SSH-CHANNEL-REFUSED",
          messageKey: "errors.ssh.channelRefused",
          messageParams: { host: "10.101.78", port: "22", held: "8", limit: "8" },
          detail,
          origin: { subsystem: "ssh" },
        },
        "volume_list",
      ),
    );
    await mount();
    await vi.waitFor(() => {
      expect(document.querySelector("[data-volumes-failure]"), "the page names the refusal").not.toBeNull();
    });

    const bannerText = document.querySelector("[data-volumes-failure]")?.textContent ?? "";
    // The dedicated budget sentence, with the arithmetic and the way out — not the generic one.
    expect(bannerText).toContain("8/8");
    expect(bannerText).toContain("close some log streams or terminals and try again");
    expect(bannerText).not.toContain("session slots are in use");
    // The budget's own detail is still there to be read on the strip.
    expect(bannerText).toContain(detail);
  });
});

describe("the removal", () => {
  async function askRemove(): Promise<void> {
    const menu = useContextMenu();
    const more = rows()
      .find((row) => row.textContent?.includes("site-data"))
      ?.querySelector("button");
    more?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    const entry = menu.entries.value.find((item) => item.kind === "action" && item.id === "remove");
    if (entry === undefined || entry.kind !== "action") {
      throw new Error("the row's menu has no remove entry");
    }
    entry.run();
    await nextTick();
  }

  it("asks first, and sends the acknowledged flag when confirmed", async () => {
    await mount();
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(2);
    });
    await askRemove();
    expect(body()).toContain("Remove the volume");

    const confirm = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find(
      (button) => button.textContent?.trim() === "Remove",
    );
    expect(confirm, "the dialog carries the verb on its button").toBeDefined();
    confirm?.click();
    await vi.waitFor(() => {
      expect(removeMock).toHaveBeenCalledWith("conn-1", "site-data", true);
    });
  });

  it("draws the engine's own refusal when the volume is still mounted, and does not reload over it", async () => {
    removeMock.mockRejectedValueOnce({
      code: "CONTAINER-COMMAND-FAILED",
      messageKey: "errors.container.commandFailed",
      detail: 'error while removing volume: remove site-data: volume is in use - ["abc123", "def456"]',
    });
    await mount();
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(2);
    });
    await askRemove();

    const confirm = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find(
      (button) => button.textContent?.trim() === "Remove",
    );
    confirm?.click();
    await vi.waitFor(() => {
      expect(document.querySelector("[data-volumes-failure]"), "the page names the refusal").not.toBeNull();
    });
    // The daemon's own sentence is on the strip, kept verbatim: it names the containers in the
    // words the engine used.
    const refusal = document.querySelector("[data-volumes-refusal]");
    expect(refusal?.textContent).toContain("volume is in use");
    expect(refusal?.textContent).toContain("abc123");

    // Nothing changed on the engine, so nothing is read again: a reload here would wipe the
    // refusal nobody has read yet.
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(body()).not.toContain("Volume  is removed");
  });
});

/**
 * The reference column and the jump: what the listing cannot answer, and what a person does with
 * the answer. The count comes from the Rust fold of one mount table; the page draws it and hands
 * the ids up, because a count names nothing the container list could be filtered by.
 */
describe("the containers a volume is mounted by", () => {
  const HELD: VolumeSummary = { ...NAMED, containers: ["aaa111", "bbb222"] };

  it("draws the count the mount read answered, and a zero for a volume nothing holds", async () => {
    listMock.mockResolvedValue([HELD, UNSIZED]);
    await mount();
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(2);
    });

    const held = rows().find((row) => row.textContent?.includes("site-data"));
    expect(held?.querySelector("[data-volumes-used-by]")?.textContent?.trim()).toBe("2");

    const free = rows().find((row) => row.textContent?.includes("legacy"));
    expect(
      free?.querySelector("[data-volumes-used-by]")?.textContent?.trim(),
      "nothing mounts it, which is the remove-able state — a zero, not a dash",
    ).toBe("0");
  });

  it("hands the mounting containers' ids up when a row is clicked, which is the jump's aim", async () => {
    listMock.mockResolvedValue([HELD, UNSIZED]);
    const seen: (readonly string[])[] = [];
    await mount((ids) => seen.push(ids));
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(2);
    });

    rows()
      .find((row) => row.textContent?.includes("site-data"))
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(seen).toEqual([["aaa111", "bbb222"]]);

    // A volume nothing holds still jumps — to an empty list, which is the true answer — rather
    // than doing nothing and leaving the person wondering whether the click landed.
    rows()
      .find((row) => row.textContent?.includes("legacy"))
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(seen).toEqual([["aaa111", "bbb222"], []]);
  });

  it("keeps the row's menu from opening the jump as well", async () => {
    listMock.mockResolvedValue([HELD, UNSIZED]);
    const seen: (readonly string[])[] = [];
    await mount((ids) => seen.push(ids));
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(2);
    });

    const more = rows()
      .find((row) => row.textContent?.includes("site-data"))
      ?.querySelector("button");
    more?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(seen, "the menu is the menu, not a jump").toEqual([]);
  });
});

/**
 * The strip's retry: a read is asked again in place, and a write goes back to its confirmation.
 * The split matters — a failed listing is nothing but a question that was not answered, while a
 * refused removal is a removal that has to be asked about again, out loud.
 */
describe("the failure strip's retry", () => {
  it("asks the listing again in place when a read failed", async () => {
    listMock.mockRejectedValueOnce(
      normalizeShellError(
        {
          code: "CONTAINER-NOT-CONNECTED",
          messageKey: "errors.container.notConnected",
          messageParams: {},
          origin: { subsystem: "container" },
          outcome: "notSent",
        },
        "volume_list",
      ),
    );
    listMock.mockResolvedValue([NAMED]);
    await mount();
    await vi.waitFor(() => {
      expect(document.querySelector("[data-volumes-failure]")).not.toBeNull();
    });

    const retry = document.querySelector("[data-volumes-retry]");
    expect(retry, "a read offers its own retry, in place").not.toBeNull();
    expect(document.querySelector("[data-volumes-retry-write]"), "no confirmation step for a read").toBeNull();

    (retry as HTMLElement).click();
    await vi.waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(2);
    });
    await vi.waitFor(() => {
      expect(rows(), "the answer the retry got is drawn").toHaveLength(1);
    });
  });

  it("goes back to the confirmation when a removal was refused, never running it again on its own", async () => {
    removeMock.mockRejectedValue(
      normalizeShellError(
        {
          code: "CONTAINER-COMMAND-FAILED",
          messageKey: "errors.container.commandFailed",
          messageParams: { operation: "volume rm" },
          detail: "remove site-data: volume is in use - [abc123]",
          origin: { subsystem: "container" },
          outcome: "failed",
        },
        "volume_remove",
      ),
    );
    await mount();
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(2);
    });

    const menu = useContextMenu();
    const more = rows()
      .find((row) => row.textContent?.includes("site-data"))
      ?.querySelector("button");
    more?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    const entry = menu.entries.value.find((item) => item.kind === "action" && item.id === "remove");
    if (entry === undefined || entry.kind !== "action") {
      throw new Error("the menu has no remove action");
    }
    entry.run();
    menu.closeMenu();
    await nextTick();

    const confirm = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find(
      (button) => button.textContent?.trim() === "Remove",
    );
    confirm?.click();
    await vi.waitFor(() => {
      expect(document.querySelector("[data-volumes-failure]")).not.toBeNull();
    });

    // The write's retry is a sentence on the strip that re-opens the question, not a verb that
    // runs: the removal has not been tried a second time until the confirm is answered again.
    const again = document.querySelector("[data-volumes-retry-write]");
    expect(again, "a refused write offers the confirmation step").not.toBeNull();
    expect(document.querySelector("[data-volumes-retry]"), "a write is not re-read").toBeNull();

    (again as HTMLElement).click();
    await nextTick();
    expect(removeMock, "asking again is not running again").toHaveBeenCalledTimes(1);
    expect(body()).toContain("Remove the volume “site-data”?");
  });

  it("clears the retry with the strip's own dismissal", async () => {
    listMock.mockRejectedValue(
      normalizeShellError(
        {
          code: "CONTAINER-NOT-CONNECTED",
          messageKey: "errors.container.notConnected",
          messageParams: {},
          origin: { subsystem: "container" },
          outcome: "notSent",
        },
        "volume_list",
      ),
    );
    await mount();
    await vi.waitFor(() => {
      expect(document.querySelector("[data-volumes-failure]")).not.toBeNull();
    });

    const dismiss = document.querySelector<HTMLElement>("[data-volumes-failure] button:last-of-type");
    dismiss?.click();
    await vi.waitFor(() => {
      expect(document.querySelector("[data-volumes-failure]")).toBeNull();
    });
    // Reopening the page's read offers a fresh retry rather than a stale one.
    expect(document.querySelector("[data-volumes-retry]")).toBeNull();
  });
});
