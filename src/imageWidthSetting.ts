// Device-local reading preference: cap note images (Markdown images and raw HTML
// `<img>` tags) at the editor column width and scale oversized images down
// proportionally. ON by default so imported notes with large diagrams do not
// overflow the reading column; OFF restores unconstrained image rendering.
import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg } from "./i18n";
import { loadPreference, seedPreference, writePreference } from "./preferenceWrites";

const KEY = "image_max_width_editor";
const DEFAULT_LIMIT_TO_EDITOR = true;

const [limitToEditor, setLimitToEditor] = createSignal(DEFAULT_LIMIT_TO_EDITOR);

/** Reactive: true when note images are capped at the editor width. */
export const imageMaxWidthEditor = limitToEditor;

/** Apply the choice now and queue its device-local persistence. */
export function setImageMaxWidthEditor(on: boolean): void {
  writePreference(
    limitToEditor,
    setLimitToEditor,
    on,
    (value) => backend().setAppBool(KEY, value),
    msg("toast-save-image-max-width-failed"),
  );
}

/** Load the device choice at startup; a stale read cannot undo a user change. */
export function initImageWidthSetting(): Promise<void> {
  return loadPreference(
    limitToEditor,
    setLimitToEditor,
    () => backend().getAppBool(KEY, DEFAULT_LIMIT_TO_EDITOR),
    (value) => value,
    "image max width",
  );
}

/** Test seam: set the choice without persisting. */
export function resetImageWidthSettingForTests(on = DEFAULT_LIMIT_TO_EDITOR): void {
  setLimitToEditor(on);
  seedPreference(limitToEditor);
}