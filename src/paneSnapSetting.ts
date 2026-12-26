import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg, renderEnglish } from "./i18n";
import { loadPreference, seedPreference, writePreference } from "./preferenceWrites";

// Device-local pane-divider drag preference: the distance in CSS pixels at
// which a dragged divider snaps into alignment with a parallel seam.
const KEY = "pane_snap_px";

export const PANE_SNAP_MIN = 0;
export const PANE_SNAP_MAX = 20;
export const PANE_SNAP_DEFAULT = 2;

const [paneSnapPxSig, setPaneSnapPxSig] = createSignal(PANE_SNAP_DEFAULT);

/** Reactive: divider snap distance in CSS pixels (0 disables snapping). */
export const paneSnapPx = paneSnapPxSig;

const clamp = (value: number) => Math.min(PANE_SNAP_MAX, Math.max(PANE_SNAP_MIN, Math.round(value)));

/** Apply a clamped snap distance and queue persistence. */
export function setPaneSnapPx(value: number): void {
  if (!Number.isFinite(value)) return;
  const next = clamp(value);
  writePreference(paneSnapPxSig, setPaneSnapPxSig, next, (px) => backend().setAppString(KEY, String(px)), msg("toast-save-pane-snap-px-failed"));
}

/** Load the device snap distance at startup. */
export function initPaneSnapSetting(): Promise<void> {
  return loadPreference(
    paneSnapPxSig,
    setPaneSnapPxSig,
    () => backend().getAppString(KEY, String(PANE_SNAP_DEFAULT)),
    (raw) => {
      const parsed = raw.trim() === "" ? NaN : Number(raw);
      return Number.isFinite(parsed) ? clamp(parsed) : PANE_SNAP_DEFAULT;
    },
    renderEnglish(msg("settings-ui-pane-snap-px")),
  );
}

/** Test seam: set the snap distance without persisting. */
export function resetPaneSnapSettingForTests(value = PANE_SNAP_DEFAULT, store: (key: string, value: string) => void = () => {}): void {
  const next = clamp(value);
  setPaneSnapPxSig(next);
  seedPreference(paneSnapPxSig);
  store(KEY, String(next));
}