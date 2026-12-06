import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg, renderEnglish } from "./i18n";
import { loadPreference, seedPreference, writePreference } from "./preferenceWrites";

// Device-local breadcrumb-popup preferences (tine-settings.json via app_bool,
// like navSettings; localStorage does not survive a restart on WebKitGTK).

const KEY_AUTO_EXPAND = "breadcrumb_auto_expand";
const KEY_HEADINGS_ONLY = "breadcrumb_headings_only";

const [autoExpandSig, setAutoExpandSig] = createSignal(true);
const [headingsOnlySig, setHeadingsOnlySig] = createSignal(false);

/** Hovering a menu row opens its next level after a beat. Off leaves the ▸
 *  button as the only way to expand a branch. */
export const breadcrumbAutoExpand = autoExpandSig;

/** The popup lists only heading blocks (`heading::` or an ATX prefix); plain
 *  body blocks are navigation noise in this mode. */
export const breadcrumbHeadingsOnly = headingsOnlySig;

/** Apply now and queue a device-local write; failure rolls back and toasts. */
export function setBreadcrumbAutoExpand(on: boolean): void {
  writePreference(autoExpandSig, setAutoExpandSig, on, next => backend().setAppBool(KEY_AUTO_EXPAND, next), msg("toast-save-breadcrumb-auto-expand-failed"));
}

/** Apply now and queue a device-local write; failure rolls back and toasts. */
export function setBreadcrumbHeadingsOnly(on: boolean): void {
  writePreference(headingsOnlySig, setHeadingsOnlySig, on, next => backend().setAppBool(KEY_HEADINGS_ONLY, next), msg("toast-save-breadcrumb-headings-only-failed"));
}

/** Load both device preferences at startup; a read failure toasts and resolves. */
export async function initBreadcrumbSettings(): Promise<void> {
  loadPreference(autoExpandSig, setAutoExpandSig, () => backend().getAppBool(KEY_AUTO_EXPAND, true), v => v, renderEnglish(msg("settings-breadcrumb-auto-expand")));
  loadPreference(headingsOnlySig, setHeadingsOnlySig, () => backend().getAppBool(KEY_HEADINGS_ONLY, false), v => v, renderEnglish(msg("settings-breadcrumb-headings-only")));
}

/** Test seam: set both values without persisting. */
export function resetBreadcrumbSettingsForTests(autoExpand = true, headingsOnly = false): void {
  setAutoExpandSig(autoExpand);
  seedPreference(autoExpandSig);
  setHeadingsOnlySig(headingsOnly);
  seedPreference(headingsOnlySig);
}
