import { createSignal } from "solid-js";
import { msg, renderEnglish, t } from "./i18n";
import { backend } from "./backend";
import { graphScopedSignal } from "./binding";
import { bindingOwner, readOwned, writeOwned, type Owned, type WriteOwner } from "./owned";
import { defaultPageTemplateBlocks } from "./document";
import { pushToast } from "./toasts";
import { bumpPageInventoryRev } from "./graphSession";
import { blockTrimOptions } from "./blockTrimSettings";
import { namespaceRow, resolvedTarget, allPages, refreshPageIndex } from "./pageIndex";
import { loadPreference, seedPreference, writePreference } from "./preferenceWrites";
import {
  checkImportedDuplicates,
  notifyImportDuplicates,
  type MarkdownImportDuplicates,
} from "./duplicateChecks";
import type { BlockDto } from "./types";
import type { ImportMarkdownResult, MarkdownImportProgress } from "./backendTypes";

const [importing, setImporting] = createSignal(false);

/** Reactive: a Markdown import is currently running. */
export const importingMarkdown = importing;

/** Device preference key for auto-numbering same-name pages during import. */
const IMPORT_AUTO_NUMBER_KEY = "import_markdown_auto_number";
const [importMarkdownAutoNumber, setImportMarkdownAutoNumberSig] = createSignal(false);

/** Reactive: whether importing a file/folder auto-numbers a page name that
 *  already exists (`Name 2`, `Name 3`, …) instead of skipping it and offering
 *  the rename dialog. Default off (original skip/rename behavior). */
export const importMarkdownAutoNumberEnabled = importMarkdownAutoNumber;

/** Apply and persist the import auto-number switch. */
export function setImportMarkdownAutoNumber(on: boolean): void {
  writePreference(
    importMarkdownAutoNumber,
    setImportMarkdownAutoNumberSig,
    on,
    (value) => backend().setAppBool(IMPORT_AUTO_NUMBER_KEY, value),
    msg("toast-save-import-auto-number-failed"),
  );
}

/** Toggle auto-numbering of same-name imported pages (command palette / shortcut). */
export function toggleImportMarkdownAutoNumber(): void {
  setImportMarkdownAutoNumber(!importMarkdownAutoNumber());
}

/** Load the device's import auto-number switch on startup (defaults off). */
export function initImportMarkdownAutoNumberSetting(): Promise<void> {
  return loadPreference(
    importMarkdownAutoNumber,
    setImportMarkdownAutoNumberSig,
    () => backend().getAppBool(IMPORT_AUTO_NUMBER_KEY, false),
    (value) => value,
    renderEnglish(msg("command-ui-toggle-import-auto-number")),
  );
}

/** Test seam: reset the switch without touching device storage. */
export function resetImportMarkdownAutoNumberForTests(enabled = false): void {
  setImportMarkdownAutoNumberSig(enabled);
  seedPreference(importMarkdownAutoNumber);
}

/** One file's row in the import panel. */
export interface MarkdownImportItem {
  relative: string;
  pageName: string;
  status: MarkdownImportProgress["status"];
  warning: string | null;
}

/** The import panel's state: every file seen so far, the running totals, and
 *  whether the import is still running. Held per graph binding so a graph
 *  switch cannot leave one graph's page names on another graph's panel. */
export interface MarkdownImportView {
  source: string;
  total: number;
  done: number;
  running: boolean;
  items: MarkdownImportItem[];
  counts: { imported: number; skipped: number; failed: number };
  /** Same-day journal files merged into an existing journal page. */
  merged?: number;
  /** True while a cancel request is in flight. */
  cancelling?: boolean;
  /** True when the import stopped early because the user cancelled it. */
  cancelled?: boolean;
  /** Duplicate documents/resources found right after this import finished. */
  duplicates?: MarkdownImportDuplicates | null;
  /** Bumped whenever an item row is appended or replaced in place. */
  itemsRevision?: number;
}

const [importView, setImportView] = graphScopedSignal<MarkdownImportView>();
/** Reactive: the Markdown import panel, or null when there is none. */
export const markdownImportView = importView;
const [importPanelOpen, setImportPanelOpen] = createSignal(false);
/** Reactive: whether the floating panel is shown. Closing it keeps the last
 *  import's data, so a tab that already shows that import stays complete. */
export const markdownImportPanelOpen = importPanelOpen;

/** Close the floating panel; the last import's data stays for its tab, and a
 *  running import keeps going and still reports its result toast. */
export function dismissMarkdownImportView(): void {
  setImportPanelOpen(false);
}

/** Ask the backend to stop the running folder import after its current file.
 *  Already-imported pages stay; the panel shows the partial summary when the
 *  import promise settles. */
export async function cancelMarkdownImport(): Promise<void> {
  const view = markdownImportView();
  if (!view?.running || view.cancelling) return;
  setImportView({ ...view, cancelling: true });
  try {
    const cancel = backend().cancelMarkdownImport;
    if (typeof cancel === "function") await cancel.call(backend());
  } catch {
    // The import may already have settled; the running view clears on finish.
  }
}

/** Test seam: set the panel without running an import. */
export function setMarkdownImportViewForTests(view: MarkdownImportView | null): void {
  setImportView(view);
  setImportPanelOpen(view !== null);
}

let importItems: MarkdownImportItem[] = [];
let importItemPositions = new Map<string, number>();
let importItemsRevision = 0;

function resetImportLedger(): void {
  importItems = [];
  importItemPositions = new Map();
  importItemsRevision = 0;
}

/** Adopt an externally built item array once (tests/older hosts), keying it
 *  for O(1) updates instead of rescanning on every progress event. */
function adoptImportItems(items: MarkdownImportItem[]): void {
  if (items === importItems) return;
  importItems = items;
  importItemPositions = new Map();
  items.forEach((item, index) => importItemPositions.set(item.relative, index));
}

function emptyImportView(source: string): MarkdownImportView {
  resetImportLedger();
  return {
    source,
    total: 0,
    done: 0,
    running: true,
    items: importItems,
    itemsRevision: 0,
    counts: { imported: 0, skipped: 0, failed: 0 },
    merged: 0,
  };
}

/** Fold one backend event into the panel. A page is keyed by its source file:
 *  `importing` replaces the previous state, the final status counts once. Items
 *  are updated through an index ledger so a long import stays O(1) per event. */
function applyImportProgress(source: string, progress: MarkdownImportProgress): void {
  const held = markdownImportView();
  const view = held && held.source === source ? held : emptyImportView(source);
  adoptImportItems(view.items);
  const item: MarkdownImportItem = {
    relative: progress.relative,
    pageName: progress.page_name,
    status: progress.status,
    warning: progress.warning,
  };
  const at = importItemPositions.get(progress.relative) ?? -1;
  const previous = at >= 0 ? importItems[at] : undefined;
  if (at >= 0) importItems[at] = item;
  else {
    importItemPositions.set(progress.relative, importItems.length);
    importItems.push(item);
  }
  const counts = { ...view.counts };
  let merged = view.merged ?? 0;
  let done = view.done;
  const adjust = (status: MarkdownImportItem["status"], direction: 1 | -1) => {
    if (status === "importing") return;
    done += direction;
    if (status === "imported") counts.imported += direction;
    else if (status === "merged") merged += direction;
    else if (status === "skipped" || status === "duplicate") counts.skipped += direction;
    else counts.failed += direction;
  };
  if (previous) adjust(previous.status, -1);
  adjust(item.status, 1);
  importItemsRevision += 1;
  setImportView({
    ...view,
    total: progress.total,
    items: importItems,
    itemsRevision: importItemsRevision,
    done,
    counts,
    merged,
  });
}

/** Stop the progress bar and let the result summary settle the counts. The
 *  result's page list also fills any row whose progress event was missed (an
 *  older host, or a listener that started after a very fast import). A
 *  single-file import knows its page name itself, so the row is added even when
 *  the host reports counts alone. Does nothing when the panel was closed or the
 *  graph moved on. */
function finishImportView(
  source: string,
  result: ImportMarkdownResult | null,
  knownPages: readonly { relative: string; pageName: string }[],
  duplicates: MarkdownImportDuplicates | null = null,
): void {
  const view = markdownImportView();
  if (!view || view.source !== source) return;
  const counts = result
    ? { imported: result.pages_imported, skipped: result.pages_skipped, failed: result.pages_failed }
    : view.counts;
  const merged = result ? (result.pages_merged ?? 0) : (view.merged ?? 0);
  const items = view.items;
  const hadResult = Boolean(result);
  if (result) {
    adoptImportItems(items);
    const addImported = (relative: string, pageName: string) => {
      let at = importItemPositions.get(relative);
      if (at === undefined) {
        at = items.findIndex((candidate) => candidate.pageName === pageName);
        if (at >= 0) importItemPositions.set(relative, at);
      }
      const item: MarkdownImportItem = { relative, pageName, status: "imported", warning: null };
      if (at !== undefined && at >= 0) items[at] = item;
      else {
        importItemPositions.set(relative, items.length);
        items.push(item);
      }
    };
    const pages = result.pages ?? [];
    for (const page of pages) addImported(page.relative, page.page_name);
    // An older host sends no page list; a single-file import still knows the one
    // page it asked for, so it stays clickable in the panel.
    if (pages.length === 0 && result.pages_imported > 0) {
      for (const page of knownPages) addImported(page.relative, page.pageName);
    }
  }
  const done = counts.imported + merged + counts.skipped + counts.failed;
  if (hadResult) importItemsRevision += 1;
  setImportView({
    ...view,
    running: false,
    cancelling: false,
    cancelled: Boolean(result?.cancelled),
    counts,
    merged,
    items,
    itemsRevision: importItemsRevision,
    done,
    total: Math.max(view.total, done),
    duplicates: !result?.cancelled && duplicates && (duplicates.pages.length > 0 || duplicates.assetGroups > 0)
      ? duplicates
      : null,
  });
}

/** A picked Markdown file whose default page name already exists. */
export interface ImportDuplicatePrompt {
  path: string;
  originalName: string;
}

/** Folder import finished with skipped duplicate names for the result dialog. */
export interface FolderImportConflicts {
  sourceRoot: string;
  result: ImportMarkdownResult;
}

function markdownFileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function markdownFileStem(path: string): string {
  return markdownFileName(path).replace(/\.(md|markdown)$/i, "");
}

/** Whether `name` is free for an imported page: the store's page inventory
 *  (held by pageIndex.ts; O(1), no IPC) lists no page or alias of it. The
 *  import itself still refuses a duplicate the inventory has not caught up
 *  with, so a stale answer costs a skipped file, never an overwritten page. */
export function importNameFree(name: string): boolean {
  const page = resolvedTarget(name, "page");
  const journal = resolvedTarget(name, "journal");
  if ((page && page.kind !== "absent") || (journal && journal.kind !== "absent")) return false;
  // Date-named imports resolve to the day's journal row, whose inventory key
  // is its display title; `namespaceRow` also checks that canonical row.
  const row = namespaceRow(name);
  return !row || row.target.kind === "absent";
}

/** The page name an imported file gets when auto-numbering is on and `name`
 *  or its numbered variants are taken: `name`, then `name 2`, `name 3`, …
 *  — the same numbering the backend applies. */
export function nextImportPageName(name: string): string {
  if (!name || importNameFree(name)) return name;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${name} ${suffix}`;
    if (importNameFree(candidate)) return candidate;
  }
}

/** Stands in for the page a template is read for while that page's name is
 *  not known yet (a Markdown import names its pages in the backend): every
 *  `<% current page %>` becomes a link to this, and the backend gives each
 *  imported page its own name. The same string is `IMPORT_PAGE_SENTINEL` in
 *  `crates/tine-graph-features/src/import_markdown.rs`. */
const IMPORT_PAGE_SENTINEL = "\u0000tine-import-page\u0000";

/** The configured new-page template (`:default-templates {:pages ...}`) as
 *  the blocks a new page starts with, every template variable expanded as
 *  for a page named `IMPORT_PAGE_SENTINEL`; the backend appends them below
 *  each imported page, or expands the content at the template's
 *  `<% imported content %>` block when it has one. Undefined when no template
 *  is configured or its read failed (reported by `defaultPageTemplateBlocks`):
 *  the pages are then imported without it, as a page created by following a
 *  link is. */
async function importTemplateBlocks(): Promise<BlockDto[] | undefined> {
  const blocks = await defaultPageTemplateBlocks(IMPORT_PAGE_SENTINEL, { keepImportPlaceholder: true });
  return blocks?.length ? blocks : undefined;
}

function notifyImportResult(result: ImportMarkdownResult): void {
  const attention = result.pages_failed > 0 || result.images_missing > 0;
  pushToast(msg("import-markdown-result", {
    pages: result.pages_imported,
    merged: result.pages_merged ?? 0,
    skipped: result.pages_skipped,
    failed: result.pages_failed,
    images: result.assets_imported + result.assets_reused,
    missing: result.images_missing,
  }), attention ? "warn" : "success", attention ? { sticky: true } : {});
}

/** The physical page files the inventory gained while the import ran. A folder
 *  import knows no page names itself, so a host that reports counts alone (an
 *  older bridge) still gets clickable rows named by the store. */
async function pagesCreatedSince(before: ReadonlySet<string>): Promise<{ relative: string; pageName: string }[]> {
  await refreshPageIndex();
  return (allPages() ?? [])
    .filter((page) => !before.has(page.path))
    .map((page) => ({ relative: page.name, pageName: page.name }));
}

async function runImport(
  owner: WriteOwner,
  path: string,
  run: (path: string) => Promise<ImportMarkdownResult>,
  knownPages: readonly { relative: string; pageName: string }[] = [],
): Promise<ImportMarkdownResult | null> {
  if (importing()) return null;
  setImporting(true);
  setImportView(emptyImportView(path));
  setImportPanelOpen(true);
  // The inventory before the run (null until the first load): the fallback page
  // list for a host whose result carries counts only.
  const beforeFiles = allPages()?.map((page) => page.path);
  const beforePaths = beforeFiles ? new Set(beforeFiles) : null;
  // The desktop host reports each page; a host without the event (an older
  // bridge) leaves the panel on its scanning state and still gets the result.
  let stopProgress = () => {};
  const subscribe = backend().onMarkdownImportProgress;
  if (typeof subscribe === "function") {
    try {
      stopProgress = await subscribe.call(backend(), (progress) => applyImportProgress(path, progress));
    } catch {
      // No per-page progress: the summary below is still reported.
    }
  }
  // Null when nothing was imported: the graph changed under the run (the run
  // was dropped), or it failed, which the error toast reports.
  let imported: ImportMarkdownResult | null = null;
  let rows = knownPages;
  let duplicateResults: MarkdownImportDuplicates | null = null;
  try {
    const outcome = await writeOwned(owner, run(path));
    if (outcome.kind !== "stale") {
      imported = outcome.value;
      if (imported.pages_imported > 0) {
        bumpPageInventoryRev();
        if ((imported.pages ?? []).length === 0 && rows.length === 0 && beforePaths) {
          rows = await pagesCreatedSince(beforePaths);
        }
      }
      if (imported.cancelled) {
        if (owner()) pushToast(msg("import-markdown-cancelled-toast", {
          pages: imported.pages_imported,
          merged: imported.pages_merged ?? 0,
          skipped: imported.pages_skipped,
          failed: imported.pages_failed,
        }), "warn", { sticky: true });
      } else {
        if (imported.pages_imported > 0 && owner()) {
          const importedNames = (imported.pages ?? []).length > 0
            ? (imported.pages ?? []).map((page) => page.page_name).filter(Boolean)
            : rows.map((row) => row.pageName);
          const checked = await checkImportedDuplicates(owner, importedNames, imported.assets_touched);
          if (owner() && checked) {
            duplicateResults = checked;
            notifyImportDuplicates(checked);
          }
        }
        if (owner()) notifyImportResult(imported);
      }
    }
  } catch (error) {
    pushToast(msg("import-markdown-failed", { detail: String(error) }), "error");
  } finally {
    stopProgress();
    finishImportView(path, imported, rows, duplicateResults);
    setImporting(false);
  }
  return imported;
}

/** Pick a folder, confirm, and import every Markdown file under it into the
 * open graph (referenced local images copied to assets/). Errors are shown as
 * toasts. With auto-numbering on, same-name pages are imported under the
 * first free numbered name; off (default), skipped duplicates are passed to
 * `onConflicts` for the per-file rename-and-import result dialog. */
export async function importMarkdownFolderFromPicker(
  onConflicts?: (summary: FolderImportConflicts) => void,
): Promise<void> {
  if (importing()) return;
  const owner = bindingOwner();
  if (!owner()) return;
  const autoNumber = importMarkdownAutoNumber();
  let folder: string | null;
  try {
    const picked = await readOwned(owner, backend().pickFolder(t("import-markdown-choose-folder")));
    if (picked.kind === "stale") return;
    folder = picked.value;
  } catch (error) {
    pushToast(msg("import-markdown-failed", { detail: String(error) }), "error");
    return;
  }
  if (!folder) return;
  let confirmed = false;
  try {
    const confirmText = t(autoNumber ? "import-markdown-confirm-auto-number" : "import-markdown-confirm", { path: folder });
    const answer: Owned<boolean> = await readOwned(owner, backend().confirm(confirmText, {
      title: t("import-markdown-title"),
      okLabel: t("import-markdown-import"),
      cancelLabel: t("import-markdown-cancel"),
    }));
    if (answer.kind === "stale") return;
    confirmed = answer.value;
  } catch (error) {
    pushToast(msg("import-markdown-failed", { detail: String(error) }), "error");
    return;
  }
  if (!confirmed) return;
  const api = backend();
  if (!api.importMarkdownFolder) {
    pushToast(msg("import-markdown-unavailable"), "error");
    return;
  }
  const templateBlocks = await importTemplateBlocks();
  const trim = blockTrimOptions();
  const result = await runImport(owner, folder, (path) => api.importMarkdownFolder!(path, templateBlocks, trim, autoNumber));
  if (result && result.conflicts.length > 0) onConflicts?.({ sourceRoot: folder, result });
}

/** Pick one Markdown file. With auto-numbering off (default), a default page
 * name that already exists is handed to `onDuplicate` for the rename dialog;
 * on, the file is imported under the next free numbered name (`Name 2`, …). */
export async function importMarkdownFileFromPicker(
  onDuplicate?: (prompt: ImportDuplicatePrompt) => void,
): Promise<void> {
  if (importing()) return;
  const owner = bindingOwner();
  if (!owner()) return;
  const autoNumber = importMarkdownAutoNumber();
  let file: string | null;
  try {
    const picked = await readOwned(owner, backend().pickFile(
      [{ name: t("import-markdown-file-filter"), extensions: ["md", "markdown"] }],
      t("import-markdown-file-choose"),
    ));
    if (picked.kind === "stale") return;
    file = picked.value;
  } catch (error) {
    pushToast(msg("import-markdown-failed", { detail: String(error) }), "error");
    return;
  }
  if (!file) return;
  const originalName = markdownFileStem(file);
  if (!autoNumber && onDuplicate && originalName && !importNameFree(originalName)) {
    onDuplicate({ path: file, originalName });
    return;
  }
  let confirmed = false;
  try {
    const confirmText = t(autoNumber ? "import-markdown-file-confirm-auto-number" : "import-markdown-file-confirm", { path: file });
    const answer: Owned<boolean> = await readOwned(owner, backend().confirm(confirmText, {
      title: t("import-markdown-file-title"),
      okLabel: t("import-markdown-import"),
      cancelLabel: t("import-markdown-cancel"),
    }));
    if (answer.kind === "stale") return;
    confirmed = answer.value;
  } catch (error) {
    pushToast(msg("import-markdown-failed", { detail: String(error) }), "error");
    return;
  }
  if (!confirmed) return;
  const api = backend();
  if (!api.importMarkdownFile) {
    pushToast(msg("import-markdown-unavailable"), "error");
    return;
  }
  const templateBlocks = await importTemplateBlocks();
  const panelName = autoNumber ? nextImportPageName(originalName) : originalName;
  await runImport(
    owner,
    file,
    (path) => api.importMarkdownFile!(path, undefined, templateBlocks, blockTrimOptions(), autoNumber),
    panelName ? [{ relative: markdownFileName(file), pageName: panelName }] : [],
  );
}

/** Import a picked Markdown file under a user-chosen page name (duplicate-name
 * dialog). Resolves true once the page was created. */
export async function importMarkdownFileWithName(path: string, pageName: string): Promise<boolean> {
  if (importing()) return false;
  const owner = bindingOwner();
  if (!owner()) return false;
  const api = backend();
  if (!api.importMarkdownFile) {
    pushToast(msg("import-markdown-unavailable"), "error");
    return false;
  }
  const templateBlocks = await importTemplateBlocks();
  const result = await runImport(
    owner,
    path,
    (target) => api.importMarkdownFile!(target, pageName, templateBlocks, blockTrimOptions()),
    [{ relative: markdownFileName(path), pageName }],
  );
  return result !== null && result.pages_imported > 0;
}

/** Import one skipped duplicate from a folder import under a new page name
 * (the result dialog's per-row Import button). Returns the backend summary, or
 * null when no graph binding is current. */
export async function importMarkdownFolderEntryWithName(
  sourceRoot: string,
  relative: string,
  pageName: string,
): Promise<ImportMarkdownResult | null> {
  const owner = bindingOwner();
  if (!owner()) return null;
  const api = backend();
  if (!api.importMarkdownFolderEntry) {
    pushToast(msg("import-markdown-unavailable"), "error");
    return null;
  }
  const templateBlocks = await importTemplateBlocks();
  const outcome = await writeOwned(owner, api.importMarkdownFolderEntry(sourceRoot, relative, pageName, templateBlocks, blockTrimOptions()));
  if (outcome.kind === "stale") return null;
  const result = outcome.value;
  if (result.pages_imported > 0) bumpPageInventoryRev();
  notifyImportResult(result);
  return result;
}
