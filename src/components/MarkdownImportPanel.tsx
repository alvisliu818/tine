import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { t } from "../i18n";
import { cancelMarkdownImport, dismissMarkdownImportView, markdownImportPanelOpen, markdownImportView, type MarkdownImportItem, type MarkdownImportView } from "../importMarkdown";
import { openInNewTab, openPage, openPageInNewTab } from "../router";
import { openSimilarOverview, openSimilarOverviewMerge } from "../similarOverviewState";
import { openDuplicateAssetSettings } from "../ui";

const IMPORT_LIST_INITIAL = 100;
const IMPORT_LIST_STEP = 200;

const STATUS_MESSAGE = {
  importing: "import-progress-status-importing",
  imported: "import-progress-status-imported",
  merged: "import-progress-status-merged",
  skipped: "import-progress-status-skipped",
  duplicate: "import-progress-status-duplicate",
  failed: "import-progress-status-failed",
} as const;

function sourceName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** The import's source, progress bar, per-file rows and summary. Shared by the
 *  floating panel and the tab that shows the same import. */
function MarkdownImportDetails(props: { view: MarkdownImportView }) {
  const current = () => props.view;
  const [shownLimit, setShownLimit] = createSignal(IMPORT_LIST_INITIAL);
  let lastItemCount = 0;
  createEffect(() => {
    const count = current().items.length;
    if (count < lastItemCount) setShownLimit(IMPORT_LIST_INITIAL);
    lastItemCount = count;
  });
  const shownItems = createMemo(() => {
    current().itemsRevision;
    const items = current().items;
    return items.slice(Math.max(0, items.length - shownLimit()));
  });
  const hiddenEarlier = () => Math.max(0, current().items.length - shownLimit());
  return (
    <>
      <div class="markdown-import-source" title={current().source}>{sourceName(current().source)}</div>
      <Show when={current().total > 0} fallback={<div class="markdown-import-note">{t("import-progress-scanning")}</div>}>
        <div class="markdown-import-note">
          {t("import-progress-count", { done: current().done, total: current().total })}
        </div>
        <progress class="markdown-import-bar" max={current().total} value={current().done} />
      </Show>
      <Show when={current().running && current().total > current().done}>
        <div class="markdown-import-note">
          {t("import-progress-pending", { count: current().total - current().done })}
        </div>
      </Show>
      <Show when={current().running}>
        <div class="markdown-import-actions">
          <button
            type="button"
            class="markdown-import-cancel"
            disabled={current().cancelling}
            onClick={() => void cancelMarkdownImport()}
          >{t(current().cancelling ? "import-progress-cancelling" : "import-progress-cancel")}</button>
        </div>
      </Show>
      <Show when={current().items.length > 0}>
        <ul class="markdown-import-list">
          <For each={shownItems()}>
            {(item: MarkdownImportItem) => (
              <li class="markdown-import-row">
                <Show
                  when={item.status === "imported"}
                  fallback={<span class="markdown-import-name" title={item.relative}>{item.pageName}</span>}
                >
                  <button
                    type="button"
                    class="markdown-import-open"
                    title={t("import-progress-open")}
                    onClick={() => openPage(item.pageName, "page")}
                  >{item.pageName}</button>
                  <button
                    type="button"
                    class="markdown-import-tab"
                    title={t("import-progress-open-tab")}
                    aria-label={t("import-progress-open-tab")}
                    onClick={() => openPageInNewTab(item.pageName, "page", undefined, true)}
                  >{t("import-progress-open-tab-short")}</button>
                </Show>
                <span classList={{ "markdown-import-state": true, [`markdown-import-state-${item.status}`]: true }}>
                  {t(STATUS_MESSAGE[item.status])}
                </span>
              </li>
            )}
          </For>
        </ul>
        <Show
          when={hiddenEarlier() > 0}
          fallback={
            <Show when={shownLimit() > IMPORT_LIST_INITIAL}>
              <button
                type="button"
                class="markdown-import-more"
                data-import-list-less
                onClick={() => setShownLimit(IMPORT_LIST_INITIAL)}
              >{t("import-progress-earlier-less")}</button>
            </Show>
          }
        >
          <button
            type="button"
            class="markdown-import-more"
            data-import-list-more
            onClick={() => setShownLimit((limit) => limit + IMPORT_LIST_STEP)}
          >{t("import-progress-earlier-more", { count: Math.min(IMPORT_LIST_STEP, hiddenEarlier()) })}</button>
        </Show>
      </Show>
      <Show when={!current().running}>
        <div class="markdown-import-summary">
          {t(current().cancelled ? "import-progress-summary-cancelled" : "import-progress-summary", {
            imported: current().counts.imported,
            merged: current().merged ?? 0,
            skipped: current().counts.skipped,
            failed: current().counts.failed,
          })}
        </div>
      </Show>
      <Show when={!current().running && current().duplicates}>
        {(duplicates) => (
          <div class="markdown-import-duplicates" role="status">
            <Show when={duplicates().pages.length > 0}>
              <div class="markdown-import-duplicate-block">
                <div class="markdown-import-duplicate-head">
                  <span>{t("import-progress-duplicate-pages", { count: duplicates().pages.length })}</span>
                  <button
                    type="button"
                    class="markdown-import-duplicate-action"
                    onClick={() => openSimilarOverview()}
                  >{t("import-progress-review-duplicates")}</button>
                </div>
                <ul class="markdown-import-duplicate-list">
                  <For each={duplicates().pages.slice(0, 3)}>
                    {(item) => {
                      const match = () => item.matches[0];
                      const label = () => t("import-progress-duplicate-page-row", {
                        page: item.page,
                        match: match()?.name ?? "",
                      });
                      return (
                        <li>
                          <Show when={match()?.kind === "page"} fallback={label()}>
                            <button
                              type="button"
                              class="markdown-import-duplicate-pair"
                              title={t("import-progress-merge-duplicate-pair", {
                                page: item.page,
                                match: match()?.name ?? "",
                              })}
                              onClick={() => {
                                const existing = match();
                                if (existing) openSimilarOverviewMerge(existing, { name: item.page, kind: "page" });
                              }}
                            >{label()}</button>
                          </Show>
                        </li>
                      );
                    }}
                  </For>
                </ul>
              </div>
            </Show>
            <Show when={duplicates().assetGroups > 0}>
              <div class="markdown-import-duplicate-block markdown-import-duplicate-assets">
                <span>{t("import-progress-duplicate-assets", { count: duplicates().assetGroups })}</span>
                <button
                  type="button"
                  class="markdown-import-duplicate-action"
                  onClick={() => openDuplicateAssetSettings()}
                >{t("import-progress-manage-duplicates")}</button>
              </div>
            </Show>
          </div>
        )}
      </Show>
    </>
  );
}

/** A small floating panel for a running Markdown import: one row per file,
 *  a progress bar from the backend's per-page events, and imported pages that
 *  open on click. Dismissing it keeps the last import for its tab. */
export function MarkdownImportPanel() {
  return (
    <Show when={markdownImportPanelOpen() ? markdownImportView() : null}>
      {(current) => (
        <div class="markdown-import-panel" role="status" aria-live="polite" aria-label={t("import-progress-title")}>
          <div class="markdown-import-head">
            <span class="markdown-import-title">{t("import-progress-title")}</span>
            <button
              type="button"
              class="markdown-import-tab markdown-import-header-tab"
              title={t("import-progress-open-as-tab")}
              aria-label={t("import-progress-open-as-tab")}
              onClick={() => openInNewTab({ kind: "import" }, true)}
            >{t("import-progress-open-tab-short")}</button>
            <button
              type="button"
              class="markdown-import-close"
              title={t("import-progress-close")}
              aria-label={t("import-progress-close")}
              onClick={() => dismissMarkdownImportView()}
            >×</button>
          </div>
          <MarkdownImportDetails view={current()} />
        </div>
      )}
    </Show>
  );
}

/** The same import as a full tab: it keeps the last import even after the
 *  floating panel is closed, and says so when no import has run yet. */
export function MarkdownImportTab() {
  return (
    <div class="markdown-import-page">
      <h1 class="markdown-import-page-title">{t("import-progress-tab-title")}</h1>
      <Show when={markdownImportView()} fallback={<p class="markdown-import-empty">{t("import-progress-empty")}</p>}>
        {(current) => <MarkdownImportDetails view={current()} />}
      </Show>
    </div>
  );
}
