import { For, Show } from "solid-js";
import { t } from "../i18n";
import { dismissMarkdownImportView, markdownImportView, type MarkdownImportItem } from "../importMarkdown";
import { openPage, openPageInNewTab } from "../router";

const STATUS_MESSAGE = {
  importing: "import-progress-status-importing",
  imported: "import-progress-status-imported",
  skipped: "import-progress-status-skipped",
  failed: "import-progress-status-failed",
} as const;

function sourceName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** A small floating panel for a running Markdown import: one row per file,
 *  a progress bar from the backend's per-page events, and imported pages that
 *  open on click. Dismissing it never stops the import. */
export function MarkdownImportPanel() {
  return (
    <Show when={markdownImportView()}>
      {(current) => (
        <div class="markdown-import-panel" role="status" aria-live="polite" aria-label={t("import-progress-title")}>
          <div class="markdown-import-head">
            <span class="markdown-import-title">{t("import-progress-title")}</span>
            <button
              type="button"
              class="markdown-import-close"
              title={t("import-progress-close")}
              aria-label={t("import-progress-close")}
              onClick={() => dismissMarkdownImportView()}
            >×</button>
          </div>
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
          <Show when={current().items.length > 0}>
            <ul class="markdown-import-list">
              <For each={current().items}>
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
                        onClick={() => openPageInNewTab(item.pageName, "page")}
                      >{t("import-progress-open-tab-short")}</button>
                    </Show>
                    <span classList={{ "markdown-import-state": true, [`markdown-import-state-${item.status}`]: true }}>
                      {t(STATUS_MESSAGE[item.status])}
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <Show when={!current().running}>
            <div class="markdown-import-summary">
              {t("import-progress-summary", {
                imported: current().counts.imported,
                skipped: current().counts.skipped,
                failed: current().counts.failed,
              })}
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}
