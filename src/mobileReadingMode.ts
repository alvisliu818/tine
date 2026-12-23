// Mobile reading mode: a phone/tablet device preference, on by default. While
// active, pages are read-only — taps never open editors and edits through
// gestures or menus are refused — so browsing doesn't pop the keyboard or
// change notes. The toolbar toggle keeps the ordinary icon colour when on and
// turns the icon red when off (editing allowed).

import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg } from "./i18n";
import { touchPrimary } from "./inputCapability";
import { isMobilePlatform } from "./nativeChrome";
import { preferenceReadCurrent, preferenceRevision, seedPreference, writePreference } from "./preferenceWrites";
import { pushToast } from "./toasts";

const KEY = "mobile_reading_mode";
const mobileHost = isMobilePlatform;
const [reading, setReading] = createSignal(true);

/** Reactive: the saved reading-mode preference (on by default). */
export const mobileReadingMode = reading;
/** Reactive: this host is a phone/tablet with a touch-first screen. */
export const mobileReadingModeAvailable = () => mobileHost && touchPrimary();
/** Reactive: pages are read-only on this surface right now. */
export const mobileReadingModeActive = () => mobileReadingModeAvailable() && reading();

/** Apply the choice now and queue its persistence. A failed write rolls back
 *  and toasts; return does not confirm persistence. */
export function setMobileReadingMode(on: boolean): void {
  writePreference(reading, setReading, on, (value) => backend().setAppBool(KEY, value), msg("toast-save-mobile-reading-mode-failed"));
}

/** Load the device choice at startup. A read failure toasts and resolves; a
 *  later user write wins. */
export async function initMobileReadingMode(): Promise<void> {
  if (!mobileHost) return;
  const revision = preferenceRevision(reading);
  try {
    const value = await backend().getAppBool(KEY, true);
    if (preferenceReadCurrent(reading, revision)) {
      setReading(value);
      seedPreference(reading);
    }
  } catch {
    pushToast(msg("settings-could-not-load-mobile-reading-mode"), "error");
  }
}

/** Test seam: set the choice without persisting. `store`, when given, also
 *  holds the device value a mounted app reads back at startup. */
export function resetMobileReadingModeForTests(on = true, store: (key: string, value: boolean) => void = () => {}): void {
  setReading(on);
  seedPreference(reading);
  store(KEY, on);
}
