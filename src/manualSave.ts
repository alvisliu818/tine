import { createSignal } from "solid-js";
import { msg } from "./i18n";
import { backend } from "./backend";
import { preferenceReadCurrent, preferenceRevision, seedPreference, writePreference } from "./preferenceWrites";
import { pushToast } from "./toasts";

/** Device-local manual-save preference. When ON, edits stay in the window as
 * dirty input until the user explicitly saves (Ctrl/Cmd+S); the debounced
 * autosave and the background visibility flush are disabled. Default OFF keeps
 * Tine's ordinary autosave behaviour. */
const KEY = "manual_save";

const [manual, setManual] = createSignal(false);

/** Reactive: true when pages save only on an explicit Ctrl/Cmd+S. */
export const manualSave = manual;

/** Apply the device choice now and queue its persistence. A failed write rolls
 * back and toasts; return does not confirm persistence. */
export function setManualSave(on: boolean): void {
  writePreference(manual, setManual, on, (value) => backend().setAppBool(KEY, value), msg("toast-save-manual-save-failed"));
}

/** Load the device preference at startup (default OFF = autosave). A read
 * failure toasts and resolves; a later user write wins. */
export async function initManualSaveSetting(): Promise<void> {
  const revision = preferenceRevision(manual);
  try {
    const value = await backend().getAppBool(KEY, false);
    if (preferenceReadCurrent(manual, revision)) {
      setManual(value);
      seedPreference(manual);
    }
  } catch {
    pushToast(msg("settings-could-not-load-manual-save"), "error");
  }
}
