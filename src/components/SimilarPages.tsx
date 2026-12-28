import { t } from "../i18n";
import { For, Show, createMemo, type JSX } from "solid-js";
import { backend } from "../backend";
import { changed } from "../changeKeys";
import { createGraphResource } from "../graphResource";
import { graphOwner, latestOwner, readOwned } from "../owned";
import { PageRef } from "../render/inline";
import { readOr } from "../resourceRead";
import { openSimilarOverview, openSimilarOverviewMerge, openSimilarOverviewPair } from "../similarOverviewState";
import { ignoreSimilarPair, ignoredSimilarPairs, isSimilarPairIgnored, pairKey, sameSimilarPage, unignoreSimilarPair, unignoreSimilarPairs } from "../similarIgnored";
import { pushToast } from "../toasts";
import type { PageKind, SimilarPage } from "../types";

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
    () => props.inGraph && !!backend().similarPages && `${props.name}\0${changed("publication")}`,
    async () => {
      const client = backend();
      if (!client.similarPages) return undefined;
      const owner = latestOwner(owners, "similar-pages", graphOwner());
      const fetchSimilar = client.similarPages.bind(client);
      const result = await readOwned(owner, fetchSimilar(props.name));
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
  const hasIgnored = createMemo(() => ignoredSimilarPairs()
    .some((pair) => sameSimilarPage(pair.a, current()) || sameSimilarPage(pair.b, current())));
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
          <For each={groups().exact}>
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
        </div>
      </Show>
      <Show when={groups().near.length}>
        <div class="page-aliases page-similar" data-similar-pages="near" title={t("page-ui-similar-pages-title")}>
          <span class="page-aliases-label">{t("page-ui-similar-near")}</span>
          <For each={groups().near}>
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
        </div>
      </Show>
      <Show when={groups().topic.length}>
        <div class="page-aliases page-similar" data-similar-pages="topic" title={t("page-ui-similar-topic-title")}>
          <span class="page-aliases-label">{t("page-ui-similar-topic")}</span>
          <For each={groups().topic}>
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
        </div>
      </Show>
      <Show when={(groups().exact.length > 0 || groups().near.length > 0 || groups().topic.length > 0 || hasIgnored()) && !!backend().similarOverview}>
        <div class="page-similar-footer">
          <Show when={allItems().length > 0}>
            <button type="button" class="similar-ignore-all" onClick={ignoreAll}>
              {t("page-ui-similar-ignore-all", { count: allItems().length })}
            </button>
          </Show>
          <button type="button" class="similar-overview-open" onClick={() => openSimilarOverview()}>
            {t("page-ui-similar-open-overview")}
          </button>
        </div>
      </Show>
    </>
  );
}