// Wide tables, as a device-local reading preference: OFF (the default, as in
// Logseq) grows the table into the pane's free space and wraps cell text to fit
// (GH #802); ON keeps every cell on one line and lets the table scroll sideways
// inside its viewport. Markdown/Org tables, query tables and the v2 grid read
// this one answer.

import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg } from "./i18n";
import { preferenceReadCurrent, preferenceRevision, seedPreference, writePreference } from "./preferenceWrites";
import { pushToast } from "./toasts";

const KEY = "table_horizontal_scroll";

const [horizontalScroll, setHorizontalScroll] = createSignal(false);

/** Reactive: true when wide tables scroll sideways instead of wrapping. */
export const tableHorizontalScroll = horizontalScroll;

/** Apply the choice now and queue its persistence. A failed write rolls back
 *  and toasts; return does not confirm persistence. */
export function setTableHorizontalScroll(on: boolean): void {
  writePreference(horizontalScroll, setHorizontalScroll, on, (value) => backend().setAppBool(KEY, value), msg("toast-save-table-horizontal-scroll-failed"));
}

/** Load the device choice at startup. A read failure toasts and resolves; a
 *  later user write wins. */
export async function initTableHorizontalScroll(): Promise<void> {
  const revision = preferenceRevision(horizontalScroll);
  try {
    const value = await backend().getAppBool(KEY, false);
    if (preferenceReadCurrent(horizontalScroll, revision)) {
      setHorizontalScroll(value);
      seedPreference(horizontalScroll);
    }
  } catch {
    pushToast(msg("settings-could-not-load-table-horizontal-scroll"), "error");
  }
}

/** Test seam: set the choice without persisting. `store`, when given, also
 *  holds the device value a mounted app reads back at startup. */
export function resetTableHorizontalScrollForTests(on = false, store: (key: string, value: boolean) => void = () => {}): void {
  setHorizontalScroll(on);
  seedPreference(horizontalScroll);
  store(KEY, on);
}
