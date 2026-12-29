import { For, Show, createEffect, createMemo, createSignal, on, type JSX } from "solid-js";
import { backend } from "../backend";
import { bindingOwner, graphOwner, readOwned, writeOwned } from "../owned";
import { bindingCurrent, captureBinding } from "../binding";
import { flushAll } from "../document";
import { t } from "../i18n";
import { pushToast } from "../toasts";
import {
  duplicatesForBlockRaw,
  ensureBlockDuplicateAssetIndex,
  refreshDuplicateAssetIndex,
  type BlockDuplicateAsset,
} from "../duplicateAssetIndex";
import { ignoreDuplicateGroup, unignoreDuplicateGroup } from "../duplicateAssetsIgnored";
import { reportLinkOpenFailure } from "./ExternalLink";
import { openDuplicateAssetSettings } from "../ui";

const BLOCK_DUPLICATE_ASSET_LIMIT = 8;
const EMPTY_FIRST_BY_GROUP: ReadonlyMap<string, string> = new Map();

/** Duplicate resources shown directly under a block that references a resource
 *  with content-identical copies. Clicking a name opens that asset; an
 *  unreferenced copy whose group keeps a referenced copy can be moved to the
 *  recoverable trash inline, while a copy still referenced elsewhere can be
 *  merged into this block's referenced copy with automatic link rewriting. */
export function BlockDuplicateAssets(props: { blockId: string; raw: string }): JSX.Element {
  ensureBlockDuplicateAssetIndex();
  const duplicates = createMemo(() => duplicatesForBlockRaw(props.raw));
  const [trashing, setTrashing] = createSignal<string | null>(null);
  const [merging, setMerging] = createSignal<string | null>(null);
  const [processing, setProcessing] = createSignal(false);
  const [expanded, setExpanded] = createSignal(false);
  createEffect(on(() => props.raw, () => setExpanded(false), { defer: true }));
  const visibleDuplicates = createMemo(() => {
    const items = duplicates();
    return expanded() || items.length <= BLOCK_DUPLICATE_ASSET_LIMIT
      ? items
      : items.slice(0, BLOCK_DUPLICATE_ASSET_LIMIT);
  });
  const firstByGroup = createMemo(() => {
    const items = duplicates();
    if (items.length === 0) return EMPTY_FIRST_BY_GROUP;
    const first = new Map<string, string>();
    for (const item of items) {
      if (!first.has(item.groupKey)) first.set(item.groupKey, item.name);
    }
    return first;
  });
  const busy = () => trashing() !== null || merging() !== null || processing();
  const open = (asset: BlockDuplicateAsset) => {
    void readOwned(graphOwner(), backend().openAsset(asset.name, backend().graphBindingGeneration()))
      .catch((error) => reportLinkOpenFailure(asset.name, error));
  };
  const isFirstOfGroup = (asset: BlockDuplicateAsset) =>
    firstByGroup().get(asset.groupKey) === asset.name;
  const ignoreGroup = (asset: BlockDuplicateAsset) => {
    const names = [...asset.groupNames];
    if (!ignoreDuplicateGroup(names)) return;
    pushToast(t("block-duplicate-assets-ignored-toast", { source: asset.source }), "info", {
      action: { label: t("toasts-undo"), run: () => unignoreDuplicateGroup(asset.groupKey) },
    });
  };
  const trash = async (asset: BlockDuplicateAsset) => {
    if (busy()) return;
    setTrashing(asset.name);
    const binding = captureBinding();
    const owner = bindingOwner();
    try {
      const result = await writeOwned(owner, backend().trashAsset(asset.name, binding.backendGeneration));
      if (result.kind === "stale") return;
      if (result.value === "referenced") {
        pushToast(t("settings-ui-is-used-by-a-page-now-so-it-was", { name: asset.name }), "info");
        refreshDuplicateAssetIndex();
        return;
      }
      refreshDuplicateAssetIndex();
      pushToast(t("settings-ui-moved-to-trash", { name: asset.name }), "success");
    } catch (error) {
      pushToast(t("settings-ui-couldn-t-trash", { value1: String(error) }), "error");
    } finally {
      setTrashing(null);
    }
  };
  const merge = async (asset: BlockDuplicateAsset) => {
    if (busy()) return;
    setMerging(asset.name);
    const binding = captureBinding();
    const owner = bindingOwner();
    try {
      if (!(await flushAll())) {
        if (bindingCurrent(binding)) pushToast(t("settings-ui-some-pages-couldn-t-be-saved-resolve-conflicts-before"), "error");
        return;
      }
      if (!bindingCurrent(binding)) return;
      const result = await writeOwned(owner, backend().mergeDuplicateAssets(asset.source, [asset.name], binding.backendGeneration));
      if (result.kind === "stale") return;
      const outcome = result.value;
      refreshDuplicateAssetIndex();
      if (outcome.trashed.length > 0) {
        pushToast(t("settings-ui-duplicate-merge-done", {
          keeper: outcome.keeper,
          count: outcome.trashed.length,
          links: outcome.rewrittenLinks,
          pages: outcome.rewrittenPages,
        }), "success");
      }
      if (outcome.kept.length > 0) pushToast(t("settings-ui-duplicate-merge-kept", { count: outcome.kept.length }), "info");
      if (outcome.failed.length > 0) pushToast(t("settings-ui-duplicate-merge-failed", { count: outcome.failed.length }), "error");
    } catch (error) {
      pushToast(t("settings-ui-duplicate-merge-error", { value1: String(error) }), "error");
    } finally {
      setMerging(null);
    }
  };
  const processAll = async () => {
    if (busy()) return;
    const items = duplicates();
    if (items.length === 0) return;
    const binding = captureBinding();
    const owner = bindingOwner();
    if (!owner) return;
    const trashable = items.filter((item) => item.trashable);
    const mergeItems = items.filter((item) => !item.trashable);
    const message = trashable.length > 0 && mergeItems.length > 0
      ? t("block-duplicate-assets-process-confirm", { trash: trashable.length, merge: mergeItems.length })
      : trashable.length > 0
        ? t("block-duplicate-assets-process-confirm-trash", { count: trashable.length })
        : t("block-duplicate-assets-process-confirm-merge", { count: mergeItems.length });
    const confirmed = await readOwned(owner, backend().confirm(message, {
      okLabel: t("block-duplicate-assets-process-ok"),
      cancelLabel: t("confirm-cancel"),
    }));
    if (confirmed.kind === "stale" || !confirmed.value || !bindingCurrent(binding)) return;
    setProcessing(true);
    let removed = 0;
    let pages = 0;
    let links = 0;
    let kept = 0;
    let failed = 0;
    try {
      if (mergeItems.length > 0 && !(await flushAll())) {
        if (bindingCurrent(binding)) pushToast(t("settings-ui-some-pages-couldn-t-be-saved-resolve-conflicts-before"), "error");
        return;
      }
      if (!bindingCurrent(binding)) return;
      for (const asset of trashable) {
        if (!bindingCurrent(binding)) return;
        try {
          const result = await writeOwned(owner, backend().trashAsset(asset.name, binding.backendGeneration));
          if (result.kind === "stale") return;
          if (result.value === "referenced") {
            kept++;
            continue;
          }
          removed++;
        } catch {
          failed++;
        }
      }
      const bySource = new Map<string, string[]>();
      for (const asset of mergeItems) {
        const names = bySource.get(asset.source);
        if (names) names.push(asset.name);
        else bySource.set(asset.source, [asset.name]);
      }
      for (const [source, names] of bySource) {
        if (!bindingCurrent(binding)) return;
        try {
          const result = await writeOwned(owner, backend().mergeDuplicateAssets(source, names, binding.backendGeneration));
          if (result.kind === "stale") return;
          const outcome = result.value;
          removed += outcome.trashed.length;
          pages += outcome.rewrittenPages;
          links += outcome.rewrittenLinks;
          kept += outcome.kept.length;
          failed += outcome.failed.length;
        } catch {
          failed += names.length;
        }
      }
      if (!bindingCurrent(binding)) return;
      refreshDuplicateAssetIndex();
      if (removed > 0 || pages > 0) {
        pushToast(t("block-duplicate-assets-process-done", {
          count: String(removed),
          links: String(links),
          pages: String(pages),
        }), "success");
      }
      if (kept > 0) pushToast(t("settings-ui-duplicate-merge-kept", { count: String(kept) }), "info");
      if (failed > 0) pushToast(t("settings-ui-duplicate-merge-failed", { count: String(failed) }), "error");
    } catch (error) {
      if (bindingCurrent(binding)) pushToast(t("settings-ui-duplicate-merge-error", { value1: String(error) }), "error");
    } finally {
      setProcessing(false);
    }
  };
  const stop = (event: MouseEvent) => event.stopPropagation();
  return (
    <Show when={duplicates().length > 0}>
      <div
        class="block-duplicate-assets"
        data-block-duplicate-assets={props.blockId}
        title={t("block-duplicate-assets-title")}
        onMouseDown={stop}
        onClick={stop}
        onDblClick={stop}
      >
        <span class="block-duplicate-assets-label">{t("block-duplicate-assets-label")}</span>
        <For each={visibleDuplicates()}>
          {(item) => (
            <span class="block-duplicate-asset-item">
              <button
                type="button"
                class="block-duplicate-asset"
                data-duplicate-asset={item.name}
                title={t("block-duplicate-assets-item-title", { name: item.name, source: item.source })}
                onClick={(event) => {
                  event.stopPropagation();
                  open(item);
                }}
              >
                {item.name}
              </button>
              <Show when={isFirstOfGroup(item)}>
                <button
                  type="button"
                  class="block-duplicate-assets-view"
                  data-duplicate-assets-view={item.source}
                  title={t("block-duplicate-assets-view-title", { source: item.source })}
                  aria-label={t("block-duplicate-assets-view-title", { source: item.source })}
                  onClick={(event) => {
                    event.stopPropagation();
                    openDuplicateAssetSettings({ groupKeys: [item.groupKey] });
                  }}
                >⚙</button>
                <button
                  type="button"
                  class="block-duplicate-assets-ignore"
                  data-duplicate-assets-ignore={item.source}
                  title={t("block-duplicate-assets-ignore-title", { source: item.source })}
                  aria-label={t("block-duplicate-assets-ignore-title", { source: item.source })}
                  disabled={busy()}
                  onClick={(event) => {
                    event.stopPropagation();
                    ignoreGroup(item);
                  }}
                >⊘</button>
              </Show>
              <Show when={item.trashable}>
                <button
                  type="button"
                  class="block-duplicate-asset-remove"
                  data-duplicate-asset-remove={item.name}
                  title={t("block-duplicate-assets-trash-title", { name: item.name })}
                  aria-label={t("block-duplicate-assets-trash-title", { name: item.name })}
                  disabled={trashing() === item.name || merging() !== null || processing()}
                  onClick={(event) => {
                    event.stopPropagation();
                    void trash(item);
                  }}
                >×</button>
              </Show>
              <Show when={!item.trashable}>
                <button
                  type="button"
                  class="block-duplicate-asset-merge"
                  data-duplicate-asset-merge={item.name}
                  title={t("block-duplicate-assets-merge-title", { name: item.name, source: item.source })}
                  aria-label={t("block-duplicate-assets-merge-title", { name: item.name, source: item.source })}
                  disabled={merging() === item.name || trashing() !== null || processing()}
                  onClick={(event) => {
                    event.stopPropagation();
                    void merge(item);
                  }}
                >⤓</button>
              </Show>
            </span>
          )}
        </For>
        <Show when={duplicates().length > BLOCK_DUPLICATE_ASSET_LIMIT}>
          <button
            type="button"
            class="block-duplicate-assets-more"
            data-duplicate-assets-toggle
            aria-expanded={expanded()}
            onClick={(event) => {
              event.stopPropagation();
              setExpanded((current) => !current);
            }}
          >{expanded()
              ? t("block-duplicate-assets-less")
              : t("block-duplicate-assets-more", { count: duplicates().length - BLOCK_DUPLICATE_ASSET_LIMIT })}</button>
        </Show>
        <Show when={duplicates().length > 1}>
          <button
            type="button"
            class="block-duplicate-assets-process"
            data-duplicate-assets-process-all
            title={t("block-duplicate-assets-process-all-title")}
            disabled={busy()}
            onClick={(event) => {
              event.stopPropagation();
              void processAll();
            }}
          >{processing() ? t("block-duplicate-assets-processing") : t("block-duplicate-assets-process-all")}</button>
        </Show>
        <button
          type="button"
          class="block-duplicate-assets-manage"
          data-duplicate-assets-manage
          title={t("block-duplicate-assets-manage-title")}
          onClick={(event) => {
            event.stopPropagation();
            openDuplicateAssetSettings();
          }}
        >{t("block-duplicate-assets-manage")}</button>
      </div>
    </Show>
  );
}