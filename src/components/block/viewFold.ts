// Presentation-only folds for views other than the document-backed main pane:
// right-sidebar items and secondary/floating-window panes. Each view key owns
// its own snapshot and local toggles, so folding there never writes `collapsed::`
// or changes another view. Initial values are snapshotted on first read from the
// document's current folded state; later document changes do not move the view.

import { createStore } from "solid-js/store";
import { clearOnBindingInvalidated } from "../../binding";
import { graphEpoch } from "../../graphSession";
import { node } from "../../document";
import type { CollapseSurfaceApi } from "../Block";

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

/** Drop all local folds and snapshots owned by a closed view (sidebar item or pane). */
export function dropViewFolds(viewKey: string): void {
  const prefix = `[${JSON.stringify(viewKey)},`;
  for (const key of [...snapshots.keys()]) if (key.startsWith(prefix)) snapshots.delete(key);
  const entries = Object.entries(view.folds);
  if (!entries.some(([key]) => key.startsWith(prefix))) return;
  setView("folds", Object.fromEntries(entries.filter(([key]) => !key.startsWith(prefix))));
}
