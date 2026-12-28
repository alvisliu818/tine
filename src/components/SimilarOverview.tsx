import { Show, For, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { msg, render, t } from "../i18n";
import { backend, isTauri } from "../backend";
import { changed } from "../changeKeys";
import { createGraphResource } from "../graphResource";
import { bindingCurrent, captureBinding } from "../binding";
import { bindingOwner, graphOwner, latestOwner, readOwned, type Owner } from "../owned";
import { readOr } from "../resourceRead";
import { openPage } from "../router";
import { deletePage, flushAll } from "../document";
import { renameOrMergePage, renameOutcomeMessage } from "../graph";
import { pushToast } from "../toasts";
import type { SimilarPageRef } from "../types";
import { ResourceFailure } from "./ResourceFailure";
import { SimilarCompare, type SimilarComparePair } from "./SimilarCompare";
import { SimilarMerge, type SimilarMergeChoice, type SimilarMergeProgress, type SimilarMergeTarget } from "./SimilarMerge";
import { registerTransientLayer } from "../transientLayers";
import { closeSimilarOverview, similarOverviewOpen, takeSimilarOverviewRequest } from "../similarOverviewState";
import {
  forgetSimilarPage, ignoreSimilarPair, ignoreSimilarPairs, ignoredSimilarPairs, pairKey,
  restoreIgnoredSimilarPairs, snapshotIgnoredSimilarPairs,
  unignoreAllSimilarPairs, unignoreSimilarPair, unignoreSimilarPairs, visibleSimilarClusters, visibleSimilarTopics,
} from "../similarIgnored";
import "./SimilarOverview.css";

const OVERVIEW_PAGE_SIZE = 50;
const MAX_OVERVIEW_LIMIT = 1000;
const IGNORED_ROW_LIMIT = 20;
const sameRef = (a: SimilarPageRef, b: SimilarPageRef) => a.kind === b.kind && a.name === b.name;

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
  const [clusterLimit, setClusterLimit] = createSignal(OVERVIEW_PAGE_SIZE);
  const [topicLimit, setTopicLimit] = createSignal(OVERVIEW_PAGE_SIZE);
  const [answer, { refetch }] = createGraphResource(
    () => !!backend().similarOverview
      && `${changed("publication")}\0${clusterLimit()}\0${topicLimit()}`,
    async () => {
      const client = backend();
      if (!client.similarOverview) return undefined;
      const owner = latestOwner(owners, "similar-overview", graphOwner());
      const fetchOverview = client.similarOverview.bind(client);
      const result = await readOwned(owner, fetchOverview({
        maxClusters: clusterLimit(),
        maxTopics: topicLimit(),
      }));
      return result.kind === "stale" ? undefined : result.value;
    },
  );
  const overview = createMemo(() => readOr(answer, undefined, "similar overview"));
  const ignored = createMemo(() => ignoredSimilarPairs());
  const ignoredKeys = createMemo(() => new Set(ignored().map((pair) => pair.key)));
  const clusters = createMemo(() => visibleSimilarClusters(overview()?.clusters ?? [], ignoredKeys()));
  const topics = createMemo(() => visibleSimilarTopics(overview()?.topics ?? [], ignoredKeys()));
  const [relationFilter, setRelationFilter] = createSignal<"all" | "exact" | "near" | "topic">("all");
  const [query, setQuery] = createSignal("");
  const [ignoredExpanded, setIgnoredExpanded] = createSignal(false);
  const [ignoredQuery, setIgnoredQuery] = createSignal("");
  const normalizedQuery = createMemo(() => query().trim().toLowerCase());
  const normalizedIgnoredQuery = createMemo(() => ignoredQuery().trim().toLowerCase());
  const filteredIgnored = createMemo(() => {
    const needle = normalizedIgnoredQuery();
    if (!needle) return ignored();
    return ignored().filter((pair) =>
      pair.a.name.toLowerCase().includes(needle) || pair.b.name.toLowerCase().includes(needle));
  });
  const shownIgnored = () => ignoredExpanded() ? filteredIgnored() : filteredIgnored().slice(0, IGNORED_ROW_LIMIT);
  const filtering = () => relationFilter() !== "all" || normalizedQuery().length > 0;
  const filterOptions = [
    { id: "all", i18nKey: "similar-overview-filter-all", count: () => clusters().length + topics().length },
    { id: "exact", i18nKey: "similar-overview-filter-exact", count: () => clusters().filter((cluster) => cluster.relation === "exact").length },
    { id: "near", i18nKey: "similar-overview-filter-near", count: () => clusters().filter((cluster) => cluster.relation === "near").length },
    { id: "topic", i18nKey: "similar-overview-filter-topic", count: () => topics().length },
  ] as const;
  const shownClusters = createMemo(() => {
    const relation = relationFilter();
    if (relation === "topic") return [];
    const needle = normalizedQuery();
    return clusters().filter((cluster) => (
      (relation === "all" || cluster.relation === relation)
      && (!needle || cluster.pages.some((page) => page.name.toLowerCase().includes(needle)))
    ));
  });
  const shownTopics = createMemo(() => {
    if (relationFilter() === "exact" || relationFilter() === "near") return [];
    const needle = normalizedQuery();
    return topics().filter((pair) => (
      !needle
      || pair.a.name.toLowerCase().includes(needle)
      || pair.b.name.toLowerCase().includes(needle)
    ));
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
  const [merge, setMerge] = createSignal<{ choice: SimilarMergeChoice; candidates: SimilarPageRef[] } | null>(null);
  const [merging, setMerging] = createSignal(false);
  const [mergeError, setMergeError] = createSignal<string | null>(null);
  const [mergeProgress, setMergeProgress] = createSignal<SimilarMergeProgress | null>(null);
  const [batchMerging, setBatchMerging] = createSignal(false);
  const [batchProgress, setBatchProgress] = createSignal<SimilarMergeProgress | null>(null);
  const [cleaning, setCleaning] = createSignal(false);
  const [cleanProgress, setCleanProgress] = createSignal<SimilarMergeProgress | null>(null);
  const mergingBusy = () => merging() || batchMerging() || cleaning();
  const mergeableShownClusters = () => {
    if (!isTauri()) return [];
    return shownClusters().filter((cluster) =>
      cluster.pages.length >= 2 && cluster.pages.every((page) => page.kind === "page"));
  };
  /** Exact clusters of ordinary pages whose extra copies could be cleaned
   * directly (still guarded per copy by page backlinks and the guarded delete). */
  const cleanableShownClusters = () => {
    if (!isTauri()) return [];
    return shownClusters()
      .filter((cluster) =>
        cluster.relation === "exact"
        && cluster.pages.length >= 2
        && cluster.pages.every((page) => page.kind === "page"))
      .map((cluster) => ({ keep: cluster.pages[0], sources: cluster.pages.slice(1) }));
  };
  const cleanableCopyCount = () => cleanableShownClusters().reduce((sum, group) => sum + group.sources.length, 0);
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
  };
  let root!: HTMLDivElement;
  const dismiss = () => {
    if (!mergingBusy()) closeSimilarOverview();
  };
  const open = (page: SimilarPageRef) => {
    closeSimilarOverview();
    openPage(page.name, page.kind);
  };
  const performMerge = async (target: SimilarMergeTarget) => {
    const keep = target.choice.keep;
    const source = target.choice.source;
    setMerging(true);
    setMergeError(null);
    setMergeProgress(null);
    let navigated = false;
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
        if (!navigated) setMerging(false);
        return;
      }
      const message = renameOutcomeMessage(outcome, source.name, keep.name);
      if (message) {
        pushToast(message, "error");
        if (!navigated) setMerging(false);
        return;
      }
      if (outcome === "merged" || outcome === "renamed") {
        forgetSimilarPage(source);
        if (!navigated) {
          closeSimilarOverview();
          openPage(keep.name, keep.kind);
        }
        pushToast(t("similar-merge-done", { source: source.name, keep: keep.name }), "success");
        return;
      }
      if (!navigated) setMerging(false);
    } catch (error) {
      if (!navigated) {
        setMerging(false);
        setMergeError(t("similar-merge-failed", { error: String(error) }));
      }
    }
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
    setBatchProgress({ done: 0, total, current: groups[0].sources[0].name });
    let merged = 0;
    let failureSource = "";
    let failureReason = "";
    const fail = (source: SimilarPageRef, reason: string) => {
      if (failureReason) return;
      failureSource = source.name;
      failureReason = reason;
    };
    try {
      outer: for (const group of groups) {
        for (const source of group.sources) {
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
      if (merged > 0) {
        pushToast(t("similar-overview-merge-shown-done", { count: merged }), "success");
      }
      if (failureReason) {
        pushToast(t("similar-merge-all-failed", { source: failureSource, error: failureReason }), "error");
      }
    } finally {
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
      let cleaned = 0;
      let failureSource = "";
      let failureReason = "";
      for (let index = 0; index < eligible.length; index++) {
        if (!bindingCurrent(binding) || !owner || !similarOverviewOpen()) break;
        const item = eligible[index];
        setCleanProgress({ done: index, total: eligible.length, current: item.source.name });
        let reason = "";
        let ok = false;
        try {
          ok = await deletePage(
            item.source.name,
            item.source.kind,
            item.path,
            undefined,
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
      if (cleaned > 0) {
        void refetch();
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
    const requested = takeSimilarOverviewRequest();
    if (requested) {
      const { a, b } = requested.pair;
      if (requested.mode === "merge" && a.kind === "page" && b.kind === "page") openMerge([a, b]);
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
                    <p class="similar-overview-batch-progress" role="status" data-similar-merge-progress>
                      {t("similar-merge-all-progress", {
                        current: progress().current,
                        done: String(progress().done),
                        total: String(progress().total),
                      })}
                    </p>
                  )}
                </Show>
                <Show when={cleanProgress()}>
                  {(progress) => (
                    <p class="similar-overview-batch-progress" role="status" data-similar-clean-progress>
                      {t("similar-overview-clean-progress", {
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
                      <Show when={clusters().length === 0 && topics().length === 0}>
                        <p class="similar-overview-empty">
                          {ignored().length > 0 ? t("similar-overview-all-ignored") : t("similar-overview-empty")}
                        </p>
                      </Show>
                      <Show when={clusters().length + topics().length > 0}>
                        <div class="similar-overview-controls">
                          <input
                            type="search"
                            class="similar-overview-search"
                            value={query()}
                            placeholder={t("similar-overview-search")}
                            aria-label={t("similar-overview-search")}
                            onInput={(event) => setQuery(event.currentTarget.value)}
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
                                  onClick={() => setRelationFilter(option.id)}
                                >
                                  {t(option.i18nKey)} ({option.count()})
                                </button>
                              )}
                            </For>
                          </div>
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
                        </div>
                      </Show>
                      <Show when={shownClusters().length === 0 && shownTopics().length === 0 && (clusters().length > 0 || topics().length > 0)}>
                        <p class="similar-overview-empty">{t("similar-overview-no-match")}</p>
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
                                <For each={cluster.pages}>
                                  {(page) => (
                                    <button type="button" class="similar-overview-link" onClick={() => open(page)}>{page.name}</button>
                                  )}
                                </For>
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
                        <Show when={!filtering() && data().more_clusters > 0}>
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
                        <Show when={!filtering() && data().more_topics > 0}>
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
                      </Show>
                      <p class="similar-overview-hint">{t("similar-overview-hint")}</p>
                      <Show when={ignored().length > 0}>
                        <div class="similar-overview-ignored" data-similar-ignored>
                          <div class="similar-overview-ignored-head">
                            <h3 class="similar-overview-section">
                              {t("similar-overview-ignored-section", { count: String(ignored().length) })}
                            </h3>
                            <button type="button" class="similar-overview-unignore-all" onClick={restoreAllIgnored}>
                              {t("similar-overview-unignore-all")}
                            </button>
                          </div>
                          <p class="similar-overview-ignored-hint">{t("similar-overview-ignored-hint")}</p>
                          <Show when={ignored().length > IGNORED_ROW_LIMIT}>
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
                                <span class="similar-overview-ignored-name">{pair.a.name}</span>
                                <span class="similar-overview-arrow" aria-hidden="true">↔</span>
                                <span class="similar-overview-ignored-name">{pair.b.name}</span>
                                <button
                                  type="button"
                                  class="similar-overview-unignore"
                                  onClick={() => unignoreSimilarPair(pair.key)}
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