import { settingLabel, settingAttributes, settingHint } from "./settingsField";
import { settings } from "./settingDefinitions";
import { For, Show, createEffect, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { Rich } from "../i18n/Rich";
import { msg, t } from "../i18n";
import { backend } from "../backend";
import { flushAll } from "../document";
import { bindingCurrent, captureBinding, graphScopedSignal, refuseStaleWrite } from "../binding";
import { bindingOwner, graphOwner, latestOwner, readOwned, writeOwned } from "../owned";
import { reportUiFailure } from "../uiFailure";
import { pushToast } from "../toasts";
import type { AssetInfo, TrashStats } from "../types";

const EMPTY_TRASH: TrashStats = { count: 0, bytes: 0, pages: 0, journals: 0, conflicts: 0, other: 0 };
/** The orphan list renders this many rows at first; "Show more" reveals more. */
const ORPHAN_PAGE_ROWS = 200;

/** One graph's orphan scan (I-20): null once its binding is stale, so Trash cannot carry an old graph's name into the new one. */
const [orphanScan, setOrphanScan] = graphScopedSignal<AssetInfo[]>();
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
let trashJobSeq = 0;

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
  if (trashJob() !== null || items.length === 0) return;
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
    // The job reports totals, not failed names: rescan so the list matches disk.
    try {
      const rescanned = await readOwned(owner, backend().listOrphanAssets());
      if (rescanned.kind === "current") setOrphanScan(rescanned.value);
    } catch (error) { if (bindingCurrent(binding)) reportUiFailure("asset-inventory", error); }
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

export function AssetsTab(): JSX.Element {
  let alive = true; onCleanup(() => { alive = false; setOrphanScan(null); });
  const requests = {}; const list = () => orphanScan() ?? [];
  const [busy, setBusy] = createSignal(false);
  const trashingAll = () => trashJob() !== null;
  const scanned = () => orphanScan() !== null;
  const [visibleRows, setVisibleRows] = createSignal(ORPHAN_PAGE_ROWS);
  const rows = () => list().slice(0, visibleRows());
  const info = () => trashInventory() ?? EMPTY_TRASH;
  createEffect(() => { orphanScan(); setVisibleRows(ORPHAN_PAGE_ROWS); });
  onMount(() => { void refreshTrashStats(); });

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

  const open = async (a: AssetInfo) => {
    const binding = captureBinding();
    const owner = graphOwner();
    try {
      await readOwned(owner, backend().openAsset(a.name, binding.backendGeneration));
    } catch (e) {
      pushToast(msg("settings-ui-couldn-t-open", { name: a.name, value1: String(e) }), "error");
    }
  };
  const trash = async (a: AssetInfo) => {
    if (busy() || trashingAll()) return;
    if (orphanScan() === null) return refuseStaleWrite("Moving that asset to the trash");
    const binding = captureBinding();
    const owner = bindingOwner();
    // Recoverable trash moves directly; emptying trash still asks.
    try {
      const result = await writeOwned(owner, backend().trashAsset(a.name, binding.backendGeneration));
      if (result.kind === "stale") return;
      if (result.value === "referenced") {
        // A page started using the file after the scan (typed outcome, GH #623): keep it.
        if (alive) setOrphanScan(list().filter((x) => x.name !== a.name));
        pushToast(msg("settings-ui-is-used-by-a-page-now-so-it-was", { name: a.name }), "info");
        return;
      }
      if (alive) setOrphanScan(list().filter((x) => x.name !== a.name));
      pushToast(msg("settings-ui-moved-to-trash", { name: a.name }), "success");
      await refreshTrashStats();
    } catch (e) {
      pushToast(msg("settings-ui-couldn-t-trash", { value1: String(e) }), "error");
    }
  };
  const trashAll = () => {
    const items = list();
    if (!items.length || busy() || trashingAll()) return;
    if (orphanScan() === null) return refuseStaleWrite("Moving those assets to the trash");
    void trashAllOrphans(items);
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
        <button class="settings-btn" style={{ "margin-left": "10px" }} disabled={busy() || trashingAll()} onClick={() => void refresh()}>
          {busy() ? t("settings-scanning") : scanned() ? t("settings-rescan") : t("settings-scan-for-orphans")}
        </button>
        <Show when={list().length > 0}>
          <button
            class="settings-btn"
            style={{ "margin-left": "8px" }}
            disabled={busy() || trashingAll()}
            onClick={() => trashAll()}
          >{trashingAll() ? t("settings-trashing-assets") : t("settings-ui-trash-all")}</button>
        </Show>
        <Show when={info().count > 0}>
          <button
            class="settings-btn settings-btn-danger"
            style={{ "margin-left": "8px" }}
            disabled={trashingAll()}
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
                  <button class="settings-btn" disabled={busy() || trashingAll()} onClick={() => void trash(a)}>{t("settings-ui-trash")}</button>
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
    </>
  );
}