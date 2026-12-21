// Flatten outline, as a device-local reading preference: OFF (the default, as in
// Logseq) keeps the indented outline; ON lines every block up at the same left
// edge and lets each bullet's colour name its level. The level is therefore the
// only structure cue left, so the palette cycles: depth N and depth N + 6 look
// alike. Three more device choices switch its structure cues independently:
// level numbers (1 = top level) beside the dot, the level-change arrows, and
// the bullet dots. CSS owns the drawing (`[data-flatten-outline="true"]`,
// `[data-flatten-level-numbers="true"]`, `[data-flatten-arrows="true"]`,
// `[data-flatten-bullets="false"]`, src/styles/flatten.css).

import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg, type Msg } from "./i18n";
import { preferenceReadCurrent, preferenceRevision, seedPreference, writePreference } from "./preferenceWrites";
import { pushToast } from "./toasts";

const KEY = "flatten_outline";
const NUMBERS_KEY = "flatten_outline_numbers";
const ARROWS_KEY = "flatten_outline_arrows";
const BULLETS_KEY = "flatten_outline_bullets";

/** Length of the bullet palette: the depth→colour cycle wraps here. */
export const FLAT_BULLET_LEVELS = 6;

/** Block property that flattens the child blocks under the block carrying it.
 *  `tine.*` is view state, hidden from rendered property chips. */
export const FLATTEN_CHILDREN_PROPERTY = "tine.flatten";

/** Whether the property value requests flattened children. Presence enables;
 *  an explicit false-like value (`false`, `0`, `no`, `off`, `nil`) turns it off. */
export function isFlattenPropertyOn(value: string | null | undefined): boolean {
  if (value == null) return false;
  const normalized = value.trim().toLowerCase();
  return !["false", "0", "no", "off", "nil"].includes(normalized);
}

/** Whether a block's own primary properties ask to flatten its children. */
export function blockFlattensChildren(properties: readonly (readonly [string, string])[]): boolean {
  const entry = properties.find(([key]) => key.trim().toLowerCase() === FLATTEN_CHILDREN_PROPERTY);
  return !!entry && isFlattenPropertyOn(entry[1]);
}

const [flattened, setFlattened] = createSignal(false);
const [levelNumbers, setLevelNumbers] = createSignal(true);
const [arrows, setArrows] = createSignal(true);
const [bullets, setBullets] = createSignal(true);

/** Reactive: true when the outline draws flat, with level-coloured bullets. */
export const flattenOutline = flattened;
/** Reactive: true when the flat outline also prints each row's level number
 *  (1 = top level). ON by default; only visible while the outline is flat. */
export const flatLevelNumbers = levelNumbers;
/** Reactive: true when the flat outline draws its level-change arrows. ON by
 *  default; only visible while the outline is flat. */
export const flatOutlineArrows = arrows;
/** Reactive: true when the flat outline draws each block's bullet dot. ON by
 *  default; only visible while the outline is flat. */
export const flatOutlineBullets = bullets;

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

/** Apply the level-number choice now and queue its persistence. A failed write
 *  rolls back and toasts; return does not confirm persistence. */
export function setFlatLevelNumbers(on: boolean): void {
  writePreference(levelNumbers, setLevelNumbers, on, (value) => backend().setAppBool(NUMBERS_KEY, value), msg("toast-save-flatten-outline-numbers-failed"));
}

/** Apply the arrow choice now and queue its persistence. A failed write rolls
 *  back and toasts; return does not confirm persistence. */
export function setFlatOutlineArrows(on: boolean): void {
  writePreference(arrows, setArrows, on, (value) => backend().setAppBool(ARROWS_KEY, value), msg("toast-save-flatten-outline-arrows-failed"));
}

/** Apply the bullet-dot choice now and queue its persistence. A failed write
 *  rolls back and toasts; return does not confirm persistence. */
export function setFlatOutlineBullets(on: boolean): void {
  writePreference(bullets, setBullets, on, (value) => backend().setAppBool(BULLETS_KEY, value), msg("toast-save-flatten-outline-bullets-failed"));
}

/** Read one device boolean, landing only while no newer write happened. */
async function loadFlatBool(key: string, fallback: boolean, read: () => boolean, apply: (value: boolean) => void, failure: Msg): Promise<void> {
  const revision = preferenceRevision(read);
  try {
    const value = await backend().getAppBool(key, fallback);
    if (preferenceReadCurrent(read, revision)) {
      apply(value);
      seedPreference(read);
    }
  } catch {
    pushToast(failure, "error");
  }
}

/** Load the device choices at startup. A read failure toasts and resolves; a
 *  later user write wins. */
export async function initFlattenOutline(): Promise<void> {
  await loadFlatBool(KEY, false, flattened, setFlattened, msg("settings-could-not-load-flatten-outline"));
  await loadFlatBool(NUMBERS_KEY, true, levelNumbers, setLevelNumbers, msg("settings-could-not-load-flatten-outline-numbers"));
  await loadFlatBool(ARROWS_KEY, true, arrows, setArrows, msg("settings-could-not-load-flatten-outline-arrows"));
  await loadFlatBool(BULLETS_KEY, true, bullets, setBullets, msg("settings-could-not-load-flatten-outline-bullets"));
}

/** Test seam: set the choices without persisting. `store`, when given, also
 *  holds the device values a mounted app reads back at startup. */
export function resetFlattenOutlineForTests(on = false, store: (key: string, value: boolean) => void = () => {}, numbers = true, showArrows = true, showBullets = true): void {
  setFlattened(on);
  seedPreference(flattened);
  store(KEY, on);
  setLevelNumbers(numbers);
  seedPreference(levelNumbers);
  store(NUMBERS_KEY, numbers);
  setArrows(showArrows);
  seedPreference(arrows);
  store(ARROWS_KEY, showArrows);
  setBullets(showBullets);
  seedPreference(bullets);
  store(BULLETS_KEY, showBullets);
}
