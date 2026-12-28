import { For, Show, createMemo, type JSX } from "solid-js";
import { backend } from "../backend";
import { t } from "../i18n";
import { duplicatesForBlockRaw, ensureBlockDuplicateAssetIndex, type BlockDuplicateAsset } from "../duplicateAssetIndex";
import { graphOwner, readOwned } from "../owned";
import { reportLinkOpenFailure } from "./ExternalLink";

/** Duplicate resources shown directly under a block that references a resource
 *  with content-identical copies. Clicking a name opens that asset. */
export function BlockDuplicateAssets(props: { blockId: string; raw: string }): JSX.Element {
  ensureBlockDuplicateAssetIndex();
  const duplicates = createMemo(() => duplicatesForBlockRaw(props.raw));
  const open = (asset: BlockDuplicateAsset) => {
    void readOwned(graphOwner(), backend().openAsset(asset.name, backend().graphBindingGeneration()))
      .catch((error) => reportLinkOpenFailure(asset.name, error));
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
          )}
        </For>
      </div>
    </Show>
  );
}