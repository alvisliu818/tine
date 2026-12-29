import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { backend } from "../backend";
import type { GitHistoryVersion, PageGitFileContent } from "../backendTypes";
import { diffLines, splitDiffRows, type GitDiffResult, type GitDiffRow } from "../gitHistoryDiff";
import { closeGitHistory, gitHistoryTarget, type GitHistoryTarget } from "../gitHistoryState";
import { graphOwner, readOwned } from "../owned";
import { registerTransientLayer } from "../transientLayers";
import { t } from "../i18n";
import "./GitHistoryDialog.css";

const WORKTREE_KEY = "\u0000worktree";
/** Render large diffs in bounded chunks so opening a huge file stays fast. */
const DIFF_RENDER_STEP = 200;
const HISTORY_VERSION_PAGE_SIZE = 100;
const HISTORY_VERSION_PAGE_STEP = 200;
const VERSION_CONTENT_CACHE_LIMIT = 16;
const DIFF_CACHE_LIMIT = 8;

function cacheSet<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

interface CompareState {
  loading: boolean;
  older: GitHistoryVersion;
  newer: GitHistoryVersion;
  diff: GitDiffResult | null;
  error: string | null;
}

function versionKey(version: GitHistoryVersion): string {
  return version.rev ?? WORKTREE_KEY;
}

/** The first pair to compare: the newest commit against its parent, because
 * clicking a history entry shows that entry's change. The working tree joins
 * the comparison when it is newer than the only listed commit. */
function defaultSelection(versions: readonly GitHistoryVersion[]): string[] {
  if (versions.length <= 1) return versions.map(versionKey);
  const firstCommit = versions.findIndex((version) => version.rev !== null);
  if (firstCommit >= 0 && firstCommit + 1 < versions.length) {
    return [versionKey(versions[firstCommit]), versionKey(versions[firstCommit + 1])];
  }
  return [versionKey(versions[0]), versionKey(versions[1])];
}

function versionTitle(version: GitHistoryVersion): string {
  if (version.rev === null) return t("git-history-worktree");
  return version.summary?.trim() || version.short_rev || version.rev.slice(0, 7);
}

function versionShort(version: GitHistoryVersion): string {
  if (version.rev === null) return t("git-history-worktree-short");
  return version.short_rev || version.rev.slice(0, 7);
}

function versionMeta(version: GitHistoryVersion): string {
  if (version.rev === null) return t("git-history-worktree-meta");
  const parts: string[] = [];
  if (version.short_rev) parts.push(version.short_rev);
  if (version.author) parts.push(version.author);
  if (version.time != null) parts.push(new Date(version.time * 1000).toLocaleString());
  return parts.join(" · ");
}

/** One line inside a split-diff panel. Missing sides render a muted
 * placeholder row so the two panels stay aligned line for line. */
function SplitLine(props: { row: GitDiffRow | null; side: "older" | "newer" }): JSX.Element {
  const lineNumber = () => (props.side === "older" ? props.row?.oldLine : props.row?.newLine);
  const mark = () => {
    if (props.row?.kind === "removed") return "-";
    if (props.row?.kind === "added") return "+";
    return " ";
  };
  return (
    <tr
      class={props.row ? `git-history-diff-row ${props.row.kind}` : "git-history-split-placeholder"}
      data-diff-kind={props.row?.kind}
      data-git-history-side-row={props.row ? props.side : undefined}
      data-git-history-placeholder={props.row ? undefined : props.side}
      aria-hidden={props.row ? undefined : "true"}
    >
      <td class="git-history-line-no">{lineNumber() ?? ""}</td>
      <td class="git-history-mark">{mark()}</td>
      <td class="git-history-line-text">{props.row ? props.row.text || "\u00a0" : "\u00a0"}</td>
    </tr>
  );
}

export function GitHistoryDialog(): JSX.Element {
  return <Show when={gitHistoryTarget()} keyed>{(target) => <Dialog target={target} />}</Show>;
}

function Dialog(props: { target: GitHistoryTarget }): JSX.Element {
  const owner = graphOwner();
  const [history, setHistory] = createSignal<import("../backendTypes").PageGitHistory | null>(null);
  const [visibleVersionLimit, setVisibleVersionLimit] = createSignal(HISTORY_VERSION_PAGE_SIZE);
  const [loading, setLoading] = createSignal(true);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [selected, setSelected] = createSignal<string[]>([]);
  const [onlyChanges, setOnlyChanges] = createSignal(false);
  const [splitPanels, setSplitPanels] = createSignal(false);
  const [compareState, setCompareState] = createSignal<CompareState | null>(null);
  const [renderLimit, setRenderLimit] = createSignal(DIFF_RENDER_STEP);
  const contentCache = new Map<string, PageGitFileContent>();
  // Re-selecting a previously inspected version pair reuses its diff instead
  // of rebuilding the line LCS table from the cached file contents.
  const diffCache = new Map<string, GitDiffResult>();
  let root: HTMLDivElement | undefined;
  let splitOlderScroll: HTMLDivElement | undefined;
  let splitNewerScroll: HTMLDivElement | undefined;
  // A scrollTop/scrollLeft write queues a scroll event for the other pane. By
  // the next frame the user may already have scrolled the source again, so a
  // plain "currently syncing" boolean is not enough: the delayed echo on the
  // target would write its stale position back and undo half of the wheel
  // steps (most noticeable when scrolling up). Remember the exact value we
  // wrote to the target and ignore that echo until the user moves it.
  let splitScrollEchoTarget: HTMLDivElement | null = null;
  let splitScrollEchoTop = 0;
  let splitScrollEchoLeft = 0;
  let loadSerial = 0;
  let compareSerial = 0;

  const versions = () => history()?.versions ?? [];
  const visibleVersions = createMemo(() => versions().slice(0, visibleVersionLimit()));
  const hiddenVersionCount = () => Math.max(0, versions().length - visibleVersions().length);
  const isBlockTarget = () => props.target.kind === "block";
  const blockId = () => isBlockTarget() ? props.target.blockId ?? null : null;
  const blockPath = () => isBlockTarget() ? props.target.blockPath : undefined;

  const loadVersion = (version: GitHistoryVersion): Promise<PageGitFileContent> => {
    const key = versionKey(version);
    const cached = contentCache.get(key);
    if (cached) return Promise.resolve(cached);
    const target = backend();
    const durable = blockId();
    let request: Promise<PageGitFileContent>;
    if (durable || blockPath()?.length) {
      const readVersion = target.blockGitVersion;
      if (typeof readVersion !== "function") {
        return Promise.reject(new Error(t("git-history-unsupported")));
      }
      request = durable
        ? readVersion.call(target, props.target.path, durable, version.rev)
        : readVersion.call(target, props.target.path, "", version.rev, blockPath());
    } else {
      const readVersion = target.pageGitVersion;
      if (typeof readVersion !== "function") {
        return Promise.reject(new Error(t("git-history-unsupported")));
      }
      request = readVersion.call(target, props.target.path, version.rev);
    }
    return request.then((content) => {
      cacheSet(contentCache, key, content, VERSION_CONTENT_CACHE_LIMIT);
      return content;
    });
  };

  const toggleSelected = (key: string) => {
    const current = selected();
    if (current.includes(key)) {
      setSelected(current.filter((entry) => entry !== key));
    } else if (current.length >= 2) {
      setSelected([current[1], key]);
    } else {
      setSelected([...current, key]);
    }
  };

  // Clicking a history entry shows the change it introduced: that entry
  // against its immediately older neighbor (or against the newer neighbor when
  // it is the oldest listed version).
  const showChangeFor = (index: number) => {
    const list = versions();
    if (index < 0 || index >= list.length) return;
    const key = versionKey(list[index]);
    if (list.length === 1) {
      setSelected([key]);
      return;
    }
    const other = index + 1 < list.length ? index + 1 : index - 1;
    setSelected([key, versionKey(list[other])]);
  };

  const selectedPair = createMemo<{ older: GitHistoryVersion; newer: GitHistoryVersion } | null>(() => {
    const list = versions();
    const picked = selected()
      .map((key) => ({ key, index: list.findIndex((version) => versionKey(version) === key) }))
      .filter((entry) => entry.index >= 0)
      .sort((a, b) => a.index - b.index);
    if (picked.length !== 2) return null;
    // Smaller history index = newer version.
    return { newer: list[picked[0].index], older: list[picked[1].index] };
  });

  createEffect(() => {
    const pair = selectedPair();
    const token = ++compareSerial;
    setOnlyChanges(false);
    if (!pair) {
      setCompareState(null);
      return;
    }
    setCompareState({ loading: true, older: pair.older, newer: pair.newer, diff: null, error: null });
    const diffKey = `${versionKey(pair.older)}\u0000${versionKey(pair.newer)}`;
    const cachedDiff = diffCache.get(diffKey);
    if (cachedDiff) {
      setCompareState({ loading: false, older: pair.older, newer: pair.newer, diff: cachedDiff, error: null });
      return;
    }
    void Promise.all([
      readOwned(owner, loadVersion(pair.older)),
      readOwned(owner, loadVersion(pair.newer)),
    ]).then(([oldAnswer, newAnswer]) => {
      if (token !== compareSerial || oldAnswer.kind === "stale" || newAnswer.kind === "stale") return;
      const diff = diffLines(oldAnswer.value.text, newAnswer.value.text);
      cacheSet(diffCache, diffKey, diff, DIFF_CACHE_LIMIT);
      setCompareState({
        loading: false,
        older: pair.older,
        newer: pair.newer,
        diff,
        error: null,
      });
    }, (error) => {
      if (token !== compareSerial || !owner()) return;
      setCompareState({
        loading: false,
        older: pair.older,
        newer: pair.newer,
        diff: null,
        error: String(error),
      });
    });
  });

  onCleanup(() => { loadSerial++; compareSerial++; });

  onMount(() => {
    onCleanup(registerTransientLayer({
      id: "git-history",
      root: () => root ?? null,
      dismiss: () => { closeGitHistory(); return true; },
    }));
    const targetBackend = backend();
    const durable = blockId();
    const isBlock = isBlockTarget();
    const hasPathLocator = !!blockPath()?.length;
    const readHistory = isBlock ? targetBackend.blockGitHistory : targetBackend.pageGitHistory;
    if (typeof readHistory !== "function") {
      setLoading(false);
      setLoadError(t("git-history-unsupported"));
      return;
    }
    const token = ++loadSerial;
    const request = isBlock
      ? durable
        ? targetBackend.blockGitHistory!.call(targetBackend, props.target.path, durable)
        : hasPathLocator
          ? targetBackend.blockGitHistory!.call(targetBackend, props.target.path, "", undefined, blockPath())
          : targetBackend.pageGitHistory!.call(targetBackend, props.target.path)
      : targetBackend.pageGitHistory!.call(targetBackend, props.target.path);
    void readOwned(owner, request).then((answer) => {
      if (token !== loadSerial || answer.kind === "stale") return;
      const result = answer.value;
      setHistory(result);
      setLoading(false);
      if (result.available) setSelected(defaultSelection(result.versions));
    }, (error) => {
      if (token !== loadSerial || !owner()) return;
      setLoading(false);
      setLoadError(String(error));
    });
  });

  const diffRows = createMemo(() => {
    const rows = compareState()?.diff?.rows ?? [];
    return onlyChanges() ? rows.filter((row) => row.kind !== "same") : rows;
  });
  const allSplitRows = createMemo(() => {
    const diff = compareState()?.diff;
    return diff ? splitDiffRows(diff.rows) : [];
  });
  const splitRows = createMemo(() => {
    const pairs = allSplitRows();
    return onlyChanges()
      ? pairs.filter((pair) => pair.left?.kind !== "same" || pair.right?.kind !== "same")
      : pairs;
  });
  createEffect(() => {
    compareState()?.diff;
    onlyChanges();
    setRenderLimit(DIFF_RENDER_STEP);
  });
  // Only materialize split rows when the side-by-side view is active; the
  // unified view previously built them too just to compute the total count.
  const renderedDiffTotal = () => splitPanels() ? splitRows().length : diffRows().length;
  const shownDiffRows = () => diffRows().slice(0, renderLimit());
  const shownSplitRows = () => splitRows().slice(0, renderLimit());
  const loadMoreDiffRows = () => {
    const total = renderedDiffTotal();
    if (renderLimit() < total) setRenderLimit((limit) => Math.min(total, limit + DIFF_RENDER_STEP));
  };
  const maybeLoadMoreOnScroll = (element: HTMLElement) => {
    if (element.scrollTop + element.clientHeight >= element.scrollHeight - 400) loadMoreDiffRows();
  };

  const syncSplitScroll = (
    source: HTMLDivElement | undefined,
    target: HTMLDivElement | undefined,
  ) => {
    if (!source || !target) return;
    const sourceTop = source.scrollTop;
    const sourceLeft = source.scrollLeft;
    if (splitScrollEchoTarget === source
      && Math.abs(sourceTop - splitScrollEchoTop) <= 0.5
      && Math.abs(sourceLeft - splitScrollEchoLeft) <= 0.5) {
      splitScrollEchoTarget = null;
      return;
    }
    splitScrollEchoTarget = null;
    if (Math.abs(target.scrollTop - sourceTop) > 0.5) target.scrollTop = sourceTop;
    if (Math.abs(target.scrollLeft - sourceLeft) > 0.5) target.scrollLeft = sourceLeft;
    splitScrollEchoTarget = target;
    splitScrollEchoTop = target.scrollTop;
    splitScrollEchoLeft = target.scrollLeft;
  };

  const sideLabel = (version: GitHistoryVersion) =>
    `${versionTitle(version)} (${versionShort(version)})${version.exists ? "" : ` ${t("git-history-deleted")}`}`;

  return (
    <div class="modal-overlay graph-name-overlay" onClick={closeGitHistory}>
      <div
        ref={root}
        class="export-modal git-history"
        classList={{ "split-view": splitPanels() }}
        role="dialog"
        aria-modal="true"
        aria-label={t("git-history-title", { name: props.target.name })}
        data-git-history-dialog
        onClick={(event) => event.stopPropagation()}
      >
        <div class="export-head git-history-head">
          <div class="git-history-heading">
            <span class="git-history-title">{t("git-history-title", { name: props.target.name })}</span>
            <span class="git-history-path">
              {isBlockTarget()
                ? `${props.target.path} · ${blockId() ?? blockPath()?.join(".") ?? ""}`
                : props.target.path}
            </span>
          </div>
          <button type="button" class="similar-overview-close" aria-label={t("git-history-close")} onClick={closeGitHistory}>×</button>
        </div>

        <Show when={loading()}>
          <p class="git-history-note">{t("git-history-loading")}</p>
        </Show>
        <Show when={loadError()}>
          {(error) => <p class="git-history-error" role="alert">{t("git-history-load-error", { error: error() })}</p>}
        </Show>
        <Show when={!loading() && !loadError() && history() && !history()!.available}>
          <p class="git-history-note">{t("git-history-unavailable")}</p>
        </Show>
        <Show when={!loading() && !loadError() && history()?.available && versions().length === 0}>
          <p class="git-history-note">{t("git-history-empty")}</p>
        </Show>

        <Show when={!loading() && !loadError() && history()?.available && versions().length > 0}>
          <div class="git-history-body">
            <div class="git-history-sidebar" data-git-history-versions role="list" aria-label={t("git-history-versions")}>
              <p class="git-history-hint">{t("git-history-select-hint")}</p>
              <For each={visibleVersions()}>{(version, index) => {
                const key = () => versionKey(version);
                const checked = () => selected().includes(key());
                return (
                  <div class="git-history-item" classList={{ active: checked() }} role="listitem" data-git-history-version={key()}>
                    <input
                      type="checkbox"
                      class="git-history-check"
                      checked={checked()}
                      aria-label={t("git-history-toggle-version", { version: versionTitle(version) })}
                      onChange={() => toggleSelected(key())}
                    />
                    <button
                      type="button"
                      class="git-history-item-main"
                      onClick={() => showChangeFor(index())}
                    >
                      <span class="git-history-summary">{versionTitle(version)}</span>
                      <span class="git-history-meta">
                        {versionMeta(version)}
                        <Show when={!version.exists}> · {t("git-history-deleted")}</Show>
                      </span>
                    </button>
                  </div>
                );
              }}</For>
              <Show when={hiddenVersionCount() > 0}>
                <button
                  type="button"
                  class="git-history-show-more"
                  data-git-history-show-more-versions
                  onClick={() => setVisibleVersionLimit((current) => current + HISTORY_VERSION_PAGE_STEP)}
                >
                  {t("git-history-show-more-versions", {
                    count: String(Math.min(HISTORY_VERSION_PAGE_STEP, hiddenVersionCount())),
                  })}
                </button>
              </Show>
              <Show when={history()?.truncated}>
                <p class="git-history-truncated">{t("git-history-truncated")}</p>
              </Show>
            </div>

            <div class="git-history-main" data-git-history-compare>
              <Show
                when={compareState()}
                fallback={<p class="git-history-note">{t("git-history-no-pair")}</p>}
              >
                {(state) => (
                  <>
                    <div class="git-history-compare-head">
                      <span class="git-history-side-label" data-git-history-side="older">{sideLabel(state().older)}</span>
                      <span class="git-history-arrow" aria-hidden="true">→</span>
                      <span class="git-history-side-label" data-git-history-side="newer">{sideLabel(state().newer)}</span>
                      <Show when={state().diff}>{(diff) => (
                        <>
                          <span class="git-history-stats" aria-label={t("git-history-stats", {
                            added: diff().added,
                            removed: diff().removed,
                          })}>
                            <span class="added">+{diff().added}</span>
                            <span class="removed">-{diff().removed}</span>
                          </span>
                          <Show when={diff().added + diff().removed > 0}>
                            <button
                              type="button"
                              class="git-history-only"
                              classList={{ active: onlyChanges() }}
                              aria-pressed={onlyChanges()}
                              onClick={() => setOnlyChanges((value) => !value)}
                            >
                              {t("git-history-only-changes")}
                            </button>
                            <button
                              type="button"
                              class="git-history-split-toggle"
                              classList={{ active: splitPanels() }}
                              data-git-history-split-toggle
                              aria-pressed={splitPanels()}
                              onClick={() => setSplitPanels((value) => !value)}
                            >
                              {t("git-history-split-panels")}
                            </button>
                          </Show>
                        </>
                      )}</Show>
                    </div>
                    <Show when={state().loading}>
                      <p class="git-history-note">{t("git-history-loading-version")}</p>
                    </Show>
                    <Show when={state().error}>
                      {(error) => <p class="git-history-error" role="alert">{t("git-history-version-error", { error: error() })}</p>}
                    </Show>
                    <Show when={state().diff}>{(diff) => (
                      <Show
                        when={diff().added + diff().removed > 0}
                        fallback={<p class="git-history-note git-history-same">{t("git-history-same")}</p>}
                      >
                        <Show
                          when={splitPanels()}
                          fallback={(
                            <div
                              class="git-history-diff"
                              role="region"
                              aria-label={t("git-history-compare-title")}
                              onScroll={(event) => maybeLoadMoreOnScroll(event.currentTarget)}
                            >
                              <table class="git-history-diff-table">
                                <tbody>
                                  <For each={shownDiffRows()}>{(row) => (
                                    <tr class={`git-history-diff-row ${row.kind}`} data-diff-kind={row.kind}>
                                      <td class="git-history-line-no">{row.oldLine ?? ""}</td>
                                      <td class="git-history-line-no">{row.newLine ?? ""}</td>
                                      <td class="git-history-mark">{row.kind === "added" ? "+" : row.kind === "removed" ? "-" : " "}</td>
                                      <td class="git-history-line-text">{row.text || "\u00a0"}</td>
                                    </tr>
                                  )}</For>
                                </tbody>
                              </table>
                            </div>
                          )}
                        >
                          <div class="git-history-split" data-git-history-split role="region" aria-label={t("git-history-compare-title")}>
                            <section
                              class="git-history-split-panel older"
                              data-git-history-panel="older"
                              aria-label={sideLabel(state().older)}
                            >
                              <div class="git-history-split-head">
                                <span class="git-history-side-label">{sideLabel(state().older)}</span>
                              </div>
                              <div
                                class="git-history-split-scroll"
                                ref={(element) => { splitOlderScroll = element; }}
                                onScroll={() => {
                                  syncSplitScroll(splitOlderScroll, splitNewerScroll);
                                  if (splitOlderScroll) maybeLoadMoreOnScroll(splitOlderScroll);
                                }}
                              >
                                <table class="git-history-diff-table git-history-split-table">
                                  <tbody>
                                    <For each={shownSplitRows()}>{(pair) => (
                                      <SplitLine row={pair.left} side="older" />
                                    )}</For>
                                  </tbody>
                                </table>
                              </div>
                            </section>
                            <section
                              class="git-history-split-panel newer"
                              data-git-history-panel="newer"
                              aria-label={sideLabel(state().newer)}
                            >
                              <div class="git-history-split-head">
                                <span class="git-history-side-label">{sideLabel(state().newer)}</span>
                              </div>
                              <div
                                class="git-history-split-scroll"
                                ref={(element) => { splitNewerScroll = element; }}
                                onScroll={() => {
                                  syncSplitScroll(splitNewerScroll, splitOlderScroll);
                                  if (splitNewerScroll) maybeLoadMoreOnScroll(splitNewerScroll);
                                }}
                              >
                                <table class="git-history-diff-table git-history-split-table">
                                  <tbody>
                                    <For each={shownSplitRows()}>{(pair) => (
                                      <SplitLine row={pair.right} side="newer" />
                                    )}</For>
                                  </tbody>
                                </table>
                              </div>
                            </section>
                          </div>
                        </Show>
                        <Show when={renderLimit() < renderedDiffTotal()}>
                          <button
                            type="button"
                            class="git-history-load-more"
                            data-git-history-load-more
                            onClick={loadMoreDiffRows}
                          >
                            {t("git-history-show-more-rows", {
                              count: String(renderedDiffTotal() - renderLimit()),
                            })}
                          </button>
                        </Show>
                      </Show>
                    )}</Show>
                  </>
                )}
              </Show>
            </div>
          </div>
        </Show>
      </div>
    </div>
  );
}