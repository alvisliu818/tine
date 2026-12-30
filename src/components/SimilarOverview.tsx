import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { msg, render, t } from "../i18n";
import { backend, isTauri } from "../backend";
import { changed } from "../changeKeys";
import { createGraphResource } from "../graphResource";
import { bindingCurrent, captureBinding } from "../binding";
import { bindingOwner, graphOwner, latestOwner, readOwned, writeOwned, type Owner } from "../owned";
import { readOr } from "../resourceRead";
import { ignoreBlankDuplicates } from "../similarSettings";
import { openPage, openPageTarget } from "../router";
import { removePageTargetAcrossPanes } from "../panes";
import { deletePage, flushAll, pageByName } from "../document";
import { renameOrMergePage, renameOutcomeMessage } from "../graph";
import { allPages, refreshPageIndex } from "../pageIndex";
import { pageIdentityKey } from "../pageIdentity";
import { pushToast } from "../toasts";
import type { BlockDto, PageEntry, PageRead, SimilarPageRef } from "../types";
import { ResourceFailure } from "./ResourceFailure";
import { SimilarCompare, type SimilarComparePair } from "./SimilarCompare";
import { SimilarMerge, type SimilarMergeChoice, type SimilarMergeProgress, type SimilarMergeTarget } from "./SimilarMerge";
import { registerTransientLayer } from "../transientLayers";
import { closeSimilarOverview, similarOverviewOpen, takeSimilarOverviewInitialQuery, takeSimilarOverviewRequest } from "../similarOverviewState";
import {
  forgetSimilarPage, ignoreSimilarPair, ignoreSimilarPairs, ignoredSimilarPairs, pairKey,
  restoreIgnoredSimilarPairs, snapshotIgnoredSimilarPairs, type SimilarIgnoredPair,
  unignoreAllSimilarPairs, unignoreSimilarPair, unignoreSimilarPairs, visibleSimilarClusters, visibleSimilarTopics,
} from "../similarIgnored";
import "./SimilarOverview.css";

const OVERVIEW_PAGE_SIZE = 50;
const MAX_OVERVIEW_LIMIT = 1000;
const IGNORED_ROW_LIMIT = 20;
const TWIN_PAGE_SIZE = 30;
const CLUSTER_PAGE_ROW_LIMIT = 8;
const clusterPagesKey = (cluster: { relation: string; pages: readonly SimilarPageRef[] }) =>
  `${cluster.relation}:${cluster.pages.map((page) => `${page.kind}:${page.name}`).join("\u0001")}`;
const mergeablePages = (pages: readonly SimilarPageRef[]) =>
  pages.length >= 2 && pages.every((page) => page.kind === "page");
const sameRef = (a: SimilarPageRef, b: SimilarPageRef) => a.kind === b.kind && a.name === b.name;

interface TwinGroup {
  key: string;
  name: string;
  files: PageEntry[];
}

interface TwinRead {
  loading: boolean;
  error: string | null;
  pages: Record<string, PageRead | null>;
  signatures: Record<string, string>;
  blockCounts: Record<string, number>;
}

function pageBlockCount(blocks: readonly BlockDto[]): number {
  return blocks.reduce((total, block) => total + 1 + pageBlockCount(block.children), 0);
}

function pageTextSignature(page: PageRead): string {
  const lines: string[] = [];
  const walk = (blocks: readonly BlockDto[]) => {
    for (const block of blocks) {
      const raw = block.raw.trim();
      if (raw) lines.push(raw);
      walk(block.children);
    }
  };
  walk(page.blocks);
  return lines.join("\n");
}

function pageSnippetFromSignature(signature: string): string {
  let first = "";
  let second = "";
  let found = 0;
  let lineStart = 0;
  for (let index = 0; index <= signature.length && found < 2; index++) {
    if (index < signature.length && signature.charCodeAt(index) !== 10) continue;
    if (index > lineStart) {
      const line = signature.slice(lineStart, index);
      if (found === 0) first = line;
      else second = line;
      found++;
    }
    lineStart = index + 1;
  }
  if (found === 0) return "";
  return (found === 1 ? first : `${first} / ${second}`).slice(0, 160);
}


/** Whole-graph "Find similar pages" dialog: duplicate clusters (exact/near)
 *  and topic-only pairs. Every row can open a page; clusters and pairs can open
 *  the read-only block comparison, and on desktop the merge panel. Merge writes
 *  only after the panel's explicit confirmation, through the existing page
 *  merge transaction. Native-only (`similarOverview` is absent in published
 *  exports, and the command palette entry hides there). The host caches the
 *  scan index per graph revision, so opening the dialog after the first change
 *  rebuilds it once. */
export function SimilarOverview(): JSX.Element {
  return <Show when={similarOverviewOpen()}><OverviewDialog /></Show>;
}

function OverviewDialog(): JSX.Element {
  const owners = {};
  const initialQuery = takeSimilarOverviewInitialQuery();
  const requestedPair = takeSimilarOverviewRequest();
  const [skipOverview, setSkipOverview] = createSignal(!!requestedPair);
  const [clusterLimit, setClusterLimit] = createSignal(OVERVIEW_PAGE_SIZE);
  const [topicLimit, setTopicLimit] = createSignal(OVERVIEW_PAGE_SIZE);
  const [twinProgress, setTwinProgress] = createSignal<SimilarMergeProgress | null>(null);
  const [merging, setMerging] = createSignal(false);
  const [batchMerging, setBatchMerging] = createSignal(false);
  const [cleaning, setCleaning] = createSignal(false);
  const [overviewRefresh, setOverviewRefresh] = createSignal(0);
  const mergingBusy = () => merging() || batchMerging() || cleaning() || twinProgress() !== null;
  // Batch merges publish after every page; hold the overview key steady until
  // the batch settles so one scan/refetch runs at the end instead of per page.
  let settledPublication: string | undefined;
  const overviewPublication = createMemo(() => {
    const refresh = overviewRefresh();
    const current = changed("publication");
    if (mergingBusy()) return settledPublication ?? current;
    settledPublication = `${current}\0${refresh}`;
    return settledPublication;
  });
  const [answer, { refetch }] = createGraphResource(
    () => !!backend().similarOverview
      && !skipOverview()
      && `${overviewPublication()}\0${clusterLimit()}\0${topicLimit()}\0${ignoreBlankDuplicates() ? 1 : 0}`,
    async () => {
      const client = backend();
      if (!client.similarOverview) return undefined;
      const owner = latestOwner(owners, "similar-overview", graphOwner());
      const fetchOverview = client.similarOverview.bind(client);
      const result = await readOwned(owner, fetchOverview({
        maxClusters: clusterLimit(),
        maxTopics: topicLimit(),
        ignoreBlank: ignoreBlankDuplicates(),
      }));
      return result.kind === "stale" ? undefined : result.value;
    },
  );
  const overview = createMemo(() => readOr(answer, undefined, "similar overview"));
  const ignored = createMemo(() => ignoredSimilarPairs());
  const ignoredKeys = createMemo(() => new Set(ignored().map((pair) => pair.key)));
  const clusters = createMemo(() => visibleSimilarClusters(overview()?.clusters ?? [], ignoredKeys()));
  const topics = createMemo(() => visibleSimilarTopics(overview()?.topics ?? [], ignoredKeys()));
  const [relationFilter, setRelationFilter] = createSignal<"all" | "exact" | "near" | "topic" | "twin">("all");
  const [mergeableOnly, setMergeableOnly] = createSignal(false);
  const [sortOrder, setSortOrder] = createSignal<"default" | "score" | "pages" | "name">("default");
  const [query, setQuery] = createSignal(initialQuery ?? "");
  const [ignoredExpanded, setIgnoredExpanded] = createSignal(false);
  const [ignoredQuery, setIgnoredQuery] = createSignal("");
  const [expandedClusterPages, setExpandedClusterPages] = createSignal<Record<string, boolean>>({});
  const isClusterPagesExpanded = (cluster: { relation: string; pages: readonly SimilarPageRef[] }) =>
    !!expandedClusterPages()[clusterPagesKey(cluster)];
  const toggleClusterPages = (cluster: { relation: string; pages: readonly SimilarPageRef[] }) => {
    const key = clusterPagesKey(cluster);
    setExpandedClusterPages((current) => ({ ...current, [key]: !current[key] }));
  };
  const normalizedQuery = createMemo(() => query().trim().toLowerCase());
  const normalizedIgnoredQuery = createMemo(() => ignoredQuery().trim().toLowerCase());
  const ignoredSearch = createMemo(() => new Map(ignored().map((pair) => [pair, [pair.a.name.toLowerCase(), pair.b.name.toLowerCase()]] as const)));
  const filteredIgnored = createMemo(() => {
    const needle = normalizedIgnoredQuery();
    if (!needle) return ignored();
    const search = ignoredSearch();
    return ignored().filter((pair) => search.get(pair)?.some((name) => name.includes(needle)) ?? false);
  });
  const shownIgnored = createMemo(() => {
    const rows = filteredIgnored();
    return ignoredExpanded() ? rows : rows.slice(0, IGNORED_ROW_LIMIT);
  });
  const filtering = () => relationFilter() !== "all" || mergeableOnly() || normalizedQuery().length > 0;
  const twinGroups = createMemo<TwinGroup[]>(() => {
    const pages = allPages();
    if (!pages) return [];
    const byKey = new Map<string, PageEntry[]>();
    const seenPaths = new Set<string>();
    for (const page of pages) {
      if (page.kind !== "page" || !page.path || seenPaths.has(page.path)) continue;
      seenPaths.add(page.path);
      const key = pageIdentityKey(page.name);
      const bucket = byKey.get(key);
      if (bucket) bucket.push(page);
      else byKey.set(key, [page]);
    }
    const groups: TwinGroup[] = [];
    for (const [key, files] of byKey) {
      if (files.length <= 1) continue;
      files.sort((a, b) => a.path.localeCompare(b.path));
      groups.push({ key, name: files[0].name, files });
    }
    groups.sort((a, b) => a.name.localeCompare(b.name));
    return groups;
  });
  const [twinLimit, setTwinLimit] = createSignal(TWIN_PAGE_SIZE);
  const [twinExpanded, setTwinExpanded] = createSignal<string | null>(null);
  const [twinReads, setTwinReads] = createSignal<Record<string, TwinRead>>({});
  const twinSearch = createMemo(() => new Map(twinGroups().map((group) => [group, {
    name: group.name.toLowerCase(),
    paths: group.files.map((file) => file.path.toLowerCase()),
  }] as const)));
  const shownTwinGroups = createMemo(() => {
    const needle = normalizedQuery();
    if (!needle) return twinGroups();
    const search = twinSearch();
    return twinGroups().filter((group) => {
      const meta = search.get(group);
      return !!meta && (meta.name.includes(needle) || meta.paths.some((path) => path.includes(needle)));
    });
  });
  const clusterSearch = createMemo(() => new Map(clusters().map((cluster) => [cluster, cluster.pages.map((page) => page.name.toLowerCase())] as const)));
  const matchedClusters = createMemo(() => {
    const needle = normalizedQuery();
    const onlyMergeable = mergeableOnly();
    const pool = clusters();
    if (!needle) {
      return onlyMergeable ? pool.filter((cluster) => mergeablePages(cluster.pages)) : pool;
    }
    const search = clusterSearch();
    return pool.filter((cluster) => {
      if (onlyMergeable && !mergeablePages(cluster.pages)) return false;
      return search.get(cluster)?.some((name) => name.includes(needle)) ?? false;
    });
  });
  const topicSearch = createMemo(() => new Map(topics().map((pair) => [pair, [pair.a.name.toLowerCase(), pair.b.name.toLowerCase()]] as const)));
  const matchedTopics = createMemo(() => {
    const needle = normalizedQuery();
    const onlyMergeable = mergeableOnly();
    const pool = topics();
    if (!needle) {
      return onlyMergeable ? pool.filter((pair) => mergeablePages([pair.a, pair.b])) : pool;
    }
    const search = topicSearch();
    return pool.filter((pair) => {
      if (onlyMergeable && !mergeablePages([pair.a, pair.b])) return false;
      const names = search.get(pair);
      return !!names && names.some((name) => name.includes(needle));
    });
  });
  const clusterCounts = createMemo(() => {
    let exact = 0;
    let near = 0;
    for (const cluster of matchedClusters()) {
      if (cluster.relation === "exact") exact++;
      else if (cluster.relation === "near") near++;
    }
    return { exact, near };
  });
  const filterOptions = [
    { id: "all", i18nKey: "similar-overview-filter-all", count: () => matchedClusters().length + matchedTopics().length },
    { id: "exact", i18nKey: "similar-overview-filter-exact", count: () => clusterCounts().exact },
    { id: "near", i18nKey: "similar-overview-filter-near", count: () => clusterCounts().near },
    { id: "topic", i18nKey: "similar-overview-filter-topic", count: () => matchedTopics().length },
    { id: "twin", i18nKey: "similar-overview-filter-twin", count: () => shownTwinGroups().length },
  ] as const;
  const unloadedRelevantCount = () => {
    const data = overview();
    if (!data) return 0;
    const relation = relationFilter();
    if (relation === "twin") return 0;
    if (relation === "topic") return data.more_topics;
    if (relation === "exact" || relation === "near") return data.more_clusters;
    return data.more_clusters + data.more_topics;
  };
  const canLoadMoreRelevant = () => {
    const data = overview();
    if (!data) return false;
    const relation = relationFilter();
    if (relation === "twin") return false;
    if (relation === "topic") return data.more_topics > 0 && topicLimit() < MAX_OVERVIEW_LIMIT;
    if (relation === "exact" || relation === "near") return data.more_clusters > 0 && clusterLimit() < MAX_OVERVIEW_LIMIT;
    return (data.more_clusters > 0 && clusterLimit() < MAX_OVERVIEW_LIMIT)
      || (data.more_topics > 0 && topicLimit() < MAX_OVERVIEW_LIMIT);
  };
  const clearFilters = () => {
    setQuery("");
    setRelationFilter("all");
    setMergeableOnly(false);
    setTwinLimit(TWIN_PAGE_SIZE);
  };
  const visibleTwinGroups = createMemo(() => shownTwinGroups().slice(0, twinLimit()));
  const twinEquality = (group: TwinGroup): "same" | "different" | null => {
    const read = twinReads()[group.key];
    if (!read || read.loading) return null;
    const signatures = group.files.map((file) => read.signatures[file.path]);
    if (signatures.some((signature) => signature === undefined)) return null;
    return signatures.every((signature) => signature === signatures[0]) ? "same" : "different";
  };
  const sortedClusters = createMemo(() => {
    const relation = relationFilter();
    if (relation === "topic" || relation === "twin") return [];
    const pool = clusters().filter((cluster) =>
      (relation === "all" || cluster.relation === relation)
      && (!mergeableOnly() || mergeablePages(cluster.pages)));
    const sort = sortOrder();
    if (sort === "default") return pool;
    const keyed = pool.map((cluster) => ({ cluster, key: cluster.pages[0]?.name ?? "" }));
    keyed.sort((left, right) => {
      if (sort === "score") {
        return right.cluster.score - left.cluster.score
          || right.cluster.pages.length - left.cluster.pages.length
          || left.key.localeCompare(right.key);
      }
      if (sort === "pages") {
        return right.cluster.pages.length - left.cluster.pages.length
          || right.cluster.score - left.cluster.score
          || left.key.localeCompare(right.key);
      }
      return left.key.localeCompare(right.key) || right.cluster.score - left.cluster.score;
    });
    return keyed.map((entry) => entry.cluster);
  });
  const shownClusters = createMemo(() => {
    const sorted = sortedClusters();
    const needle = normalizedQuery();
    if (!needle) return sorted;
    const search = clusterSearch();
    return sorted.filter((cluster) => search.get(cluster)?.some((name) => name.includes(needle)) ?? false);
  });
  const sortedTopics = createMemo(() => {
    const relation = relationFilter();
    if (relation === "exact" || relation === "near" || relation === "twin") return [];
    const pool = topics().filter((pair) => !mergeableOnly() || mergeablePages([pair.a, pair.b]));
    const sort = sortOrder();
    if (sort === "default" || sort === "pages") return pool;
    const keyed = pool.map((pair) => ({ pair, aName: pair.a.name, bName: pair.b.name }));
    keyed.sort((left, right) => {
      if (sort === "score") {
        return right.pair.score - left.pair.score
          || left.aName.localeCompare(right.aName)
          || left.bName.localeCompare(right.bName);
      }
      return left.aName.localeCompare(right.aName)
        || left.bName.localeCompare(right.bName)
        || right.pair.score - left.pair.score;
    });
    return keyed.map((entry) => entry.pair);
  });
  const shownTopics = createMemo(() => {
    const sorted = sortedTopics();
    const needle = normalizedQuery();
    if (!needle) return sorted;
    const search = topicSearch();
    return sorted.filter((pair) => search.get(pair)?.some((name) => name.includes(needle)) ?? false);
  });
  const [compare, setCompare] = createSignal<{ pair: SimilarComparePair; candidates: SimilarPageRef[] } | null>(null);
  const ignorePair = (a: SimilarPageRef, b: SimilarPageRef) => {
    const key = pairKey(a, b);
    if (!ignoreSimilarPair(a, b)) return;
    pushToast(t("page-ui-similar-ignore-toast", { name: b.name }), "info", {
      action: { label: t("toasts-undo"), run: () => unignoreSimilarPair(key) },
    });
  };
  const ignoreCluster = (pages: SimilarPageRef[]) => {
    const keys = ignoreSimilarPairs(pages);
    if (!keys.length) return;
    pushToast(t("page-ui-similar-ignore-cluster-toast", { count: keys.length }), "info", {
      action: { label: t("toasts-undo"), run: () => unignoreSimilarPairs(keys) },
    });
  };
  const ignoreFiltered = () => {
    const shownClustersSnapshot = shownClusters();
    const shownTopicsSnapshot = shownTopics();
    const keys: string[] = [];
    for (const cluster of shownClustersSnapshot) keys.push(...ignoreSimilarPairs(cluster.pages));
    for (const pair of shownTopicsSnapshot) {
      if (ignoreSimilarPair(pair.a, pair.b)) keys.push(pairKey(pair.a, pair.b));
    }
    const unique = [...new Set(keys)];
    if (unique.length === 0) return;
    pushToast(t("page-ui-similar-ignore-cluster-toast", { count: unique.length }), "info", {
      action: { label: t("toasts-undo"), run: () => unignoreSimilarPairs(unique) },
    });
  };
  const restoreAllIgnored = () => {
    const snapshot = snapshotIgnoredSimilarPairs();
    if (snapshot.length === 0) return;
    const count = snapshot.length;
    unignoreAllSimilarPairs();
    setIgnoredExpanded(false);
    setIgnoredQuery("");
    pushToast(t("similar-overview-restored-all-toast", { count }), "info", {
      action: { label: t("toasts-undo"), run: () => restoreIgnoredSimilarPairs(snapshot) },
    });
  };
  const restoreShownIgnored = () => {
    const snapshot = filteredIgnored().map((pair) => ({
      key: pair.key,
      a: { ...pair.a },
      b: { ...pair.b },
      at: pair.at,
    }));
    if (snapshot.length === 0) return;
    const count = snapshot.length;
    unignoreSimilarPairs(snapshot.map((pair) => pair.key));
    setIgnoredExpanded(false);
    setIgnoredQuery("");
    pushToast(t("similar-overview-restored-all-toast", { count }), "info", {
      action: { label: t("toasts-undo"), run: () => restoreIgnoredSimilarPairs(snapshot) },
    });
  };
  const restoreIgnoredOne = (pair: SimilarIgnoredPair) => {
    const snapshot = [{ key: pair.key, a: { ...pair.a }, b: { ...pair.b }, at: pair.at }];
    unignoreSimilarPair(pair.key);
    pushToast(t("similar-overview-restored-one-toast", { a: pair.a.name, b: pair.b.name }), "info", {
      action: { label: t("toasts-undo"), run: () => restoreIgnoredSimilarPairs(snapshot) },
    });
  };
  const [merge, setMerge] = createSignal<{ choice: SimilarMergeChoice; candidates: SimilarPageRef[] } | null>(null);
  const [mergeError, setMergeError] = createSignal<string | null>(null);
  const [mergeProgress, setMergeProgress] = createSignal<SimilarMergeProgress | null>(null);
  const [batchProgress, setBatchProgress] = createSignal<SimilarMergeProgress | null>(null);
  const [batchCancelRequested, setBatchCancelRequested] = createSignal(false);
  const [cleanProgress, setCleanProgress] = createSignal<SimilarMergeProgress | null>(null);
  const mergeableShownClusters = createMemo(() => {
    if (!isTauri()) return [];
    return shownClusters().filter((cluster) =>
      cluster.pages.length >= 2 && cluster.pages.every((page) => page.kind === "page"));
  });
  /** Exact clusters of ordinary pages whose extra copies could be cleaned
   * directly (still guarded per copy by page backlinks and the guarded delete). */
  const cleanableShownClusters = createMemo(() => {
    if (!isTauri()) return [];
    return shownClusters()
      .filter((cluster) =>
        cluster.relation === "exact"
        && cluster.pages.length >= 2
        && cluster.pages.every((page) => page.kind === "page"))
      .map((cluster) => ({ keep: cluster.pages[0], sources: cluster.pages.slice(1) }));
  });
  const cleanableCopyCount = createMemo(() => cleanableShownClusters().reduce((sum, group) => sum + group.sources.length, 0));
  const compareCluster = (pages: SimilarPageRef[]) => {
    if (pages.length < 2) return;
    setCompare({ pair: { a: pages[0], b: pages[1] }, candidates: pages });
  };
  const openMerge = (pages: SimilarPageRef[]) => {
    if (pages.length < 2 || mergingBusy()) return;
    setMergeError(null);
    setMerging(false);
    setMergeProgress(null);
    setMerge({ choice: { keep: pages[0], source: pages[1] }, candidates: pages });
  };
  const backToOverview = () => {
    if (mergingBusy()) return;
    setCompare(null);
    setMerge(null);
    setMergeError(null);
    setMergeProgress(null);
    setSkipOverview(false);
  };
  let root!: HTMLDivElement;
  const dismiss = () => {
    if (!mergingBusy()) closeSimilarOverview();
  };
  const open = (page: SimilarPageRef) => {
    closeSimilarOverview();
    openPage(page.name, page.kind);
  };
  const openTwinFile = (file: PageEntry) => {
    closeSimilarOverview();
    openPageTarget({ name: file.name, pageKind: file.kind, path: file.path });
  };
  const loadTwinReads = async (key: string, files: PageEntry[]) => {
    const binding = captureBinding();
    const owner = bindingOwner();
    if (!owner) return;
    setTwinReads((previous) => ({
      ...previous,
      [key]: {
        loading: true,
        error: null,
        pages: previous[key]?.pages ?? {},
        signatures: previous[key]?.signatures ?? {},
        blockCounts: previous[key]?.blockCounts ?? {},
      },
    }));
    const pages: Record<string, PageRead | null> = {};
    let error: string | null = null;
    const results = await Promise.all(files.map(async (file) => {
      if (!bindingCurrent(binding)) return { path: file.path, page: null, stale: true, error: null };
      try {
        const read = await readOwned(owner, backend().getPageByPath(file.path));
        if (read.kind === "stale") return { path: file.path, page: null, stale: true, error: null };
        return { path: file.path, page: read.value, stale: false, error: null };
      } catch (failure) {
        return { path: file.path, page: null, stale: false, error: String(failure) };
      }
    }));
    if (!bindingCurrent(binding)) return;
    for (const result of results) {
      if (result.stale) return;
      pages[result.path] = result.page;
      if (result.error && !error) error = result.error;
    }
    if (!bindingCurrent(binding)) return;
    const signatures: Record<string, string> = {};
    const blockCounts: Record<string, number> = {};
    for (const [path, page] of Object.entries(pages)) {
      if (!page) continue;
      signatures[path] = pageTextSignature(page);
      blockCounts[path] = pageBlockCount(page.blocks);
    }
    setTwinReads((previous) => ({
      ...previous,
      [key]: { loading: false, error, pages, signatures, blockCounts },
    }));
  };
  const toggleTwinPreview = (group: TwinGroup) => {
    if (twinExpanded() === group.key) {
      setTwinExpanded(null);
      return;
    }
    setTwinExpanded(group.key);
    if (!twinReads()[group.key] || twinReads()[group.key].error) void loadTwinReads(group.key, group.files);
  };
  /** Keep one file of a same-name group and move the other twins to the
   * recoverable trash. Reads every file at its current revision first, warns in
   * the confirmation when contents differ, and deletes each twin through the
   * guarded exact-file path at the revision the user just saw. */
  const keepTwinFile = async (group: TwinGroup, keep: PageEntry) => {
    if (mergingBusy()) return;
    if (!backend().pageDeleteUnloadedFile) {
      pushToast(t("similar-overview-twins-unsupported"), "error");
      return;
    }
    const binding = captureBinding();
    const owner = bindingOwner();
    if (!owner) return;
    setTwinProgress({ done: 0, total: Math.max(0, group.files.length - 1), current: keep.name });
    try {
      if (!(await flushAll())) {
        if (bindingCurrent(binding)) pushToast(t("similar-overview-twins-flush-failed"), "error");
        return;
      }
      if (!bindingCurrent(binding) || !owner || !similarOverviewOpen()) return;
      const fresh = new Map<string, PageRead>();
      const reads = await Promise.all(group.files.map(async (file) => {
        if (!bindingCurrent(binding)) return { path: file.path, page: null, stale: true };
        try {
          const read = await readOwned(owner, backend().getPageByPath(file.path));
          if (read.kind === "stale") return { path: file.path, page: null, stale: true };
          return { path: file.path, page: read.value, stale: false };
        } catch {
          // A vanished or unreadable twin cannot be deleted by revision; skip it.
          return { path: file.path, page: null, stale: false };
        }
      }));
      if (!bindingCurrent(binding) || !owner) return;
      for (const result of reads) {
        if (result.stale) return;
        if (result.page) fresh.set(result.path, result.page);
      }
      if (!bindingCurrent(binding) || !owner || !similarOverviewOpen()) return;
      const keptPage = fresh.get(keep.path);
      if (!keptPage) {
        pushToast(t("similar-overview-twins-missing", { path: keep.path }), "error");
        return;
      }
      const targets = group.files
        .filter((file) => file.path !== keep.path && fresh.has(file.path))
        .map((file) => ({ file, page: fresh.get(file.path)! }));
      if (targets.length === 0) {
        pushToast(t("similar-overview-twins-none"), "info");
        return;
      }
      const keptSignature = pageTextSignature(keptPage);
      const allSame = targets.every((target) => pageTextSignature(target.page) === keptSignature);
      const confirmed = await readOwned(owner, backend().confirm(
        t(allSame ? "similar-overview-twins-keep-confirm-same" : "similar-overview-twins-keep-confirm-different", {
          keep: keep.path,
          count: String(targets.length),
        }),
        { okLabel: t("similar-overview-twins-keep-ok"), cancelLabel: t("confirm-cancel") },
      ));
      if (confirmed.kind === "stale" || !confirmed.value || !bindingCurrent(binding)) return;
      let deleted = 0;
      let failed: { path: string; reason: string } | null = null;
      for (let index = 0; index < targets.length; index++) {
        if (!bindingCurrent(binding) || !owner || !similarOverviewOpen()) break;
        const target = targets[index];
        setTwinProgress({ done: index, total: targets.length, current: target.file.path });
        let ok = false;
        let reason = "";
        try {
          const loaded = pageByName(target.file.name);
          if (loaded?.id === target.file.path) {
            ok = await deletePage(
              target.file.name,
              target.file.kind,
              target.file.path,
              () => removePageTargetAcrossPanes({ name: target.file.name, pageKind: target.file.kind, path: target.file.path }, "file"),
              (failure) => { reason = render(failure); },
              true,
            );
          } else {
            const rev = target.page.rev ?? "";
            if (!rev) {
              reason = render(msg("delete-reason-refused"));
            } else {
              const result = await writeOwned(owner, backend().pageDeleteUnloadedFile!(target.file.path, rev));
              if (result.kind === "stale") return;
              ok = result.value === "applied";
              if (!ok) reason = result.value;
            }
          }
        } catch (failure) {
          reason = String(failure);
        }
        if (!ok) {
          failed = { path: target.file.path, reason: reason || render(msg("delete-reason-refused")) };
          break;
        }
        deleted++;
      }
      await refreshPageIndex();
      if (deleted > 0) {
        setTwinExpanded(null);
        setTwinReads((previous) => {
          const next = { ...previous };
          delete next[group.key];
          return next;
        });
        pushToast(t("similar-overview-twins-done", { count: String(deleted), keep: keep.path }), "success");
      }
      if (failed) {
        pushToast(t("similar-overview-twins-failed", { path: failed.path, reason: failed.reason }), "error");
      } else if (deleted === 0 && bindingCurrent(binding)) {
        pushToast(t("similar-overview-twins-none"), "info");
      }
    } finally {
      setTwinProgress(null);
    }
  };
  const performMerge = async (target: SimilarMergeTarget) => {
    const keep = target.choice.keep;
    const source = target.choice.source;
    setMerging(true);
    setMergeError(null);
    setMergeProgress(null);
    let navigated = false;
    let refreshAfter = false;
    const snapshotOwner = bindingOwner();
    let snapshotPagePaths: string[] | undefined;
    if (snapshotOwner && target.sourcePath) {
      try {
        const keepRead = await readOwned(snapshotOwner, backend().getPage(keep.name, keep.kind));
        const keepPath = keepRead.kind === "current" ? keepRead.value?.id : undefined;
        if (keepPath && keepRead.kind === "current") {
          snapshotPagePaths = [keepPath, target.sourcePath];
        }
      } catch {
        // Fall back to the full-graph snapshot below.
      }
    }
    let snapshotId = snapshotOwner ? await snapshotBeforeMerge(snapshotOwner, snapshotPagePaths) : null;
    const rollback = async (): Promise<boolean> => {
      if (!snapshotId || !snapshotOwner) return false;
      const restored = await restoreMerge(snapshotOwner, snapshotId);
      const id = snapshotId;
      snapshotId = null;
      if (restored) {
        refreshAfter = true;
        pushToast(t("similar-merge-all-rolled-back"), "info");
      } else {
        await discardMergeSnapshot(snapshotOwner, id);
      }
      return restored;
    };
    const finishSnapshot = async () => {
      const id = snapshotId;
      snapshotId = null;
      if (id && snapshotOwner) await discardMergeSnapshot(snapshotOwner, id);
    };
    try {
      const outcome = await renameOrMergePage(
        source.name,
        keep.name,
        { name: source.name, pageKind: source.kind, path: target.sourcePath },
        (owner) => {
          if (!owner()) return;
          navigated = true;
          closeSimilarOverview();
          openPage(keep.name, keep.kind);
        },
        undefined,
        true,
      );
      if (outcome === "cancelled") {
        await finishSnapshot();
        if (!navigated) {
          if (refreshAfter) setOverviewRefresh((value) => value + 1);
          setMerging(false);
        }
        return;
      }
      const message = renameOutcomeMessage(outcome, source.name, keep.name);
      if (message) {
        await rollback();
        pushToast(message, "error");
        if (!navigated) {
          if (refreshAfter) setOverviewRefresh((value) => value + 1);
          setMerging(false);
        }
        return;
      }
      if (outcome === "merged" || outcome === "renamed") {
        await finishSnapshot();
        forgetSimilarPage(source);
        if (!navigated) {
          closeSimilarOverview();
          openPage(keep.name, keep.kind);
        }
        pushToast(t("similar-merge-done", { source: source.name, keep: keep.name }), "success");
        return;
      }
      if (!navigated) setMerging(false);
      await finishSnapshot();
      if (!navigated) {
        if (refreshAfter) setOverviewRefresh((value) => value + 1);
        setMerging(false);
      }
    } catch (error) {
      await rollback();
      if (!navigated) {
        if (refreshAfter) setOverviewRefresh((value) => value + 1);
        setMerging(false);
        setMergeError(t("similar-merge-failed", { error: String(error) }));
      }
    }
  };
  const snapshotBeforeMerge = async (owner: Owner, pagePaths?: string[]): Promise<string | null> => {
    const create = backend().createMergeSnapshot;
    if (typeof create !== "function") return null;
    try {
      const result = await readOwned(owner, create.call(backend(), [], pagePaths));
      return result.kind === "current" ? result.value : null;
    } catch {
      return null;
    }
  };
  const restoreMerge = async (owner: Owner, id: string | null): Promise<boolean> => {
    const restore = backend().restoreMergeSnapshot;
    if (!id || typeof restore !== "function") return false;
    try {
      const result = await readOwned(owner, restore.call(backend(), id));
      return result.kind === "current";
    } catch {
      return false;
    }
  };
  const discardMergeSnapshot = async (owner: Owner, id: string | null): Promise<void> => {
    const discard = backend().discardMergeSnapshot;
    if (!id || typeof discard !== "function") return;
    try { await readOwned(owner, discard.call(backend(), id)); } catch { /* best-effort cleanup */ }
  };
  const performMergeAll = async (choice: SimilarMergeChoice, candidates: SimilarPageRef[]) => {
    if (merging()) return;
    const keep = choice.keep;
    const sources = candidates.filter((candidate) => !sameRef(candidate, keep));
    const total = sources.length;
    if (total === 0) return;
    let owner: Owner = bindingOwner();
    if (!owner()) return;
    setMerging(true);
    setMergeError(null);
    setMergeProgress({ done: 0, total, current: sources[0].name });
    let merged = 0;
    let failure: string | null = null;
    let failureSource = "";
    let failureReason = "";
    const fail = (source: string, reason: string) => {
      failureSource = source;
      failureReason = reason;
      failure = t("similar-merge-all-failed", { source, error: reason });
    };
    const snapshotId = await snapshotBeforeMerge(owner);
    try {
      for (let index = 0; index < sources.length; index++) {
        const source = sources[index];
        if (!owner()) return;
        setMergeProgress({ done: index, total, current: source.name });
        let sourcePath: string;
        try {
          const read = await readOwned(owner, backend().getPage(source.name, source.kind));
          if (read.kind === "stale" || !owner()) return;
          if (!read.value) {
            fail(source.name, t("similar-merge-missing"));
            break;
          }
          sourcePath = read.value.id;
        } catch (error) {
          fail(source.name, String(error));
          break;
        }
        let outcome: Awaited<ReturnType<typeof renameOrMergePage>>;
        let refreshed: Owner | null = null;
        try {
          outcome = await renameOrMergePage(
            source.name,
            keep.name,
            { name: source.name, pageKind: source.kind, path: sourcePath },
            (nextOwner) => { refreshed = nextOwner; },
            undefined,
            true,
          );
        } catch (error) {
          fail(source.name, String(error));
          break;
        }
        if (refreshed) owner = refreshed;
        if (outcome === "cancelled") break;
        const message = renameOutcomeMessage(outcome, source.name, keep.name);
        if (message) {
          fail(source.name, render(message));
          break;
        }
        if (outcome !== "merged" && outcome !== "renamed") break;
        forgetSimilarPage(source);
        merged++;
        setMergeProgress({ done: merged, total, current: source.name });
      }
      if (!owner()) return;
      let rolledBack = false;
      if (failure && snapshotId) {
        rolledBack = await restoreMerge(owner, snapshotId);
        if (rolledBack && owner()) {
          merged = 0;
          pushToast(t("similar-merge-all-rolled-back"), "info");
        }
      }
      if (snapshotId && !rolledBack) await discardMergeSnapshot(owner, snapshotId);
      if (!owner()) return;
      if (failure) setMergeError(failure);
      if (merged > 0) {
        closeSimilarOverview();
        openPage(keep.name, keep.kind);
        pushToast(t("similar-merge-all-done", { count: merged, keep: keep.name }), "success");
        if (failure) pushToast(t("similar-merge-all-failed", { source: failureSource, error: failureReason }), "error");
      }
    } finally {
      setMerging(false);
      setMergeProgress(null);
    }
  };

  const mergeShownClusters = async () => {
    if (mergingBusy()) return;
    const groups = mergeableShownClusters().map((cluster) => ({
      keep: cluster.pages[0],
      sources: cluster.pages.slice(1),
    }));
    const total = groups.reduce((sum, group) => sum + group.sources.length, 0);
    if (total === 0) return;
    const binding = captureBinding();
    const firstOwner = bindingOwner();
    if (!firstOwner) return;
    const confirmed = await readOwned(firstOwner, backend().confirm(
      t("similar-overview-merge-shown-confirm", { groups: groups.length, pages: total }),
      { okLabel: t("similar-overview-merge-shown-ok"), cancelLabel: t("confirm-cancel") },
    ));
    if (confirmed.kind === "stale" || !confirmed.value || !bindingCurrent(binding) || !similarOverviewOpen()) return;
    let owner: Owner = bindingOwner();
    if (!owner) return;
    setBatchMerging(true);
    setBatchCancelRequested(false);
    setBatchProgress({ done: 0, total, current: groups[0].sources[0].name });
    let merged = 0;
    let cancelledByUser = false;
    let failureSource = "";
    let failureReason = "";
    let refreshAfter = false;
    const fail = (source: SimilarPageRef, reason: string) => {
      if (failureReason) return;
      failureSource = source.name;
      failureReason = reason;
    };
    const snapshotId = await snapshotBeforeMerge(owner);
    try {
      outer: for (const group of groups) {
        for (const source of group.sources) {
          if (batchCancelRequested()) {
            cancelledByUser = true;
            break outer;
          }
          if (!owner || !bindingCurrent(binding)) return;
          setBatchProgress({ done: merged, total, current: source.name });
          let sourcePath: string;
          try {
            const read = await readOwned(owner, backend().getPage(source.name, source.kind));
            if (read.kind === "stale" || !owner) return;
            if (!read.value) {
              fail(source, t("similar-merge-missing"));
              continue;
            }
            sourcePath = read.value.id;
          } catch (error) {
            fail(source, String(error));
            continue;
          }
          let outcome: Awaited<ReturnType<typeof renameOrMergePage>>;
          let refreshed: Owner | null = null;
          try {
            outcome = await renameOrMergePage(
              source.name,
              group.keep.name,
              { name: source.name, pageKind: source.kind, path: sourcePath },
              (nextOwner) => { refreshed = nextOwner; },
              undefined,
              true,
            );
          } catch (error) {
            if (refreshed) owner = refreshed;
            fail(source, String(error));
            continue;
          }
          if (refreshed) owner = refreshed;
          if (outcome === "cancelled") {
            break outer;
          }
          const message = renameOutcomeMessage(outcome, source.name, group.keep.name);
          if (message) {
            fail(source, render(message));
            continue;
          }
          if (outcome !== "merged" && outcome !== "renamed") continue;
          forgetSimilarPage(source);
          merged++;
          setBatchProgress({ done: merged, total, current: source.name });
        }
      }
      if (!owner || !bindingCurrent(binding)) return;
      let rolledBack = false;
      if (failureReason && !cancelledByUser && snapshotId) {
        rolledBack = await restoreMerge(owner, snapshotId);
        if (rolledBack && bindingCurrent(binding)) {
          merged = 0;
          refreshAfter = true;
          pushToast(t("similar-merge-all-rolled-back"), "info");
        }
      }
      if (snapshotId && !rolledBack) await discardMergeSnapshot(owner, snapshotId);
      if (!owner || !bindingCurrent(binding)) return;
      if (cancelledByUser) {
        refreshAfter = true;
        pushToast(t("similar-overview-batch-cancelled", { count: String(merged) }), "info");
      }
      if (merged > 0) {
        pushToast(t("similar-overview-merge-shown-done", { count: merged }), "success");
      }
      if (failureReason) {
        pushToast(t("similar-merge-all-failed", { source: failureSource, error: failureReason }), "error");
      }
    } finally {
      if (refreshAfter) setOverviewRefresh((value) => value + 1);
      setBatchMerging(false);
      setBatchProgress(null);
    }
  };

  /** Move exact duplicate copies straight to the recoverable trash while keeping
   * each group's first page — no body blocks are appended. Only copies with no
   * page backlinks are eligible: a referenced copy needs merge/rewrite instead,
   * so it is skipped and reported rather than leaving broken links behind. */
  const cleanExactClusters = async (rawGroups: { keep: SimilarPageRef; sources: SimilarPageRef[] }[]) => {
    if (mergingBusy()) return;
    const groups = rawGroups.filter((group) =>
      group.sources.length > 0 && group.keep.kind === "page"
      && group.sources.every((source) => source.kind === "page"));
    const candidateCount = groups.reduce((sum, group) => sum + group.sources.length, 0);
    if (candidateCount === 0) return;
    const binding = captureBinding();
    let owner: Owner = bindingOwner();
    if (!owner) return;
    setCleaning(true);
    setBatchCancelRequested(false);
    let refreshAfter = false;
    try {
      if (!(await flushAll())) {
        if (bindingCurrent(binding)) {
          pushToast(t("similar-overview-clean-flush-failed"), "error");
        }
        return;
      }
      if (!bindingCurrent(binding) || !owner || !similarOverviewOpen()) return;
      const countsRead = await readOwned(owner, backend().pageBacklinkCounts());
      if (countsRead.kind === "stale" || !owner) return;
      const backlinks = new Map(countsRead.value[0]);
      type Eligible = { source: SimilarPageRef; path: string; keep: SimilarPageRef };
      const eligible: Eligible[] = [];
      let skipped = 0;
      for (const group of groups) {
        for (const source of group.sources) {
          if (!bindingCurrent(binding) || !owner) return;
          try {
            const read = await readOwned(owner, backend().getPage(source.name, source.kind));
            if (read.kind === "stale" || !owner) return;
            if (!read.value) {
              skipped++;
              continue;
            }
            if ((backlinks.get(read.value.id) ?? 0) > 0) {
              skipped++;
              continue;
            }
            eligible.push({ source, path: read.value.id, keep: group.keep });
          } catch {
            skipped++;
          }
        }
      }
      if (!bindingCurrent(binding) || !owner || !similarOverviewOpen()) return;
      if (eligible.length === 0) {
        pushToast(t("similar-overview-clean-none"), "info");
        return;
      }
      const single = groups.length === 1 && groups[0].sources.length === 1;
      const confirmText = single
        ? t("similar-overview-clean-single-confirm", { keep: groups[0].keep.name, count: eligible.length.toString() })
        : t("similar-overview-clean-confirm", { count: eligible.length.toString() });
      const skippedNote = skipped > 0
        ? `\n${t("similar-overview-clean-confirm-skipped", { count: skipped.toString() })}`
        : "";
      const confirmed = await readOwned(owner, backend().confirm(
        `${confirmText}${skippedNote}`,
        { okLabel: t("similar-overview-clean-ok"), cancelLabel: t("confirm-cancel") },
      ));
      if (confirmed.kind === "stale" || !confirmed.value || !bindingCurrent(binding)) return;
      const snapshotId = await snapshotBeforeMerge(owner, eligible.map((item) => item.path));
      let cleaned = 0;
      let cancelledByUser = false;
      let failureSource = "";
      let failureReason = "";
      let rolledBack = false;
      for (let index = 0; index < eligible.length; index++) {
        if (batchCancelRequested()) {
          cancelledByUser = true;
          break;
        }
        if (!bindingCurrent(binding) || !owner || !similarOverviewOpen()) break;
        const item = eligible[index];
        setCleanProgress({ done: index, total: eligible.length, current: item.source.name });
        let reason = "";
        let ok = false;
        try {
          ok = await deletePage(
            item.source.name,
            item.source.kind,
            undefined,
            () => removePageTargetAcrossPanes({ name: item.source.name, pageKind: item.source.kind }),
            (failure) => { reason = render(failure); },
          );
        } catch (error) {
          reason = String(error);
        }
        if (!ok) {
          if (!failureSource) {
            failureSource = item.source.name;
            failureReason = reason || render(msg("delete-reason-refused"));
          }
          continue;
        }
        forgetSimilarPage(item.source);
        cleaned++;
        setCleanProgress({ done: index + 1, total: eligible.length, current: item.source.name });
      }
      if (!bindingCurrent(binding) || !owner) return;
      if (failureSource && snapshotId) {
        rolledBack = await restoreMerge(owner, snapshotId);
        if (rolledBack) {
          cleaned = 0;
          refreshAfter = true;
          pushToast(t("similar-merge-all-rolled-back"), "info");
        }
      }
      if (snapshotId && !rolledBack) await discardMergeSnapshot(owner, snapshotId);
      if (!bindingCurrent(binding) || !owner) return;
      if (cancelledByUser) {
        pushToast(t("similar-overview-batch-cancelled", { count: String(cleaned) }), "info");
      }
      if (cleaned > 0) {
        refreshAfter = true;
        pushToast(t("similar-overview-clean-done", { count: cleaned.toString() }), "success");
      }
      if (skipped > 0) {
        pushToast(t("similar-overview-clean-skipped", { count: skipped.toString() }), "info");
      }
      if (failureSource) {
        pushToast(t("similar-overview-clean-failed", { source: failureSource, error: failureReason }), "error");
      }
    } catch (error) {
      if (bindingCurrent(binding)) {
        pushToast(t("similar-overview-clean-failed", { source: "", error: String(error) }), "error");
      }
    } finally {
      if (refreshAfter) setOverviewRefresh((value) => value + 1);
      setCleaning(false);
      setCleanProgress(null);
    }
  };
  const cleanCluster = (cluster: { pages: SimilarPageRef[] }) => {
    if (cluster.pages.length < 2) return;
    void cleanExactClusters([{ keep: cluster.pages[0], sources: cluster.pages.slice(1) }]);
  };
  const cleanShownClusters = () => {
    void cleanExactClusters(cleanableShownClusters());
  };

  onMount(() => {
    if (initialQuery) setQuery(initialQuery);
    if (requestedPair) {
      const { a, b } = requestedPair.pair;
      if (requestedPair.mode === "merge" && a.kind === "page" && b.kind === "page") openMerge([a, b]);
      else compareCluster([a, b]);
    }
    onCleanup(registerTransientLayer({
      id: "similar-overview",
      root: () => root,
      dismiss: () => { dismiss(); return true; },
    }));
  });
  return (
    <div class="modal-overlay graph-name-overlay" onClick={dismiss}>
      <div ref={root} class="export-modal similar-overview" classList={{ comparing: !!compare() || !!merge() }} role="dialog" aria-modal="true"
        aria-label={t("similar-overview-title")} onClick={(event) => event.stopPropagation()}>
        <div class="export-head similar-overview-head">
          <Show
            when={compare() || merge()}
            fallback={<span>{t("similar-overview-title")}</span>}
          >
            <span class="similar-overview-head-left">
              <button type="button" class="similar-overview-back" disabled={mergingBusy()} onClick={backToOverview}>
                ← {t("similar-overview-back")}
              </button>
              <span class="similar-overview-head-title">
                {compare() ? t("similar-compare-title") : t("similar-merge-title")}
              </span>
            </span>
          </Show>
          <button type="button" class="similar-overview-close" aria-label={t("similar-overview-close")} disabled={mergingBusy()} onClick={dismiss}>×</button>
        </div>
        <div class="similar-overview-body">
          <Show when={compare()} fallback={
            <Show when={merge()} fallback={
              <>
                <Show when={answer.loading && !overview()}>
                  <p class="similar-overview-note">{t("similar-overview-loading")}</p>
                </Show>
                <ResourceFailure of={answer} what={t("similar-overview-title")} onRetry={() => void refetch()} />
                <Show when={batchProgress()}>
                  {(progress) => (
                    <>
                      <p class="similar-overview-batch-progress" role="status" data-similar-merge-progress>
                        {t("similar-merge-all-progress", {
                          current: progress().current,
                          done: String(progress().done),
                          total: String(progress().total),
                        })}
                      </p>
                      <button
                        type="button"
                        class="similar-overview-batch-cancel"
                        data-similar-batch-cancel
                        disabled={batchCancelRequested()}
                        onClick={() => setBatchCancelRequested(true)}
                      >
                        {t(batchCancelRequested() ? "similar-overview-batch-cancelling" : "similar-overview-batch-cancel")}
                      </button>
                    </>
                  )}
                </Show>
                <Show when={cleanProgress()}>
                  {(progress) => (
                    <>
                      <p class="similar-overview-batch-progress" role="status" data-similar-clean-progress>
                        {t("similar-overview-clean-progress", {
                          current: progress().current,
                          done: String(progress().done),
                          total: String(progress().total),
                        })}
                      </p>
                      <button
                        type="button"
                        class="similar-overview-batch-cancel"
                        data-similar-batch-cancel
                        disabled={batchCancelRequested()}
                        onClick={() => setBatchCancelRequested(true)}
                      >
                        {t(batchCancelRequested() ? "similar-overview-batch-cancelling" : "similar-overview-batch-cancel")}
                      </button>
                    </>
                  )}
                </Show>
                <Show when={twinProgress()}>
                  {(progress) => (
                    <p class="similar-overview-batch-progress" role="status" data-similar-twin-progress>
                      {t("similar-overview-twins-progress", {
                        current: progress().current,
                        done: String(progress().done),
                        total: String(progress().total),
                      })}
                    </p>
                  )}
                </Show>
                <Show when={overview()}>
                  {(data) => (
                    <>
                      <Show when={clusters().length === 0 && topics().length === 0 && twinGroups().length === 0}>
                        <p class="similar-overview-empty">
                          {ignored().length > 0 ? t("similar-overview-all-ignored") : t("similar-overview-empty")}
                        </p>
                      </Show>
                      <Show when={clusters().length + topics().length > 0 || twinGroups().length > 0}>
                        <div class="similar-overview-controls">
                          <input
                            type="search"
                            class="similar-overview-search"
                            value={query()}
                            placeholder={t("similar-overview-search")}
                            aria-label={t("similar-overview-search")}
                            onInput={(event) => {
                              setQuery(event.currentTarget.value);
                              setTwinLimit(TWIN_PAGE_SIZE);
                            }}
                          />
                          <div class="similar-overview-filters" role="group" aria-label={t("similar-overview-filter")}>
                            <For each={filterOptions}>
                              {(option) => (
                                <button
                                  type="button"
                                  class="similar-overview-filter"
                                  classList={{ active: relationFilter() === option.id }}
                                  data-similar-filter={option.id}
                                  aria-pressed={relationFilter() === option.id}
                                  onClick={() => {
                                    setRelationFilter(option.id);
                                    setTwinLimit(TWIN_PAGE_SIZE);
                                  }}
                                >
                                  {t(option.i18nKey)} ({option.count()})
                                </button>
                              )}
                            </For>
                          </div>
                          <Show when={relationFilter() !== "twin"}>
                            <label class="similar-overview-mergeable-filter" title={t("similar-overview-mergeable-filter-title")}>
                              <input
                                type="checkbox"
                                data-similar-mergeable-filter
                                checked={mergeableOnly()}
                                onChange={(event) => setMergeableOnly(event.currentTarget.checked)}
                              />
                              <span>{t("similar-overview-mergeable-filter")}</span>
                            </label>
                            <select
                              class="similar-overview-sort"
                              data-similar-sort
                              aria-label={t("similar-overview-sort-label")}
                              value={sortOrder()}
                              onChange={(event) => setSortOrder(event.currentTarget.value as "default" | "score" | "pages" | "name")}
                            >
                              <option value="default">{t("similar-overview-sort-default")}</option>
                              <option value="score">{t("similar-overview-sort-score")}</option>
                              <option value="pages">{t("similar-overview-sort-pages")}</option>
                              <option value="name">{t("similar-overview-sort-name")}</option>
                            </select>
                          </Show>
                          <Show when={filtering() && shownClusters().length + shownTopics().length > 0}>
                            <button
                              type="button"
                              class="similar-overview-ignore-filtered"
                              data-similar-ignore-filtered
                              onClick={ignoreFiltered}
                            >
                              {t("similar-overview-ignore-filtered", { count: shownClusters().length + shownTopics().length })}
                            </button>
                          </Show>
                          <Show when={filtering() && mergeableShownClusters().length > 0}>
                            <button
                              type="button"
                              class="similar-overview-merge-shown"
                              data-similar-merge-shown
                              disabled={mergingBusy()}
                              onClick={() => void mergeShownClusters()}
                            >
                              {t("similar-overview-merge-shown", { count: mergeableShownClusters().length })}
                            </button>
                          </Show>
                          <Show when={filtering() && cleanableCopyCount() > 0}>
                            <button
                              type="button"
                              class="similar-overview-clean-shown"
                              data-similar-clean-shown
                              title={t("similar-overview-clean-title")}
                              disabled={mergingBusy()}
                              onClick={cleanShownClusters}
                            >
                              {t("similar-overview-clean-shown", { count: cleanableCopyCount() })}
                            </button>
                          </Show>
                          <Show when={filtering()}>
                            <button
                              type="button"
                              class="similar-overview-clear-filters"
                              data-similar-clear-filters
                              onClick={clearFilters}
                            >
                              {t("similar-overview-clear-filters")}
                            </button>
                          </Show>
                        </div>
                      </Show>
                      <Show when={filtering() && canLoadMoreRelevant()}>
                        <p class="similar-overview-unloaded-hint" data-similar-unloaded-hint>
                          {t("similar-overview-unloaded-hint", { count: unloadedRelevantCount() })}
                        </p>
                      </Show>
                      <Show when={relationFilter() !== "twin" && shownClusters().length === 0 && shownTopics().length === 0 && (clusters().length > 0 || topics().length > 0 || canLoadMoreRelevant())}>
                        <p class="similar-overview-empty">
                          {filtering() && canLoadMoreRelevant()
                            ? t("similar-overview-filter-partial")
                            : t("similar-overview-no-match")}
                        </p>
                      </Show>
                      <Show when={relationFilter() === "twin"}>
                        <div class="similar-overview-twins" data-similar-twins>
                          <h3 class="similar-overview-section">
                            {t("similar-overview-twins-section", { count: String(shownTwinGroups().length) })}
                          </h3>
                          <p class="similar-overview-hint">{t("similar-overview-twins-hint")}</p>
                          <Show when={shownTwinGroups().length === 0}>
                            <p class="similar-overview-empty">{t("similar-overview-twins-no-match")}</p>
                          </Show>
                          <For each={visibleTwinGroups()}>
                            {(group) => (
                              <div class="similar-overview-twin-group" data-twin-group={group.key}>
                                <div class="similar-overview-cluster similar-overview-twin">
                                  <span class="similar-overview-badge" data-relation="twin">
                                    {t("similar-overview-twins-badge", { count: String(group.files.length) })}
                                  </span>
                                  <span class="similar-overview-pages">
                                    <span class="similar-overview-twin-name">{group.name}</span>
                                  </span>
                                  <Show when={twinEquality(group)}>
                                    {(equality) => (
                                      <span class="similar-overview-twin-eq" data-twin-equality={equality()}>
                                        {t(equality() === "same" ? "similar-overview-twins-same" : "similar-overview-twins-different")}
                                      </span>
                                    )}
                                  </Show>
                                  <button
                                    type="button"
                                    class="similar-overview-compare"
                                    data-twin-preview
                                    aria-expanded={twinExpanded() === group.key}
                                    onClick={() => toggleTwinPreview(group)}
                                  >
                                    {twinExpanded() === group.key ? t("similar-overview-twins-collapse") : t("similar-overview-twins-preview")}
                                  </button>
                                </div>
                                <Show when={twinExpanded() === group.key}>
                                  <div class="similar-overview-twin-files" data-twin-files={group.key}>
                                    <Show when={twinReads()[group.key]?.loading}>
                                      <p class="similar-overview-note">{t("similar-overview-twins-loading")}</p>
                                    </Show>
                                    <Show when={twinReads()[group.key]?.error}>
                                      <p class="similar-overview-twin-error">
                                        {t("similar-overview-twins-read-error", { error: twinReads()[group.key]!.error! })}
                                      </p>
                                    </Show>
                                    <For each={group.files}>
                                      {(file) => {
                                        const page = () => twinReads()[group.key]?.pages[file.path] ?? null;
                                        const signature = () => twinReads()[group.key]?.signatures[file.path];
                                        return (
                                          <div class="similar-overview-twin-file" data-twin-file={file.path}>
                                            <div class="similar-overview-twin-file-head">
                                              <span class="similar-overview-twin-path mono">{file.path}</span>
                                              <Show when={page()}>
                                                {(loaded) => (
                                                  <span class="similar-overview-twin-meta">
                                                    {t("similar-overview-twins-block-count", { count: String(twinReads()[group.key]?.blockCounts[file.path] ?? pageBlockCount(loaded().blocks)) })}
                                                  </span>
                                                )}
                                              </Show>
                                              <button
                                                type="button"
                                                class="similar-overview-link"
                                                data-twin-open
                                                onClick={() => openTwinFile(file)}
                                              >
                                                {t("similar-overview-twins-open")}
                                              </button>
                                              <Show when={isTauri() && !!backend().pageDeleteUnloadedFile}>
                                                <button
                                                  type="button"
                                                  class="similar-overview-clean"
                                                  data-twin-keep
                                                  disabled={mergingBusy()}
                                                  onClick={() => void keepTwinFile(group, file)}
                                                >
                                                  {t("similar-overview-twins-keep")}
                                                </button>
                                              </Show>
                                            </div>
                                            <Show when={page()}>
                                              {(loaded) => <p class="similar-overview-twin-snippet">{pageSnippetFromSignature(signature() ?? pageTextSignature(loaded()))}</p>}
                                            </Show>
                                          </div>
                                        );
                                      }}
                                    </For>
                                  </div>
                                </Show>
                              </div>
                            )}
                          </For>
                          <Show when={shownTwinGroups().length > TWIN_PAGE_SIZE}>
                            <div class="similar-overview-more-row">
                              <span class="similar-overview-more">
                                {t("similar-overview-twins-more", { count: String(shownTwinGroups().length - visibleTwinGroups().length) })}
                              </span>
                              <Show when={visibleTwinGroups().length < shownTwinGroups().length}>
                                <button
                                  type="button"
                                  class="similar-overview-more-btn"
                                  data-similar-more-twins
                                  onClick={() => setTwinLimit((limit) => limit + TWIN_PAGE_SIZE)}
                                >
                                  {t("similar-overview-load-more")}
                                </button>
                              </Show>
                            </div>
                          </Show>
                        </div>
                      </Show>
                      <Show when={shownClusters().length > 0}>
                        <h3 class="similar-overview-section">{t("similar-overview-clusters")}</h3>
                        <For each={shownClusters()}>
                          {(cluster) => (
                            <div class="similar-overview-cluster" data-similar-cluster={cluster.relation}>
                              <span class="similar-overview-badge" data-relation={cluster.relation}>
                                {cluster.relation === "exact" ? t("similar-overview-exact") : t("similar-overview-near")}
                              </span>
                              <span class="similar-overview-pages">
                                <For each={isClusterPagesExpanded(cluster) ? cluster.pages : cluster.pages.slice(0, CLUSTER_PAGE_ROW_LIMIT)}>
                                  {(page) => (
                                    <button type="button" class="similar-overview-link" onClick={() => open(page)}>{page.name}</button>
                                  )}
                                </For>
                                <Show when={cluster.pages.length > CLUSTER_PAGE_ROW_LIMIT}>
                                  <button
                                    type="button"
                                    class="similar-overview-cluster-pages-toggle"
                                    data-similar-cluster-pages-toggle
                                    aria-expanded={isClusterPagesExpanded(cluster)}
                                    onClick={() => toggleClusterPages(cluster)}
                                  >
                                    {isClusterPagesExpanded(cluster)
                                      ? t("similar-overview-pages-less")
                                      : t("similar-overview-pages-more", { count: cluster.pages.length - CLUSTER_PAGE_ROW_LIMIT })}
                                  </button>
                                </Show>
                              </span>
                              <Show when={cluster.pages.length >= 2}>
                                <button type="button" class="similar-overview-compare" onClick={() => compareCluster(cluster.pages)}>
                                  {t("similar-overview-compare")}
                                </button>
                              </Show>
                              <Show when={isTauri() && cluster.pages.length >= 2 && cluster.pages.every((page) => page.kind === "page")}>
                                <button type="button" class="similar-overview-merge" disabled={mergingBusy()} onClick={() => openMerge(cluster.pages)}>
                                  {t("similar-overview-merge")}
                                </button>
                              </Show>
                              <Show when={isTauri() && cluster.relation === "exact" && cluster.pages.length >= 2 && cluster.pages.every((page) => page.kind === "page")}>
                                <button
                                  type="button"
                                  class="similar-overview-clean"
                                  data-similar-clean
                                  title={t("similar-overview-clean-title")}
                                  disabled={mergingBusy()}
                                  onClick={() => cleanCluster(cluster)}
                                >
                                  {t("similar-overview-clean")}
                                </button>
                              </Show>
                              <button type="button" class="similar-overview-ignore" title={t("similar-overview-ignore-cluster")}
                                onClick={() => ignoreCluster(cluster.pages)}>
                                {t("similar-overview-ignore")}
                              </button>
                              <span class="similar-overview-score">{Math.round(cluster.score * 100)}%</span>
                            </div>
                          )}
                        </For>
                      </Show>
                      <Show when={data().more_clusters > 0 && relationFilter() !== "topic" && relationFilter() !== "twin"}>
                        <div class="similar-overview-more-row">
                          <span class="similar-overview-more">{t("similar-overview-more", { count: data().more_clusters })}</span>
                          <Show when={clusterLimit() < MAX_OVERVIEW_LIMIT}>
                            <button
                              type="button"
                              class="similar-overview-more-btn"
                              data-similar-more-clusters
                              disabled={answer.loading}
                              onClick={() => setClusterLimit((limit) => Math.min(MAX_OVERVIEW_LIMIT, limit + OVERVIEW_PAGE_SIZE))}
                            >
                              {t("similar-overview-load-more")}
                            </button>
                          </Show>
                        </div>
                      </Show>
                      <Show when={shownTopics().length > 0}>
                        <h3 class="similar-overview-section">{t("similar-overview-topics")}</h3>
                        <For each={shownTopics()}>
                          {(pair) => (
                            <div class="similar-overview-topic" data-similar-topic>
                              <button type="button" class="similar-overview-link" onClick={() => open(pair.a)}>{pair.a.name}</button>
                              <span class="similar-overview-arrow" aria-hidden="true">↔</span>
                              <button type="button" class="similar-overview-link" onClick={() => open(pair.b)}>{pair.b.name}</button>
                              <button type="button" class="similar-overview-compare" onClick={() => compareCluster([pair.a, pair.b])}>
                                {t("similar-overview-compare")}
                              </button>
                              <Show when={isTauri() && pair.a.kind === "page" && pair.b.kind === "page"}>
                                <button type="button" class="similar-overview-merge" disabled={mergingBusy()} onClick={() => openMerge([pair.a, pair.b])}>
                                  {t("similar-overview-merge")}
                                </button>
                              </Show>
                              <button type="button" class="similar-overview-ignore" title={t("similar-overview-ignore-cluster")}
                                onClick={() => ignorePair(pair.a, pair.b)}>
                                {t("similar-overview-ignore")}
                              </button>
                              <span class="similar-overview-score">{Math.round(pair.score * 100)}%</span>
                            </div>
                          )}
                        </For>
                      </Show>
                      <Show when={data().more_topics > 0 && (relationFilter() === "all" || relationFilter() === "topic")}>
                        <div class="similar-overview-more-row">
                          <span class="similar-overview-more">{t("similar-overview-more", { count: data().more_topics })}</span>
                          <Show when={topicLimit() < MAX_OVERVIEW_LIMIT}>
                            <button
                              type="button"
                              class="similar-overview-more-btn"
                              data-similar-more-topics
                              disabled={answer.loading}
                              onClick={() => setTopicLimit((limit) => Math.min(MAX_OVERVIEW_LIMIT, limit + OVERVIEW_PAGE_SIZE))}
                            >
                              {t("similar-overview-load-more")}
                            </button>
                          </Show>
                        </div>
                      </Show>
                      <p class="similar-overview-hint">{t("similar-overview-hint")}</p>
                      <Show when={ignored().length > 0}>
                        <div class="similar-overview-ignored" data-similar-ignored>
                          <div class="similar-overview-ignored-head">
                            <h3 class="similar-overview-section">
                              {t("similar-overview-ignored-section", { count: String(ignored().length) })}
                            </h3>
                            <span class="similar-overview-ignored-head-actions">
                              <Show when={normalizedIgnoredQuery().length > 0 && filteredIgnored().length > 0}>
                                <button
                                  type="button"
                                  class="similar-overview-unignore-all"
                                  data-similar-unignore-shown
                                  onClick={restoreShownIgnored}
                                >
                                  {t("similar-overview-unignore-filtered", { count: filteredIgnored().length })}
                                </button>
                              </Show>
                              <button type="button" class="similar-overview-unignore-all" onClick={restoreAllIgnored}>
                                {t("similar-overview-unignore-all", { count: ignored().length })}
                              </button>
                            </span>
                          </div>
                          <p class="similar-overview-ignored-hint">{t("similar-overview-ignored-hint")}</p>
                          <Show when={ignored().length > IGNORED_ROW_LIMIT || ignoredQuery().trim().length > 0}>
                            <input
                              type="search"
                              class="similar-overview-ignored-search"
                              value={ignoredQuery()}
                              placeholder={t("similar-overview-ignored-search")}
                              aria-label={t("similar-overview-ignored-search")}
                              onInput={(event) => {
                                setIgnoredQuery(event.currentTarget.value);
                                setIgnoredExpanded(false);
                              }}
                            />
                          </Show>
                          <Show when={filteredIgnored().length === 0}>
                            <p class="similar-overview-ignored-empty">{t("similar-overview-ignored-no-match")}</p>
                          </Show>
                          <For each={shownIgnored()}>
                            {(pair) => (
                              <div class="similar-overview-ignored-row" data-ignored-pair={pair.key}>
                                <span class="similar-overview-ignored-name">
                                  <button
                                    type="button"
                                    class="similar-overview-ignored-open"
                                    onClick={() => open(pair.a)}
                                  >{pair.a.name}</button>
                                </span>
                                <span class="similar-overview-arrow" aria-hidden="true">↔</span>
                                <span class="similar-overview-ignored-name">
                                  <button
                                    type="button"
                                    class="similar-overview-ignored-open"
                                    onClick={() => open(pair.b)}
                                  >{pair.b.name}</button>
                                </span>
                                <button
                                  type="button"
                                  class="similar-overview-unignore"
                                  onClick={() => restoreIgnoredOne(pair)}
                                >
                                  {t("similar-overview-unignore")}
                                </button>
                              </div>
                            )}
                          </For>
                          <Show when={filteredIgnored().length > IGNORED_ROW_LIMIT}>
                            <button
                              type="button"
                              class="similar-overview-ignored-toggle"
                              data-similar-ignored-toggle
                              aria-expanded={ignoredExpanded()}
                              onClick={() => setIgnoredExpanded((expanded) => !expanded)}
                            >
                              {ignoredExpanded()
                                ? t("similar-overview-ignored-less")
                                : t("similar-overview-ignored-more", { count: filteredIgnored().length - IGNORED_ROW_LIMIT })}
                            </button>
                          </Show>
                        </div>
                      </Show>
                    </>
                  )}
                </Show>
              </>
            }>
              {(active) => (
                <SimilarMerge
                  choice={active().choice}
                  candidates={active().candidates}
                  onChoice={(choice) => setMerge({ choice, candidates: active().candidates })}
                  onConfirm={(target) => void performMerge(target)}
                  onConfirmAll={() => void performMergeAll(active().choice, active().candidates)}
                  confirming={merging()}
                  progress={mergeProgress()}
                  error={mergeError()}
                />
              )}
            </Show>
          }>
            {(active) => (
              <SimilarCompare
                pair={active().pair}
                candidates={active().candidates}
                onPair={(pair) => setCompare({ pair, candidates: active().candidates })}
              />
            )}
          </Show>
        </div>
      </div>
    </div>
  );
}