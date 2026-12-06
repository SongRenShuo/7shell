/**
 * The trash panel, as a person meets it: a search over what is in there, a selection made the way
 * every listing on this desktop makes one, and two batch verbs that stay honest about the gate.
 *
 * The single-row verbs were already covered (see the delete-for-good suite below, kept as it was).
 * What is checked here is what the phase-six work added — and the one thing that must not have
 * moved: `Core::trash_remove` is `Destructive` and judged per entry, so a batch removal carries one
 * acknowledgement **per call**, never one answer for the whole batch. That is the assertion the
 * reverse verification in the lane's report removes to watch the suite go red.
 *
 * The selection's own semantics — plain click, ctrl-click, shift-click, Ctrl-A — live in
 * `lib/files/selection.spec.ts`. What is checked here is that the panel is wired to them: the three
 * gestures land on the same value model the file listing uses, so the two surfaces cannot drift.
 */
import { createPinia, setActivePinia } from "pinia";
import { type App, createApp, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/backend/tauri", () => ({
  trashList: vi.fn(async () => []),
  trashRestore: vi.fn(),
  trashRemove: vi.fn(),
  trashEmpty: vi.fn(),
}));

import TrashWindow from "@/components/workspace/TrashWindow.vue";
import { useToast } from "@/composables/useToast";
import { i18n } from "@/i18n";
import { trashList, trashRemove, trashRestore } from "@/lib/backend/tauri";

const trashListMock = vi.mocked(trashList);
const trashRemoveMock = vi.mocked(trashRemove);
const trashRestoreMock = vi.mocked(trashRestore);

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
      h(TrashWindow, {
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

/** One entry, paired with its sidecar, the shape the list draws rows from. */
const ENTRY = {
  id: "cf8b1f60-old.log",
  name: "old.log",
  isDir: false,
  originalPath: "/var/log/old.log",
};

/** A second entry from another directory, so a search can tell names and paths apart. */
const OTHER = {
  id: "a1c2-dump.sql",
  name: "dump.sql",
  isDir: false,
  originalPath: "/srv/backups/dump.sql",
};

/** An entry nobody could pair a sidecar with: listable, deletable, not restorable. */
const ORPHAN = {
  id: "ff00-orphan.bin",
  name: "orphan.bin",
  isDir: false,
};

const THREE = [ENTRY, OTHER, ORPHAN];

beforeEach(() => {
  trashListMock.mockReset();
  trashListMock.mockResolvedValue([]);
  trashRemoveMock.mockReset();
  trashRemoveMock.mockResolvedValue(undefined);
  trashRestoreMock.mockReset();
  trashRestoreMock.mockImplementation(async (_handle: string, id: string) => `/restored/${id}`);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
  document.body.innerHTML = "";
});

function body(): HTMLElement {
  const panel = document.querySelector<HTMLElement>("[data-workbench-trash]");
  if (!panel) {
    throw new Error("the trash panel was not drawn");
  }
  return panel;
}

function buttonByTitle(title: string): HTMLButtonElement {
  const button = [...body().querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.getAttribute("title") === title,
  );
  if (!button) {
    throw new Error(`no button titled "${title}"`);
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

/** The rows the table draws, in its own order. */
function rows(): HTMLElement[] {
  return [...body().querySelectorAll<HTMLElement>("[data-trash-entry]")];
}

function rowOf(id: string): HTMLElement {
  const row = rows().find((entry) => entry.dataset.trashEntry === id);
  if (!row) {
    throw new Error(`no row for ${id}`);
  }
  return row;
}

function clickRow(id: string, init: MouseEventInit = {}): void {
  rowOf(id).dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
}

function footer(): HTMLElement {
  const found = body().querySelector<HTMLElement>("[data-workbench-trash-footer]");
  if (!found) {
    throw new Error("the trash panel drew no footer");
  }
  return found;
}

function selectedCount(): number {
  return body().querySelectorAll('[data-trash-entry][aria-selected="true"]').length;
}

/** Waits for the read that follows every change to land, so the DOM is settled. */
async function settle(times = 3): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await nextTick();
  }
}

describe("the trash panel's search", () => {
  it("filters by name", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    expect(rows()).toHaveLength(3);

    const field = body().querySelector<HTMLInputElement>("[data-workbench-trash-search]");
    if (!field) {
      throw new Error("the panel draws no search field");
    }
    field.value = "dump";
    field.dispatchEvent(new Event("input"));
    await settle();

    expect(rows()).toHaveLength(1);
    expect(rowOf(OTHER.id)).toBeTruthy();
    expect(body().textContent).toContain("1 match");
  });

  it("filters by the path an entry came from, not only its name", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    const field = body().querySelector<HTMLInputElement>("[data-workbench-trash-search]") as HTMLInputElement;
    // "srv" appears in the original path alone: the name is "dump.sql".
    field.value = "srv";
    field.dispatchEvent(new Event("input"));
    await settle();

    expect(rows()).toHaveLength(1);
    expect(rowOf(OTHER.id)).toBeTruthy();
  });

  it("says so when the search found nothing, rather than claiming an empty trash", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    const field = body().querySelector<HTMLInputElement>("[data-workbench-trash-search]") as HTMLInputElement;
    field.value = "nothing-matches-this";
    field.dispatchEvent(new Event("input"));
    await settle();

    expect(rows()).toHaveLength(0);
    expect(body().querySelector("[data-workbench-trash-no-matches]")).not.toBeNull();
    // The empty-trash drawing is not what a filter with no hits means.
    expect(body().querySelector("[data-wb-empty]")).toBeNull();
  });

  it("clears from the field's own cross, and the whole list comes back", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    const field = body().querySelector<HTMLInputElement>("[data-workbench-trash-search]") as HTMLInputElement;
    field.value = "dump";
    field.dispatchEvent(new Event("input"));
    await settle();
    expect(rows()).toHaveLength(1);

    body().querySelector<HTMLElement>("[data-workbench-trash-search-clear]")?.click();
    await settle();

    expect(rows()).toHaveLength(3);
  });
});

describe("the trash panel's selection", () => {
  it("a plain click takes one row, and only that one", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    clickRow(ENTRY.id);
    await settle();

    expect(selectedCount()).toBe(1);
    expect(rowOf(ENTRY.id).getAttribute("aria-selected")).toBe("true");
  });

  it("a ctrl-click adds a row and takes it away again", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    clickRow(ENTRY.id);
    clickRow(OTHER.id, { ctrlKey: true });
    await settle();
    expect(selectedCount()).toBe(2);

    clickRow(OTHER.id, { ctrlKey: true });
    await settle();
    expect(selectedCount()).toBe(1);
    expect(rowOf(OTHER.id).getAttribute("aria-selected")).toBe("false");
  });

  it("a shift-click takes everything between the last plain click and here", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    clickRow(ENTRY.id);
    clickRow(ORPHAN.id, { shiftKey: true });
    await settle();

    expect(selectedCount()).toBe(3);
  });

  it("Ctrl-A takes every row the search left, and the footer says how many", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    const field = body().querySelector<HTMLInputElement>("[data-workbench-trash-search]") as HTMLInputElement;
    field.value = "dump";
    field.dispatchEvent(new Event("input"));
    await settle();

    const listing = body().querySelector<HTMLElement>('[tabindex="0"]') as HTMLElement;
    listing.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
    await settle();

    // Only the row the filter left: Ctrl-A means "everything shown", not "everything in the trash".
    expect(selectedCount()).toBe(1);
    expect(footer().textContent).toContain("1 selected");
  });

  it("drops a selected row out of the selection when the search hides it", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    clickRow(OTHER.id);
    await settle();
    expect(footer().textContent).toContain("1 selected");

    const field = body().querySelector<HTMLInputElement>("[data-workbench-trash-search]") as HTMLInputElement;
    field.value = "orphan";
    field.dispatchEvent(new Event("input"));
    await settle();

    expect(footer().textContent).toContain("0 selected");
  });
});

describe("the trash panel's batch restore", () => {
  it("puts each selected entry back with its own call", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    clickRow(ENTRY.id);
    clickRow(OTHER.id, { ctrlKey: true });
    await settle();

    body().querySelector<HTMLElement>("[data-workbench-trash-restore-selected]")?.click();
    await settle(5);

    expect(trashRestoreMock).toHaveBeenCalledTimes(2);
    expect(trashRestoreMock).toHaveBeenNthCalledWith(1, "w1", ENTRY.id);
    expect(trashRestoreMock).toHaveBeenNthCalledWith(2, "w1", OTHER.id);
  });

  it("leaves the entry with no known origin alone, and says how many it left", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    clickRow(ENTRY.id);
    clickRow(ORPHAN.id, { ctrlKey: true });
    await settle();

    body().querySelector<HTMLElement>("[data-workbench-trash-restore-selected]")?.click();
    await settle(5);

    // The orphan is deletable but not restorable: restoring it would be a guess at where it lived.
    expect(trashRestoreMock).toHaveBeenCalledTimes(1);
    expect(trashRestoreMock).toHaveBeenCalledWith("w1", ENTRY.id);
    // The receipt is a toast, so it lives in the toast slot rather than in the panel's own DOM.
    expect(useToast().message.value).toContain("1 had no known origin");
  });

  it("is out of reach when the selection holds nothing restorable", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    clickRow(ORPHAN.id);
    await settle();

    const button = body().querySelector<HTMLButtonElement>("[data-workbench-trash-restore-selected]");
    expect(button?.disabled, "nothing in this selection can be put back").toBe(true);
  });
});

describe("the trash panel's batch delete", () => {
  it("asks once, naming the count and the rows, and sends nothing before the answer", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    clickRow(ENTRY.id);
    clickRow(OTHER.id, { ctrlKey: true });
    await settle();

    body().querySelector<HTMLElement>("[data-workbench-trash-remove-selected]")?.click();
    await settle();

    expect(document.querySelector('[role="dialog"]'), "the question is on screen").not.toBeNull();
    expect(document.body.textContent).toContain("2 entry(s) for good");
    expect(trashRemoveMock, "nothing runs while the question stands").not.toHaveBeenCalled();
  });

  it("sends one removal per entry, each carrying its own acknowledgement", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    clickRow(ENTRY.id);
    clickRow(OTHER.id, { ctrlKey: true });
    await settle();

    body().querySelector<HTMLElement>("[data-workbench-trash-remove-selected]")?.click();
    await settle();
    dialogButton("Delete for good").click();
    await settle(5);

    // Per entry, not one bulk call: `trash_remove` judges one entry at a time, so the batch's
    // single question travels as one answer per call rather than one answer for the whole batch.
    expect(trashRemoveMock).toHaveBeenCalledTimes(2);
    expect(trashRemoveMock).toHaveBeenNthCalledWith(1, "w1", "session-1", ENTRY.id, true);
    expect(trashRemoveMock).toHaveBeenNthCalledWith(2, "w1", "session-1", OTHER.id, true);
  });

  it("sends nothing when the batch question is walked away from", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    clickRow(ENTRY.id);
    clickRow(OTHER.id, { ctrlKey: true });
    await settle();

    body().querySelector<HTMLElement>("[data-workbench-trash-remove-selected]")?.click();
    await settle();
    dialogButton("Cancel").click();
    await settle(3);

    expect(trashRemoveMock).not.toHaveBeenCalled();
  });

  it("carries the whole batch even when one removal fails, and says what did not go", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    clickRow(ENTRY.id);
    clickRow(OTHER.id, { ctrlKey: true });
    await settle();

    // The first removal is refused; the second must still be attempted.
    trashRemoveMock.mockImplementation(async (_handle: string, _sessionId: string, id: string) => {
      if (id === ENTRY.id) {
        throw {
          version: 1,
          code: "TRASH-REMOVE-FAILED",
          messageKey: "errors.ssh.unreachable",
          messageParams: {},
          outcome: "failed",
        };
      }
    });

    body().querySelector<HTMLElement>("[data-workbench-trash-remove-selected]")?.click();
    await settle();
    dialogButton("Delete for good").click();
    await settle(5);

    // The second entry is still attempted: one failure is not the batch's verdict.
    expect(trashRemoveMock).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => {
      expect(useToast().message.value).toContain("1 could not be deleted");
    });
  });
});

describe("the trash panel's footer", () => {
  it("says how many entries are selected, and follows the selection", async () => {
    trashListMock.mockResolvedValue(THREE);
    await mount();
    await settle();

    expect(footer().textContent).toContain("0 selected");

    clickRow(ENTRY.id);
    await settle();
    expect(footer().textContent).toContain("1 selected");

    clickRow(ORPHAN.id, { shiftKey: true });
    await settle();
    expect(footer().textContent).toContain("3 selected");
  });
});

describe("the trash panel's delete-for-good", () => {
  it("asks before it deletes: the button opens a question naming the entry, nothing is sent first", async () => {
    trashListMock.mockResolvedValue([ENTRY]);
    await mount();
    await settle();

    buttonByTitle("Delete for good").click();
    await nextTick();

    const question = document.querySelector('[role="dialog"]');
    expect(question, "the question is on screen, not in the click").not.toBeNull();
    expect(document.body.textContent).toContain("old.log");
    expect(trashRemoveMock, "nothing runs while the question stands").not.toHaveBeenCalled();
  });

  it("sends the removal with the acknowledgement only after the answer", async () => {
    trashListMock.mockResolvedValue([ENTRY]);
    await mount();
    await settle();

    buttonByTitle("Delete for good").click();
    await nextTick();
    dialogButton("Delete for good").click();
    await nextTick();

    expect(trashRemoveMock).toHaveBeenCalledTimes(1);
    expect(trashRemoveMock).toHaveBeenCalledWith("w1", "session-1", ENTRY.id, true);
  });

  it("sends nothing when the question is walked away from", async () => {
    trashListMock.mockResolvedValue([ENTRY]);
    await mount();
    await settle();

    buttonByTitle("Delete for good").click();
    await nextTick();
    dialogButton("Cancel").click();
    await nextTick();

    expect(trashRemoveMock).not.toHaveBeenCalled();
    // And the panel still lists what it listed — nothing was lost to the walk-away.
    expect(trashListMock).toHaveBeenCalledTimes(1);
  });
});

describe("the trash panel's failed read", () => {
  it("the failure banner carries the retry, and the retry is the same read again", async () => {
    trashListMock.mockRejectedValue({
      version: 1,
      code: "SESSION-CLOSED",
      messageKey: "errors.session.closed",
      messageParams: {},
      origin: { subsystem: "session" },
      outcome: "failed",
    });
    await mount();
    await vi.waitFor(() => {
      // The banner says what happened in words; the trash banner carries no code line.
      expect(body().textContent).toContain("no longer connected");
    });

    // The read failed; the empty state stays out of the way (a failed read is not an empty trash).
    expect(body().querySelector("[data-wb-empty]")).toBeNull();

    // The retry asks the same question again, and this time it is answered.
    trashListMock.mockReturnValue(Promise.resolve([ENTRY]));
    const retry = [...body().querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Retry",
    );
    if (!retry) {
      throw new Error("the failure banner carries no retry");
    }
    retry.click();
    await vi.waitFor(() => {
      expect(body().textContent).toContain("old.log");
    });
    expect(body().textContent).not.toContain("no longer connected");
  });

  it("the size column wears the numbers track", async () => {
    trashListMock.mockResolvedValue([{ ...ENTRY, size: 2048 }]);
    await mount();
    await vi.waitFor(() => {
      expect(body().textContent).toContain("old.log");
    });

    const sizeCell = [...body().querySelectorAll("td")].find((cell) => cell.textContent?.trim() === "2.0 KB");
    expect(sizeCell, "the size is drawn").not.toBeUndefined();
    expect(sizeCell?.className).toContain("nums");
    expect(sizeCell?.className).not.toContain("font-mono");
  });
});
