import { t } from "../i18n";
import { For, Show, createMemo, createSignal, type JSX } from "solid-js";
import { backend } from "../backend";
import { changed } from "../changeKeys";
import { createGraphResource } from "../graphResource";
import { graphOwner, latestOwner, readOwned } from "../owned";
import { PageRef } from "../render/inline";
import { readOr } from "../resourceRead";
import { openSimilarOverview, openSimilarOverviewMerge, openSimilarOverviewPair } from "../similarOverviewState";
import { ignoreSimilarPair, ignoredSimilarPairs, isSimilarPairIgnored, pairKey, restoreIgnoredSimilarPairs, sameSimilarPage, unignoreSimilarPair, unignoreSimilarPairs, type SimilarIgnoredPair } from "../similarIgnored";
import { ignoreBlankDuplicates } from "../similarSettings";
import { pushToast } from "../toasts";
import type { PageKind, SimilarPage } from "../types";

// Each page-header similar row initially shows this many chips; "show more"
// expands just that relation row. Footer "ignore all" always counts every
// visible relation, expanded or not.
const SIMILAR_ROW_LIMIT = 5;
type SimilarRelation = "exact" | "near" | "topic";

/** The page header's similar-pages rows, rendered directly under the page
 *  name: exact copies ("Exact duplicates"), near duplicates ("Nearly
 *  identical") and topic neighbours ("Related topic"). Native-only
 *  (`similarPages` is absent in published exports, so the rows hide there);
 *  Guide pages are not in the graph and show nothing. The answer covers the
 *  whole graph and is refetched on each publication (debounced by changeKeys);
 *  the host caches the index per graph revision, so only the first read after
 *  a change pays the O(P) rebuild. */
export function SimilarPagesHeader(props: { name: string; kind?: PageKind; inGraph: boolean }): JSX.Element {
  const owners = {};
  const current = createMemo(() => ({ name: props.name, kind: props.kind ?? "page" as const }));
  const [answer] = createGraphResource(
    () => props.inGraph && !!backend().similarPages && `${props.name}\0${changed("publication")}\0${ignoreBlankDuplicates() ? 1 : 0}`,
    async () => {
      const client = backend();
      if (!client.similarPages) return undefined;
      const owner = latestOwner(owners, "similar-pages", graphOwner());
      const fetchSimilar = client.similarPages.bind(client);
      const result = await readOwned(owner, fetchSimilar(props.name, ignoreBlankDuplicates()));
      return result.kind === "stale" ? undefined : result.value;
    },
  );
  const groups = createMemo(() => {
    const items: SimilarPage[] = (readOr(answer, undefined, "similar pages")?.items ?? [])
      .filter((item) => !isSimilarPairIgnored(current(), item));
    return {
      exact: items.filter((item) => item.relation === "exact"),
      near: items.filter((item) => item.relation === "near"),
      topic: items.filter((item) => item.relation === "topic"),
    };
  });
  const allItems = createMemo(() => [...groups().exact, ...groups().near, ...groups().topic]);
  const [expanded, setExpanded] = createSignal<Record<SimilarRelation, boolean>>({
    exact: false, near: false, topic: false,
  });
  const shown = (relation: SimilarRelation) =>
    expanded()[relation] ? groups()[relation] : groups()[relation].slice(0, SIMILAR_ROW_LIMIT);
  const hasMore = (relation: SimilarRelation) => groups()[relation].length > SIMILAR_ROW_LIMIT;
  const toggleExpanded = (relation: SimilarRelation) =>
    setExpanded((current) => ({ ...current, [relation]: !current[relation] }));
  const ignoredForPage = createMemo(() => {
    const page = current();
    return ignoredSimilarPairs().filter((pair) => sameSimilarPage(pair.a, page) || sameSimilarPage(pair.b, page));
  });
  const hasIgnored = createMemo(() => ignoredForPage().length > 0);
  const [ignoredOpen, setIgnoredOpen] = createSignal(false);
  const otherPage = (pair: SimilarIgnoredPair) =>
    sameSimilarPage(pair.a, current()) ? pair.b : pair.a;
  const restoreIgnoredOne = (pair: SimilarIgnoredPair) => {
    const other = otherPage(pair);
    unignoreSimilarPair(pair.key);
    if (ignoredForPage().length === 0) setIgnoredOpen(false);
    pushToast(t("page-ui-similar-restore-ignored-one-toast", { name: other.name }), "info", {
      action: { label: t("toasts-undo"), run: () => { ignoreSimilarPair(pair.a, pair.b); } },
    });
  };
  const restoreIgnored = () => {
    const snapshot = ignoredForPage();
    if (snapshot.length === 0) return;
    const keys = snapshot.map((pair) => pair.key);
    unignoreSimilarPairs(keys);
    setIgnoredOpen(false);
    pushToast(t("page-ui-similar-restore-ignored-toast", { count: keys.length }), "info", {
      action: { label: t("toasts-undo"), run: () => restoreIgnoredSimilarPairs(snapshot) },
    });
  };
  const compare = (item: SimilarPage) => {
    const page = current();
    openSimilarOverviewPair({ name: page.name, kind: page.kind }, { name: item.name, kind: item.kind });
  };
  const merge = (item: SimilarPage) => {
    const page = current();
    openSimilarOverviewMerge({ name: page.name, kind: page.kind }, { name: item.name, kind: item.kind });
  };
  const canMerge = (item: SimilarPage) => current().kind === "page" && item.kind === "page";
  const ignore = (item: SimilarPage) => {
    const key = pairKey(current(), item);
    if (!ignoreSimilarPair(current(), item)) return;
    pushToast(t("page-ui-similar-ignore-toast", { name: item.name }), "info", {
      action: { label: t("toasts-undo"), run: () => unignoreSimilarPair(key) },
    });
  };
  const ignoreAll = () => {
    const page = current();
    const keys: string[] = [];
    for (const item of allItems()) {
      if (ignoreSimilarPair(page, item)) keys.push(pairKey(page, item));
    }
    if (keys.length === 0) return;
    pushToast(t("page-ui-similar-ignore-cluster-toast", { count: keys.length }), "info", {
      action: { label: t("toasts-undo"), run: () => unignoreSimilarPairs(keys) },
    });
  };
  return (
    <>
      <Show when={groups().exact.length}>
        <div class="page-aliases page-similar" data-similar-pages="exact" title={t("page-ui-similar-exact-title")}>
          <span class="page-aliases-label">{t("page-ui-similar-exact")}</span>
          <For each={shown("exact")}>
            {(item) => (
              <span class="alias-chip similar-chip" data-similar-relation={item.relation}>
                <PageRef name={item.name} alias={item.name} />
                <button
                  type="button"
                  class="similar-chip-compare"
                  title={t("page-ui-similar-compare")}
                  aria-label={t("page-ui-similar-compare")}
                  onClick={() => compare(item)}
                >⇄</button>
                <Show when={canMerge(item)}>
                  <button
                    type="button"
                    class="similar-chip-merge"
                    title={t("page-ui-similar-merge")}
                    aria-label={t("page-ui-similar-merge")}
                    onClick={() => merge(item)}
                  >⤓</button>
                </Show>
                <button
                  type="button"
                  class="similar-chip-ignore"
                  title={t("page-ui-similar-ignore")}
                  aria-label={t("page-ui-similar-ignore")}
                  onClick={() => ignore(item)}
                >×</button>
              </span>
            )}
          </For>
          <Show when={hasMore("exact")}>
            <button type="button" class="similar-show-more" data-similar-more="exact" onClick={() => toggleExpanded("exact")}>
              {expanded().exact
                ? t("page-ui-similar-show-less")
                : t("page-ui-similar-show-more", { count: groups().exact.length - SIMILAR_ROW_LIMIT })}
            </button>
          </Show>
        </div>
      </Show>
      <Show when={groups().near.length}>
        <div class="page-aliases page-similar" data-similar-pages="near" title={t("page-ui-similar-pages-title")}>
          <span class="page-aliases-label">{t("page-ui-similar-near")}</span>
          <For each={shown("near")}>
            {(item) => (
              <span class="alias-chip similar-chip" data-similar-relation={item.relation}>
                <PageRef name={item.name} alias={item.name} />
                <button
                  type="button"
                  class="similar-chip-compare"
                  title={t("page-ui-similar-compare")}
                  aria-label={t("page-ui-similar-compare")}
                  onClick={() => compare(item)}
                >⇄</button>
                <Show when={canMerge(item)}>
                  <button
                    type="button"
                    class="similar-chip-merge"
                    title={t("page-ui-similar-merge")}
                    aria-label={t("page-ui-similar-merge")}
                    onClick={() => merge(item)}
                  >⤓</button>
                </Show>
                <button
                  type="button"
                  class="similar-chip-ignore"
                  title={t("page-ui-similar-ignore")}
                  aria-label={t("page-ui-similar-ignore")}
                  onClick={() => ignore(item)}
                >×</button>
              </span>
            )}
          </For>
          <Show when={hasMore("near")}>
            <button type="button" class="similar-show-more" data-similar-more="near" onClick={() => toggleExpanded("near")}>
              {expanded().near
                ? t("page-ui-similar-show-less")
                : t("page-ui-similar-show-more", { count: groups().near.length - SIMILAR_ROW_LIMIT })}
            </button>
          </Show>
        </div>
      </Show>
      <Show when={groups().topic.length}>
        <div class="page-aliases page-similar" data-similar-pages="topic" title={t("page-ui-similar-topic-title")}>
          <span class="page-aliases-label">{t("page-ui-similar-topic")}</span>
          <For each={shown("topic")}>
            {(item) => (
              <span class="alias-chip similar-chip" data-similar-relation="topic">
                <PageRef name={item.name} alias={item.name} />
                <button
                  type="button"
                  class="similar-chip-compare"
                  title={t("page-ui-similar-compare")}
                  aria-label={t("page-ui-similar-compare")}
                  onClick={() => compare(item)}
                >⇄</button>
                <Show when={canMerge(item)}>
                  <button
                    type="button"
                    class="similar-chip-merge"
                    title={t("page-ui-similar-merge")}
                    aria-label={t("page-ui-similar-merge")}
                    onClick={() => merge(item)}
                  >⤓</button>
                </Show>
                <button
                  type="button"
                  class="similar-chip-ignore"
                  title={t("page-ui-similar-ignore")}
                  aria-label={t("page-ui-similar-ignore")}
                  onClick={() => ignore(item)}
                >×</button>
              </span>
            )}
          </For>
          <Show when={hasMore("topic")}>
            <button type="button" class="similar-show-more" data-similar-more="topic" onClick={() => toggleExpanded("topic")}>
              {expanded().topic
                ? t("page-ui-similar-show-less")
                : t("page-ui-similar-show-more", { count: groups().topic.length - SIMILAR_ROW_LIMIT })}
            </button>
          </Show>
        </div>
      </Show>
      <Show when={(groups().exact.length > 0 || groups().near.length > 0 || groups().topic.length > 0 || hasIgnored()) && !!backend().similarOverview}>
        <div class="page-similar-footer">
          <Show when={allItems().length > 0}>
            <button type="button" class="similar-ignore-all" onClick={ignoreAll}>
              {t("page-ui-similar-ignore-all", { count: allItems().length })}
            </button>
          </Show>
          <Show when={hasIgnored()}>
            <button
              type="button"
              class="similar-ignored-toggle"
              data-similar-ignored-toggle
              aria-expanded={ignoredOpen()}
              onClick={() => setIgnoredOpen((open) => !open)}
            >
              {t("page-ui-similar-ignored-list", { count: ignoredForPage().length })}
            </button>
            <button type="button" class="similar-restore-ignored" data-similar-restore-ignored onClick={restoreIgnored}>
              {t("page-ui-similar-restore-ignored", { count: ignoredForPage().length })}
            </button>
          </Show>
          <button type="button" class="similar-overview-open" onClick={() => openSimilarOverview(current().name)}>
            {t("page-ui-similar-open-overview")}
          </button>
        </div>
      </Show>
      <Show when={hasIgnored() && ignoredOpen() && !!backend().similarOverview}>
        <div class="page-similar page-similar-ignored" data-similar-ignored-list>
          <For each={ignoredForPage()}>
            {(pair) => (
              <span class="alias-chip similar-ignored-chip">
                <PageRef name={otherPage(pair).name} alias={otherPage(pair).name} />
                <button
                  type="button"
                  class="similar-ignored-restore"
                  data-similar-restore-pair={pair.key}
                  title={t("page-ui-similar-restore-one-title", { name: otherPage(pair).name })}
                  onClick={() => restoreIgnoredOne(pair)}
                >{t("page-ui-similar-restore-one")}</button>
              </span>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}