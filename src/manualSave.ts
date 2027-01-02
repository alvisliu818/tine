import { createSignal } from "solid-js";
import { msg } from "./i18n";
import { backend } from "./backend";
import { isMobilePlatform } from "./nativeChrome";
import { preferenceReadCurrent, preferenceRevision, seedPreference, writePreference } from "./preferenceWrites";
import { pushToast } from "./toasts";

/** Device-local manual-save preference. When ON (the default on desktop),
 * edits stay in the window as dirty input until the user explicitly saves
 * (Ctrl/Cmd+S); the debounced autosave is disabled and the background visibility
 * flush is skipped unless the background auto-save switch is ON. OFF restores
 * Tine's ordinary autosave behaviour, the default on mobile: a phone or tablet
 * has no Ctrl/Cmd+S, and apps there conventionally save as you type. A saved
 * device choice always wins over either default. */
const KEY = "manual_save";
const MANUAL_SAVE_DEFAULT = !isMobilePlatform;
/** Device-local choice: when ON, leaving block/property editing saves that
 * page immediately. Default OFF keeps the dirty mark until Ctrl/Cmd+S. */
const EXIT_KEY = "exit_edit_autosave";
/** Device-local choice: when ON (the default), closing the app auto-saves
 * every dirty page. When OFF, closing with unsaved pages asks whether to save
 * them first. */
const APP_EXIT_KEY = "exit_app_autosave";
/** Device-local choice: when ON (the default), minimizing the window saves
 * every dirty page immediately, even in manual-save mode. */
const MINIMIZE_KEY = "minimize_autosave";
/** Device-local choice: when ON, switching the window to the background
 * (losing native focus or becoming hidden) saves every dirty page immediately,
 * even in manual-save mode. Default OFF keeps manual-save edits dirty until
 * Ctrl/Cmd+S. */
const BACKGROUND_KEY = "background_autosave";

const [manual, setManual] = createSignal(MANUAL_SAVE_DEFAULT);
const [exitAuto, setExitAuto] = createSignal(false);
const [appExitAuto, setAppExitAuto] = createSignal(true);
const [minimizeAuto, setMinimizeAuto] = createSignal(true);
const [backgroundAuto, setBackgroundAuto] = createSignal(false);

/** Reactive: true when pages save only on an explicit Ctrl/Cmd+S. */
export const manualSave = manual;

/** Reactive: true when leaving edit mode auto-saves the edited page. */
export const exitEditAutoSave = exitAuto;

/** Reactive: true when closing the app auto-saves dirty pages. */
export const exitAppAutoSave = appExitAuto;

/** Reactive: true when minimizing the window auto-saves dirty pages. */
export const minimizeAutoSave = minimizeAuto;

/** Reactive: true when switching the window to the background auto-saves dirty pages. */
export const backgroundAutoSave = backgroundAuto;

/** Apply the device choice now and queue its persistence. A failed write rolls
 * back and toasts; return does not confirm persistence. */
export function setManualSave(on: boolean): void {
  writePreference(manual, setManual, on, (value) => backend().setAppBool(KEY, value), msg("toast-save-manual-save-failed"));
}

/** Apply the exit-edit auto-save choice now and queue its persistence. */
export function setExitEditAutoSave(on: boolean): void {
  writePreference(exitAuto, setExitAuto, on, (value) => backend().setAppBool(EXIT_KEY, value), msg("toast-save-exit-edit-autosave-failed"));
}

/** Test seam: set the choice without persisting. `store`, when given, also
 *  holds the device value a mounted app reads back at startup
 *  (`initManualSaveSetting`), so the two agree. */
export function resetManualSaveForTests(on = false, store: (key: string, value: boolean) => void = () => {}): void {
  setManual(on);
  seedPreference(manual);
  store(KEY, on);
}

/** Test seam: set the choice without persisting (as `resetManualSaveForTests`). */
export function resetExitEditAutoSaveForTests(on = false, store: (key: string, value: boolean) => void = () => {}): void {
  setExitAuto(on);
  seedPreference(exitAuto);
  store(EXIT_KEY, on);
}

/** Apply the app-exit auto-save choice now and queue its persistence. */
export function setExitAppAutoSave(on: boolean): void {
  writePreference(appExitAuto, setAppExitAuto, on, (value) => backend().setAppBool(APP_EXIT_KEY, value), msg("toast-save-exit-app-autosave-failed"));
}

/** Apply the window-minimize auto-save choice now and queue its persistence. */
export function setMinimizeAutoSave(on: boolean): void {
  writePreference(minimizeAuto, setMinimizeAuto, on, (value) => backend().setAppBool(MINIMIZE_KEY, value), msg("toast-save-minimize-autosave-failed"));
}

/** Apply the window-background auto-save choice now and queue its persistence. */
export function setBackgroundAutoSave(on: boolean): void {
  writePreference(backgroundAuto, setBackgroundAuto, on, (value) => backend().setAppBool(BACKGROUND_KEY, value), msg("toast-save-background-autosave-failed"));
}

/** Load the device preferences at startup. Manual save defaults on for desktop
 * hosts and off (autosave) on mobile; the auto-save refinements default to
 * their documented values. A read failure toasts and resolves; a later user
 * write wins. */
export async function initManualSaveSetting(): Promise<void> {
  const revision = preferenceRevision(manual);
  try {
    const value = await backend().getAppBool(KEY, MANUAL_SAVE_DEFAULT);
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
  const appExitRevision = preferenceRevision(appExitAuto);
  try {
    const value = await backend().getAppBool(APP_EXIT_KEY, true);
    if (preferenceReadCurrent(appExitAuto, appExitRevision)) {
      setAppExitAuto(value);
      seedPreference(appExitAuto);
    }
  } catch {
    pushToast(msg("settings-could-not-load-exit-app-autosave"), "error");
  }
  const minimizeRevision = preferenceRevision(minimizeAuto);
  try {
    const value = await backend().getAppBool(MINIMIZE_KEY, true);
    if (preferenceReadCurrent(minimizeAuto, minimizeRevision)) {
      setMinimizeAuto(value);
      seedPreference(minimizeAuto);
    }
  } catch {
    pushToast(msg("settings-could-not-load-minimize-autosave"), "error");
  }
  const backgroundRevision = preferenceRevision(backgroundAuto);
  try {
    const value = await backend().getAppBool(BACKGROUND_KEY, false);
    if (preferenceReadCurrent(backgroundAuto, backgroundRevision)) {
      setBackgroundAuto(value);
      seedPreference(backgroundAuto);
    }
  } catch {
    pushToast(msg("settings-could-not-load-background-autosave"), "error");
  }
}

/** Test seam: set the choice without persisting. */
export function resetMinimizeAutoSaveForTests(on = true, store: (key: string, value: boolean) => void = () => {}): void {
  setMinimizeAuto(on);
  seedPreference(minimizeAuto);
  store(MINIMIZE_KEY, on);
}

/** Test seam: set the choice without persisting. */
export function resetBackgroundAutoSaveForTests(on = false, store: (key: string, value: boolean) => void = () => {}): void {
  setBackgroundAuto(on);
  seedPreference(backgroundAuto);
  store(BACKGROUND_KEY, on);
}
