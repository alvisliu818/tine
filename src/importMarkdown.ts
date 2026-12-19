import { createSignal } from "solid-js";
import { msg, t } from "./i18n";
import { backend } from "./backend";
import { bindingOwner, readOwned, writeOwned, type WriteOwner } from "./owned";
import { dismissToast, pushToast } from "./toasts";
import { bumpPageInventoryRev } from "./graphSession";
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
  try {
    const outcome = await writeOwned(owner, run(path));
    if (outcome.kind === "stale") return null;
    const result = outcome.value;
    if (result.pages_imported > 0) bumpPageInventoryRev();
    notifyImportResult(result);
    return result;
  } catch (error) {
    pushToast(msg("import-markdown-failed", { detail: String(error) }), "error");
    return null;
  } finally {
    dismissToast(progressToastId);
    setImporting(false);
  }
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
    folder = await backend().pickFolder(t("import-markdown-choose-folder"));
  } catch (error) {
    pushToast(msg("import-markdown-failed", { detail: String(error) }), "error");
    return;
  }
  if (!folder) return;
  let confirmed = false;
  try {
    confirmed = await backend().confirm(t("import-markdown-confirm", { path: folder }), {
      title: t("import-markdown-title"),
      okLabel: t("import-markdown-import"),
      cancelLabel: t("import-markdown-cancel"),
    });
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
  const result = await runImport(owner, folder, "import-markdown-importing", (path) => api.importMarkdownFolder!(path));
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
    file = await backend().pickFile(
      [{ name: t("import-markdown-file-filter"), extensions: ["md", "markdown"] }],
      t("import-markdown-file-choose"),
    );
  } catch (error) {
    pushToast(msg("import-markdown-failed", { detail: String(error) }), "error");
    return;
  }
  if (!file) return;
  const originalName = markdownFileStem(file);
  if (onDuplicate && originalName) {
    try {
      const resolution = await readOwned(owner, backend().resolvePage(originalName, "page"));
      if (resolution.kind === "stale") return;
      if (resolution.value.kind !== "absent") {
        onDuplicate({ path: file, originalName });
        return;
      }
    } catch (error) {
      pushToast(msg("import-markdown-failed", { detail: String(error) }), "error");
      return;
    }
  }
  let confirmed = false;
  try {
    confirmed = await backend().confirm(t("import-markdown-file-confirm", { path: file }), {
      title: t("import-markdown-file-title"),
      okLabel: t("import-markdown-import"),
      cancelLabel: t("import-markdown-cancel"),
    });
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
  await runImport(owner, file, "import-markdown-file-importing", (path) => api.importMarkdownFile!(path));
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
  const result = await runImport(owner, path, "import-markdown-file-importing", (target) => api.importMarkdownFile!(target, pageName));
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
  const outcome = await writeOwned(owner, api.importMarkdownFolderEntry(sourceRoot, relative, pageName));
  if (outcome.kind === "stale") return null;
  const result = outcome.value;
  if (result.pages_imported > 0) bumpPageInventoryRev();
  notifyImportResult(result);
  return result;
}
