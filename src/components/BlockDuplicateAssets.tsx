import { For, Show, createMemo, createSignal, type JSX } from "solid-js";
import { backend } from "../backend";
import { bindingOwner, graphOwner, readOwned, writeOwned } from "../owned";
import { captureBinding } from "../binding";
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
 *  recoverable trash inline. */
export function BlockDuplicateAssets(props: { blockId: string; raw: string }): JSX.Element {
  ensureBlockDuplicateAssetIndex();
  const duplicates = createMemo(() => duplicatesForBlockRaw(props.raw));
  const [trashing, setTrashing] = createSignal<string | null>(null);
  const open = (asset: BlockDuplicateAsset) => {
    void readOwned(graphOwner(), backend().openAsset(asset.name, backend().graphBindingGeneration()))
      .catch((error) => reportLinkOpenFailure(asset.name, error));
  };
  const trash = async (asset: BlockDuplicateAsset) => {
    if (trashing()) return;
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
                  disabled={trashing() === item.name}
                  onClick={(event) => {
                    event.stopPropagation();
                    void trash(item);
                  }}
                >×</button>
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