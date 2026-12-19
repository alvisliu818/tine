import { createSignal } from "solid-js";
import { msg } from "./i18n";
import { backend } from "./backend";
import { preferenceReadCurrent, preferenceRevision, seedPreference, writePreference } from "./preferenceWrites";
import { pushToast } from "./toasts";

/** Device-local manual-save preference. When ON (the default), edits stay in
 * the window as dirty input until the user explicitly saves (Ctrl/Cmd+S); the
 * debounced autosave and the background visibility flush are disabled. OFF
 * restores Tine's ordinary autosave behaviour. */
const KEY = "manual_save";
/** Device-local choice: when ON, leaving block/property editing saves that
 * page immediately. Default OFF keeps the dirty mark until Ctrl/Cmd+S. */
const EXIT_KEY = "exit_edit_autosave";

const [manual, setManual] = createSignal(true);
const [exitAuto, setExitAuto] = createSignal(false);

/** Reactive: true when pages save only on an explicit Ctrl/Cmd+S. */
export const manualSave = manual;

/** Reactive: true when leaving edit mode auto-saves the edited page. */
export const exitEditAutoSave = exitAuto;

/** Apply the device choice now and queue its persistence. A failed write rolls
 * back and toasts; return does not confirm persistence. */
export function setManualSave(on: boolean): void {
  writePreference(manual, setManual, on, (value) => backend().setAppBool(KEY, value), msg("toast-save-manual-save-failed"));
}

/** Apply the exit-edit auto-save choice now and queue its persistence. */
export function setExitEditAutoSave(on: boolean): void {
  writePreference(exitAuto, setExitAuto, on, (value) => backend().setAppBool(EXIT_KEY, value), msg("toast-save-exit-edit-autosave-failed"));
}

/** Load the device preferences at startup (default ON = manual save). A read
 * failure toasts and resolves; a later user write wins. */
export async function initManualSaveSetting(): Promise<void> {
  const revision = preferenceRevision(manual);
  try {
    const value = await backend().getAppBool(KEY, true);
    if (preferenceReadCurrent(manual, revision)) {
      setManual(value);
      seedPreference(manual);
    }
  } catch {
    pushToast(msg("settings-could-not-load-manual-save"), "error");
  }
  const exitRevision = preferenceRevision(exitAuto);
  try {
    const value = await backend().getAppBool(EXIT_KEY, false);
    if (preferenceReadCurrent(exitAuto, exitRevision)) {
      setExitAuto(value);
      seedPreference(exitAuto);
    }
  } catch {
    pushToast(msg("settings-could-not-load-exit-edit-autosave"), "error");
  }
}
