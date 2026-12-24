// Guide-line click preference, saved on this device: ON makes clicking the
// vertical indent guide line after a block collapse every collapsible
// descendant (never expand); OFF restores the expand-if-folded toggle.

import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg } from "./i18n";
import { preferenceReadCurrent, preferenceRevision, seedPreference, writePreference } from "./preferenceWrites";
import { pushToast } from "./toasts";

const KEY = "collapse_guide_line_always_fold";

const [alwaysFold, setAlwaysFold] = createSignal(true);

/** Reactive: true when clicking a guide line always collapses descendants. */
export const collapseGuideLineAlwaysFold = alwaysFold;

/** Apply the choice now and queue its persistence. */
export function setCollapseGuideLineAlwaysFold(on: boolean): void {
  writePreference(alwaysFold, setAlwaysFold, on, (value) => backend().setAppBool(KEY, value), msg("toast-save-collapse-guide-line-always-fold-failed"));
}

/** Load the device choice at startup. */
export async function initCollapseGuideLineSetting(): Promise<void> {
  const revision = preferenceRevision(alwaysFold);
  try {
    const value = await backend().getAppBool(KEY, true);
    if (preferenceReadCurrent(alwaysFold, revision)) {
      setAlwaysFold(value);
      seedPreference(alwaysFold);
    }
  } catch {
    pushToast(msg("settings-could-not-load-collapse-guide-line-always-fold"), "error");
  }
}

/** Test seam: set the choice without persisting. */
export function resetCollapseGuideLineSettingForTests(on = true, store: (key: string, value: boolean) => void = () => {}): void {
  setAlwaysFold(on);
  seedPreference(alwaysFold);
  store(KEY, on);
}
