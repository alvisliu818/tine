// Device-local toolbar preference: when ON, topbar action buttons (and the
// floating window's title-bar actions) are hidden from the bar and offered in
// the topbar right-click menu. Window controls stay on the bar. OFF by default
// so the existing toolbar and floating title bar are unchanged until opted in.
import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg } from "./i18n";
import { loadPreference, seedPreference, writePreference } from "./preferenceWrites";

const KEY = "toolbar_buttons_in_menu";

const [inMenu, setInMenu] = createSignal(false);

/** Reactive: true when topbar buttons live in the topbar right-click menu. */
export const toolbarButtonsInMenu = inMenu;

/** Apply the choice now and queue its device-local persistence. */
export function setToolbarButtonsInMenu(on: boolean): void {
  writePreference(
    inMenu,
    setInMenu,
    on,
    (value) => backend().setAppBool(KEY, value),
    msg("toolbar-menu-save-failed"),
  );
}

/** Load the device choice at startup; a stale read cannot undo a user change. */
export function initToolbarButtonsInMenuSetting(): Promise<void> {
  return loadPreference(
    inMenu,
    setInMenu,
    () => backend().getAppBool(KEY, false),
    (value) => value,
    "toolbar menu",
  );
}

/** Test seam: set the choice without persisting. */
export function resetToolbarButtonsInMenuForTests(on = false): void {
  setInMenu(on);
  seedPreference(inMenu);
}