// Presentation-only folds for views other than the document-backed main pane:
// right-sidebar items and secondary/floating-window panes. Each view key owns
// its own snapshot and local toggles, so folding there never writes `collapsed::`
// or changes another view. Initial values are snapshotted on first read from the
// document's current folded state; later document changes do not move the view.

import { createStore } from "solid-js/store";
import { clearOnBindingInvalidated } from "../../binding";
import { graphEpoch } from "../../graphSession";
import { blockPageReadOnly, node, setCollapsedBlocks, toggleCollapse } from "../../document";
import type { CollapseSurfaceApi } from "../Block";
import { readOnlyFold } from "./readOnlyFold";

// `view` holds local overrides keyed by [viewKey, page, blockId]. `snapshots`
// holds the first stored fold read for each key, so untouched rows keep the
// state they opened with while the document changes underneath.
const [view, setView] = createStore<{ epoch: number; folds: Record<string, boolean> }>({ epoch: -1, folds: {} });
const snapshots = new Map<string, boolean>();
let snapshotEpoch = -1;

clearOnBindingInvalidated(() => {
  snapshots.clear();
  snapshotEpoch = -1;
  setView({ epoch: -1, folds: {} });
});

function foldKey(viewKey: string, id: string): string {
  return JSON.stringify([viewKey, node(id)?.page ?? "", id]);
}

function syncEpoch(): void {
  const epoch = graphEpoch();
  if (view.epoch !== epoch) {
    // The store still belongs to an older graph; start this view write clean.
    if (view.epoch !== -1 || Object.keys(view.folds).length > 0) setView({ epoch, folds: {} });
    else setView("epoch", epoch);
  }
  if (snapshotEpoch !== epoch) {
    snapshots.clear();
    snapshotEpoch = epoch;
  }
}

/** A presentation-only collapse surface for one view key. Reads snapshot the
 *  stored fold on first sight; toggles stay local to the view. */
export function viewFoldSurface(viewKey: string): CollapseSurfaceApi {
  const local = (id: string): boolean | undefined =>
    view.epoch === graphEpoch() ? view.folds[foldKey(viewKey, id)] : undefined;
  const setMany = (ids: readonly string[], collapsed: boolean): void => {
    syncEpoch();
    for (const id of ids) {
      snapshots.delete(foldKey(viewKey, id));
      setView("folds", foldKey(viewKey, id), collapsed);
    }
  };
  return {
    viewLocal: true,
    foldedHere: (id) => local(id),
    collapsed: (id, stored) => {
      const value = local(id);
      if (value !== undefined) return value;
      const key = foldKey(viewKey, id);
      const epoch = graphEpoch();
      if (snapshotEpoch !== epoch) {
        snapshots.clear();
        snapshotEpoch = epoch;
      }
      const previous = snapshots.get(key);
      if (previous !== undefined) return previous;
      snapshots.set(key, stored);
      return stored;
    },
    toggle: (id, current) => setMany([id], !current),
    setMany,
  };
}

/** A zoomed block's own fold surface. The force-expanded zoom root starts open
 *  but its own collapse control folds the subtree locally (never writing
 *  `collapsed::`). A split/floating pane's surface already owns its folds, so
 *  keep it unchanged; in the main pane, non-root rows keep the main pane's
 *  document-backed folds (and the read-only map on read-only sources). */
export function zoomRootFoldSurface(
  rootId: () => string,
  inherited: CollapseSurfaceApi | null,
  rootFolded: () => boolean,
  setRootFolded: (folded: boolean) => void,
): CollapseSurfaceApi | null {
  if (inherited?.foldedHere) return inherited;
  const isRoot = (id: string) => id === rootId();
  const outerLocal = () => inherited?.viewLocal === true;
  return {
    // Keep writable main-pane rows document-backed, including nested embeds;
    // a read-only root still needs this surface to own its local root fold.
    get viewLocal() { return outerLocal() || blockPageReadOnly(rootId()); },
    foldedHere: id => isRoot(id) ? rootFolded() : inherited?.foldedHere?.(id),
    collapsed: (id, stored) => {
      if (isRoot(id)) return rootFolded();
      if (inherited && (outerLocal() || !blockPageReadOnly(id))) return inherited.collapsed(id, stored);
      return blockPageReadOnly(id) ? readOnlyFold.collapsed(id, stored) : stored;
    },
    toggle: (id, current) => {
      if (isRoot(id)) { setRootFolded(!current); return; }
      if (inherited && (outerLocal() || !blockPageReadOnly(id))) { inherited.toggle(id, current); return; }
      if (blockPageReadOnly(id)) { readOnlyFold.toggle(id, current); return; }
      toggleCollapse(id);
    },
    setMany: (ids, collapsed) => {
      const rest: string[] = [];
      for (const id of ids) {
        if (isRoot(id)) setRootFolded(collapsed);
        else rest.push(id);
      }
      if (rest.length === 0) return;
      if (inherited && outerLocal()) { inherited.setMany(rest, collapsed); return; }
      const readOnly = rest.filter(blockPageReadOnly);
      const writable = rest.filter(id => !blockPageReadOnly(id));
      if (readOnly.length > 0) readOnlyFold.setMany(readOnly, collapsed);
      if (writable.length > 0) {
        if (inherited) inherited.setMany(writable, collapsed);
        else setCollapsedBlocks(writable, collapsed);
      }
    },
  };
}

/** Drop all local folds and snapshots owned by a closed view (sidebar item or pane). */
export function dropViewFolds(viewKey: string): void {
  const prefix = `[${JSON.stringify(viewKey)},`;
  for (const key of [...snapshots.keys()]) if (key.startsWith(prefix)) snapshots.delete(key);
  const entries = Object.entries(view.folds);
  if (!entries.some(([key]) => key.startsWith(prefix))) return;
  setView("folds", Object.fromEntries(entries.filter(([key]) => !key.startsWith(prefix))));
}
