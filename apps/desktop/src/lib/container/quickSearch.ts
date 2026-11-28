/**
 * The quick search's matching rules, as a pure function.
 *
 * The palette is a jump, not a filter: what it answers is "where is the thing I am thinking of",
 * so a match has to be reachable from what a person types — the beginning of a name, most of the
 * time — and the ranking has to put the likeliest thing first.
 *
 * Three rules, in the order they decide:
 *
 * 1. **A prefix beats a substring.** `web` finding `web-front` ahead of `my-web` is the whole
 *    point of typing a prefix; the substring match is the fallback for a name somebody half
 *    remembers.
 * 2. **Within one rank, the shorter name wins** — `web` is a better hit for `web` than
 *    `web-server-with-a-very-long-name`, and the shorter one is also the one a person can scan.
 * 3. **The kind is the tie-breaker, and the order is fixed**: containers, images, Compose
 *    projects, then volumes. It is the order the rail lists them in, so a person who types a
 *    name that exists in two kinds finds the row their eye would have gone to first at the top.
 *
 * The function is pure and lives here rather than in the component for the reason the whole
 * `lib/` tree exists: the ranking is worth checking without a DOM, and a component that owned it
 * would be checking rendering and ordering in one assertion.
 */

/** What a quick-search row is about, in the order the ranking puts them. */
export type QuickSearchKind = "container" | "image" | "project" | "volume";

/** The order the ranking breaks ties in, and the order the palette groups by. */
export const QUICK_SEARCH_KIND_ORDER: readonly QuickSearchKind[] = ["container", "image", "project", "volume"];

/** One thing the palette can show and jump to. */
export interface QuickSearchEntry {
  readonly kind: QuickSearchKind;
  /** What is drawn as the row, and what the query is matched against. */
  readonly label: string;
  /** A second line under the label — an image's tag, a volume's driver — when there is one. */
  readonly detail?: string;
}

export interface QuickSearchHit extends QuickSearchEntry {
  /** How the query found it: a prefix hit outranks a substring one. */
  readonly match: "prefix" | "substring";
}

const KIND_RANK: Readonly<Record<QuickSearchKind, number>> = {
  container: 0,
  image: 1,
  project: 2,
  volume: 3,
};

/** How many rows the palette keeps: a jump list longer than this is a list nobody reads. */
export const QUICK_SEARCH_LIMIT = 50;

/**
 * The rows a query leaves, best first.
 *
 * An empty query answers nothing rather than everything: a palette that opens with the whole engine
 * listed is a palette whose first keystroke is the only thing that narrowed it, and the person has
 * to read past the whole list to find what they meant to type.
 */
export function quickSearch(entries: readonly QuickSearchEntry[], query: string): QuickSearchHit[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") {
    return [];
  }
  const hits: QuickSearchHit[] = [];
  for (const entry of entries) {
    const label = entry.label.toLowerCase();
    let match: QuickSearchHit["match"] | null = null;
    if (label.startsWith(needle)) {
      match = "prefix";
    } else if (label.includes(needle)) {
      match = "substring";
    }
    if (match === null) {
      continue;
    }
    hits.push({ ...entry, match });
  }
  hits.sort((left, right) => {
    if (left.match !== right.match) {
      return left.match === "prefix" ? -1 : 1;
    }
    if (left.label.length !== right.label.length) {
      return left.label.length - right.label.length;
    }
    const byKind = KIND_RANK[left.kind] - KIND_RANK[right.kind];
    if (byKind !== 0) {
      return byKind;
    }
    return left.label.localeCompare(right.label);
  });
  return hits.slice(0, QUICK_SEARCH_LIMIT);
}

/**
 * The rows one engine's own answers become, before anything is typed.
 *
 * An image is named by its `repo:tag`, the way every other column in this window names it; a
 * volume by its name, with its driver as the second line. Nothing here reads the engine — the
 * caller hands over what it already holds — so the palette opens without a call of its own.
 */
export function quickSearchEntries(sources: {
  readonly containers: readonly { readonly name: string; readonly image: string; readonly id: string }[];
  readonly images: readonly { readonly repository: string; readonly tag: string; readonly id: string }[];
  readonly projects: readonly { readonly name: string; readonly status: string }[];
  readonly volumes: readonly { readonly name: string; readonly driver: string }[];
}): QuickSearchEntry[] {
  const entries: QuickSearchEntry[] = [];
  for (const container of sources.containers) {
    entries.push({ kind: "container", label: container.name, detail: container.image });
  }
  for (const image of sources.images) {
    // An image with no repository is named by its id, the way the images page names it — a row
    // labelled `<none>:<none>` would be a row nobody could search for.
    const label =
      image.repository === "<none>" || image.tag === "" || image.tag === "<none>"
        ? image.id
        : `${image.repository}:${image.tag}`;
    entries.push({ kind: "image", label });
  }
  for (const project of sources.projects) {
    entries.push({ kind: "project", label: project.name, detail: project.status });
  }
  for (const volume of sources.volumes) {
    entries.push({ kind: "volume", label: volume.name, detail: volume.driver });
  }
  return entries;
}
