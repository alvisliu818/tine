// Resolution of the Shift-click / "open in sidebar" default destination.
// The right reference sidebar and split-pane opening are independent switches:
//   - both on  → the user's two-way Shift-open choice decides ("sidebar" | "split");
//   - only one on → that enabled destination is used automatically;
//   - neither on  → destinations fall back to the active tab's extras.
// Explicit "Open in sidebar" / "Open in split pane" menu entries bypass this
// resolver and call their destination directly.

import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg, renderEnglish } from "./i18n";
import { loadPreference, seedPreference, writePreference } from "./preferenceWrites";
import { rightSidebarEnabled } from "./rightSidebarSetting";
import { splitOpenEnabled } from "./splitOpenSetting";

export type ShiftOpenChoice = "sidebar" | "split";

/** Where "open in sidebar" destinations go:
 *  - "split": split-pane opening;
 *  - "sidebar": the right reference sidebar;
 *  - "tab": both features are off, so targets append to active-tab extras. */
export type SidebarOpenMode = ShiftOpenChoice | "tab";

const KEY = "shift_open_mode";

const [shiftChoice, setShiftChoice] = createSignal<ShiftOpenChoice>("sidebar");

/** Reactive: the saved Shift-click preference used when both features are on. */
export const shiftOpenChoice = shiftChoice;

export function normalizeShiftOpenChoice(value: unknown): ShiftOpenChoice {
  return value === "split" ? "split" : "sidebar";
}

/** Apply the two-way Shift-open choice now and queue persistence; a failed
 *  write rolls back and toasts. Return does not confirm persistence. */
export function setShiftOpenChoice(value: ShiftOpenChoice): void {
  const next = normalizeShiftOpenChoice(value);
  writePreference(shiftChoice, setShiftChoice, next, (v) => backend().setAppString(KEY, v), msg("toast-save-shift-open-mode-failed"));
}

/** Load the device choice at startup. A read failure toasts and resolves. */
export function initShiftOpenModeSetting(): Promise<void> {
  return loadPreference(
    shiftChoice,
    setShiftChoice,
    () => backend().getAppString(KEY, "sidebar"),
    normalizeShiftOpenChoice,
    renderEnglish(msg("settings-ui-shift-open-mode")),
  );
}

export function sidebarOpenMode(): SidebarOpenMode {
  const sidebar = rightSidebarEnabled();
  const split = splitOpenEnabled();
  if (sidebar && split) return shiftChoice();
  if (split) return "split";
  if (sidebar) return "sidebar";
  return "tab";
}

/** Test seam: set the two-way choice without persisting. */
export function resetShiftOpenModeForTests(choice: ShiftOpenChoice = "sidebar"): void {
  const next = normalizeShiftOpenChoice(choice);
  setShiftChoice(next);
  seedPreference(shiftChoice);
}