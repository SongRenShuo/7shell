/**
 * The system panel's service verbs, as they reach the shell: what the panel asks about it answers
 * for, and what it does not ask about it sends unacknowledged.
 *
 * The verbs are `Caution` and simply run under the default matrix, but where a group or host
 * layer raises an `Ask`, the shell refuses the unacknowledged call with the rule named. Sending
 * `true` for a verb nobody was shown a question about would answer that behind the person's back —
 * what is checked here is exactly the acknowledgement travelling with each verb: start, restart,
 * enable and disable go `false`, stop goes `true` but only after the panel's own question.
 *
 * A second describe covers the first screen: the machine's facts draw on their own line and wrap
 * rather than truncate (a timezone cut at the margin is a fact hidden while shown), the services
 * summary opens the section with the failed count as its filter, the rows wear the desktop's
 * status lights, and the first read is a skeleton that steps aside whole when the overview lands.
 */
import { createPinia, setActivePinia } from "pinia";
import { type App, createApp, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/backend/tauri", () => ({
  systemOverview: vi.fn(async () => ({
    services: [{ name: "nginx.service", active: "active", enabled: "enabled" }],
  })),
  systemJournal: vi.fn(),
  systemServiceAction: vi.fn(async () => {}),
  onContainerStreamEnd: vi.fn(async () => () => {}),
}));

import SystemPanel from "@/components/workspace/SystemPanel.vue";
import { useToast } from "@/composables/useToast";
import { i18n } from "@/i18n";
import { ShellError } from "@/lib/backend/errors";
import { systemJournal, systemOverview, systemServiceAction } from "@/lib/backend/tauri";
import { useNotificationsStore } from "@/stores/notifications";

const overviewMock = vi.mocked(systemOverview);
const journalMock = vi.mocked(systemJournal);
const actionMock = vi.mocked(systemServiceAction);

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function mount(): Promise<void> {
  app?.unmount();
  host?.remove();

  const pinia = createPinia();
  setActivePinia(pinia);
  host = document.createElement("div");
  document.body.append(host);
  app = createApp({
    render: () =>
      h(SystemPanel, {
        sessionId: "session-1",
        handle: "w1",
        active: true,
        embedded: true,
      }),
  });
  app.use(i18n);
  app.use(pinia);
  app.mount(host);
  await nextTick();
}

beforeEach(() => {
  overviewMock.mockReset();
  overviewMock.mockResolvedValue(fixture("active", "enabled") as unknown as Awaited<ReturnType<typeof systemOverview>>);
  actionMock.mockReset();
  actionMock.mockResolvedValue(undefined);
  journalMock.mockReset();
  journalMock.mockResolvedValue({ available: true, lines: [] });
});
afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

function body(): HTMLElement {
  const panel = document.querySelector<HTMLElement>("[data-workbench-system]");
  if (!panel) {
    throw new Error("the system panel was not drawn");
  }
  return panel;
}

/** The unit a row draws its buttons from: an inactive unit can start, an active one cannot. */
function fixture(active: string, enabled?: string): unknown {
  return {
    services: [{ name: "nginx.service", active, load: "loaded", sub: "running", enabled, description: "" }],
  };
}

/** The buttons in the unit's row, found by their tooltip ("Start"…"Disable at boot"). */
function rowButton(label: string): HTMLButtonElement {
  const button = [...body().querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.getAttribute("title") === label,
  );
  if (!button) {
    throw new Error(`no button titled "${label}"`);
  }
  return button;
}

function dialogButton(label: string): HTMLButtonElement {
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!button) {
    throw new Error(`no dialog button "${label}"`);
  }
  return button;
}

describe("the system panel's service verbs", () => {
  it.each([
    ["start", "Start", fixture("failed")],
    ["restart", "Restart", fixture("active", "enabled")],
    ["enable", "Enable at boot", fixture("active", "disabled")],
    ["disable", "Disable at boot", fixture("active", "enabled")],
  ] as const)("sends %s unacknowledged: the panel asks no question of its own", async (verb, label, overview) => {
    overviewMock.mockResolvedValue(overview as unknown as Awaited<ReturnType<typeof systemOverview>>);
    await mount();
    rowButton(label).click();
    await nextTick();

    expect(actionMock).toHaveBeenCalledTimes(1);
    expect(actionMock).toHaveBeenCalledWith("session-1", "w1", "nginx.service", verb, false);
  });

  it("asks about stop in its own words first, then sends the answer along", async () => {
    await mount();
    rowButton("Stop").click();
    await nextTick();

    expect(actionMock, "nothing runs while the question stands").not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("nginx.service");

    dialogButton("Stop service").click();
    await nextTick();
    expect(actionMock).toHaveBeenCalledTimes(1);
    expect(actionMock).toHaveBeenCalledWith("session-1", "w1", "nginx.service", "stop", true);
  });
});

/*
 * The service source of the notification centre. The toast is gone in a second and a half; the
 * notice is where "somebody restarted that unit" still is later. What is checked: one issue produces
 * one notice, it names the unit and the verb as keys (not a sentence), and its target is the window
 * the panel itself is.
 */
describe("the service notice", () => {
  it("announces an issued verb once, carrying the unit and the verb, pointing at the system window", async () => {
    await mount();
    const centre = useNotificationsStore();
    rowButton("Restart").click();
    await vi.waitFor(() => {
      expect(centre.notices).toHaveLength(1);
    });

    expect(centre.notices[0]?.source).toBe("service");
    expect(centre.notices[0]?.titleKey).toBe("workbench.notices.service.issued");
    expect(centre.notices[0]?.params).toEqual({ unit: "nginx.service", verb: "restart" });
    expect(centre.notices[0]?.target).toBe("system");
  });

  it("says nothing when the machine refused the verb", async () => {
    actionMock.mockRejectedValue({
      version: 1,
      code: "SESSION-CLOSED",
      messageKey: "errors.session.closed",
      messageParams: {},
      outcome: "failed",
    });
    await mount();
    const centre = useNotificationsStore();
    rowButton("Restart").click();
    // The failure toast is the last thing the refused path does; nothing can follow it.
    await vi.waitFor(() => {
      expect(useToast().tier.value).toBe("failure");
    });

    // A refusal is not "this happened": the centre would be announcing work that did not leave.
    expect(centre.notices).toHaveLength(0);
  });

  it("announces the stop the panel asked about, after the answer", async () => {
    await mount();
    const centre = useNotificationsStore();
    rowButton("Stop").click();
    await nextTick();
    dialogButton("Stop service").click();
    await vi.waitFor(() => {
      expect(centre.notices).toHaveLength(1);
    });

    expect(centre.notices[0]?.params).toEqual({ unit: "nginx.service", verb: "stop" });
  });
});

describe("the disk rings", () => {
  /** A mount filled to the percent named — the sizes are only the ratio a ring reads. */
  function mountsAt(percent: number): unknown {
    return {
      services: [],
      mounts: [{ filesystem: "/dev/sda1", mountPoint: "/", sizeBytes: 100, availableBytes: 100 - percent }],
    };
  }

  function disksTab(): HTMLButtonElement {
    const found = [...document.querySelectorAll<HTMLButtonElement>("[data-workbench-system-tabs] button")].find(
      (button) => button.textContent?.trim() === "Disks",
    );
    if (!found) {
      throw new Error("no disks tab is drawn");
    }
    return found;
  }

  function ring(): SVGSVGElement {
    const found = document.querySelector<SVGSVGElement>("[data-workbench-system-mounts] svg");
    if (!found) {
      throw new Error("no disk ring is drawn");
    }
    return found;
  }

  // The rings used to go straight to red at ninety, so ninety-four and ninety-nine wore the same
  // colour. The gauge draws the arc in the tier `usageTone` names — the amber step between ninety
  // and ninety-five is the tier the desktops share, not this panel's own.
  it.each([
    [89, "var(--success)"],
    [92, "var(--warning)"],
    [96, "var(--destructive)"],
  ] as const)("wears the tier the desktops share at %i%%: %s", async (percent, token) => {
    overviewMock.mockResolvedValue(mountsAt(percent) as unknown as Awaited<ReturnType<typeof systemOverview>>);
    await mount();
    await nextTick();

    disksTab().click();
    await nextTick();
    await nextTick();

    expect(ring().querySelectorAll("circle")[1]?.getAttribute("stroke")).toBe(token);
  });
});

describe("the system panel's first screen", () => {
  /** An overview naming a few units, with the machine's own facts — a long timezone among them. */
  function servicesFixture(entries: readonly { name: string; active: string; description?: string }[]): unknown {
    return {
      services: entries.map((entry) => ({
        name: entry.name,
        load: "loaded",
        active: entry.active,
        sub: "running",
        description: entry.description ?? "",
      })),
      distribution: "Debian GNU/Linux 12",
      kernel: "6.1.0-18-amd64",
      uptimeSeconds: 982392,
      timezone: "Asia/Shanghai",
    };
  }

  function summary(): HTMLElement {
    const found = document.querySelector<HTMLElement>("[data-workbench-system-summary]");
    if (!found) {
      throw new Error("the services summary was not drawn");
    }
    return found;
  }

  function failedFilter(): HTMLButtonElement {
    const found = document.querySelector<HTMLButtonElement>("[data-workbench-system-failed-filter]");
    if (!found) {
      throw new Error("the failed filter was not drawn");
    }
    return found;
  }

  function lights(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>("[data-workbench-system-service-light]")];
  }

  // The facts used to share the tab row's tail and truncate there, so a timezone arrived as
  // "Asia/Sha…" — the panel showing and hiding the same fact at once. They now have a line of
  // their own, which wraps.
  it("the machine's facts draw on their own line, and wrap instead of truncating", async () => {
    overviewMock.mockResolvedValue(
      servicesFixture([{ name: "nginx.service", active: "active" }]) as unknown as Awaited<
        ReturnType<typeof systemOverview>
      >,
    );
    await mount();
    await nextTick();

    const facts = document.querySelector<HTMLElement>("[data-workbench-system-facts]");
    expect(facts, "the facts line is drawn").not.toBeNull();
    expect(facts?.textContent).toContain("Asia/Shanghai");
    expect(facts?.className, "the line wraps rather than cutting").toContain("flex-wrap");
    for (const fact of facts?.querySelectorAll("span") ?? []) {
      expect(fact.className, "a fact is never cut at the margin").not.toContain("truncate");
    }
    // And the tab row carries none of it — the line is the facts' own.
    expect(document.querySelector("[data-workbench-system-tabs]")?.textContent).not.toContain("Asia/Shanghai");
  });

  it("opens onto the summary — how many run, how many failed, how many neither", async () => {
    overviewMock.mockResolvedValue(
      servicesFixture([
        { name: "a.service", active: "active" },
        { name: "b.service", active: "active" },
        { name: "c.service", active: "failed" },
        { name: "d.service", active: "inactive" },
      ]) as unknown as Awaited<ReturnType<typeof systemOverview>>,
    );
    await mount();
    await nextTick();

    expect(summary().textContent).toContain("2 running");
    expect(summary().textContent).toContain("1 failed");
    expect(summary().textContent).toContain("1 inactive");
    // The failed count wears the destructive tone while there is a failure to read about.
    expect(failedFilter().className).toContain("text-destructive");
  });

  it("the failed count is the filter: pressed, the table narrows to the failures", async () => {
    overviewMock.mockResolvedValue(
      servicesFixture([
        { name: "a.service", active: "active" },
        { name: "c.service", active: "failed" },
        { name: "d.service", active: "inactive" },
      ]) as unknown as Awaited<ReturnType<typeof systemOverview>>,
    );
    await mount();
    await nextTick();
    expect(lights().length).toBe(3);

    failedFilter().click();
    await nextTick();
    await nextTick();

    expect(failedFilter().getAttribute("aria-pressed")).toBe("true");
    expect(lights().length).toBe(1);
    expect(lights()[0]?.dataset.serviceState).toBe("failed");
    expect(lights()[0]?.className).toContain("bg-destructive");
  });

  it("a refresh that clears every failure widens the table back — no empty room behind a pressed button", async () => {
    overviewMock.mockResolvedValue(
      servicesFixture([
        { name: "a.service", active: "active" },
        { name: "c.service", active: "failed" },
      ]) as unknown as Awaited<ReturnType<typeof systemOverview>>,
    );
    await mount();
    await nextTick();
    failedFilter().click();
    await nextTick();
    expect(lights().length).toBe(1);

    // The next read answers that nothing failed any more: the filter has nothing to narrow to.
    overviewMock.mockResolvedValue(
      servicesFixture([{ name: "a.service", active: "active" }]) as unknown as Awaited<
        ReturnType<typeof systemOverview>
      >,
    );
    // The refresh button is found by its tooltip, like every button in this suite.
    const refresh = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.getAttribute("title") === "Read the machine again",
    );
    if (!refresh) {
      throw new Error("the refresh button was not drawn");
    }
    refresh.click();
    await vi.waitFor(() => {
      expect(lights().length).toBe(1);
      expect(lights()[0]?.dataset.serviceState).toBe("active");
    });
    expect(failedFilter().disabled, "nothing to narrow to").toBe(true);
    expect(failedFilter().getAttribute("aria-pressed")).toBe("false");
  });

  it("the first read is the skeleton, and it steps aside whole when the overview lands", async () => {
    let arrive!: (overview: Awaited<ReturnType<typeof systemOverview>>) => void;
    overviewMock.mockReturnValue(
      new Promise<Awaited<ReturnType<typeof systemOverview>>>((resolve) => {
        arrive = resolve;
      }),
    );
    await mount();
    await nextTick();
    expect(document.querySelector("[data-workbench-system-skeleton]")).not.toBeNull();
    expect(document.querySelector("[data-workbench-system-summary]")).toBeNull();

    // The answer arrives: the skeleton goes, the summary is there, in the same render.
    arrive(servicesFixture([{ name: "a.service", active: "active" }]) as Awaited<ReturnType<typeof systemOverview>>);
    await vi.waitFor(() => {
      expect(document.querySelector("[data-workbench-system-summary]")).not.toBeNull();
    });
    expect(document.querySelector("[data-workbench-system-skeleton]")).toBeNull();
    expect(lights().length).toBe(1);
  });
});

/**
 * The two narrowings that answer "which unit", under the one that answers "how many".
 *
 * Everything here filters what the overview already carried — no read is issued for a keystroke.
 * What is asserted is the composition: the keyword and the two counts narrow the same list, they
 * narrow it together rather than taking turns, and a table the two of them emptied says which of
 * the two reasons emptied it.
 */
describe("the services search and filters", () => {
  function fixture(entries: readonly { name: string; active: string; description?: string }[]): unknown {
    return { services: entries.map((entry) => ({ load: "loaded", sub: "running", description: "", ...entry })) };
  }

  function lights(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>("[data-workbench-system-service-light]")];
  }

  function names(): string[] {
    return [...document.querySelectorAll<HTMLElement>("tbody tr")].map(
      (row) => row.querySelector("td")?.textContent?.trim() ?? "",
    );
  }

  function searchBox(): HTMLInputElement {
    const found = document.querySelector<HTMLInputElement>("[data-workbench-system-search]");
    if (!found) {
      throw new Error("the services search box was not drawn");
    }
    return found;
  }

  function notRunningFilter(): HTMLButtonElement {
    const found = document.querySelector<HTMLButtonElement>("[data-workbench-system-not-running-filter]");
    if (!found) {
      throw new Error("the not-running filter was not drawn");
    }
    return found;
  }

  function failedFilter(): HTMLButtonElement {
    const found = document.querySelector<HTMLButtonElement>("[data-workbench-system-failed-filter]");
    if (!found) {
      throw new Error("the failed filter was not drawn");
    }
    return found;
  }

  async function type(text: string): Promise<void> {
    const box = searchBox();
    box.value = text;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    await nextTick();
  }

  const UNITS = [
    { name: "nginx.service", active: "active", description: "A high performance web server" },
    { name: "postgresql.service", active: "failed", description: "PostgreSQL database server" },
    { name: "cups.service", active: "inactive", description: "CUPS printing service" },
  ] as const;

  it("narrows the table by the unit's name, ignoring case and surrounding space", async () => {
    overviewMock.mockResolvedValue(fixture(UNITS) as unknown as Awaited<ReturnType<typeof systemOverview>>);
    await mount();
    await nextTick();
    expect(lights()).toHaveLength(3);

    await type("  NGINX  ");

    expect(names()).toEqual(["nginx.service"]);
    // The other two are gone from the table, not merely marked.
    expect(lights()).toHaveLength(1);
  });

  it("narrows by the description too: the field is over both, as its label says", async () => {
    overviewMock.mockResolvedValue(fixture(UNITS) as unknown as Awaited<ReturnType<typeof systemOverview>>);
    await mount();
    await nextTick();

    // No unit's name contains "database"; only postgresql's description does.
    await type("database");

    expect(names()).toEqual(["postgresql.service"]);
  });

  it("composes with the failed count instead of replacing it", async () => {
    overviewMock.mockResolvedValue(fixture(UNITS) as unknown as Awaited<ReturnType<typeof systemOverview>>);
    await mount();
    await nextTick();

    failedFilter().click();
    await nextTick();
    expect(names()).toEqual(["postgresql.service"]);

    // A keyword that the failed unit does not carry leaves nothing: the two narrow the same list.
    await type("nginx");
    expect(lights(), "the keyword and the failed count are a conjunction").toHaveLength(0);

    await type("");
    expect(names()).toEqual(["postgresql.service"]);
  });

  it("filters to the units that are not running, and only while there is one", async () => {
    overviewMock.mockResolvedValue(fixture(UNITS) as unknown as Awaited<ReturnType<typeof systemOverview>>);
    await mount();
    await nextTick();
    expect(notRunningFilter().textContent).toContain("2 not running");

    notRunningFilter().click();
    await nextTick();
    await nextTick();

    expect(notRunningFilter().getAttribute("aria-pressed")).toBe("true");
    // Failures first, then the units that are neither running nor failed — the table's own order.
    expect(names()).toEqual(["postgresql.service", "cups.service"]);
    expect(lights().map((light) => light.dataset.serviceState)).not.toContain("active");
  });

  it("clears the keyword with its own button, and says when nothing matches", async () => {
    overviewMock.mockResolvedValue(fixture(UNITS) as unknown as Awaited<ReturnType<typeof systemOverview>>);
    await mount();
    await nextTick();

    await type("nothing-is-called-this");
    expect(lights()).toHaveLength(0);
    // The empty row says the filter emptied it rather than that the host reported no services.
    expect(document.querySelector("[data-workbench-system-empty]")?.textContent).toContain(
      "No unit matches this filter.",
    );

    const clear = document.querySelector<HTMLButtonElement>("[data-workbench-system-search-clear]");
    if (!clear) {
      throw new Error("the search box draws no clear button");
    }
    clear.click();
    await nextTick();
    await nextTick();

    expect(searchBox().value).toBe("");
    expect(lights()).toHaveLength(3);
  });

  it("narrows locally: a keystroke issues no further read of the machine", async () => {
    overviewMock.mockResolvedValue(fixture(UNITS) as unknown as Awaited<ReturnType<typeof systemOverview>>);
    await mount();
    await nextTick();
    const reads = overviewMock.mock.calls.length;

    await type("nginx");

    expect(overviewMock.mock.calls.length, "the overview already carried every unit").toBe(reads);
  });
});

/**
 * The journal's filters: the two the host applies and the one this side does.
 *
 * The distinction is the whole point of the section, so it is asserted as a distinction: a unit and
 * a level travel with the read (the host can filter, and a narrowed tail is worth more than a wide
 * one), while a keyword never does — it filters the lines already held, because a command per
 * keystroke on somebody's server is the thing this panel does not do.
 */
describe("the journal filters", () => {
  function journalTab(): HTMLButtonElement {
    const found = [...document.querySelectorAll<HTMLButtonElement>("[data-workbench-system-tabs] button")].find(
      (button) => button.textContent?.trim() === "Journal",
    );
    if (!found) {
      throw new Error("no journal tab is drawn");
    }
    return found;
  }

  function unitField(): HTMLInputElement {
    const found = document.querySelector<HTMLInputElement>("[data-workbench-system-journal-unit]");
    if (!found) {
      throw new Error("the journal unit field was not drawn");
    }
    return found;
  }

  /** The level control is the interface's own dropdown, not a platform select: it is driven the
   *  way a person drives one — press the trigger, then press the choice by its name. */
  function levelTrigger(): HTMLButtonElement {
    const found = document.querySelector<HTMLButtonElement>("[data-workbench-system-journal-priority]");
    if (!found) {
      throw new Error("the journal level field was not drawn");
    }
    return found;
  }

  /** Opening and choosing, driven the way the dropdown's own spec drives it: a pointer press to
   *  open, and a pointer release to take a choice — reka-ui takes it on the release, not the click,
   *  and it ignores a press that lands in the same turn as the one that opened the list. */
  async function settle(): Promise<void> {
    await nextTick();
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  async function chooseLevel(label: string): Promise<void> {
    const trigger = levelTrigger();
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    trigger.click();
    await settle();
    const choice = [...document.querySelectorAll<HTMLElement>("[role='option']")].find(
      (option) => option.textContent?.trim() === label,
    );
    if (!choice) {
      throw new Error(`the level list did not offer ${label}`);
    }
    choice.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }));
    await settle();
  }

  function applyButton(): HTMLButtonElement {
    const found = document.querySelector<HTMLButtonElement>("[data-workbench-system-journal-apply]");
    if (!found) {
      throw new Error("the journal apply button was not drawn");
    }
    return found;
  }

  function keywordField(): HTMLInputElement {
    const found = document.querySelector<HTMLInputElement>("[data-workbench-system-journal-search]");
    if (!found) {
      throw new Error("the journal search field was not drawn");
    }
    return found;
  }

  function drawnLines(): string[] {
    return [...document.querySelectorAll<HTMLElement>("[data-workbench-system-journal-line]")].map(
      (line) => line.textContent ?? "",
    );
  }

  const TAIL = {
    available: true,
    lines: [
      { at: "2026-11-18T03:16:46+0800", unit: "systemd[1]", message: "Starting Daily apt upgrade" },
      { at: "2026-11-18T03:16:47+0800", unit: "sshd[1787]", message: "Accepted publickey for alice" },
      { at: "2026-11-18T03:16:48+0800", unit: "kernel", message: "UFW BLOCK IN=eth0 SRC=1.2.3.4" },
    ],
  };

  /** Opens the journal with the given tail in hand, reading what the panel sent for. */
  async function openJournal(tail: unknown = TAIL): Promise<void> {
    journalMock.mockResolvedValue(tail as Awaited<ReturnType<typeof systemJournal>>);
    await mount();
    await nextTick();
    journalTab().click();
    await nextTick();
    await vi.waitFor(() => expect(journalMock).toHaveBeenCalled());
  }

  it("asks for the whole journal first: no unit, no level", async () => {
    await openJournal();

    expect(journalMock).toHaveBeenCalledWith("w1", 200, undefined, undefined);
    expect(drawnLines()).toHaveLength(3);
  });

  it("carries the unit and the level with the read, so the host is what narrows them", async () => {
    await openJournal();
    journalMock.mockClear();

    unitField().value = "sshd.service";
    unitField().dispatchEvent(new Event("input", { bubbles: true }));
    await chooseLevel("Errors and worse");

    expect(journalMock, "a change of a closed set is one read, not a read per keystroke").toHaveBeenCalledTimes(1);
    expect(journalMock).toHaveBeenCalledWith("w1", 200, "sshd.service", "err");
  });

  it("does not narrow on typing alone: the unit field waits for the apply", async () => {
    await openJournal();
    journalMock.mockClear();

    unitField().value = "sshd.service";
    unitField().dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    expect(journalMock, "a half-typed unit name is not a filter").not.toHaveBeenCalled();

    applyButton().click();
    await nextTick();
    expect(journalMock).toHaveBeenCalledWith("w1", 200, "sshd.service", undefined);
  });

  it("filters the messages this side, and issues no read for a keystroke", async () => {
    await openJournal();
    journalMock.mockClear();

    const field = keywordField();
    field.value = "publickey";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    await nextTick();

    expect(journalMock, "the keyword filters what is already held").not.toHaveBeenCalled();
    expect(drawnLines()).toHaveLength(1);
    expect(drawnLines()[0]).toContain("Accepted publickey for alice");
  });

  it("says when the keyword matched none of the lines, rather than that the journal is empty", async () => {
    await openJournal();

    const field = keywordField();
    field.value = "nothing-says-this";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    await nextTick();

    expect(drawnLines()).toHaveLength(0);
    const body = document.querySelector("[data-workbench-system-journal-filters]")?.parentElement?.textContent ?? "";
    expect(body).toContain("None of the lines this read returned match the search.");
  });

  it("draws a refused unit name where every other read failure is drawn", async () => {
    journalMock.mockRejectedValue(
      new ShellError({
        version: 1,
        code: "APP-UNSUPPORTED",
        messageKey: "errors.app.unsupported",
        messageParams: { what: "that is not a unit name" },
        origin: { subsystem: "app" },
        outcome: "notSent",
      }),
    );
    await mount();
    await nextTick();
    journalTab().click();
    await nextTick();

    // The refusal is a read failure like any other: the banner carries the sentence the envelope
    // resolved to, in the panel's own place for one — not a toast, and not a silently wider read.
    await vi.waitFor(() =>
      expect(document.querySelector("[data-workbench-system]")?.textContent).toContain("that is not a unit name"),
    );
    expect(drawnLines(), "a refused read draws no lines").toHaveLength(0);
  });
});

describe("the panel on a narrow surface", () => {
  /**
   * The panel is drawn in a floating window of its own on the desktop, and in the workspace's tab
   * where the sidebar and the monitor panel have already taken their share. Neither of those
   * widths is the window's, and both can be far narrower than the seven tabs want — so what is
   * checked here is that the answer is the panel's own (`@container`, never a media query) and
   * that nothing becomes unreachable when it is given.
   *
   * A test document lays nothing out, so the container's two branches are read off the markup the
   * way this suite reads every other layout claim: the class is the mechanism, and the case fails
   * the day it is dropped.
   */
  function tabs(): HTMLButtonElement[] {
    return [...document.querySelectorAll<HTMLButtonElement>("[data-workbench-system-tabs] button")];
  }

  it("makes the tab row its own container, so seven titles fold to icons by the panel's width", async () => {
    await mount();

    const nav = document.querySelector<HTMLElement>("[data-workbench-system-tabs]");
    expect(nav, "the tab row is drawn").not.toBeNull();
    expect(nav!.className, "the row is the container its labels answer to").toContain("@container/tabs");
    expect(nav!.className, "the row scrolls rather than running off the panel").toContain("overflow-x-auto");

    // Seven sections, each a named button: the name is on the element, which is what keeps a
    // folded label reachable to a pointer (the tooltip) and to a screen reader (the name).
    const drawn = tabs();
    expect(drawn).toHaveLength(7);
    for (const tab of drawn) {
      expect(tab.getAttribute("aria-label"), "every tab keeps its name").toBeTruthy();
      expect(tab.getAttribute("title"), "and says it on hover").toBe(tab.getAttribute("aria-label"));
      const label = tab.querySelector("span");
      expect(label, "the label is the span the narrow branch folds").not.toBeNull();
      expect(label!.className, "folded below the panel's narrow width").toContain("@max-[40rem]/tabs:hidden");
    }
  });

  it("presses every section at any width — folding a label takes nothing away", async () => {
    // Every section's shape is present, because a section with a key missing is not "empty" — it is
    // a render error that takes the whole panel down (LESSONS A2). Switching through all seven also
    // proves the folding is a re-stack: the button is the same button, pressed the same way.
    overviewMock.mockResolvedValue({
      services: [],
      mounts: [],
      disks: [],
      accounts: [],
      interfaces: [],
      routes: [],
      dns: [],
      crontab: [],
      logins: [],
    } as unknown as Awaited<ReturnType<typeof systemOverview>>);
    await mount();

    // The names come from the locale, so they are read off the panel rather than guessed: what is
    // asserted is that every tab has one, that it is what the button says, and that pressing it
    // lands. Seven, in the sections' own order.
    const drawn = tabs();
    expect(drawn).toHaveLength(7);
    const names: string[] = [];
    for (const tab of drawn) {
      const name = tab.textContent?.trim() ?? "";
      expect(name, "every tab says what it is").not.toBe("");
      expect(tab.getAttribute("aria-label"), "and keeps the same name when the label folds").toBe(name);
      names.push(name);
      tab.click();
      await nextTick();
      expect(tab.className, "the chosen tab is the one drawn as chosen").toContain("bg-accent");
    }
    expect(new Set(names).size, "seven sections, seven names").toBe(7);
  });

  it("gives each wide table its own floor, so it scrolls instead of squeezing its columns", async () => {
    // The `caa9f8e` rule, restated where the system panel's own tables are: a floor on the table,
    // and the panel's own scroller is what scrolls. A floor on the wrapper would carry the panel's
    // tabs and facts out of the window with it.
    overviewMock.mockResolvedValue({
      services: [
        { name: "nginx.service", load: "loaded", active: "active", sub: "running", description: "A web server" },
      ],
      mounts: [],
      disks: [{ name: "/dev/sda", size: "100G", kind: "disk", filesystem: "ext4", mount: "/", model: "QEMU" }],
      accounts: [{ user: "root", uid: 0, gid: 0, home: "/root", shell: "/bin/bash", loggedIn: true, isRoot: true }],
    } as unknown as Awaited<ReturnType<typeof systemOverview>>);
    await mount();

    function sectionTable(): HTMLTableElement {
      const found = document.querySelector<HTMLTableElement>("[data-workbench-system] table");
      if (!found) {
        throw new Error("the section's table was not drawn");
      }
      return found;
    }

    for (const [index, floor] of [
      [0, "780px"],
      [1, "720px"],
      [2, "620px"],
    ] as const) {
      const tab = tabs()[index];
      if (!tab) {
        throw new Error(`tab ${index + 1} was not drawn`);
      }
      tab.click();
      await nextTick();
      expect(sectionTable().style.minWidth, `tab ${index + 1}'s table keeps its floor`).toBe(floor);
    }
  });
});
