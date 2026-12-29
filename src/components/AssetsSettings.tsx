import { settingLabel, settingAttributes, settingHint } from "./settingsField";
import { settings } from "./settingDefinitions";
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { Rich } from "../i18n/Rich";
import { msg, t } from "../i18n";
import { backend } from "../backend";
import { flushAll } from "../document";
import { bindingCurrent, captureBinding, graphScopedSignal, refuseStaleWrite } from "../binding";
import { bindingOwner, graphOwner, latestOwner, readOwned, writeOwned } from "../owned";
import { reportUiFailure } from "../uiFailure";
import { pushToast } from "../toasts";
import { closeSettings, takeDuplicateAssetGroupKeysRequest, takeDuplicateAssetScanRequest } from "../ui";
import { openPage } from "../router";
import { refreshDuplicateAssetIndex } from "../duplicateAssetIndex";
import {
  duplicateGroupKeyForCopies, ignoreDuplicateGroup, ignoredDuplicateGroups, ignoredDuplicateGroupKeySet,
  restoreIgnoredDuplicateGroups, snapshotIgnoredDuplicateGroups,
  unignoreAllDuplicateGroups, unignoreDuplicateGroup, unignoreDuplicateGroups,
  type IgnoredDuplicateGroup,
} from "../duplicateAssetsIgnored";
import type {
  AssetInfo, AssetReferrer, DuplicateAssetCopy, DuplicateAssetGroup, TrashStats,
} from "../types";

const EMPTY_TRASH: TrashStats = { count: 0, bytes: 0, pages: 0, journals: 0, conflicts: 0, other: 0 };
/** The orphan list renders this many rows at first; "Show more" reveals more. */
const ORPHAN_PAGE_ROWS = 200;
/** The ignored duplicate-group list starts with this many rows. */
const IGNORED_DUP_PAGE_ROWS = 20;
/** Each referenced copy starts with this many referring-page links. */
const DUP_REFERRER_LIMIT = 8;
/** Each duplicate group renders this many copy rows at first. */
const DUP_COPY_PAGE_ROWS = 8;
/** The duplicate-groups list starts with this many groups. */
const DUP_GROUP_PAGE_ROWS = 50;
type DuplicateAssetKind = "all" | "image" | "video" | "audio" | "pdf" | "other";
const DUP_KIND_EXTS: Record<Exclude<DuplicateAssetKind, "all">, ReadonlySet<string>> = {
  image: new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "avif", "heic", "heif", "tif", "tiff", "ico"]),
  video: new Set(["mp4", "mov", "webm", "mkv", "avi", "m4v", "mpg", "mpeg"]),
  audio: new Set(["mp3", "wav", "ogg", "m4a", "flac", "aac", "opus"]),
  pdf: new Set(["pdf"]),
  other: new Set(),
};
const DUP_KIND_OPTIONS = [
  { id: "all", i18nKey: "settings-ui-dup-kind-all" },
  { id: "image", i18nKey: "settings-ui-dup-kind-image" },
  { id: "video", i18nKey: "settings-ui-dup-kind-video" },
  { id: "audio", i18nKey: "settings-ui-dup-kind-audio" },
  { id: "pdf", i18nKey: "settings-ui-dup-kind-pdf" },
  { id: "other", i18nKey: "settings-ui-dup-kind-other" },
] as const;
function duplicateAssetKind(name: string): Exclude<DuplicateAssetKind, "all"> {
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  for (const kind of ["image", "video", "audio", "pdf"] as const) {
    if (DUP_KIND_EXTS[kind].has(ext)) return kind;
  }
  return "other";
}

/** One graph's orphan scan (I-20): null once its binding is stale, so Trash cannot carry an old graph's name into the new one. */
const [orphanScan, setOrphanScan] = graphScopedSignal<AssetInfo[]>();
/** One graph's duplicate-asset scan (I-20), cleared with the same stale rule. */
const [duplicateScan, setDuplicateScan] = graphScopedSignal<DuplicateAssetGroup[]>();
/** Recoverable asset-trash totals for this graph; kept across Settings closing. */
const [trashInventory, setTrashInventory] = graphScopedSignal<TrashStats>("binding");

/** One background "Trash all" run. Module-scoped so closing Settings or
 * switching tabs does not lose its progress: the backend job keeps going and
 * progress events keep updating this signal; a graph switch clears it. */
interface TrashAllJob {
  operationId: string;
  total: number;
  processed: number;
  moved: number;
  kept: number;
  failed: number;
}
const [trashJob, setTrashJob] = graphScopedSignal<TrashAllJob>("binding");
const [dedupeJob, setDedupeJob] = graphScopedSignal<TrashAllJob>("binding");
const [mergeAllJob, setMergeAllJob] = graphScopedSignal<{ total: number; done: number }>("binding");
/** User asked to stop the running merge-all batch after its current group. */
const [mergeAllCancelRequested, setMergeAllCancelRequested] = createSignal(false);
let trashJobSeq = 0;
let dedupeJobSeq = 0;

const orderedCopies = (group: DuplicateAssetGroup) => {
  const copies = group.copies;
  for (let index = 1; index < copies.length; index++) {
    if (copies[index - 1]!.name > copies[index]!.name) {
      return [...copies].sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
    }
  }
  return copies;
};

/** Number of copies cleanup would remove, without building the name list. */
function cleanableCopyCount(group: DuplicateAssetGroup): number {
  let unreferenced = 0;
  for (const copy of group.copies) {
    if (!copy.referenced) unreferenced++;
  }
  return unreferenced > 0 && unreferenced === group.copies.length ? unreferenced - 1 : unreferenced;
}

/** Copies safe to trash in one group: never referenced copies, and when no
 * copy at all is referenced, keep the first file so cleanup never empties a
 * group by itself. */
function duplicateCleanupNames(group: DuplicateAssetGroup): string[] {
  if (group.copies.some((copy) => copy.referenced)) {
    return group.copies.filter((copy) => !copy.referenced).map((copy) => copy.name);
  }
  let firstIndex = -1;
  for (let index = 0; index < group.copies.length; index++) {
    const name = group.copies[index]!.name;
    if (firstIndex < 0 || name < group.copies[firstIndex]!.name) firstIndex = index;
  }
  return group.copies
    .filter((_, index) => index !== firstIndex)
    .map((copy) => copy.name);
}


function defaultMergeKeeperName(group: DuplicateAssetGroup): string {
  let firstAny = "";
  let firstReferenced = "";
  for (const copy of group.copies) {
    if (!firstAny || copy.name < firstAny) firstAny = copy.name;
    if (copy.referenced && (!firstReferenced || copy.name < firstReferenced)) {
      firstReferenced = copy.name;
    }
  }
  return firstReferenced || firstAny;
}

/** Merge every shown duplicate group in sequence, keeping the first referenced
 *  copy (otherwise the first file) and rewriting links through the guarded
 *  backend. Runs at module scope so closing Settings does not interrupt it;
 *  one failed group is reported and the rest still run. */
async function mergeAllDuplicateGroups(groups: DuplicateAssetGroup[]): Promise<void> {
  if (mergeAllJob() !== null || trashJob() !== null || dedupeJob() !== null || groups.length === 0) return;
  const binding = captureBinding();
  const owner = bindingOwner();
  if (!owner()) return refuseStaleWrite("Merging duplicate assets");
  const total = groups.length;
  const totals = { groups: 0, copies: 0, pages: 0, links: 0, kept: 0, failed: 0 };
  const assetNames = groups.flatMap((group) => group.copies.map((copy) => copy.name));
  let snapshotId: string | null = null;
  const restoreSnapshot = async (): Promise<boolean> => {
    const restore = backend().restoreMergeSnapshot;
    if (!snapshotId || typeof restore !== "function") return false;
    try {
      const result = await writeOwned(owner, restore.call(backend(), snapshotId));
      if (result.kind === "current") snapshotId = null;
      return result.kind === "current";
    } catch {
      return false;
    }
  };
  setMergeAllJob({ total, done: 0 });
  setMergeAllCancelRequested(false);
  let cancelledByUser = false;
  try {
    if (!(await flushAll())) {
      if (bindingCurrent(binding)) pushToast(msg("settings-ui-some-pages-couldn-t-be-saved-resolve-conflicts-before"), "error");
      return;
    }
    const createSnapshot = backend().createMergeSnapshot;
    if (typeof createSnapshot === "function") {
      try {
        const created = await writeOwned(owner, createSnapshot.call(backend(), assetNames));
        if (created.kind === "current") snapshotId = created.value;
      } catch { /* the merge still runs, just without rollback */ }
    }
    for (let index = 0; index < groups.length; index++) {
      if (mergeAllCancelRequested()) {
        cancelledByUser = true;
        break;
      }
      if (!bindingCurrent(binding)) return;
      const group = groups[index];
      const keeper = defaultMergeKeeperName(group);
      const others = group.copies.map((copy) => copy.name).filter((name) => name !== keeper);
      if (!keeper || others.length === 0) {
        if (bindingCurrent(binding)) setMergeAllJob({ total, done: index + 1 });
        continue;
      }
      try {
        const result = await writeOwned(owner, backend().mergeDuplicateAssets(keeper, others, binding.backendGeneration));
        if (result.kind === "stale") return;
        const outcome = result.value;
        if (outcome.trashed.length > 0 || outcome.rewrittenPages > 0) totals.groups++;
        totals.copies += outcome.trashed.length;
        totals.pages += outcome.rewrittenPages;
        totals.links += outcome.rewrittenLinks;
        totals.kept += outcome.kept.length;
        totals.failed += outcome.failed.length;
      } catch {
        totals.failed += others.length;
      }
      if (bindingCurrent(binding)) setMergeAllJob({ total, done: index + 1 });
    }
    let rolledBack = false;
    if (totals.failed > 0 && snapshotId) {
      rolledBack = await restoreSnapshot();
      if (rolledBack) {
        totals.groups = 0;
        totals.copies = 0;
        totals.pages = 0;
        totals.links = 0;
        totals.kept = 0;
      }
    }
    if (snapshotId) {
      const discard = backend().discardMergeSnapshot;
      if (typeof discard === "function") {
        try { await writeOwned(owner, discard.call(backend(), snapshotId)); } catch { /* best-effort cleanup */ }
      }
      snapshotId = null;
    }
    refreshDuplicateAssetIndex();
    try {
      const rescanned = await readOwned(owner, backend().listDuplicateAssets());
      if (rescanned.kind === "current") setDuplicateScan(rescanned.value);
    } catch (error) { if (bindingCurrent(binding)) reportUiFailure("asset-inventory", error); }
    if (orphanScan() !== null) {
      try {
        const rescanned = await readOwned(owner, backend().listOrphanAssets());
        if (rescanned.kind === "current") setOrphanScan(rescanned.value);
      } catch (error) { if (bindingCurrent(binding)) reportUiFailure("asset-inventory", error); }
    }
    await refreshTrashStats();
    if (bindingCurrent(binding)) {
      if (rolledBack) pushToast(msg("settings-ui-duplicate-merge-all-rolled-back"), "info");
      if (totals.groups > 0 || totals.copies > 0 || totals.pages > 0) {
        pushToast(msg("settings-ui-duplicate-merge-all-done", {
          groups: totals.groups,
          copies: totals.copies,
          pages: totals.pages,
          links: totals.links,
        }), "success");
      }
      if (cancelledByUser) pushToast(msg("settings-ui-duplicate-merge-all-cancelled", { count: totals.copies }), "info");
      if (totals.kept > 0) pushToast(msg("settings-ui-duplicate-merge-kept", { count: totals.kept }), "info");
      if (totals.failed > 0) pushToast(msg("settings-ui-duplicate-merge-all-failed", { count: totals.failed }), "error");
    }
  } catch {
    if (snapshotId) await restoreSnapshot();
    if (bindingCurrent(binding)) pushToast(msg("settings-ui-duplicate-merge-all-error"), "error");
  } finally {
    if (bindingCurrent(binding)) {
      setMergeAllCancelRequested(false);
      setMergeAllJob(null);
    }
  }
}

function removeDuplicateCopy(name: string): void {
  const current = duplicateScan();
  if (!current) return;
  const next = current.flatMap((group) => {
    const copies = group.copies.filter((copy) => copy.name !== name);
    if (copies.length < 2) return [];
    return [{ ...group, copies, wasted_bytes: group.size * (copies.length - 1) }];
  });
  setDuplicateScan(next);
}

function markDuplicateCopyReferenced(name: string): void {
  const current = duplicateScan();
  if (!current) return;
  const next = current.map((group) => ({
    ...group,
    copies: group.copies.map((copy) => copy.name === name ? { ...copy, referenced: true } : copy),
  }));
  setDuplicateScan(next);
}


async function refreshTrashStats(): Promise<void> {
  const owner = bindingOwner();
  try {
    const info = await readOwned(owner, backend().assetTrashStats());
    if (info.kind === "current") setTrashInventory(info.value);
  } catch { /* totals are informative; the next scan or reopen refreshes them */ }
}

/** Move every scanned orphan in one background backend job. Lives at module
 * scope so the run survives closing Settings or switching tabs; the final
 * totals are toasted while the same graph binding is still shown, and the
 * orphan list is rescanned after the job. */
async function trashAllOrphans(items: AssetInfo[]): Promise<void> {
  if (trashJob() !== null || dedupeJob() !== null || items.length === 0) return;
  const binding = captureBinding();
  const owner = bindingOwner();
  if (!owner()) return refuseStaleWrite("Moving those assets to the trash");
  const operationId = `asset-trash-${binding.backendGeneration}-${Date.now()}-${++trashJobSeq}`;
  const total = items.length;
  setTrashJob({ operationId, total, processed: 0, moved: 0, kept: 0, failed: 0 });
  let stopListening: (() => void) | undefined;
  try {
    const subscribed = await readOwned(owner, backend().onAssetTrashProgress((progress) => {
      if (progress.operationId !== operationId || !bindingCurrent(binding)) return;
      setTrashJob({
        operationId,
        total: progress.total,
        processed: progress.processed,
        moved: progress.moved,
        kept: progress.kept,
        failed: progress.failed,
      });
    }));
    if (subscribed.kind === "stale") return;
    stopListening = subscribed.value;
    const result = await writeOwned(owner, backend().trashOrphanAssets(items.map((a) => a.name), operationId, binding.backendGeneration));
    if (result.kind === "stale") return;
    const { moved, kept, failed, processed } = result.value;
    setTrashJob(null);
    refreshDuplicateAssetIndex();
    // The job reports totals, not failed names: rescan so the list matches disk.
    try {
      const rescanned = await readOwned(owner, backend().listOrphanAssets());
      if (rescanned.kind === "current") setOrphanScan(rescanned.value);
    } catch (error) { if (bindingCurrent(binding)) reportUiFailure("asset-inventory", error); }
    if (duplicateScan() !== null) {
      try {
        const rescanned = await readOwned(owner, backend().listDuplicateAssets());
        if (rescanned.kind === "current") setDuplicateScan(rescanned.value);
      } catch (error) { if (bindingCurrent(binding)) reportUiFailure("asset-inventory", error); }
    }
    await refreshTrashStats();
    if (moved > 0) pushToast(msg("settings-ui-moved-all-to-trash", { count: moved }), "success");
    if (kept > 0) pushToast(msg("settings-ui-trash-all-kept", { count: kept }), "info");
    const failedTotal = failed + Math.max(0, total - processed);
    if (failedTotal > 0) pushToast(msg("settings-ui-trash-all-failed", { count: failedTotal }), "error");
  } catch {
    if (!bindingCurrent(binding)) return;
    setTrashJob(null);
    pushToast(msg("settings-ui-trash-all-failed", { count: total }), "error");
  } finally {
    stopListening?.();
  }
}

/** Move the selected unreferenced duplicate copies in one background backend
 * job. Lives at module scope so it survives closing Settings or switching
 * tabs; both inventories are rescanned afterward so the page stays truthful. */
async function trashDuplicateCopies(groups: DuplicateAssetGroup[]): Promise<void> {
  if (dedupeJob() !== null || trashJob() !== null || duplicateScan() === null || groups.length === 0) return;
  const names = [...new Set(groups.flatMap(duplicateCleanupNames))];
  if (names.length === 0) return;
  const binding = captureBinding();
  const owner = bindingOwner();
  if (!owner()) return refuseStaleWrite("Moving those assets to the trash");
  if (!(await flushAll())) {
    if (bindingCurrent(binding)) pushToast(msg("settings-ui-some-pages-couldn-t-be-saved-resolve-conflicts-before"), "error");
    return;
  }
  if (!bindingCurrent(binding)) return;
  const operationId = `asset-dedupe-${binding.backendGeneration}-${Date.now()}-${++dedupeJobSeq}`;
  const total = names.length;
  setDedupeJob({ operationId, total, processed: 0, moved: 0, kept: 0, failed: 0 });
  let stopListening: (() => void) | undefined;
  try {
    const subscribed = await readOwned(owner, backend().onAssetTrashProgress((progress) => {
      if (progress.operationId !== operationId || !bindingCurrent(binding)) return;
      setDedupeJob({
        operationId,
        total: progress.total,
        processed: progress.processed,
        moved: progress.moved,
        kept: progress.kept,
        failed: progress.failed,
      });
    }));
    if (subscribed.kind === "stale") return;
    stopListening = subscribed.value;
    const result = await writeOwned(owner, backend().trashOrphanAssets(names, operationId, binding.backendGeneration));
    if (result.kind === "stale") return;
    const { moved, kept, failed, processed } = result.value;
    setDedupeJob(null);
    refreshDuplicateAssetIndex();
    try {
      const rescanned = await readOwned(owner, backend().listDuplicateAssets());
      if (rescanned.kind === "current") setDuplicateScan(rescanned.value);
    } catch (error) { if (bindingCurrent(binding)) reportUiFailure("asset-inventory", error); }
    if (orphanScan() !== null) {
      try {
        const rescanned = await readOwned(owner, backend().listOrphanAssets());
        if (rescanned.kind === "current") setOrphanScan(rescanned.value);
      } catch (error) { if (bindingCurrent(binding)) reportUiFailure("asset-inventory", error); }
    }
    await refreshTrashStats();
    if (moved > 0) pushToast(msg("settings-ui-duplicate-assets-moved", { count: moved }), "success");
    if (kept > 0) pushToast(msg("settings-ui-trash-all-kept", { count: kept }), "info");
    const failedTotal = failed + Math.max(0, total - processed);
    if (failedTotal > 0) pushToast(msg("settings-ui-duplicate-assets-failed", { count: failedTotal }), "error");
  } catch {
    if (!bindingCurrent(binding)) return;
    setDedupeJob(null);
    pushToast(msg("settings-ui-duplicate-assets-failed", { count: total }), "error");
  } finally {
    stopListening?.();
  }
}

export function AssetsTab(): JSX.Element {
  let alive = true; onCleanup(() => { alive = false; setOrphanScan(null); setDuplicateScan(null); });
  const requests = {}; const list = () => orphanScan() ?? [];
  const [busy, setBusy] = createSignal(false);
  const [dupBusy, setDupBusy] = createSignal(false);
  const [mergeBusy, setMergeBusy] = createSignal(false);
  const trashingAll = () => trashJob() !== null;
  const deduping = () => dedupeJob() !== null;
  const mergingAll = () => mergeAllJob() !== null;
  const actionBusy = () => busy() || dupBusy() || trashingAll() || deduping() || mergingAll() || mergeBusy();
  const scanned = () => orphanScan() !== null;
  const dupScanned = () => duplicateScan() !== null;
  const [visibleRows, setVisibleRows] = createSignal(ORPHAN_PAGE_ROWS);
  const [ignoredOpen, setIgnoredOpen] = createSignal(false);
  const [ignoredDupExpanded, setIgnoredDupExpanded] = createSignal(false);
  const [ignoredDupQuery, setIgnoredDupQuery] = createSignal("");
  const ignoredDupSearch = createMemo(() => new Map(ignoredDuplicateGroups().map((entry) => [entry, entry.names.map((name) => name.toLowerCase())] as const)));
  const filteredIgnoredDuplicateGroups = createMemo(() => {
    const needle = ignoredDupQuery().trim().toLowerCase();
    if (!needle) return ignoredDuplicateGroups();
    const search = ignoredDupSearch();
    return ignoredDuplicateGroups().filter((entry) => search.get(entry)?.some((name) => name.includes(needle)) ?? false);
  });
  const shownIgnoredDuplicateGroups = createMemo(() => {
    const groups = filteredIgnoredDuplicateGroups();
    return ignoredDupExpanded() ? groups : groups.slice(0, IGNORED_DUP_PAGE_ROWS);
  });
  const rows = () => list().slice(0, visibleRows());
  const info = () => trashInventory() ?? EMPTY_TRASH;
  const allDuplicateGroups = () => duplicateScan() ?? [];
  const ignoredDuplicateKeys = createMemo(() => ignoredDuplicateGroupKeySet());
  const duplicateGroups = createMemo(() => allDuplicateGroups().filter((group) =>
    !ignoredDuplicateKeys().has(duplicateGroupKeyForCopies(group.copies))));
  const cleanupCountFor = (group: DuplicateAssetGroup) => cleanableCopyCount(group);
  const duplicateCleanupCount = createMemo(() => {
    let total = 0;
    for (const group of duplicateGroups()) total += cleanupCountFor(group);
    return total;
  });
  const duplicateWasted = createMemo(() => {
    let total = 0;
    for (const group of duplicateGroups()) total += group.size * cleanupCountFor(group);
    return total;
  });
  const [dupQuery, setDupQuery] = createSignal("");
  const [dupFilter, setDupFilter] = createSignal<"all" | "cleanable" | "referenced">("all");
  const [dupKind, setDupKind] = createSignal<DuplicateAssetKind>("all");
  const [dupSort, setDupSort] = createSignal<"default" | "size" | "copies" | "name">("default");
  const [dupGroupScope, setDupGroupScope] = createSignal<ReadonlySet<string> | null>(null);
  const [dupGroupLimit, setDupGroupLimit] = createSignal(DUP_GROUP_PAGE_ROWS);
  const normalizedDupQuery = () => dupQuery().trim().toLowerCase();
  const duplicateSearchMeta = createMemo(() => new Map(duplicateGroups().map((group) => [group, {
    namesLower: group.copies.map((copy) => copy.name.toLowerCase()),
    refsLower: group.copies.flatMap((copy) => copy.referenced_by.map((ref) => ref.name.toLowerCase())),
  }] as const)));
  const duplicateKindMeta = createMemo(() => new Map(duplicateGroups().map((group) => [
    group,
    new Set(group.copies.map((copy) => duplicateAssetKind(copy.name))),
  ] as const)));
  const matchedDuplicateGroups = createMemo(() => {
    const needle = normalizedDupQuery();
    const kind = dupKind();
    const scope = dupGroupScope();
    const groups = duplicateGroups();
    if (!needle && kind === "all" && !scope) return groups;
    const metaByGroup = needle ? duplicateSearchMeta() : null;
    const kindsByGroup = kind !== "all" ? duplicateKindMeta() : null;
    return groups.filter((group) => {
      if (scope && !scope.has(duplicateGroupKeyForCopies(group.copies))) return false;
      if (kind !== "all" && kindsByGroup && !kindsByGroup.get(group)?.has(kind)) return false;
      if (metaByGroup) {
        const meta = metaByGroup.get(group);
        if (!meta) return false;
        if (!meta.namesLower.some((name) => name.includes(needle))
          && !meta.refsLower.some((name) => name.includes(needle))) return false;
      }
      return true;
    });
  });
  const matchedCleanupCounts = createMemo(() => {
    let cleanable = 0;
    let referenced = 0;
    for (const group of matchedDuplicateGroups()) {
      if (cleanupCountFor(group) > 0) cleanable++;
      else referenced++;
    }
    return { cleanable, referenced };
  });
  const sortedDuplicateGroups = createMemo(() => {
    const kind = dupKind();
    const scope = dupGroupScope();
    const groups = duplicateGroups();
    const kindMeta = kind !== "all" ? duplicateKindMeta() : null;
    const pool = scope || kindMeta
      ? groups.filter((group) => {
        if (scope && !scope.has(duplicateGroupKeyForCopies(group.copies))) return false;
        return kind === "all" || !kindMeta || kindMeta.get(group)?.has(kind) === true;
      })
      : groups;
    const sort = dupSort();
    if (sort === "default") return pool;
    const keyed = pool.map((group) => ({
      group,
      name: group.copies[0]!.name,
      copies: group.copies.length,
    }));
    keyed.sort((left, right) => {
      if (sort === "size") {
        return right.group.size - left.group.size
          || right.group.wasted_bytes - left.group.wasted_bytes
          || left.name.localeCompare(right.name);
      }
      if (sort === "copies") {
        return right.copies - left.copies
          || right.group.wasted_bytes - left.group.wasted_bytes
          || left.name.localeCompare(right.name);
      }
      return left.name.localeCompare(right.name);
    });
    return keyed.map((entry) => entry.group);
  });
  const shownDuplicateGroups = createMemo(() => {
    const filter = dupFilter();
    const needle = normalizedDupQuery();
    const metaByGroup = needle ? duplicateSearchMeta() : null;
    return sortedDuplicateGroups().filter((group) => {
      if (filter !== "all" && (filter === "cleanable" ? cleanupCountFor(group) === 0 : cleanupCountFor(group) > 0)) {
        return false;
      }
      if (!needle || !metaByGroup) return true;
      const meta = metaByGroup.get(group);
      if (!meta) return false;
      return meta.namesLower.some((name) => name.includes(needle))
        || meta.refsLower.some((name) => name.includes(needle));
    });
  });
  const visibleCleanupCount = createMemo(() => shownDuplicateGroups().reduce((sum, group) => sum + cleanupCountFor(group), 0));
  const renderedDuplicateGroups = createMemo(() => shownDuplicateGroups().slice(0, dupGroupLimit()));
  const dupGroupsRemaining = createMemo(() => Math.max(0, shownDuplicateGroups().length - renderedDuplicateGroups().length));
  const dupFiltersActive = createMemo(() => normalizedDupQuery().length > 0 || dupFilter() !== "all" || dupKind() !== "all");
  const dupScopeFiltered = () => dupFiltersActive() || dupGroupScope() !== null;
  const clearDupFilters = () => {
    setDupQuery("");
    setDupFilter("all");
    setDupKind("all");
    setDupGroupLimit(DUP_GROUP_PAGE_ROWS);
  };
  const focusDuplicateGroup = (group: DuplicateAssetGroup) => {
    setDupGroupScope(new Set([duplicateGroupKeyForCopies(group.copies)]));
    clearDupFilters();
  };
  const dupFilterOptions = [
    { id: "all", i18nKey: "settings-ui-dup-filter-all", count: () => matchedDuplicateGroups().length },
    { id: "cleanable", i18nKey: "settings-ui-dup-filter-cleanable", count: () => matchedCleanupCounts().cleanable },
    { id: "referenced", i18nKey: "settings-ui-dup-filter-referenced", count: () => matchedCleanupCounts().referenced },
  ] as const;
  const ignoreGroup = (group: DuplicateAssetGroup) => {
    const names = group.copies.map((copy) => copy.name);
    if (!ignoreDuplicateGroup(names)) return;
    const key = duplicateGroupKeyForCopies(group.copies);
    pushToast(msg("settings-ui-duplicate-group-ignored-toast", { count: names.length }), "info", {
      action: { label: msg("toasts-undo"), run: () => unignoreDuplicateGroup(key) },
    });
  };
  const ignoreShownGroups = () => {
    const groups = shownDuplicateGroups();
    const keys: string[] = [];
    for (const group of groups) {
      if (ignoreDuplicateGroup(group.copies.map((copy) => copy.name))) {
        keys.push(duplicateGroupKeyForCopies(group.copies));
      }
    }
    if (keys.length === 0) return;
    pushToast(msg("settings-ui-duplicate-groups-ignored-toast", { count: keys.length }), "info", {
      action: { label: msg("toasts-undo"), run: () => unignoreDuplicateGroups(keys) },
    });
  };
  const restoreAllIgnoredGroups = () => {
    const snapshot = snapshotIgnoredDuplicateGroups();
    if (snapshot.length === 0) return;
    const count = snapshot.length;
    unignoreAllDuplicateGroups();
    setIgnoredDupExpanded(false);
    setIgnoredDupQuery("");
    pushToast(msg("settings-ui-duplicate-groups-restored-toast", { count }), "info", {
      action: { label: msg("toasts-undo"), run: () => restoreIgnoredDuplicateGroups(snapshot) },
    });
  };
  const restoreShownIgnoredGroups = () => {
    const snapshot = filteredIgnoredDuplicateGroups().map((group) => ({
      key: group.key,
      names: [...group.names],
      at: group.at,
    }));
    if (snapshot.length === 0) return;
    const count = snapshot.length;
    unignoreDuplicateGroups(snapshot.map((group) => group.key));
    setIgnoredDupExpanded(false);
    setIgnoredDupQuery("");
    pushToast(msg("settings-ui-duplicate-groups-restored-toast", { count }), "info", {
      action: { label: msg("toasts-undo"), run: () => restoreIgnoredDuplicateGroups(snapshot) },
    });
  };
  const restoreIgnoredGroup = (entry: IgnoredDuplicateGroup) => {
    const snapshot = [{ key: entry.key, names: [...entry.names], at: entry.at }];
    unignoreDuplicateGroup(entry.key);
    pushToast(msg("settings-ui-ignored-duplicate-restored-one-toast", { name: entry.names.join(" · ") }), "info", {
      action: { label: msg("toasts-undo"), run: () => restoreIgnoredDuplicateGroups(snapshot) },
    });
  };
  createEffect(() => { orphanScan(); setVisibleRows(ORPHAN_PAGE_ROWS); });

  const fmtSize = (n: number) => t("settings-prose-file-size", n >= 1 << 20 ? { value: (n / (1 << 20)).toFixed(1), unit: "MB" } : n >= 1024 ? { value: String(Math.round(n / 1024)), unit: "KB" } : { value: String(n), unit: "B" });
  const fmtDate = (secs: number | null) => secs == null ? "" : new Date(secs * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  const total = () => list().reduce((s, a) => s + a.size, 0);
  const protectedTrashCount = () =>
    info().pages + info().journals + info().conflicts + info().other;
  const protectedTrashArgs = () => {
    const { pages, journals, conflicts, other } = info();
    return { pages, journals, conflicts, other, beforeJournals: pages ? 1 : 0, beforeConflicts: pages || journals ? 1 : 0, beforeOther: pages || journals || conflicts ? 1 : 0 };
  };

  const refresh = async () => {
    if (dupBusy() || deduping() || mergingAll() || mergeBusy()) return;
    const owner = latestOwner(requests, "scan", graphOwner(() => alive));
    setBusy(true);
    try {
      // Persist edits first so a just-deleted block's media counts as orphaned
      // (and a just-inserted one counts as referenced).
      if (!(await flushAll())) {
        if (!owner()) return;
        pushToast(msg("settings-ui-some-pages-couldn-t-be-saved-resolve-conflicts-before"), "error");
        return;
      }
      const assets = await readOwned(owner, backend().listOrphanAssets());
      if (assets.kind === "stale") return;
      setOrphanScan(assets.value);
      await refreshTrashStats();
    } catch (e) {
      if (owner()) reportUiFailure("asset-inventory", e);
    } finally {
      if (owner()) setBusy(false);
    }
  };

  const refreshDuplicates = async () => {
    if (busy() || trashingAll() || deduping() || mergingAll() || mergeBusy()) return;
    const owner = latestOwner(requests, "duplicates", graphOwner(() => alive));
    setDupBusy(true);
    try {
      // Save pending edits first so reference badges match what the user sees.
      if (!(await flushAll())) {
        if (!owner()) return;
        pushToast(msg("settings-ui-some-pages-couldn-t-be-saved-resolve-conflicts-before"), "error");
        return;
      }
      const groups = await readOwned(owner, backend().listDuplicateAssets());
      if (groups.kind === "stale") return;
      setDuplicateScan(groups.value);
    } catch (e) {
      if (owner()) reportUiFailure("asset-inventory", e);
    } finally {
      if (owner()) setDupBusy(false);
    }
  };

  onMount(() => {
    const requestedGroupKeys = takeDuplicateAssetGroupKeysRequest();
    if (requestedGroupKeys && requestedGroupKeys.length > 0) {
      setDupKind("all");
      setDupGroupScope(new Set(requestedGroupKeys));
    }
    void refreshTrashStats();
    if (takeDuplicateAssetScanRequest()) void refreshDuplicates();
  });

  const mergeGroup = async (group: DuplicateAssetGroup, keeper: string) => {
    if (actionBusy()) return;
    if (duplicateScan() === null) return refuseStaleWrite("Merging duplicate assets");
    const others = group.copies.map((copy) => copy.name).filter((name) => name !== keeper);
    if (!keeper || !group.copies.some((copy) => copy.name === keeper) || others.length === 0) return;
    const binding = captureBinding();
    const owner = bindingOwner();
    if (!owner()) return refuseStaleWrite("Merging duplicate assets");
    const referrerPages = new Set<string>();
    for (const copy of group.copies) {
      if (copy.name === keeper) continue;
      for (const ref of copy.referenced_by) referrerPages.add(`${ref.kind}\0${ref.name}`);
    }
    const confirmed = await readOwned(owner, backend().confirm(
      referrerPages.size > 0
        ? t("settings-ui-duplicate-merge-confirm", {
            count: others.length,
            keeper,
            pages: referrerPages.size,
          })
        : t("settings-ui-duplicate-merge-confirm-trash", {
            count: others.length,
            keeper,
          }),
      { okLabel: t("settings-ui-duplicate-merge-ok"), cancelLabel: t("confirm-cancel") },
    ));
    if (confirmed.kind === "stale" || !confirmed.value) return;
    if (!bindingCurrent(binding)) return;
    setMergeBusy(true);
    let snapshotId: string | null = null;
    try {
      if (!(await flushAll())) {
        if (alive) pushToast(msg("settings-ui-some-pages-couldn-t-be-saved-resolve-conflicts-before"), "error");
        return;
      }
      const assetNames = [keeper, ...others];
      const createSnapshot = backend().createMergeSnapshot;
      if (typeof createSnapshot === "function") {
        try {
          const created = await writeOwned(owner, createSnapshot.call(backend(), assetNames));
          if (created.kind === "current") snapshotId = created.value;
        } catch { /* merge proceeds without rollback if snapshot creation fails */ }
      }
      const result = await writeOwned(owner, backend().mergeDuplicateAssets(keeper, others, binding.backendGeneration));
      if (result.kind === "stale") return;
      let outcome = result.value;
      if (outcome.failed.length > 0 && snapshotId) {
        const restore = backend().restoreMergeSnapshot;
        if (typeof restore === "function") {
          try {
            const restored = await writeOwned(owner, restore.call(backend(), snapshotId));
            if (restored.kind === "current") {
              snapshotId = null;
              outcome = { ...outcome, trashed: [], rewrittenPages: 0, rewrittenLinks: 0, kept: [] };
              pushToast(msg("settings-ui-duplicate-merge-rolled-back"), "info");
            }
          } catch { /* keep the per-item failure report */ }
        }
      }
      if (snapshotId) {
        const discard = backend().discardMergeSnapshot;
        if (typeof discard === "function") {
          try { await writeOwned(owner, discard.call(backend(), snapshotId)); } catch { /* best-effort cleanup */ }
        }
        snapshotId = null;
      }
      refreshDuplicateAssetIndex();
      try {
        const rescanned = await readOwned(owner, backend().listDuplicateAssets());
        if (rescanned.kind === "current") setDuplicateScan(rescanned.value);
      } catch (error) { if (bindingCurrent(binding)) reportUiFailure("asset-inventory", error); }
      if (orphanScan() !== null) {
        try {
          const rescanned = await readOwned(owner, backend().listOrphanAssets());
          if (rescanned.kind === "current") setOrphanScan(rescanned.value);
        } catch (error) { if (bindingCurrent(binding)) reportUiFailure("asset-inventory", error); }
      }
      await refreshTrashStats();
      if (outcome.trashed.length > 0 || outcome.rewrittenPages > 0) {
        pushToast(msg("settings-ui-duplicate-merge-done", {
          keeper: outcome.keeper,
          count: outcome.trashed.length,
          pages: outcome.rewrittenPages,
          links: outcome.rewrittenLinks,
        }), "success");
      }
      if (outcome.kept.length > 0) {
        pushToast(msg("settings-ui-duplicate-merge-kept", { count: outcome.kept.length }), "info");
      }
      if (outcome.failed.length > 0) {
        pushToast(msg("settings-ui-duplicate-merge-failed", { count: outcome.failed.length }), "error");
      }
    } catch (e) {
      if (bindingCurrent(binding)) {
        pushToast(msg("settings-ui-duplicate-merge-error", { value1: String(e) }), "error");
      }
    } finally {
      if (alive) setMergeBusy(false);
    }
  };
  const mergeAllGroups = async (groups: DuplicateAssetGroup[] = duplicateGroups()) => {
    if (!groups.length || actionBusy()) return;
    if (duplicateScan() === null) return refuseStaleWrite("Merging duplicate assets");
    const binding = captureBinding();
    const owner = bindingOwner();
    if (!owner()) return refuseStaleWrite("Merging duplicate assets");
    const confirmed = await readOwned(owner, backend().confirm(
      t("settings-ui-duplicate-merge-all-confirm", { count: groups.length }),
      { okLabel: t("settings-ui-duplicate-merge-all-ok"), cancelLabel: t("confirm-cancel") },
    ));
    if (confirmed.kind === "stale" || !confirmed.value) return;
    if (!bindingCurrent(binding)) return;
    await mergeAllDuplicateGroups(groups);
  };

  const open = async (a: AssetInfo | DuplicateAssetCopy) => {
    const binding = captureBinding();
    const owner = graphOwner();
    try {
      await readOwned(owner, backend().openAsset(a.name, binding.backendGeneration));
    } catch (e) {
      pushToast(msg("settings-ui-couldn-t-open", { name: a.name, value1: String(e) }), "error");
    }
  };
  const reveal = async (a: DuplicateAssetCopy) => {
    const binding = captureBinding();
    const owner = graphOwner();
    try {
      await readOwned(owner, backend().revealAsset(a.name, binding.backendGeneration));
    } catch (e) {
      pushToast(msg("settings-ui-couldn-t-reveal", { name: a.name, value1: String(e) }), "error");
    }
  };
  const openReferrer = (ref: AssetReferrer) => {
    openPage(ref.name, ref.kind);
    closeSettings();
  };
  const trash = async (a: AssetInfo) => {
    if (actionBusy()) return;
    if (orphanScan() === null) return refuseStaleWrite("Moving that asset to the trash");
    const binding = captureBinding();
    const owner = bindingOwner();
    // Recoverable trash moves directly; emptying trash still asks.
    try {
      const result = await writeOwned(owner, backend().trashAsset(a.name, binding.backendGeneration));
      if (result.kind === "stale") return;
      if (result.value === "referenced") {
        // A page started using the file after the scan (typed outcome, GH #623): keep it.
        if (alive) {
          setOrphanScan(list().filter((x) => x.name !== a.name));
          markDuplicateCopyReferenced(a.name);
        }
        pushToast(msg("settings-ui-is-used-by-a-page-now-so-it-was", { name: a.name }), "info");
        return;
      }
      if (alive) {
        setOrphanScan(list().filter((x) => x.name !== a.name));
        removeDuplicateCopy(a.name);
      }
      refreshDuplicateAssetIndex();
      pushToast(msg("settings-ui-moved-to-trash", { name: a.name }), "success");
      await refreshTrashStats();
    } catch (e) {
      pushToast(msg("settings-ui-couldn-t-trash", { value1: String(e) }), "error");
    }
  };
  const trashAll = () => {
    const items = list();
    if (!items.length || actionBusy()) return;
    if (orphanScan() === null) return refuseStaleWrite("Moving those assets to the trash");
    void trashAllOrphans(items);
  };
  const trashCopy = async (group: DuplicateAssetGroup, copy: DuplicateAssetCopy) => {
    if (actionBusy()) return;
    if (duplicateScan() === null) return refuseStaleWrite("Moving that asset to the trash");
    if (!duplicateCleanupNames(group).includes(copy.name)) return;
    const binding = captureBinding();
    const owner = bindingOwner();
    try {
      // Save pending edits first so a just-typed reference protects this copy.
      if (!(await flushAll())) {
        if (alive) pushToast(msg("settings-ui-some-pages-couldn-t-be-saved-resolve-conflicts-before"), "error");
        return;
      }
      if (!bindingCurrent(binding)) return;
      const result = await writeOwned(owner, backend().trashAsset(copy.name, binding.backendGeneration));
      if (result.kind === "stale") return;
      if (result.value === "referenced") {
        if (alive) {
          markDuplicateCopyReferenced(copy.name);
          if (orphanScan() !== null) setOrphanScan(list().filter((x) => x.name !== copy.name));
        }
        pushToast(msg("settings-ui-is-used-by-a-page-now-so-it-was", { name: copy.name }), "info");
        return;
      }
      if (alive) {
        removeDuplicateCopy(copy.name);
        if (orphanScan() !== null) setOrphanScan(list().filter((x) => x.name !== copy.name));
      }
      refreshDuplicateAssetIndex();
      pushToast(msg("settings-ui-moved-to-trash", { name: copy.name }), "success");
      await refreshTrashStats();
    } catch (e) {
      pushToast(msg("settings-ui-couldn-t-trash", { value1: String(e) }), "error");
    }
  };
  const emptyTrash = async () => {
    const binding = captureBinding();
    const owner = bindingOwner();
    const current = info();
    if (!current.count) return;
    const confirmed = await readOwned(owner, backend().confirm(
        t("settings-asset-trash-confirmation", { count: current.count, size: fmtSize(current.bytes) }),
        { okLabel: t("confirm-empty-trash"), cancelLabel: t("confirm-cancel") },
      ));
    if (confirmed.kind === "stale" || !confirmed.value) return;
    try {
      const result = await writeOwned(owner, backend().emptyAssetTrash(binding.backendGeneration));
      if (result.kind === "stale") return;
      const n = result.value;
      await refreshTrashStats();
      pushToast(msg("settings-asset-trash-emptied", { count: n }), "success");
    } catch (e) {
      pushToast(msg("settings-ui-couldn-t-empty-trash", { value1: String(e) }), "error");
    }
  };
  return (
    <>
      <div class="settings-section" {...settingAttributes(settings["settings-orphaned-media"])}>
        {settingLabel(settings["settings-orphaned-media"])}
        <button class="settings-btn" style={{ "margin-left": "10px" }} disabled={actionBusy()} onClick={() => void refresh()}>
          {busy() ? t("settings-scanning") : scanned() ? t("settings-rescan") : t("settings-scan-for-orphans")}
        </button>
        <Show when={list().length > 0}>
          <button
            class="settings-btn"
            style={{ "margin-left": "8px" }}
            disabled={actionBusy()}
            onClick={() => trashAll()}
          >{trashingAll() ? t("settings-trashing-assets") : t("settings-ui-trash-all")}</button>
        </Show>
        <Show when={info().count > 0}>
          <button
            class="settings-btn settings-btn-danger"
            style={{ "margin-left": "8px" }}
            disabled={actionBusy()}
            onClick={() => void emptyTrash()}
            title={t("settings-ui-permanently-delete-asset-files-in-logseq-tine-trash")}
          >{t("settings-ui-empty-asset-trash", { count: info().count })}</button>
        </Show>
      </div>
      <Show when={trashJob()}>
        {(job) => (
          <div class="settings-hint settings-block" role="status">
            {t("settings-trashing-assets-progress", { processed: job().processed, total: job().total })}
          </div>
        )}
      </Show>
      <Show when={protectedTrashCount() > 0}>
        <div class="settings-hint settings-block">{t("settings-trash-protected-summary", protectedTrashArgs())}</div>
      </Show>
      <div class="settings-hint settings-block"><Rich message={settingHint(settings["settings-orphaned-media"])} /></div>
      <Show when={scanned()}>
        <Show
          when={list().length}
          fallback={<div class="settings-hint settings-block">{t("settings-ui-no-orphaned-media-every-asset-is-referenced")}</div>}
        >
          <div class="settings-hint settings-block">{t("settings-orphaned-assets-summary", { count: list().length, size: fmtSize(total()) })}</div>
          <div class="settings-backups">
            <For each={rows()}>
              {(a) => (
                <div class="settings-asset-row">
                  <button class="settings-asset-name mono" title={t("settings-ui-open-in-the-default-app")} onClick={() => void open(a)}>
                    {a.name}
                  </button>
                  <span class="settings-asset-date">{fmtDate(a.modified)}</span>
                  <span class="settings-backup-files mono">{fmtSize(a.size)}</span>
                  <button class="settings-btn" disabled={actionBusy()} onClick={() => void trash(a)}>{t("settings-ui-trash")}</button>
                </div>
              )}
            </For>
          </div>
          <Show when={list().length > visibleRows()}>
            <button class="settings-btn" style={{ "margin-top": "8px" }} onClick={() => setVisibleRows((n) => n + ORPHAN_PAGE_ROWS)}>
              {t("settings-orphan-list-show-more", { count: Math.min(ORPHAN_PAGE_ROWS, list().length - visibleRows()) })}
            </button>
          </Show>
        </Show>
      </Show>

      <div class="settings-section" style={{ "margin-top": "18px" }} {...settingAttributes(settings["settings-duplicate-assets"])}>
        {settingLabel(settings["settings-duplicate-assets"])}
        <button class="settings-btn" style={{ "margin-left": "10px" }} disabled={actionBusy()} onClick={() => void refreshDuplicates()}>
          {dupBusy() ? t("settings-scanning") : dupScanned() ? t("settings-rescan") : t("settings-scan-for-duplicates")}
        </button>
        <Show when={visibleCleanupCount() > 0}>
          <button
            class="settings-btn"
            style={{ "margin-left": "8px" }}
            disabled={actionBusy()}
            onClick={() => void trashDuplicateCopies(shownDuplicateGroups())}
          >{deduping() ? t("settings-trashing-assets") : t("settings-ui-clean-all-duplicate-copies", { count: visibleCleanupCount() })}</button>
        </Show>
        <Show when={shownDuplicateGroups().length > 0}>
          <button
            class="settings-btn"
            style={{ "margin-left": "8px" }}
            disabled={actionBusy()}
            title={t("settings-ui-duplicate-merge-all-title")}
            onClick={() => void mergeAllGroups(shownDuplicateGroups())}
          >{mergingAll() ? t("settings-ui-duplicate-merge-busy") : t("settings-ui-duplicate-merge-all", { count: shownDuplicateGroups().length })}</button>
        </Show>
        <Show when={dupScopeFiltered() && shownDuplicateGroups().length > 0}>
          <button
            class="settings-btn"
            style={{ "margin-left": "8px" }}
            onClick={ignoreShownGroups}
          >{t("settings-ui-ignore-shown-duplicate-groups", { count: shownDuplicateGroups().length })}</button>
        </Show>
      </div>
      <Show when={mergeAllJob()}>
        {(job) => (
          <div class="settings-hint settings-block" role="status">
            {t("settings-ui-duplicate-merge-all-progress", { done: job().done, total: job().total })}
            <button
              type="button"
              class="settings-btn"
              style={{ "margin-left": "8px" }}
              data-merge-all-cancel
              disabled={mergeAllCancelRequested()}
              onClick={() => setMergeAllCancelRequested(true)}
            >
              {t(mergeAllCancelRequested() ? "settings-ui-duplicate-merge-all-cancelling" : "settings-ui-duplicate-merge-all-cancel")}
            </button>
          </div>
        )}
      </Show>
      <Show when={dedupeJob()}>
        {(job) => (
          <div class="settings-hint settings-block" role="status">
            {t("settings-trashing-assets-progress", { processed: job().processed, total: job().total })}
          </div>
        )}
      </Show>
      <div class="settings-hint settings-block"><Rich message={settingHint(settings["settings-duplicate-assets"])} /></div>
      <Show when={dupScanned()}>
        <Show
          when={duplicateGroups().length}
          fallback={
            <div class="settings-hint settings-block">
              {allDuplicateGroups().length > 0
                ? t("settings-ui-all-duplicate-groups-ignored")
                : t("settings-ui-no-duplicate-assets")}
            </div>
          }
        >
          <div class="settings-hint settings-block">
            {t("settings-ui-duplicate-assets-summary", {
              groups: duplicateGroups().length,
              copies: duplicateCleanupCount(),
              size: fmtSize(duplicateWasted()),
            })}
          </div>
          <Show when={dupGroupScope()}>
            <div class="settings-hint settings-block settings-dup-scope" data-dup-group-scope>
              <span>{t("settings-ui-duplicate-group-scope-hint")}</span>
              <button
                type="button"
                class="settings-btn"
                data-dup-group-scope-clear
                onClick={() => {
                  setDupGroupScope(null);
                  setDupGroupLimit(DUP_GROUP_PAGE_ROWS);
                }}
              >{t("settings-ui-duplicate-group-scope-clear")}</button>
            </div>
          </Show>
          <Show when={dupScopeFiltered() && !dupGroupScope()}>
            <div class="settings-hint settings-block" data-dup-scope-hint>
              {t("settings-ui-duplicate-filtered-scope-hint", { count: shownDuplicateGroups().length })}
            </div>
          </Show>
          <div class="settings-dup-controls">
            <input
              type="search"
              class="settings-dup-search"
              value={dupQuery()}
              placeholder={t("settings-ui-filter-duplicate-files")}
              aria-label={t("settings-ui-filter-duplicate-files")}
              onInput={(event) => {
                setDupQuery(event.currentTarget.value);
                setDupGroupLimit(DUP_GROUP_PAGE_ROWS);
              }}
            />
            <div class="settings-dup-filters" role="group" aria-label={t("settings-ui-filter-duplicate-groups")}>
              <For each={dupFilterOptions}>
                {(option) => (
                  <button
                    type="button"
                    class="settings-dup-filter"
                    classList={{ active: dupFilter() === option.id }}
                    data-dup-filter={option.id}
                    aria-pressed={dupFilter() === option.id}
                    onClick={() => {
                      setDupFilter(option.id);
                      setDupGroupLimit(DUP_GROUP_PAGE_ROWS);
                    }}
                  >
                    {t(option.i18nKey)} ({option.count()})
                  </button>
                )}
              </For>
            </div>
            <select
              class="settings-dup-kind"
              data-dup-kind
              aria-label={t("settings-ui-filter-duplicate-kind")}
              value={dupKind()}
              onChange={(event) => {
                setDupKind(event.currentTarget.value as DuplicateAssetKind);
                setDupGroupLimit(DUP_GROUP_PAGE_ROWS);
              }}
            >
              <For each={DUP_KIND_OPTIONS}>
                {(option) => <option value={option.id}>{t(option.i18nKey)}</option>}
              </For>
            </select>
            <select
              class="settings-dup-sort"
              aria-label={t("settings-ui-sort-duplicate-groups")}
              value={dupSort()}
              onChange={(event) => {
                setDupSort(event.currentTarget.value as "default" | "size" | "copies" | "name");
                setDupGroupLimit(DUP_GROUP_PAGE_ROWS);
              }}
            >
              <option value="default">{t("settings-ui-sort-default")}</option>
              <option value="size">{t("settings-ui-sort-size")}</option>
              <option value="copies">{t("settings-ui-sort-copies")}</option>
              <option value="name">{t("settings-ui-sort-name")}</option>
            </select>
            <Show when={dupFiltersActive()}>
              <button
                type="button"
                class="settings-btn"
                data-dup-clear-filters
                onClick={clearDupFilters}
              >{t("settings-ui-clear-dup-filters")}</button>
            </Show>
          </div>
          <Show when={shownDuplicateGroups().length === 0}>
            <div class="settings-hint settings-block">{t("settings-ui-no-duplicate-groups-match")}</div>
          </Show>
          <For each={renderedDuplicateGroups()}>
            {(group) => {
              const copies = createMemo(() => orderedCopies(group));
              const hasReferenced = createMemo(() => copies().some((copy) => copy.referenced));
              const keeper = createMemo(() => hasReferenced() ? null : copies()[0]?.name ?? null);
              const cleanup = createMemo(() => hasReferenced()
                ? group.copies.filter((copy) => !copy.referenced).map((copy) => copy.name)
                : copies().slice(1).map((copy) => copy.name));
              const allReferenced = createMemo(() => copies().every((copy) => copy.referenced));
              const defaultKeeper = createMemo(() => (copies().find((copy) => copy.referenced) ?? copies()[0])?.name ?? "");
              const [mergeKeeper, setMergeKeeper] = createSignal(defaultKeeper());
              const [copiesExpanded, setCopiesExpanded] = createSignal(false);
              const shownCopies = () => copiesExpanded() ? copies() : copies().slice(0, DUP_COPY_PAGE_ROWS);
              const focusedGroup = () => {
                const scope = dupGroupScope();
                return scope !== null && scope.size === 1 && scope.has(duplicateGroupKeyForCopies(group.copies));
              };
              return (
                <div class="settings-duplicate-group">
                  <div class="settings-duplicate-group-head">
                    <span class="settings-duplicate-group-title">
                      {t("settings-ui-duplicate-group-summary", { count: group.copies.length, size: fmtSize(group.size) })}
                    </span>
                    <span class="settings-duplicate-group-actions">
                      <Show when={!focusedGroup()}>
                        <button
                          type="button"
                          class="settings-btn"
                          data-dup-group-focus
                          disabled={actionBusy()}
                          onClick={() => focusDuplicateGroup(group)}
                        >{t("settings-ui-focus-duplicate-group")}</button>
                      </Show>
                      <Show when={cleanup().length > 0}>
                        <button type="button" class="settings-btn" disabled={actionBusy()} onClick={() => void trashDuplicateCopies([group])}>
                          {t("settings-ui-clean-duplicate-copies")}
                        </button>
                      </Show>
                      <button
                        type="button"
                        class="settings-btn"
                        disabled={actionBusy()}
                        onClick={() => ignoreGroup(group)}
                      >{t("settings-ui-ignore-duplicate-group")}</button>
                    </span>
                  </div>
                  <div class="settings-duplicate-merge-row">
                    <label class="settings-dup-merge-label" for={`dup-merge-${group.hash}-${group.copies.length}`}>
                      {t("settings-ui-duplicate-merge-keeper")}
                    </label>
                    <select
                      id={`dup-merge-${group.hash}-${group.copies.length}`}
                      class="settings-dup-merge-select mono"
                      disabled={actionBusy()}
                      value={mergeKeeper()}
                      onChange={(event) => setMergeKeeper(event.currentTarget.value)}
                    >
                      <For each={copies()}>
                        {(copy) => (
                          <option value={copy.name}>
                            {copy.name} · {copy.referenced
                              ? t("settings-ui-referenced-asset")
                              : t("settings-ui-unreferenced-asset")}
                          </option>
                        )}
                      </For>
                    </select>
                    <button
                      type="button"
                      class="settings-btn settings-dup-merge-btn"
                      disabled={actionBusy()}
                      title={t("settings-ui-duplicate-merge-title")}
                      onClick={() => void mergeGroup(group, mergeKeeper())}
                    >{mergeBusy() ? t("settings-ui-duplicate-merge-busy") : t("settings-ui-duplicate-merge-action")}</button>
                  </div>
                  <Show when={allReferenced()}>
                    <div class="settings-hint settings-duplicate-group-note">{t("settings-ui-all-copies-referenced")}</div>
                  </Show>
                  <For each={shownCopies()}>
                    {(copy) => {
                      const kept = () => keeper() === copy.name;
                      const [refsExpanded, setRefsExpanded] = createSignal(false);
                      const shownReferrers = () => refsExpanded()
                        ? copy.referenced_by
                        : copy.referenced_by.slice(0, DUP_REFERRER_LIMIT);
                      return (
                        <div class="settings-asset-row settings-duplicate-row" classList={{ "merge-keeper": mergeKeeper() === copy.name }}>
                          <button type="button" class="settings-asset-name mono" title={t("settings-ui-open-in-the-default-app")} onClick={() => void open(copy)}>
                            {copy.name}
                          </button>
                          <button
                            type="button"
                            class="settings-dup-reveal"
                            title={t("settings-ui-reveal-in-file-manager")}
                            aria-label={t("settings-ui-reveal-in-file-manager")}
                            onClick={() => void reveal(copy)}
                          >📁</button>
                          <span class="settings-asset-date">{fmtDate(copy.modified)}</span>
                          <span class="settings-backup-files mono">{fmtSize(copy.size)}</span>
                          <span class="settings-duplicate-meta">
                            <Show when={mergeKeeper() === copy.name}>
                              <span class="settings-dup-badge settings-dup-merge-keeper">{t("settings-ui-duplicate-merge-keeper-badge")}</span>
                            </Show>
                            <Show
                              when={copy.referenced}
                              fallback={
                                <Show
                                  when={kept()}
                                  fallback={<span class="settings-dup-badge settings-dup-unreferenced">{t("settings-ui-unreferenced-asset")}</span>}
                                >
                                  <span class="settings-dup-badge settings-dup-keep">{t("settings-ui-keep-duplicate-copy")}</span>
                                </Show>
                              }
                            >
                              <span class="settings-dup-badge settings-dup-referenced">{t("settings-ui-referenced-asset")}</span>
                              <For each={shownReferrers()}>
                                {(ref) => (
                                  <button
                                    type="button"
                                    class="settings-dup-page-link"
                                    title={t("settings-ui-open-referring-page", { name: ref.name })}
                                    onClick={() => openReferrer(ref)}
                                  >{ref.name}</button>
                                )}
                              </For>
                              <Show when={copy.referenced_by.length > DUP_REFERRER_LIMIT}>
                                <button
                                  type="button"
                                  class="settings-dup-ref-toggle"
                                  data-dup-ref-toggle
                                  aria-expanded={refsExpanded()}
                                  onClick={() => setRefsExpanded((expanded) => !expanded)}
                                >
                                  {refsExpanded()
                                    ? t("settings-ui-dup-ref-less")
                                    : t("settings-ui-dup-ref-more", { count: copy.referenced_by.length - DUP_REFERRER_LIMIT })}
                                </button>
                              </Show>
                            </Show>
                            <Show when={!copy.referenced && !kept()}>
                              <button type="button" class="settings-btn" disabled={actionBusy()} onClick={() => void trashCopy(group, copy)}>
                                {t("settings-ui-trash")}
                              </button>
                            </Show>
                          </span>
                        </div>
                      );
                    }}
                  </For>
                  <Show when={copies().length > DUP_COPY_PAGE_ROWS}>
                    <button
                      type="button"
                      class="settings-btn settings-dup-copies-toggle"
                      data-dup-copies-toggle
                      aria-expanded={copiesExpanded()}
                      onClick={() => setCopiesExpanded((expanded) => !expanded)}
                    >
                      {copiesExpanded()
                        ? t("settings-ui-dup-copies-less")
                        : t("settings-ui-dup-copies-more", { count: copies().length - DUP_COPY_PAGE_ROWS })}
                    </button>
                  </Show>
                </div>
              );
            }}
          </For>
          <Show when={dupGroupsRemaining() > 0 || dupGroupLimit() > DUP_GROUP_PAGE_ROWS}>
            <button
              type="button"
              class="settings-btn settings-dup-groups-toggle"
              data-dup-groups-toggle
              aria-expanded={dupGroupsRemaining() === 0}
              onClick={() => {
                if (dupGroupsRemaining() > 0) setDupGroupLimit((limit) => limit + DUP_GROUP_PAGE_ROWS);
                else setDupGroupLimit(DUP_GROUP_PAGE_ROWS);
              }}
            >
              {dupGroupsRemaining() > 0
                ? t("settings-ui-dup-groups-more", { count: Math.min(DUP_GROUP_PAGE_ROWS, dupGroupsRemaining()) })
                : t("settings-ui-dup-groups-less")}
            </button>
          </Show>
        </Show>
        <Show when={ignoredDuplicateGroups().length > 0}>
          <div class="settings-block settings-duplicate-ignored">
            <button type="button" class="settings-btn" onClick={() => setIgnoredOpen((open) => !open)}>
              {t("settings-ui-ignored-duplicate-groups", { count: ignoredDuplicateGroups().length })}
            </button>
            <Show when={ignoredOpen()}>
              <Show when={ignoredDuplicateGroups().length > IGNORED_DUP_PAGE_ROWS || ignoredDupQuery().trim().length > 0}>
                <input
                  type="search"
                  class="settings-dup-search settings-dup-ignored-search"
                  value={ignoredDupQuery()}
                  placeholder={t("settings-ui-ignored-duplicate-search")}
                  aria-label={t("settings-ui-ignored-duplicate-search")}
                  data-dup-ignored-search
                  onInput={(event) => {
                    setIgnoredDupQuery(event.currentTarget.value);
                    setIgnoredDupExpanded(false);
                  }}
                />
              </Show>
              <Show when={filteredIgnoredDuplicateGroups().length === 0}>
                <p class="settings-dup-ignored-empty">{t("settings-ui-ignored-duplicate-no-match")}</p>
              </Show>
              <div class="settings-backups">
                <For each={shownIgnoredDuplicateGroups()}>
                  {(entry) => (
                    <div class="settings-duplicate-ignored-row">
                      <span class="mono">{entry.names.join(" · ")}</span>
                      <button type="button" class="settings-btn" onClick={() => restoreIgnoredGroup(entry)}>
                        {t("settings-ui-ignored-duplicate-restore")}
                      </button>
                    </div>
                  )}
                </For>
              </div>
              <Show when={filteredIgnoredDuplicateGroups().length > IGNORED_DUP_PAGE_ROWS}>
                <button
                  type="button"
                  class="settings-btn"
                  style={{ "margin-top": "8px", "margin-right": "8px" }}
                  data-dup-ignored-toggle
                  aria-expanded={ignoredDupExpanded()}
                  onClick={() => setIgnoredDupExpanded((expanded) => !expanded)}
                >
                  {ignoredDupExpanded()
                    ? t("settings-ui-ignored-duplicate-less")
                    : t("settings-ui-ignored-duplicate-more", { count: filteredIgnoredDuplicateGroups().length - IGNORED_DUP_PAGE_ROWS })}
                </button>
              </Show>
              <Show when={ignoredDupQuery().trim().length > 0 && filteredIgnoredDuplicateGroups().length > 0}>
                <button
                  type="button"
                  class="settings-btn"
                  style={{ "margin-top": "8px", "margin-right": "8px" }}
                  data-dup-ignored-restore-shown
                  onClick={restoreShownIgnoredGroups}
                >
                  {t("settings-ui-ignored-duplicate-restore-filtered", { count: filteredIgnoredDuplicateGroups().length })}
                </button>
              </Show>
              <button type="button" class="settings-btn" style={{ "margin-top": "8px" }} onClick={restoreAllIgnoredGroups}>
                {t("settings-ui-ignored-duplicate-restore-all", { count: ignoredDuplicateGroups().length })}
              </button>
            </Show>
          </div>
        </Show>
      </Show>
    </>
  );
}