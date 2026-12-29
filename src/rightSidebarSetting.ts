// Device-local choice for the right-hand reference sidebar panel. ON makes the
// sidebar panel available and shows its "open in sidebar" entries. OFF hides
// the panel and those entries. Independent of split-pane opening: both switches
// may be on together, and sidebarOpenMode.ts resolves the Shift default.

import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg, renderEnglish } from "./i18n";
import { loadPreference, seedPreference, writePreference } from "./preferenceWrites";

const KEY = "right_sidebar_enabled";

const [enabled, setEnabled] = createSignal(true);

/** Reactive: true when the right reference sidebar feature is enabled. */
export const rightSidebarEnabled = enabled;

/** Apply the choice now and queue persistence; a failed write rolls back and
 *  toasts. Return does not confirm persistence. */
export function setRightSidebarEnabled(on: boolean): void {
  writePreference(enabled, setEnabled, on, (value) => backend().setAppBool(KEY, value), msg("toast-save-right-sidebar-enabled-failed"));
}

/** Load the device choice at startup. A read failure toasts and resolves. */
export function initRightSidebarSetting(): Promise<void> {
  return loadPreference(
    enabled,
    setEnabled,
    () => backend().getAppBool(KEY, true),
    (value) => value,
    renderEnglish(msg("settings-ui-right-sidebar-enabled")),
  );
}

/** Test seam: set the choice without persisting. `store`, when given, also
 *  holds the device value a mounted app reads back at startup. */
export function resetRightSidebarSettingForTests(on = true, store: (key: string, value: boolean) => void = () => {}): void {
  setEnabled(on);
  seedPreference(enabled);
  store(KEY, on);
}