import { createSignal } from "solid-js";
import { msg, t } from "./i18n";
import { backend } from "./backend";
import { bindingOwner, readOwned, writeOwned, type Owned, type WriteOwner } from "./owned";
import { defaultPageTemplateBlocks } from "./document";
import { dismissToast, pushToast } from "./toasts";
import { bumpPageInventoryRev } from "./graphSession";
import { resolvedTarget } from "./pageIndex";
import type { BlockDto } from "./types";
import type { ImportMarkdownResult } from "./backendTypes";

const [importing, setImporting] = createSignal(false);

/** Reactive: a Markdown import is currently running. */
export const importingMarkdown = importing;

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

function markdownFileStem(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  return name.replace(/\.(md|markdown)$/i, "");
}

/** Whether `name` is free for an imported page: the store's page inventory
 *  (held by pageIndex.ts; O(1), no IPC) lists no page or alias of it. The
 *  import itself still refuses a duplicate the inventory has not caught up
 *  with, so a stale answer costs a skipped file, never an overwritten page. */
export function importNameFree(name: string): boolean {
  const target = resolvedTarget(name);
  return target === undefined || target.kind === "absent";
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
 *  each imported page. Undefined when no template is configured or its read
 *  failed (reported by `defaultPageTemplateBlocks`): the pages are then
 *  imported without it, as a page created by following a link is. */
async function importTemplateBlocks(): Promise<BlockDto[] | undefined> {
  const blocks = await defaultPageTemplateBlocks(IMPORT_PAGE_SENTINEL);
  return blocks?.length ? blocks : undefined;
}

function notifyImportResult(result: ImportMarkdownResult): void {
  const attention = result.pages_failed > 0 || result.images_missing > 0;
  pushToast(msg("import-markdown-result", {
    pages: result.pages_imported,
    skipped: result.pages_skipped,
    failed: result.pages_failed,
    images: result.assets_imported + result.assets_reused,
    missing: result.images_missing,
  }), attention ? "warn" : "success", attention ? { sticky: true } : {});
}

async function runImport(
  owner: WriteOwner,
  path: string,
  progressId: "import-markdown-importing" | "import-markdown-file-importing",
  run: (path: string) => Promise<ImportMarkdownResult>,
): Promise<ImportMarkdownResult | null> {
  if (importing()) return null;
  setImporting(true);
  const progressToastId = pushToast(msg(progressId, { path }), "info", { sticky: true });
  // Null when nothing was imported: the graph changed under the run (the run
  // was dropped), or it failed, which the error toast reports.
  let imported: ImportMarkdownResult | null = null;
  try {
    const outcome = await writeOwned(owner, run(path));
    if (outcome.kind !== "stale") {
      imported = outcome.value;
      if (imported.pages_imported > 0) bumpPageInventoryRev();
      notifyImportResult(imported);
    }
  } catch (error) {
    pushToast(msg("import-markdown-failed", { detail: String(error) }), "error");
  } finally {
    dismissToast(progressToastId);
    setImporting(false);
  }
  return imported;
}

/** Pick a folder, confirm, and import every Markdown file under it into the
 * open graph (referenced local images copied to assets/). Errors are shown as
 * toasts; when duplicate page names were skipped, `onConflicts` receives them
 * for the per-file rename-and-import result dialog. */
export async function importMarkdownFolderFromPicker(
  onConflicts?: (summary: FolderImportConflicts) => void,
): Promise<void> {
  if (importing()) return;
  const owner = bindingOwner();
  if (!owner()) return;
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
    const answer: Owned<boolean> = await readOwned(owner, backend().confirm(t("import-markdown-confirm", { path: folder }), {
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
  const result = await runImport(owner, folder, "import-markdown-importing", (path) => api.importMarkdownFolder!(path, templateBlocks));
  if (result && result.conflicts.length > 0) onConflicts?.({ sourceRoot: folder, result });
}

/** Pick one Markdown file. When its default page name already exists and
 * `onDuplicate` is given, hand the conflict to the rename dialog instead of
 * importing; otherwise confirm and import the file under its default name. */
export async function importMarkdownFileFromPicker(
  onDuplicate?: (prompt: ImportDuplicatePrompt) => void,
): Promise<void> {
  if (importing()) return;
  const owner = bindingOwner();
  if (!owner()) return;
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
  if (onDuplicate && originalName && !importNameFree(originalName)) {
    onDuplicate({ path: file, originalName });
    return;
  }
  let confirmed = false;
  try {
    const answer: Owned<boolean> = await readOwned(owner, backend().confirm(t("import-markdown-file-confirm", { path: file }), {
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
  await runImport(owner, file, "import-markdown-file-importing", (path) => api.importMarkdownFile!(path, undefined, templateBlocks));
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
  const result = await runImport(owner, path, "import-markdown-file-importing", (target) => api.importMarkdownFile!(target, pageName, templateBlocks));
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
  const outcome = await writeOwned(owner, api.importMarkdownFolderEntry(sourceRoot, relative, pageName, templateBlocks));
  if (outcome.kind === "stale") return null;
  const result = outcome.value;
  if (result.pages_imported > 0) bumpPageInventoryRev();
  notifyImportResult(result);
  return result;
}
