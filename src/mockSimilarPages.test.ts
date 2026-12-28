// Browser-mock similar pages mirror the native three relations: normalized
// exact copies, near duplicates and related-topic pages (same fixtures as the
// Rust engine's unit tests in crates/tine-graph-features/src/similar.rs).
import { expect, it } from "vitest";
import { mockSimilarPages } from "./mockSimilarPages";
import type { PageRead, PageInventory } from "./types";

const page = (name: string, lines: string[]): PageRead => ({
  id: `pages/${name}.md`,
  name,
  title: name,
  kind: "page",
  pre_block: null,
  blocks: lines.map((raw, i) => ({ id: `b${i}`, raw, level: 0, marker: "-", number: null, collapsed: false, children: [] })),
});

async function similarOf(pages: Record<string, PageRead>, name: string) {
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
  return mockSimilarPages(reads as never, name);
}

it("ranks exact copies, near duplicates and topic neighbours, excluding the page itself", async () => {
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
  const result = await similarOf(pages, "Origin");
  const byName = Object.fromEntries(result.items.map((item) => [item.name, item]));
  expect(byName.Copy?.relation).toBe("exact");
  expect(byName.Close?.relation).toBe("near");
  expect(byName.Close?.score).toBeGreaterThanOrEqual(0.8);
  expect(byName.Close?.score).toBeLessThan(1);
  expect(result.items.some((item) => item.name === "Origin")).toBe(false);
  const relations = result.items.map((item) => item.relation);
  expect(relations.indexOf("exact")).toBeLessThan(relations.indexOf("near"));

  const topicResult = await similarOf(pages, "Ownership");
  expect(topicResult.items.some((item) => item.name === "Borrowing" && item.relation === "topic")).toBe(true);
  expect(topicResult.items.some((item) => item.name === "Soup")).toBe(false);
});

it("returns nothing for short stubs and missing pages", async () => {
  const pages: Record<string, PageRead> = {
    Stub: page("Stub", ["TODO"]),
    Real: page("Real", ["a real page with enough content to index"]),
  };
  expect((await similarOf(pages, "Stub")).items).toEqual([]);
  expect((await similarOf(pages, "Real")).items).toEqual([]);
  expect((await similarOf(pages, "Missing")).items).toEqual([]);
});

it("lists pages with similar document names, including copy suffixes, but not adjacent dates", async () => {
  const pages: Record<string, PageRead> = {
    "掌柜智库": page("掌柜智库", ["alpha unique content one", "alpha unique content two"]),
    "掌柜智库 2": page("掌柜智库 2", ["beta completely different text", "beta second paragraph"]),
    ROOT: page("ROOT", ["root page content one", "root page content two"]),
    "ROOT（冲突副本 2026-11-24 1547）": page("ROOT（冲突副本 2026-11-24 1547）", [
      "another root version",
      "totally different words",
    ]),
    "2026_04_07": page("2026_04_07", ["daily entry one", "daily entry two"]),
    "2026_04_08": page("2026_04_08", ["other daily entry", "other daily words"]),
  };
  const numbered = await similarOf(pages, "掌柜智库");
  expect(numbered.items.find((item) => item.name === "掌柜智库 2")).toMatchObject({
    relation: "name",
    score: 1,
  });
  const root = await similarOf(pages, "ROOT");
  expect(root.items.find((item) => item.name.startsWith("ROOT（冲突副本"))).toMatchObject({
    relation: "name",
    score: 1,
  });
  const date = await similarOf(pages, "2026_04_07");
  expect(date.items.some((item) => item.relation === "name")).toBe(false);
});