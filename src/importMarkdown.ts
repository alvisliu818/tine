import { createSignal } from "solid-js";
import { msg, t } from "./i18n";
import { backend } from "./backend";
import { bindingOwner, writeOwned } from "./owned";
import { dismissToast, pushToast } from "./toasts";
import { bumpPageInventoryRev } from "./graphSession";

const [importing, setImporting] = createSignal(false);

/** Reactive: a Markdown folder import is currently running. */
export const importingMarkdown = importing;

/** Pick a folder, confirm, and import every Markdown file under it into the
 * open graph (referenced local images copied to assets/). Errors are shown as
 * toasts; the returned promise resolves after the import finished or stopped. */
export async function importMarkdownFolderFromPicker(): Promise<void> {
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
  const run = backend().importMarkdownFolder;
  if (!run) {
    pushToast(msg("import-markdown-unavailable"), "error");
    return;
  }
  setImporting(true);
  const progressId = pushToast(msg("import-markdown-importing", { path: folder }), "info", { sticky: true });
  try {
    const outcome = await writeOwned(owner, run(folder));
    if (outcome.kind === "stale") return;
    const result = outcome.value;
    if (result.pages_imported > 0) bumpPageInventoryRev();
    const attention = result.pages_failed > 0 || result.images_missing > 0;
    pushToast(msg("import-markdown-result", {
      pages: result.pages_imported,
      skipped: result.pages_skipped,
      failed: result.pages_failed,
      images: result.assets_imported + result.assets_reused,
      missing: result.images_missing,
    }), attention ? "warn" : "success", attention ? { sticky: true } : {});
  } catch (error) {
    pushToast(msg("import-markdown-failed", { detail: String(error) }), "error");
  } finally {
    dismissToast(progressId);
    setImporting(false);
  }
}
