// Browser-mock whole-graph overview: duplicate clusters connect exact and near
// edges, and topic-only pairs are deduplicated and listed once.
import { expect, it } from "vitest";
import { mockSimilarOverview } from "./mockSimilarOverview";
import type { PageInventory, PageRead } from "./types";

const page = (name: string, lines: string[]): PageRead => ({
  id: `pages/${name}.md`, name, title: name, kind: "page", pre_block: null,
  blocks: lines.map((raw, i) => ({ id: `b${i}`, raw, level: 0, marker: "-", number: null, collapsed: false, children: [] })),
});

it("groups exact/near duplicates and deduplicates topic-only pairs", async () => {
  const base = Array.from({ length: 10 }, (_, i) => `section ${i} explains the workflow step ${i} in detail`);
  const changed = base.map((line, i) => i === 7 ? "section 7 now points at a completely different procedure" : line);
  const pages: Record<string, PageRead> = {
    Origin: page("Origin", base),
    Copy: page("Copy", base.map((line, i) => i === 0 ? `  ${line.toUpperCase()}  ` : line)),
    Close: page("Close", changed),
    Ownership: page("Ownership", [
      "Rust ownership and borrowing keep memory safety",
      "Lifetimes prevent dangling references in safe code",
    ]),
    Borrowing: page("Borrowing", [
      "Memory safety in Rust depends on ownership rules",
      "Borrowing and lifetimes stop dangling references",
    ]),
    Soup: page("Soup", [
      "tomato soup needs onions garlic and basil",
      "simmer gently until the vegetables soften",
    ]),
  };
  const inventory: PageInventory = {
    rev: "1",
    entries: Object.values(pages).map((p) => ({
      key: p.name.toLowerCase(), name: p.name, is_journal: false, day: null,
      target: { kind: "existing" as const, id: p.id, others: [] },
    })),
  };
  const reads = {
    pageInventory: async () => inventory,
    getPage: async (n: string) => pages[n] ?? null,
  };
  const overview = await mockSimilarOverview(reads as never);
  expect(overview.clusters).toHaveLength(1);
  const cluster = overview.clusters[0];
  expect(cluster.pages.map((ref) => ref.name)).toEqual(["Close", "Copy", "Origin"]);
  expect(cluster.relation).toBe("near");
  expect(cluster.score).toBeLessThan(1);
  expect(cluster.score).toBeGreaterThanOrEqual(0.6);
  expect(overview.topics).toHaveLength(1);
  expect([overview.topics[0].a.name, overview.topics[0].b.name]).toEqual(["Borrowing", "Ownership"]);
  expect(overview.more_clusters).toBe(0);
  expect(overview.more_topics).toBe(0);
});