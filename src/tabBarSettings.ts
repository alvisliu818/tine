import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg, renderEnglish } from "./i18n";
import { loadPreference, seedPreference, writePreference } from "./preferenceWrites";

// Device-local tab-strip preference: tabs size to their content between a
// configurable minimum width and the fixed 260px cap. The minimum is mirrored
// to the document root as `--tab-min-width` so every tab strip updates live.

const KEY = "tab_min_width";

export const TAB_MIN_WIDTH_MIN = 48;
export const TAB_MIN_WIDTH_MAX = 260;
export const TAB_MIN_WIDTH_DEFAULT = 80;

const [tabMinWidthSig, setTabMinWidthSig] = createSignal(TAB_MIN_WIDTH_DEFAULT);

/** Reactive: minimum tab width in CSS pixels. */
export const tabMinWidth = tabMinWidthSig;

const clamp = (value: number) => Math.min(TAB_MIN_WIDTH_MAX, Math.max(TAB_MIN_WIDTH_MIN, Math.round(value)));

/** Mirror the current minimum width to the root CSS variable used by `.tab`. */
export function applyTabMinWidth(): void {
  if (typeof document === "undefined") return;
  document.documentElement.style.setProperty("--tab-min-width", `${clamp(tabMinWidthSig())}px`);
}

function applyValue(value: number): void {
  setTabMinWidthSig(value);
  applyTabMinWidth();
}

/** Apply a clamped minimum width now and queue persistence; a failed write
 *  rolls back and toasts. Return does not confirm persistence. */
export function setTabMinWidth(value: number): void {
  if (!Number.isFinite(value)) return;
  const next = clamp(value);
  writePreference(tabMinWidthSig, applyValue, next, (width) => backend().setAppString(KEY, String(width)), msg("toast-save-tab-min-width-failed"));
}

/** Load the device minimum width at startup. A read failure toasts and resolves. */
export function initTabBarSettings(): Promise<void> {
  applyTabMinWidth();
  return loadPreference(
    tabMinWidthSig,
    applyValue,
    () => backend().getAppString(KEY, String(TAB_MIN_WIDTH_DEFAULT)),
    (raw) => {
      const parsed = raw.trim() === "" ? NaN : Number(raw);
      return Number.isFinite(parsed) ? clamp(parsed) : TAB_MIN_WIDTH_DEFAULT;
    },
    renderEnglish(msg("settings-tab-min-width")),
  );
}

/** Test seam: set the minimum width without persisting. `store`, when given,
 *  also holds the device value a mounted app reads back at startup. */
export function resetTabMinWidthForTests(value = TAB_MIN_WIDTH_DEFAULT, store: (key: string, value: string) => void = () => {}): void {
  const next = clamp(value);
  setTabMinWidthSig(next);
  seedPreference(tabMinWidthSig);
  applyTabMinWidth();
  store(KEY, String(next));
}