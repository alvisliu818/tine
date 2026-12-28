// Device-local paste preferences, shared by both block editor engines.
import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg, t } from "./i18n";
import { loadPreference, seedPreference, writePreference } from "./preferenceWrites";

const KEY = "auto_embed_video_links";
const DEFAULT = true;
const ENTER_EDIT_KEY = "paste_enter_edit";
const ENTER_EDIT_DEFAULT = false;
const [enabled, setEnabled] = createSignal(DEFAULT);
const [entersEdit, setEntersEdit] = createSignal(ENTER_EDIT_DEFAULT);

export const autoEmbedVideoLinks = enabled;

/** Reactive: after pasting blocks, pasting nested blocks copied from Tine, or
 * inserting a template from the slash menu, focus the last inserted leaf block
 * and keep editing. OFF by default: leave the inserted outline in reading
 * mode, without moving the caret, focusing or scrolling to the last block. */
export const pasteEntersEdit = entersEdit;

/** Apply now and queue the existing guarded device preference write. A failed
 * write rolls back and toasts; return does not confirm persistence. */
export function setAutoEmbedVideoLinks(on: boolean): void {
  writePreference(enabled, setEnabled, on, next => backend().setAppBool(KEY, next),
    msg("toast-save-auto-embed-failed"));
}

/** Apply now and queue the guarded device preference write; a failed write
 * rolls back and toasts. */
export function setPasteEntersEdit(on: boolean): void {
  writePreference(entersEdit, setEntersEdit, on, next => backend().setAppBool(ENTER_EDIT_KEY, next),
    msg("toast-save-paste-enter-edit-failed"));
}

/** Restore the device choices without overwriting a newer local change. */
export function initPasteSettings(): Promise<void> {
  const loadEmbed = loadPreference(enabled, setEnabled, () => backend().getAppBool(KEY, DEFAULT),
    value => value, t("settings-auto-embed-video-links"));
  const loadEnterEdit = loadPreference(entersEdit, setEntersEdit, () => backend().getAppBool(ENTER_EDIT_KEY, ENTER_EDIT_DEFAULT),
    value => value, t("settings-paste-enter-edit"));
  return Promise.all([loadEmbed, loadEnterEdit]).then(() => undefined);
}

/** Test seam: set both choices without persisting. */
export function resetPasteSettingsForTests(values: { autoEmbedVideoLinks?: boolean; pasteEntersEdit?: boolean } = {}): void {
  setEnabled(values.autoEmbedVideoLinks ?? DEFAULT);
  seedPreference(enabled);
  setEntersEdit(values.pasteEntersEdit ?? ENTER_EDIT_DEFAULT);
  seedPreference(entersEdit);
}
