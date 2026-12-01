/**
 * The buffer both editor surfaces share: the line endings it speaks, the saves it refuses to run
 * twice, and the answers that belong to the file they were asked about.
 *
 * The dialog and the window used to hold their own copies of the first two rules, and only one of
 * them held the third — so these are asserted where the rules now live rather than once per surface.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/runtime", () => ({ isDesktopRuntime: vi.fn(() => true) }));
vi.mock("@/lib/backend/tauri", () => ({
  filesReadText: vi.fn(),
  filesWriteText: vi.fn(),
}));

import { filesReadText, filesWriteText } from "@/lib/backend/tauri";
import { useEditorFile } from "@/lib/files/editorFile";

const readText = vi.mocked(filesReadText);
const writeText = vi.mocked(filesWriteText);

const PATH = "/tmp/notes.txt";
const STAMP = 1_700_000_000;

/** A read answer, with the stamp a real server would send. */
function answer(content: string) {
  return { content, modifiedAt: STAMP, size: content.length };
}

type ReadAnswer = ReturnType<typeof answer>;

/** The file the hook is pointed at, held as plain variables so a test can move it mid-request. */
let handle: string;
let path: string;
let file: ReturnType<typeof useEditorFile>;

beforeEach(() => {
  handle = "browser-1";
  path = PATH;
  readText.mockClear().mockResolvedValue(answer("one\ntwo\n"));
  writeText.mockClear().mockResolvedValue(undefined);
  file = useEditorFile(
    () => handle,
    () => path,
  );
});

describe("the line endings", () => {
  it("are LF in the editor and the file's own in the buffer", async () => {
    readText.mockResolvedValueOnce(answer("one\r\ntwo\r\n"));
    await file.load();

    expect(file.separator.value, "the file was read with CRLF").toBe("\r\n");
    expect(file.editorText.value, "the editor never sees a carriage return").toBe("one\ntwo\n");

    file.editorText.value = "one\ntwo\nthree\n";
    expect(file.text.value, "what a save writes is joined the file's way").toBe("one\r\ntwo\r\nthree\r\n");
  });

  it("are LF for a file that has no line break to copy", async () => {
    readText.mockResolvedValueOnce(answer("one line"));
    await file.load();

    expect(file.separator.value).toBe("\n");
    file.editorText.value = "one line\nand another\n";
    expect(file.text.value).toBe("one line\nand another\n");
  });
});

describe("a save", () => {
  it("is not run a second time while the first is in flight", async () => {
    let finish: (() => void) | undefined;
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await file.load();
    file.text.value = "changed\n";

    const first = file.save();
    const second = file.save();

    await expect(second, "the second request is refused rather than queued").resolves.toBe(false);
    expect(writeText).toHaveBeenCalledTimes(1);

    finish?.();
    await expect(first).resolves.toBe(true);
  });

  it("does not call the buffer clean when the surface moved on mid-write", async () => {
    let finish: (() => void) | undefined;
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await file.load();
    file.text.value = "old draft\n";

    const pending = file.save();
    path = "/tmp/other.txt";
    readText.mockResolvedValueOnce(answer("new file"));
    await file.load();

    finish?.();
    await expect(pending, "the write landed, but not for the file now in front").resolves.toBe(false);
    expect(file.original.value, "the new read is still the baseline").toBe("new file");
    expect(file.dirty.value).toBe(false);
  });
});

describe("a read", () => {
  it("that landed after the next one does not replace the newer document", async () => {
    let finish: ((read: ReadAnswer) => void) | undefined;
    readText.mockImplementationOnce(
      () =>
        new Promise<ReadAnswer>((resolve) => {
          finish = resolve;
        }),
    );
    const first = file.load();
    readText.mockResolvedValueOnce(answer("new file"));
    path = "/tmp/new.txt";
    await file.load();
    expect(file.text.value).toBe("new file");

    finish?.(answer("old file"));
    await first;

    expect(file.text.value, "the older answer is dropped").toBe("new file");
    expect(file.loading.value).toBe(false);
  });
});
