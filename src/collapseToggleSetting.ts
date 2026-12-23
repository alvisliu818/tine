// Outline fold-arrow hover preference, saved on this device: OFF keeps the
// existing reveal when hovering the block row; ON reveals the expand/collapse
// triangle only while the pointer is over its column to the left of the bullet.

import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg } from "./i18n";
import { preferenceReadCurrent, preferenceRevision, seedPreference, writePreference } from "./preferenceWrites";
import { pushToast } from "./toasts";

const KEY = "collapse_toggle_hover_left";

const [hoverLeft, setHoverLeft] = createSignal(false);

/** Reactive: true when the fold arrow shows only on hover to the left of the bullet. */
export const collapseToggleHoverLeft = hoverLeft;

/** Apply the choice now and queue its persistence. A failed write rolls back
 *  and toasts; return does not confirm persistence. */
export function setCollapseToggleHoverLeft(on: boolean): void {
  writePreference(hoverLeft, setHoverLeft, on, (value) => backend().setAppBool(KEY, value), msg("toast-save-collapse-toggle-hover-left-failed"));
}

/** Load the device choice at startup. A read failure toasts and resolves; a
 *  later user write wins. */
export async function initCollapseToggleSetting(): Promise<void> {
  const revision = preferenceRevision(hoverLeft);
  try {
    const value = await backend().getAppBool(KEY, false);
    if (preferenceReadCurrent(hoverLeft, revision)) {
      setHoverLeft(value);
      seedPreference(hoverLeft);
    }
  } catch {
    pushToast(msg("settings-could-not-load-collapse-toggle-hover-left"), "error");
  }
}

/** Test seam: set the choice without persisting. `store`, when given, also
 *  holds the device value a mounted app reads back at startup. */
export function resetCollapseToggleSettingForTests(on = false, store: (key: string, value: boolean) => void = () => {}): void {
  setHoverLeft(on);
  seedPreference(hoverLeft);
  store(KEY, on);
}
