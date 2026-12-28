// @vitest-environment jsdom
// Device-local ignore list for similar pairs: canonical keys, per-graph
// persistence, cluster components after ignored edges, and restore/forget.
import { afterEach, expect, it } from "vitest";
import {
  forgetSimilarPage, ignoreSimilarPair, ignoreSimilarPairs, ignoredSimilarPairs,
  isSimilarPairIgnored, pairKey, restoreIgnoredSimilarPairs, sameSimilarPage,
  snapshotIgnoredSimilarPairs, unignoreAllSimilarPairs, unignoreSimilarPair,
  unignoreSimilarPairs, visibleSimilarClusters, visibleSimilarTopics,
} from "./similarIgnored";
import { setGraphMeta } from "./graphSession";
import type { SimilarCluster, SimilarPageRef, SimilarTopicPair } from "./types";

const A: SimilarPageRef = { name: "Alpha", kind: "page" };
const B: SimilarPageRef = { name: "Beta", kind: "journal" };
const C: SimilarPageRef = { name: "Gamma", kind: "page" };
const D: SimilarPageRef = { name: "Delta", kind: "page" };
const E: SimilarPageRef = { name: "Echo", kind: "page" };

afterEach(() => {
  unignoreAllSimilarPairs();
  setGraphMeta(null);
  localStorage.clear();
});

it("canonicalizes unordered pair keys and compares page names case-insensitively", () => {
  expect(pairKey(A, B)).toBe(pairKey(B, A));
  expect(pairKey({ name: "  alpha ", kind: "page" }, B)).toBe(pairKey(A, B));
  expect(pairKey({ name: "Alpha", kind: "journal" }, B)).not.toBe(pairKey(A, B));
  expect(sameSimilarPage(A, { name: "ALPHA", kind: "page" })).toBe(true);
  expect(sameSimilarPage(A, C)).toBe(false);
});

it("ignores, persists and restores pairs per graph root", () => {
  setGraphMeta({ root: "/graphs/a" } as never);
  expect(ignoreSimilarPair(A, B)).toBe(true);
  expect(ignoreSimilarPair(B, A)).toBe(false);
  expect(isSimilarPairIgnored({ name: "beta", kind: "journal" }, A)).toBe(true);
  expect(ignoredSimilarPairs()).toHaveLength(1);
  const saved = JSON.parse(localStorage.getItem("tine.similarIgnored")!);
  expect(saved["/graphs/a"]).toHaveLength(1);
  expect(saved["/graphs/a"][0].key).toBe(pairKey(A, B));

  setGraphMeta({ root: "/graphs/b" } as never);
  expect(ignoredSimilarPairs()).toEqual([]);
  expect(isSimilarPairIgnored(A, B)).toBe(false);

  setGraphMeta({ root: "/graphs/a" } as never);
  unignoreSimilarPair(pairKey(A, B));
  expect(ignoredSimilarPairs()).toEqual([]);
  expect(localStorage.getItem("tine.similarIgnored")).toBeNull();
});

it("filters clusters by remaining links and drops pairs/topics that are ignored", () => {
  const cluster = (pages: SimilarPageRef[]): SimilarCluster => ({ relation: "near", score: 0.8, pages });
  const clusters = [cluster([A, B, C]), cluster([D, E])];
  const ignoredAB = new Set([pairKey(A, B)]);
  const stillWhole = visibleSimilarClusters(clusters, ignoredAB);
  expect(stillWhole.map((item) => item.pages)).toEqual([[A, B, C], [D, E]]);

  const cutOff = new Set([pairKey(A, B), pairKey(A, C), pairKey(B, C), pairKey(D, E)]);
  expect(visibleSimilarClusters(clusters, cutOff)).toEqual([]);

  // Only A-B remains linked in the first cluster; C becomes isolated.
  const split = new Set([pairKey(A, C), pairKey(B, C), pairKey(D, E)]);
  expect(visibleSimilarClusters(clusters, split).map((item) => item.pages)).toEqual([[A, B]]);

  const topics: SimilarTopicPair[] = [{ a: A, b: C, score: 0.4 }, { a: D, b: E, score: 0.35 }];
  expect(visibleSimilarTopics(topics, new Set([pairKey(C, A)]))).toEqual([{ a: D, b: E, score: 0.35 }]);
  expect(visibleSimilarTopics(topics, new Set())).toEqual(topics);
});

it("ignores every pair of a cluster and drops pairs naming a merged page", () => {
  setGraphMeta({ root: "/graphs/a" } as never);
  const keys = ignoreSimilarPairs([A, B, C]);
  expect(keys).toEqual(expect.arrayContaining([pairKey(A, B), pairKey(A, C), pairKey(B, C)]));
  expect(ignoredSimilarPairs()).toHaveLength(3);
  expect(isSimilarPairIgnored(A, C)).toBe(true);
  forgetSimilarPage(B);
  expect(ignoredSimilarPairs().map((pair) => pair.key)).toEqual([pairKey(A, C)]);
  unignoreSimilarPairs([pairKey(A, C)]);
  expect(ignoredSimilarPairs()).toEqual([]);
});

it("snapshots ignored pairs and restores them without duplicates", () => {
  setGraphMeta({ root: "/graphs/a" } as never);
  ignoreSimilarPair(A, B);
  ignoreSimilarPair(A, C);
  const snapshot = snapshotIgnoredSimilarPairs();
  expect(snapshot.map((pair) => pair.key).sort()).toEqual([pairKey(A, B), pairKey(A, C)].sort());
  unignoreAllSimilarPairs();
  expect(ignoredSimilarPairs()).toEqual([]);
  ignoreSimilarPair(B, C);
  restoreIgnoredSimilarPairs(snapshot);
  expect(ignoredSimilarPairs().map((pair) => pair.key).sort())
    .toEqual([pairKey(A, B), pairKey(A, C), pairKey(B, C)].sort());
  restoreIgnoredSimilarPairs(snapshot);
  expect(ignoredSimilarPairs()).toHaveLength(3);
});