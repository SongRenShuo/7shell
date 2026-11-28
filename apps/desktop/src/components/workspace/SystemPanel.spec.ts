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

  function levelField(): HTMLSelectElement {
    const found = document.querySelector<HTMLSelectElement>("[data-workbench-system-journal-priority]");
    if (!found) {
      throw new Error("the journal level field was not drawn");
    }
    return found;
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
    levelField().value = "err";
    levelField().dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();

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
