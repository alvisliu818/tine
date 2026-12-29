/** Device-local ignore list for similar-page relations.
 *
 *  A relation is one unordered pair of page references (kind + case-insensitive
 *  name). Ignoring a pair hides it from the page header rows and from the
 *  whole-graph overview; ignoring a duplicate cluster stores every pair in
 *  that cluster. Entries live per graph root in localStorage, so each graph
 *  keeps its own triage decisions and restoring a pair needs no backend write.
 *  The Rust scan itself is untouched and still caches its full index. */
import { createSignal } from "solid-js";
import { graphMeta } from "./graphSession";
import type { SimilarCluster, SimilarPageRef, SimilarTopicPair } from "./types";

export interface SimilarIgnoredPair {
  key: string;
  a: SimilarPageRef;
  b: SimilarPageRef;
  at: number;
}

const STORAGE_KEY = "tine.similarIgnored";
const MAX_PAIRS_PER_GRAPH = 1000;

const isRef = (value: unknown): value is SimilarPageRef => {
  const v = value as SimilarPageRef | null;
  return !!v && typeof v.name === "string"
    && (v.kind === "page" || v.kind === "journal") && v.name.trim().length > 0;
};

const clean = (ref: SimilarPageRef): SimilarPageRef => ({ name: ref.name.trim(), kind: ref.kind });
const normalizeName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");
const refToken = (ref: SimilarPageRef) => `${ref.kind}\0${normalizeName(ref.name)}`;

/** Canonical unordered key: page names are case-insensitive to Tine's graph. */
export function pairKey(a: SimilarPageRef, b: SimilarPageRef): string {
  return [refToken(a), refToken(b)].sort().join("\u0001");
}

export function sameSimilarPage(a: SimilarPageRef, b: SimilarPageRef): boolean {
  return refToken(a) === refToken(b);
}

const readAll = (): Record<string, SimilarIgnoredPair[]> => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const all: Record<string, SimilarIgnoredPair[]> = {};
    for (const [root, list] of Object.entries(parsed)) {
      if (!Array.isArray(list)) continue;
      const pairs: SimilarIgnoredPair[] = [];
      for (const item of list) {
        if (!isRef(item?.a) || !isRef(item?.b)) continue;
        const a = clean(item.a);
        const b = clean(item.b);
        if (sameSimilarPage(a, b)) continue;
        const key = pairKey(a, b);
        if (pairs.some((existing) => existing.key === key)) continue;
        pairs.push({ key, a, b, at: Number(item.at) || 0 });
      }
      if (pairs.length) all[root] = pairs.slice(-MAX_PAIRS_PER_GRAPH);
    }
    return all;
  } catch {
    return {};
  }
};

const [store, setStore] = createSignal<Record<string, SimilarIgnoredPair[]>>(readAll());
const currentRoot = () => graphMeta()?.root ?? "";

function updateRoot(root: string, pairs: SimilarIgnoredPair[]): void {
  const next = { ...store() };
  if (pairs.length) next[root] = pairs;
  else delete next[root];
  setStore(next);
  try {
    if (Object.keys(next).length) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage full or unavailable: the in-memory list still hides the pairs
    // for this session. The ignore list is a convenience, never graph data.
  }
}

/** The ignored pairs for the currently open graph (reactive on graph switch). */
export function ignoredSimilarPairs(): SimilarIgnoredPair[] {
  return store()[currentRoot()] ?? [];
}

let cachedKeyRoot = "";
let cachedKeyList: SimilarIgnoredPair[] | null = null;
let cachedKeySet: ReadonlySet<string> = new Set();

/** The ignored pair keys for the current graph, cached until the list or graph
 *  changes so matching a page's rows does not scan the list every time. */
export function ignoredSimilarPairKeySet(): ReadonlySet<string> {
  const root = currentRoot();
  const list = store()[root] ?? [];
  if (root !== cachedKeyRoot || list !== cachedKeyList) {
    cachedKeyRoot = root;
    cachedKeyList = list;
    cachedKeySet = new Set(list.map((pair) => pair.key));
  }
  return cachedKeySet;
}

export function isSimilarPairIgnored(a: SimilarPageRef, b: SimilarPageRef): boolean {
  if (sameSimilarPage(a, b)) return false;
  return ignoredSimilarPairKeySet().has(pairKey(a, b));
}

/** Ignore one relation. Returns false when it was already ignored or names the same page. */
export function ignoreSimilarPair(a: SimilarPageRef, b: SimilarPageRef): boolean {
  if (sameSimilarPage(a, b)) return false;
  const key = pairKey(a, b);
  const root = currentRoot();
  const list = store()[root] ?? [];
  if (list.some((pair) => pair.key === key)) return false;
  const left = clean(a);
  const right = clean(b);
  const pair: SimilarIgnoredPair = { key, a: left, b: right, at: Date.now() };
  updateRoot(root, [...list, pair].slice(-MAX_PAIRS_PER_GRAPH));
  return true;
}

/** Ignore every pair in a duplicate cluster; a two-page cluster adds one entry.
 *  Returns the keys that were newly ignored, so a caller can offer one undo. */
export function ignoreSimilarPairs(pages: SimilarPageRef[]): string[] {
  const added: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    for (let j = i + 1; j < pages.length; j++) {
      if (ignoreSimilarPair(pages[i], pages[j])) added.push(pairKey(pages[i], pages[j]));
    }
  }
  return added;
}

export function unignoreSimilarPair(key: string): void {
  const root = currentRoot();
  const list = store()[root] ?? [];
  const kept = list.filter((pair) => pair.key !== key);
  if (kept.length !== list.length) updateRoot(root, kept);
}

/** Restore several pairs in one store/localStorage update (toast undo). */
export function unignoreSimilarPairs(keys: readonly string[]): void {
  if (!keys.length) return;
  const drop = new Set(keys);
  const root = currentRoot();
  const list = store()[root] ?? [];
  const kept = list.filter((pair) => !drop.has(pair.key));
  if (kept.length !== list.length) updateRoot(root, kept);
}

export function unignoreAllSimilarPairs(): void {
  const root = currentRoot();
  if ((store()[root] ?? []).length) updateRoot(root, []);
}

/** Copy the current graph's ignored list so a destructive restore-all can be undone. */
export function snapshotIgnoredSimilarPairs(): SimilarIgnoredPair[] {
  return ignoredSimilarPairs().map((pair) => ({
    key: pair.key,
    a: { ...pair.a },
    b: { ...pair.b },
    at: pair.at,
  }));
}

/** Put back previously ignored entries without duplicating any still-ignored pair. */
export function restoreIgnoredSimilarPairs(pairs: readonly SimilarIgnoredPair[]): void {
  if (!pairs.length) return;
  const root = currentRoot();
  const current = store()[root] ?? [];
  const seen = new Set(current.map((pair) => pair.key));
  const merged = [...current];
  for (const pair of pairs) {
    if (seen.has(pair.key)) continue;
    seen.add(pair.key);
    merged.push({
      key: pair.key,
      a: { ...pair.a },
      b: { ...pair.b },
      at: pair.at,
    });
  }
  merged.sort((left, right) => left.at - right.at);
  updateRoot(root, merged.slice(-MAX_PAIRS_PER_GRAPH));
}

/** Drop entries naming a page that no longer exists after a merge. */
export function forgetSimilarPage(ref: SimilarPageRef): void {
  const root = currentRoot();
  const list = store()[root] ?? [];
  const kept = list.filter((pair) => !sameSimilarPage(pair.a, ref) && !sameSimilarPage(pair.b, ref));
  if (kept.length !== list.length) updateRoot(root, kept);
}

/** Duplicate clusters after removing ignored pair edges; a component with
 *  fewer than two remaining pages disappears, while a larger cluster stays
 *  whole when its remaining links still connect it. */
export function visibleSimilarClusters(clusters: SimilarCluster[], ignoredKeys: ReadonlySet<string>): SimilarCluster[] {
  if (ignoredKeys.size === 0) return clusters;
  const out: SimilarCluster[] = [];
  for (const cluster of clusters) {
    const pages = cluster.pages;
    if (pages.length < 2) continue;
    const adjacency = pages.map(() => [] as number[]);
    for (let i = 0; i < pages.length; i++) {
      for (let j = i + 1; j < pages.length; j++) {
        if (ignoredKeys.has(pairKey(pages[i], pages[j]))) continue;
        adjacency[i].push(j);
        adjacency[j].push(i);
      }
    }
    const seen = pages.map(() => false);
    for (let start = 0; start < pages.length; start++) {
      if (seen[start] || adjacency[start].length === 0) { seen[start] = true; continue; }
      const stack = [start];
      seen[start] = true;
      const component: number[] = [];
      while (stack.length) {
        const i = stack.pop()!;
        component.push(i);
        for (const next of adjacency[i]) {
          if (seen[next]) continue;
          seen[next] = true;
          stack.push(next);
        }
      }
      component.sort((left, right) => left - right);
      if (component.length >= 2) {
        out.push({ relation: cluster.relation, score: cluster.score, pages: component.map((i) => pages[i]) });
      }
    }
  }
  return out;
}

export function visibleSimilarTopics(topics: SimilarTopicPair[], ignoredKeys: ReadonlySet<string>): SimilarTopicPair[] {
  if (ignoredKeys.size === 0) return topics;
  return topics.filter((pair) => !ignoredKeys.has(pairKey(pair.a, pair.b)));
}