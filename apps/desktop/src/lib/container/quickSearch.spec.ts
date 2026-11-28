import { describe, expect, it } from "vitest";

import {
  QUICK_SEARCH_KIND_ORDER,
  QUICK_SEARCH_LIMIT,
  quickSearch,
  quickSearchEntries,
  type QuickSearchEntry,
} from "@/lib/container/quickSearch";

function entry(kind: QuickSearchEntry["kind"], label: string): QuickSearchEntry {
  return { kind, label };
}

describe("the quick search's matching", () => {
  it("answers nothing for an empty query, rather than the whole engine", () => {
    const entries = [entry("container", "web"), entry("image", "nginx:latest")];
    expect(quickSearch(entries, "")).toEqual([]);
    expect(quickSearch(entries, "   ")).toEqual([]);
  });

  it("puts a prefix hit above a substring one, whatever the lengths are", () => {
    const entries = [entry("container", "my-web-thing"), entry("container", "web")];
    const hits = quickSearch(entries, "web");
    expect(hits.map((hit) => hit.label)).toEqual(["web", "my-web-thing"]);
    expect(hits[0]?.match).toBe("prefix");
    expect(hits[1]?.match).toBe("substring");
  });

  it("puts the shorter name first inside one rank", () => {
    const entries = [
      entry("container", "web-frontend-long"),
      entry("container", "web-front"),
      entry("container", "web"),
    ];
    expect(quickSearch(entries, "web").map((hit) => hit.label)).toEqual(["web", "web-front", "web-frontend-long"]);
  });

  it("breaks a length tie by kind, in the rail's own order", () => {
    const entries = [entry("volume", "web"), entry("project", "web"), entry("image", "web"), entry("container", "web")];
    expect(quickSearch(entries, "web").map((hit) => hit.kind)).toEqual([...QUICK_SEARCH_KIND_ORDER]);
  });

  it("matches a case-insensitively typed query against a mixed-case name", () => {
    const entries = [entry("image", "Nginx:Latest")];
    expect(quickSearch(entries, "NGINX").map((hit) => hit.label)).toEqual(["Nginx:Latest"]);
  });

  it("keeps the hits a jump list can be read through, not every row that contains a letter", () => {
    const entries = Array.from({ length: QUICK_SEARCH_LIMIT + 25 }, (_, index) =>
      entry("container", `web-${String(index).padStart(3, "0")}`),
    );
    expect(quickSearch(entries, "web")).toHaveLength(QUICK_SEARCH_LIMIT);
  });

  it("says nothing about a query no name contains", () => {
    expect(quickSearch([entry("container", "web")], "db")).toEqual([]);
  });
});

describe("the entries one engine's answers become", () => {
  it("names an image by repo:tag, and an unnamed one by its id", () => {
    const entries = quickSearchEntries({
      containers: [{ name: "web", image: "nginx:1.27", id: "aaa" }],
      images: [
        { repository: "nginx", tag: "1.27", id: "sha256:aaa" },
        { repository: "<none>", tag: "<none>", id: "sha256:bbb" },
      ],
      projects: [{ name: "shop", status: "running(2)" }],
      volumes: [{ name: "site-data", driver: "local" }],
    });
    expect(entries.map((entry) => `${entry.kind}:${entry.label}`)).toEqual([
      "container:web",
      "image:nginx:1.27",
      "image:sha256:bbb",
      "project:shop",
      "volume:site-data",
    ]);
  });

  it("carries the engine's second line as the row's detail", () => {
    const entries = quickSearchEntries({
      containers: [{ name: "web", image: "nginx:1.27", id: "aaa" }],
      images: [],
      projects: [{ name: "shop", status: "running(2)" }],
      volumes: [{ name: "site-data", driver: "local" }],
    });
    expect(entries.find((entry) => entry.label === "web")?.detail).toBe("nginx:1.27");
    expect(entries.find((entry) => entry.label === "shop")?.detail).toBe("running(2)");
    expect(entries.find((entry) => entry.label === "site-data")?.detail).toBe("local");
  });

  it("finds a volume by name and a container by name, which is what a jump is typed as", () => {
    const entries = quickSearchEntries({
      containers: [{ name: "web", image: "nginx:1.27", id: "aaa" }],
      images: [{ repository: "nginx", tag: "1.27", id: "sha256:aaa" }],
      projects: [{ name: "shop", status: "running(2)" }],
      volumes: [{ name: "web-data", driver: "local" }],
    });
    expect(quickSearch(entries, "web").map((hit) => hit.kind)).toEqual(["container", "volume"]);
  });
});
