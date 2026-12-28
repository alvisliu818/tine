// Device-local duplicate-document preference: when ON (default), pages with no
// text left after excluding ignored blocks are not considered duplicates and
// stay out of similar-pages results. Turning it OFF lets blank pages take part
// and group together as exact duplicates.

import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg } from "./i18n";
import { preferenceReadCurrent, preferenceRevision, seedPreference, writePreference } from "./preferenceWrites";
import { pushToast } from "./toasts";

const KEY = "similar_ignore_blank";
const DEFAULT_IGNORE_BLANK = true;

const [ignoreBlank, setIgnoreBlank] = createSignal(DEFAULT_IGNORE_BLANK);

/** Reactive: true when blank documents are excluded from duplicate detection. */
export const ignoreBlankDuplicates = ignoreBlank;

/** Apply the choice now and queue its persistence. */
export function setIgnoreBlankDuplicates(on: boolean): void {
  writePreference(
    ignoreBlank,
    setIgnoreBlank,
    on,
    (value) => backend().setAppBool(KEY, value),
    msg("toast-save-similar-ignore-blank-failed"),
  );
}

/** Load the device choice at startup. */
export async function initSimilarSettings(): Promise<void> {
  const revision = preferenceRevision(ignoreBlank);
  try {
    const value = await backend().getAppBool(KEY, DEFAULT_IGNORE_BLANK);
    if (preferenceReadCurrent(ignoreBlank, revision)) {
      setIgnoreBlank(value);
      seedPreference(ignoreBlank);
    }
  } catch {
    pushToast(msg("settings-could-not-load-similar-ignore-blank"), "error");
  }
}

/** Test seam: set the choice without persisting. */
export function resetSimilarSettingsForTests(on = DEFAULT_IGNORE_BLANK): void {
  setIgnoreBlank(on);
  seedPreference(ignoreBlank);
}