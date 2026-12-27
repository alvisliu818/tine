import { Show, For, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { t } from "../i18n";
import { backend } from "../backend";
import { changed } from "../changeKeys";
import { createGraphResource } from "../graphResource";
import { graphOwner, latestOwner, readOwned } from "../owned";
import { readOr } from "../resourceRead";
import { openPage } from "../router";
import type { SimilarPageRef } from "../types";
import { ResourceFailure } from "./ResourceFailure";
import { SimilarCompare, type SimilarComparePair } from "./SimilarCompare";
import { registerTransientLayer } from "../transientLayers";
import { closeSimilarOverview, similarOverviewOpen } from "../similarOverviewState";
import "./SimilarOverview.css";

/** Whole-graph "Find similar pages" dialog: duplicate clusters (exact/near)
 *  and topic-only pairs. Read-only: every row only opens a page. Native-only
 *  (`similarOverview` is absent in published exports, and the command palette
 *  entry hides there). The host caches the scan index per graph revision, so
 *  opening the dialog after the first change rebuilds it once. */
export function SimilarOverview(): JSX.Element {
  return <Show when={similarOverviewOpen()}><OverviewDialog /></Show>;
}

function OverviewDialog(): JSX.Element {
  const owners = {};
  const [answer, { refetch }] = createGraphResource(
    () => !!backend().similarOverview && changed("publication"),
    async () => {
      const client = backend();
      if (!client.similarOverview) return undefined;
      const owner = latestOwner(owners, "similar-overview", graphOwner());
      const fetchOverview = client.similarOverview.bind(client);
      const result = await readOwned(owner, fetchOverview());
      return result.kind === "stale" ? undefined : result.value;
    },
  );
  const overview = createMemo(() => readOr(answer, undefined, "similar overview"));
  const [compare, setCompare] = createSignal<{ pair: SimilarComparePair; candidates: SimilarPageRef[] } | null>(null);
  const compareCluster = (pages: SimilarPageRef[]) => {
    if (pages.length < 2) return;
    setCompare({ pair: { a: pages[0], b: pages[1] }, candidates: pages });
  };
  let root!: HTMLDivElement;
  const dismiss = () => closeSimilarOverview();
  const open = (page: SimilarPageRef) => {
    closeSimilarOverview();
    openPage(page.name, page.kind);
  };
  onMount(() => {
    onCleanup(registerTransientLayer({
      id: "similar-overview",
      root: () => root,
      dismiss: () => { dismiss(); return true; },
    }));
  });
  return (
    <div class="modal-overlay graph-name-overlay" onClick={dismiss}>
      <div ref={root} class="export-modal similar-overview" classList={{ comparing: !!compare() }} role="dialog" aria-modal="true"
        aria-label={t("similar-overview-title")} onClick={(event) => event.stopPropagation()}>
        <div class="export-head similar-overview-head">
          <Show
            when={compare()}
            fallback={<span>{t("similar-overview-title")}</span>}
          >
            <span class="similar-overview-head-left">
              <button type="button" class="similar-overview-back" onClick={() => setCompare(null)}>
                ← {t("similar-overview-back")}
              </button>
              <span class="similar-overview-head-title">{t("similar-compare-title")}</span>
            </span>
          </Show>
          <button type="button" class="similar-overview-close" aria-label={t("similar-overview-close")} onClick={dismiss}>×</button>
        </div>
        <div class="similar-overview-body">
          <Show when={compare()} fallback={
            <>
              <Show when={answer.loading && !overview()}>
                <p class="similar-overview-note">{t("similar-overview-loading")}</p>
              </Show>
              <ResourceFailure of={answer} what={t("similar-overview-title")} onRetry={() => void refetch()} />
              <Show when={overview()}>
                {(data) => (
                  <>
                    <Show when={data().clusters.length === 0 && data().topics.length === 0}>
                      <p class="similar-overview-empty">{t("similar-overview-empty")}</p>
                    </Show>
                    <Show when={data().clusters.length > 0}>
                      <h3 class="similar-overview-section">{t("similar-overview-clusters")}</h3>
                      <For each={data().clusters}>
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
                            <span class="similar-overview-score">{Math.round(cluster.score * 100)}%</span>
                          </div>
                        )}
                      </For>
                      <Show when={data().more_clusters > 0}>
                        <p class="similar-overview-more">{t("similar-overview-more", { count: data().more_clusters })}</p>
                      </Show>
                    </Show>
                    <Show when={data().topics.length > 0}>
                      <h3 class="similar-overview-section">{t("similar-overview-topics")}</h3>
                      <For each={data().topics}>
                        {(pair) => (
                          <div class="similar-overview-topic" data-similar-topic>
                            <button type="button" class="similar-overview-link" onClick={() => open(pair.a)}>{pair.a.name}</button>
                            <span class="similar-overview-arrow" aria-hidden="true">↔</span>
                            <button type="button" class="similar-overview-link" onClick={() => open(pair.b)}>{pair.b.name}</button>
                            <button type="button" class="similar-overview-compare" onClick={() => compareCluster([pair.a, pair.b])}>
                              {t("similar-overview-compare")}
                            </button>
                            <span class="similar-overview-score">{Math.round(pair.score * 100)}%</span>
                          </div>
                        )}
                      </For>
                      <Show when={data().more_topics > 0}>
                        <p class="similar-overview-more">{t("similar-overview-more", { count: data().more_topics })}</p>
                      </Show>
                    </Show>
                    <p class="similar-overview-hint">{t("similar-overview-hint")}</p>
                  </>
                )}
              </Show>
            </>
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