import { msg } from "./i18n";
import { dirtyPageNames, flushAll, unsavedPageCount } from "./document";
import { bindingOwner, writeOwned } from "./owned";
import { graphMeta } from "./graphSession";
import { pushToast } from "./toasts";

/** Explicit save command (Ctrl/Cmd+S): hand every dirty page to the page host
 * and wait until each published. In manual-save mode this is the only trigger
 * while editing; in the default mode it simply flushes pending edits early.
 * Cost O(dirty pages + their bytes). */
export async function saveActiveDocument(): Promise<void> {
  if (!graphMeta()) return;
  if (dirtyPageNames().length === 0 && unsavedPageCount() === 0) return;
  const owner = bindingOwner();
  try {
    const saved = await writeOwned(owner, flushAll());
    if (saved.kind === "stale") return;
    if (saved.value) pushToast(msg("save-document-saved"), "success");
    else pushToast(msg("save-document-failed"), "error");
  } catch (error) {
    pushToast(msg("save-document-failed-detail", { detail: String(error) }), "error");
  }
}
