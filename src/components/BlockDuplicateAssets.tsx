import { For, Show, createMemo, createSignal, type JSX } from "solid-js";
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
import { reportLinkOpenFailure } from "./ExternalLink";
import { openDuplicateAssetSettings } from "../ui";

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
  const busy = () => trashing() !== null || merging() !== null;
  const open = (asset: BlockDuplicateAsset) => {
    void readOwned(graphOwner(), backend().openAsset(asset.name, backend().graphBindingGeneration()))
      .catch((error) => reportLinkOpenFailure(asset.name, error));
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
        <For each={duplicates()}>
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
              <Show when={item.trashable}>
                <button
                  type="button"
                  class="block-duplicate-asset-remove"
                  data-duplicate-asset-remove={item.name}
                  title={t("block-duplicate-assets-trash-title", { name: item.name })}
                  aria-label={t("block-duplicate-assets-trash-title", { name: item.name })}
                  disabled={trashing() === item.name || merging() !== null}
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
                  disabled={merging() === item.name || trashing() !== null}
                  onClick={(event) => {
                    event.stopPropagation();
                    void merge(item);
                  }}
                >⤓</button>
              </Show>
            </span>
          )}
        </For>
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