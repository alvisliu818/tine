// Flatten outline, as a device-local reading preference: OFF (the default, as in
// Logseq) keeps the indented outline; ON lines every block up at the same left
// edge and lets each bullet's colour name its level. The level is therefore the
// only structure cue left, so the palette cycles: depth N and depth N + 6 look
// alike. CSS owns both halves (`[data-flatten-outline="true"]`, src/styles/app.css).

import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg } from "./i18n";
import { preferenceReadCurrent, preferenceRevision, seedPreference, writePreference } from "./preferenceWrites";
import { pushToast } from "./toasts";

const KEY = "flatten_outline";

/** Length of the bullet palette: the depth→colour cycle wraps here. */
export const FLAT_BULLET_LEVELS = 6;

const [flattened, setFlattened] = createSignal(false);

/** Reactive: true when the outline draws flat, with level-coloured bullets. */
export const flattenOutline = flattened;

/** The bullet colour of a row at `depth` (0 = a page's root block). A CSS
 *  variable reference, so a theme's custom.css can retune the six hues. */
export function flatBulletColor(depth: number): string {
  return `var(--flat-bullet-${(depth % FLAT_BULLET_LEVELS) + 1})`;
}

/** Apply the choice now and queue its persistence. A failed write rolls back
 *  and toasts; return does not confirm persistence. */
export function setFlattenOutline(on: boolean): void {
  writePreference(flattened, setFlattened, on, (value) => backend().setAppBool(KEY, value), msg("toast-save-flatten-outline-failed"));
}

/** Load the device choice at startup. A read failure toasts and resolves; a
 *  later user write wins. */
export async function initFlattenOutline(): Promise<void> {
  const revision = preferenceRevision(flattened);
  try {
    const value = await backend().getAppBool(KEY, false);
    if (preferenceReadCurrent(flattened, revision)) {
      setFlattened(value);
      seedPreference(flattened);
    }
  } catch {
    pushToast(msg("settings-could-not-load-flatten-outline"), "error");
  }
}

/** Test seam: set the choice without persisting. `store`, when given, also
 *  holds the device value a mounted app reads back at startup. */
export function resetFlattenOutlineForTests(on = false, store: (key: string, value: boolean) => void = () => {}): void {
  setFlattened(on);
  seedPreference(flattened);
  store(KEY, on);
}
