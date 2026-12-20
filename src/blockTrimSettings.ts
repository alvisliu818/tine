import { createSignal } from "solid-js";
import { msg } from "./i18n";
import { backend } from "./backend";
import { preferenceReadCurrent, preferenceRevision, seedPreference, writePreference } from "./preferenceWrites";
import { pushToast } from "./toasts";
import type { BlockTrimOptions } from "./editor/blockTrim";

/** Device-local switches for the two block-text trims (`editor/blockTrim`):
 *  both default OFF, so what the person typed is saved as typed. They apply to
 *  every save and to every Markdown import. */
const BLANK_KEY = "trim_block_blank_lines";
const SPACES_KEY = "trim_block_line_spaces";

const [blankLines, setBlankLines] = createSignal(false);
const [lineSpaces, setLineSpaces] = createSignal(false);

/** Reactive: blank lines at a block's edges are dropped on save and import. */
export const trimBlockBlankLines = blankLines;

/** Reactive: spaces at each block line's edges are dropped on save and import. */
export const trimBlockLineSpaces = lineSpaces;

/** The two switches as the trim functions take them. */
export function blockTrimOptions(): BlockTrimOptions {
  return { blankLines: blankLines(), lineSpaces: lineSpaces() };
}

/** Apply the blank-edge-lines choice now and queue its persistence. A failed
 *  write rolls back and toasts; return does not confirm persistence. */
export function setTrimBlockBlankLines(on: boolean): void {
  writePreference(blankLines, setBlankLines, on, (value) => backend().setAppBool(BLANK_KEY, value), msg("toast-save-trim-preference-failed"));
}

/** Apply the line-edge-spaces choice now and queue its persistence. */
export function setTrimBlockLineSpaces(on: boolean): void {
  writePreference(lineSpaces, setLineSpaces, on, (value) => backend().setAppBool(SPACES_KEY, value), msg("toast-save-trim-preference-failed"));
}

/** Test seam: set both switches without persisting. `store`, when given, also
 *  holds the device value a mounted app reads back at startup
 *  (`initBlockTrimSettings`), so the two agree. */
export function resetBlockTrimForTests(on: BlockTrimOptions, store: (key: string, value: boolean) => void = () => {}): void {
  setBlankLines(on.blankLines);
  seedPreference(blankLines);
  store(BLANK_KEY, on.blankLines);
  setLineSpaces(on.lineSpaces);
  seedPreference(lineSpaces);
  store(SPACES_KEY, on.lineSpaces);
}

/** Load the device choices at startup. Both default off; a read failure toasts
 *  and resolves; a later user write wins. */
export async function initBlockTrimSettings(): Promise<void> {
  const blankRevision = preferenceRevision(blankLines);
  try {
    const value = await backend().getAppBool(BLANK_KEY, false);
    if (preferenceReadCurrent(blankLines, blankRevision)) {
      setBlankLines(value);
      seedPreference(blankLines);
    }
  } catch {
    pushToast(msg("settings-could-not-load-trim-preference"), "error");
  }
  const spacesRevision = preferenceRevision(lineSpaces);
  try {
    const value = await backend().getAppBool(SPACES_KEY, false);
    if (preferenceReadCurrent(lineSpaces, spacesRevision)) {
      setLineSpaces(value);
      seedPreference(lineSpaces);
    }
  } catch {
    pushToast(msg("settings-could-not-load-trim-preference"), "error");
  }
}
