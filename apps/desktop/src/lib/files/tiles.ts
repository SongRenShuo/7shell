/**
 * What a listing entry looks like when the panel is drawn as a grid of icons.
 *
 * The icon view is the desktop's language applied to a directory: a picture on a coloured plate and
 * a name under it. The plate tones are the ones `lib/workbench/desktopApps.ts` gives its doors —
 * `bg-amber-500/90` and its siblings, the `/90` being the contract that makes a plate read the same
 * wherever it is drawn — and the glyph is a lucide one rather than a copied file-type picture,
 * because a tile is read at arm's length and a stroke glyph at 18 pixels says more than a miniature
 * of the file's own artwork.
 *
 * The classification is the one the listing already does, read from `lib/files/kinds.ts` and
 * `lib/files/format.ts` rather than re-decided here: a directory is a directory in both views, and
 * a `.tar.gz` is an archive in both. What this adds is only which glyph and which plate say so,
 * plus the one bucket the row's type column does not have — code, which a folder of a project is
 * mostly made of and which a plain document plate would tell apart from nothing.
 */
import {
  File as FileGlyph,
  FileArchive,
  FileCode,
  FileCog,
  FileImage,
  FileMusic,
  FileSymlink,
  FileText,
  Film,
  Folder,
  HardDrive,
} from "@lucide/vue";
import type { Component } from "vue";

import { extensionOf, familyOf } from "@/lib/files/format";
import type { SftpEntry } from "@/types/session";

/** One tile's drawing: the glyph and the plate behind it. */
export interface TileLook {
  readonly icon: Component;
  /** A tailwind background utility, in the same `/90` family the desktop's doors use. */
  readonly tone: string;
}

/**
 * Extensions a project directory is mostly made of.
 *
 * The row's own type column calls these documents, because to somebody reading a column a `.js` and
 * a `.pdf` are both "a file with a type". A tile has room for one picture, and a folder of source
 * read as a folder of documents is a folder nobody can find their way around.
 */
const CODE_EXTENSIONS = new Set([
  "bat",
  "c",
  "cc",
  "cjs",
  "cmd",
  "cpp",
  "cs",
  "css",
  "fish",
  "go",
  "gradle",
  "h",
  "hpp",
  "htm",
  "html",
  "java",
  "js",
  "jsx",
  "kt",
  "less",
  "lua",
  "mjs",
  "php",
  "pl",
  "ps1",
  "py",
  "rb",
  "rs",
  "sass",
  "scss",
  "sh",
  "sql",
  "swift",
  "toml",
  "ts",
  "tsx",
  "vue",
  "yml",
  "zsh",
]);

/** The glyph and its plate for one entry, which is what the grid draws. */
export function tileOf(entry: Pick<SftpEntry, "name" | "kind">): TileLook {
  if (entry.kind === "directory") {
    // The same amber the row's folder wears: a directory is the one thing the two views must not
    // disagree about, because it is the one thing a person double-clicks expecting to go somewhere.
    return { icon: Folder, tone: "bg-amber-500/90" };
  }
  if (entry.kind === "symlink") {
    // A link is drawn as a link rather than as what it points at: the listing does not resolve the
    // target, and a plate claiming "this is a picture" over a name that is a pointer would be a
    // guess about a file nobody has read. Teal, because it is the one plate no file type claims.
    return { icon: FileSymlink, tone: "bg-teal-600/90" };
  }
  if (entry.kind === "other") {
    // A socket, a fifo, a device: a thing on the file system that is not a file at all.
    return { icon: HardDrive, tone: "bg-slate-500/90" };
  }

  const extension = extensionOf(entry.name);
  if (extension === null) {
    // No extension: a dotfile is configuration, and anything else is a file whose name does not
    // claim a type — the honest answer is the plain glyph, as it is in the row.
    return entry.name.startsWith(".")
      ? { icon: FileCog, tone: "bg-violet-500/90" }
      : { icon: FileGlyph, tone: "bg-slate-500/90" };
  }
  if (CODE_EXTENSIONS.has(extension)) {
    return { icon: FileCode, tone: "bg-indigo-600/90" };
  }

  switch (familyOf(extension)) {
    case "archive":
      return { icon: FileArchive, tone: "bg-orange-600/90" };
    case "image":
      return { icon: FileImage, tone: "bg-emerald-500/90" };
    case "video":
      return { icon: Film, tone: "bg-rose-500/90" };
    case "audio":
      return { icon: FileMusic, tone: "bg-fuchsia-600/90" };
    case "document":
      return { icon: FileText, tone: "bg-sky-600/90" };
    case "text":
      return { icon: FileText, tone: "bg-sky-500/90" };
    case null:
      return { icon: FileGlyph, tone: "bg-slate-500/90" };
  }
}
