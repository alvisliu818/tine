/** Browser-mock whole-graph similar overview: the TypeScript stand-in for the
 *  native `similar_overview` command. It builds the same duplicate clusters
 *  (exact/near connected components) and topic-only pairs from per-page mock
 *  answers; native `similar.rs` remains the source of truth for scoring. */
import { mockSimilarPages } from "./mockSimilarPages";
import type { PageInventory, PageKind, PageRead, SimilarCluster, SimilarOverview, SimilarPageRef, SimilarTopicPair } from "./types";

const MAX_CLUSTERS = 50;
const MAX_TOPICS = 50;
const MAX_LIMIT = 1000;

type Reads = { pageInventory(): Promise<PageInventory>; getPage(name: string, kind: PageKind): Promise<PageRead | null> };

const refId = (ref: SimilarPageRef) => `${ref.kind}\0${ref.name}`;
const pairId = (a: SimilarPageRef, b: SimilarPageRef) => [refId(a), refId(b)].sort().join("\0\0");

function find(parent: Map<string, string>, id: string): string {
  let root = id;
  while (parent.get(root) !== root) root = parent.get(root)!;
  let current = id;
  while (parent.get(current) !== current) {
    const next = parent.get(current)!;
    parent.set(current, root);
    current = next;
  }
  return root;
}

function union(parent: Map<string, string>, a: string, b: string): void {
  const ra = find(parent, a);
  const rb = find(parent, b);
  if (ra !== rb) parent.set(rb, ra);
}

const clampLimit = (value: number | null | undefined, fallback: number) => {
  if (value == null || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(MAX_LIMIT, Math.trunc(value)));
};

/** Build the overview from the mock graph's inventory + page reads. */
export async function mockSimilarOverview(
  reads: Reads,
  maxClusters?: number | null,
  maxTopics?: number | null,
  ignoreBlank = true,
): Promise<SimilarOverview> {
  const clusterCap = clampLimit(maxClusters, MAX_CLUSTERS);
  const topicCap = clampLimit(maxTopics, MAX_TOPICS);
  const inventory = await reads.pageInventory();
  const names = inventory.entries
    .filter((entry) => entry.target.kind === "existing" && !entry.namespace_parent && !entry.namespace_excluded)
    .map((entry) => entry.name);
  const uniqueNames = [...new Set(names)];

  const refs = new Map<string, SimilarPageRef>();
  const parent = new Map<string, string>();
  const nearEdges = new Map<string, { a: SimilarPageRef; b: SimilarPageRef; exact: boolean; score: number }>();
  const topicEdges = new Map<string, SimilarTopicPair>();

  for (const name of uniqueNames) {
    const answer = await mockSimilarPages(reads, name, ignoreBlank);
    const selfEntry = inventory.entries.find((entry) => entry.target.kind === "existing" && entry.name === name);
    if (!selfEntry) continue;
    const self: SimilarPageRef = { name, kind: selfEntry.is_journal ? "journal" : "page" };
    const selfKey = refId(self);
    parent.set(selfKey, selfKey);
    refs.set(selfKey, self);
    for (const item of answer.items) {
      if (item.relation === "name") continue;
      const other: SimilarPageRef = { name: item.name, kind: item.kind };
      const otherKey = refId(other);
      parent.set(otherKey, otherKey);
      refs.set(otherKey, other);
      if (item.relation === "topic") {
        const id = pairId(self, other);
        const existing = topicEdges.get(id);
        if (!existing || item.score > existing.score) {
          const [a, b] = refId(self) < refId(other) ? [self, other] : [other, self];
          topicEdges.set(id, { a, b, score: item.score });
        }
        continue;
      }
      union(parent, selfKey, otherKey);
      const id = pairId(self, other);
      const existing = nearEdges.get(id);
      if (!existing || item.score > existing.score) {
        const [a, b] = refId(self) < refId(other) ? [self, other] : [other, self];
        nearEdges.set(id, { a, b, exact: item.relation === "exact", score: item.score });
      }
    }
  }

  const byRoot = new Map<string, Set<string>>();
  for (const id of refs.keys()) {
    const root = find(parent, id);
    let group = byRoot.get(root);
    if (!group) {
      group = new Set();
      byRoot.set(root, group);
    }
    group.add(id);
  }
  const clusterEdges = new Map<string, { a: SimilarPageRef; b: SimilarPageRef; exact: boolean; score: number }[]>();
  for (const edge of nearEdges.values()) {
    const root = find(parent, refId(edge.a));
    let list = clusterEdges.get(root);
    if (!list) {
      list = [];
      clusterEdges.set(root, list);
    }
    list.push(edge);
  }
  const clusters: SimilarCluster[] = [];
  for (const [root, ids] of byRoot) {
    if (ids.size < 2) continue;
    const pages = [...ids].map((id) => refs.get(id)!).sort((a, b) => a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind));
    const edges = clusterEdges.get(root) ?? [];
    const exact = edges.length > 0 && edges.every((edge) => edge.exact);
    const score = edges.length > 0 ? edges.reduce((sum, edge) => sum + edge.score, 0) / edges.length : 1;
    clusters.push({ relation: exact ? "exact" : "near", score: Math.round(score * 1000) / 1000, pages });
  }
  clusters.sort((a, b) =>
    b.pages.length - a.pages.length
    || Number(b.relation === "exact") - Number(a.relation === "exact")
    || a.pages[0].name.localeCompare(b.pages[0].name));
  const totalClusters = clusters.length;
  const shownClusters = clusters.slice(0, clusterCap);

  const topics = [...topicEdges.values()].sort((a, b) =>
    b.score - a.score
    || a.a.name.localeCompare(b.a.name)
    || a.a.kind.localeCompare(b.a.kind)
    || a.b.name.localeCompare(b.b.name)
    || a.b.kind.localeCompare(b.b.kind));
  const totalTopics = topics.length;
  return {
    clusters: shownClusters,
    more_clusters: Math.max(0, totalClusters - clusterCap),
    topics: topics.slice(0, topicCap),
    more_topics: Math.max(0, totalTopics - topicCap),
  };
}