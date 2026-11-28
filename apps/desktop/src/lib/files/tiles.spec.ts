/**
 * What the grid draws for one entry.
 *
 * The claim these cases make is that the icon view does not classify anything of its own: a
 * directory is amber in both views, a tarball is an archive in both, and a name nobody recognises
 * keeps the plain glyph rather than a guess. The one addition the grid makes is code, which the row
 * would call a document — a folder of source read as a folder of documents is a folder nobody can
 * find their way around.
 *
 * The plates are checked as a family rather than one by one: the `/90` opacity is what
 * `lib/workbench/desktopApps.ts` says makes a plate the same plate everywhere, so a tone outside it
 * is a tile that reads as a different language from the desktop's doors.
 */
import { describe, expect, it } from "vitest";

import { tileOf } from "@/lib/files/tiles";

describe("the tile an entry wears", () => {
  it("draws a directory on the amber plate the row's folder wears", () => {
    const tile = tileOf({ name: "logs", kind: "directory" });

    expect(tile.tone).toBe("bg-amber-500/90");
    expect(tile.icon).toBeDefined();
  });

  it("reads a tarball as an archive and a picture as a picture", () => {
    expect(tileOf({ name: "backup.tar.gz", kind: "file" }).tone).toBe(
      tileOf({ name: "bundle.zip", kind: "file" }).tone,
    );
    expect(tileOf({ name: "photo.png", kind: "file" }).tone).not.toBe(
      tileOf({ name: "backup.tar.gz", kind: "file" }).tone,
    );
  });

  it("gives source its own plate rather than the document one", () => {
    const source = tileOf({ name: "main.rs", kind: "file" });

    expect(source.tone).not.toBe(tileOf({ name: "notes.txt", kind: "file" }).tone);
    expect(source.tone).not.toBe(tileOf({ name: "report.pdf", kind: "file" }).tone);
  });

  it("keeps the plain plate for a name that claims no type", () => {
    const plain = tileOf({ name: "README", kind: "file" });

    expect(plain.tone).toBe(tileOf({ name: "Makefile.old", kind: "file" }).tone);
  });

  it("draws a dotfile as configuration, because that is what it is", () => {
    expect(tileOf({ name: ".bashrc", kind: "file" }).tone).not.toBe(tileOf({ name: "README", kind: "file" }).tone);
  });

  it("draws a link and a device apart from a file and from each other", () => {
    expect(tileOf({ name: "link", kind: "symlink" }).tone).not.toBe(tileOf({ name: "socket", kind: "other" }).tone);
    expect(tileOf({ name: "link", kind: "symlink" }).tone).not.toBe(tileOf({ name: "notes.txt", kind: "file" }).tone);
  });

  it("keeps every plate in the desktop's own opacity family", () => {
    const names = [
      { name: "logs", kind: "directory" as const },
      { name: "a.png", kind: "file" as const },
      { name: "a.mp4", kind: "file" as const },
      { name: "a.mp3", kind: "file" as const },
      { name: "a.zip", kind: "file" as const },
      { name: "a.pdf", kind: "file" as const },
      { name: "a.txt", kind: "file" as const },
      { name: "a.rs", kind: "file" as const },
      { name: "README", kind: "file" as const },
      { name: ".env", kind: "file" as const },
      { name: "link", kind: "symlink" as const },
      { name: "dev", kind: "other" as const },
    ];

    for (const entry of names) {
      expect(tileOf(entry).tone, `${entry.name} is drawn on a /90 plate`).toMatch(/\/(?:90)$/);
    }
  });
});
