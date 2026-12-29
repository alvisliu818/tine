// Device-local duplicate-document preferences. `similar_ignore_blank` keeps
// blank pages out of duplicate detection; the four `similar_show_*` switches
// control which similar-document rows appear below every page title. Each row
// can also be hidden on a single page through its `tine.hide-similar-*`
// property.

import { createSignal, type Accessor, type Setter } from "solid-js";
import { backend } from "./backend";
import { msg } from "./i18n";
import { preferenceReadCurrent, preferenceRevision, seedPreference, writePreference } from "./preferenceWrites";
import { pushToast } from "./toasts";

const KEY = "similar_ignore_blank";
const DEFAULT_IGNORE_BLANK = true;
const DEFAULT_ROW_VISIBLE = true;

export type SimilarRowId = "exact" | "near" | "name" | "topic";

export const SIMILAR_ROW_CONTROLS = [
  { id: "exact", settingKey: "similar_show_exact", pageProperty: "tine.hide-similar-exact" },
  { id: "near", settingKey: "similar_show_near", pageProperty: "tine.hide-similar-near" },
  { id: "name", settingKey: "similar_show_name", pageProperty: "tine.hide-similar-name" },
  { id: "topic", settingKey: "similar_show_topic", pageProperty: "tine.hide-similar-topic" },
] as const satisfies readonly {
  id: SimilarRowId;
  settingKey: string;
  pageProperty: string;
}[];

interface RowState {
  on: Accessor<boolean>;
  set: Setter<boolean>;
  settingKey: string;
  pageProperty: string;
}

const ROW_STATE = Object.fromEntries(SIMILAR_ROW_CONTROLS.map((row) => {
  const [on, set] = createSignal(DEFAULT_ROW_VISIBLE);
  return [row.id, { on, set, settingKey: row.settingKey, pageProperty: row.pageProperty }];
})) as Record<SimilarRowId, RowState>;

const [ignoreBlank, setIgnoreBlank] = createSignal(DEFAULT_IGNORE_BLANK);

/** Reactive: true when blank documents are excluded from duplicate detection. */
export const ignoreBlankDuplicates = ignoreBlank;

/** Apply the choice now and queue its persistence. */
export function setIgnoreBlankDuplicates(on: boolean): void {
  writePreference(
    ignoreBlank,
    setIgnoreBlank,
    on,
    (value) => backend().setAppBool(KEY, value),
    msg("toast-save-similar-ignore-blank-failed"),
  );
}

/** Reactive: whether the global setting allows one similar-document row. */
export function similarRowVisible(id: SimilarRowId): boolean {
  return ROW_STATE[id].on();
}

/** Apply one similar row's global visibility choice and queue its persistence. */
export function setSimilarRowVisible(id: SimilarRowId, on: boolean): void {
  const row = ROW_STATE[id];
  writePreference(
    row.on,
    row.set,
    on,
    (value) => backend().setAppBool(row.settingKey, value),
    msg("toast-save-similar-row-visible-failed"),
  );
}

/** The page property that hides one similar-document row on a single page. */
export function similarRowPageProperty(id: SimilarRowId): string {
  return ROW_STATE[id].pageProperty;
}

/** Load the device choices at startup. */
export async function initSimilarSettings(): Promise<void> {
  const revision = preferenceRevision(ignoreBlank);
  try {
    const value = await backend().getAppBool(KEY, DEFAULT_IGNORE_BLANK);
    if (preferenceReadCurrent(ignoreBlank, revision)) {
      setIgnoreBlank(value);
      seedPreference(ignoreBlank);
    }
  } catch {
    pushToast(msg("settings-could-not-load-similar-ignore-blank"), "error");
  }
  for (const control of SIMILAR_ROW_CONTROLS) {
    const row = ROW_STATE[control.id];
    const rowRevision = preferenceRevision(row.on);
    try {
      const value = await backend().getAppBool(control.settingKey, DEFAULT_ROW_VISIBLE);
      if (preferenceReadCurrent(row.on, rowRevision)) {
        row.set(value);
        seedPreference(row.on);
      }
    } catch {
      pushToast(msg("settings-could-not-load-similar-row-visible"), "error");
    }
  }
}

/** Test seam: set the choices without persisting. */
export function resetSimilarSettingsForTests(
  on = DEFAULT_IGNORE_BLANK,
  rows: Partial<Record<SimilarRowId, boolean>> = {},
): void {
  setIgnoreBlank(on);
  seedPreference(ignoreBlank);
  for (const control of SIMILAR_ROW_CONTROLS) {
    const row = ROW_STATE[control.id];
    row.set(rows[control.id] ?? DEFAULT_ROW_VISIBLE);
    seedPreference(row.on);
  }
}
