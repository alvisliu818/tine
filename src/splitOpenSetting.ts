// Device-local choices for "open in split pane". Closing the right reference
// sidebar switches the open destination to split panes (`splitOpenEnabled` is
// derived from the sidebar switch, so the two are exact inverses). The default
// target is the pane at the configured layout corner — resolved from the live
// layout on every open — and its first tab is used unless the user marks a
// specific tab as the default split-open tab.

import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg, renderEnglish } from "./i18n";
import { loadPreference, seedPreference, writePreference } from "./preferenceWrites";
import { rightSidebarEnabled } from "./rightSidebarSetting";

export type SplitOpenRegion = "top-right" | "top-left" | "bottom-left" | "bottom-right";

export const SPLIT_OPEN_REGIONS: readonly SplitOpenRegion[] = [
  "top-right",
  "top-left",
  "bottom-left",
  "bottom-right",
];

export const DEFAULT_SPLIT_OPEN_REGION: SplitOpenRegion = "top-right";

/** A tab marked through the tab context menu as the default split-open target.
 *  `tabId` is set in-session; after a restart the persisted pane/index resolves
 *  the restored tab. */
export interface SplitOpenTabTarget {
  paneId: string;
  index: number;
  tabId?: string | null;
}

/** One-shot destination override chosen from the block menu's pane/tab
 *  submenus; omitted fields fall back to the default split-open target. */
export interface SplitOpenTarget {
  region?: SplitOpenRegion;
  /** Live pane picked by number in the block menu (takes precedence over region). */
  paneId?: string;
  tabId?: string;
}

const KEY_REGION = "split_open_region";
const KEY_DEFAULT_TAB = "split_open_default_tab";

const [region, setRegion] = createSignal<SplitOpenRegion>(DEFAULT_SPLIT_OPEN_REGION);
const [defaultTab, setDefaultTab] = createSignal<SplitOpenTabTarget | null>(null);

export const splitOpenRegion = region;
export const splitOpenDefaultTab = defaultTab;

/** Split-open mode replaces the sidebar destination exactly when the sidebar
 *  is closed (turning the sidebar off turns split-open on). */
export const splitOpenEnabled = () => !rightSidebarEnabled();

export function normalizeSplitOpenRegion(value: unknown): SplitOpenRegion {
  return SPLIT_OPEN_REGIONS.includes(value as SplitOpenRegion)
    ? (value as SplitOpenRegion)
    : DEFAULT_SPLIT_OPEN_REGION;
}

export function setSplitOpenRegion(value: SplitOpenRegion): void {
  const next = normalizeSplitOpenRegion(value);
  writePreference(region, setRegion, next, (v) => backend().setAppString(KEY_REGION, v), msg("toast-save-split-open-region-failed"));
  // Choosing a region switches back to the dynamic corner target.
  if (defaultTab()) setSplitOpenDefaultTab(null);
}

function decodeDefaultTab(raw: string): SplitOpenTabTarget | null {
  try {
    const parsed = JSON.parse(raw) as { paneId?: unknown; index?: unknown };
    if (typeof parsed?.paneId !== "string" || typeof parsed.index !== "number" || !Number.isInteger(parsed.index) || parsed.index < 0) return null;
    return { paneId: parsed.paneId, index: parsed.index, tabId: null };
  } catch {
    return null;
  }
}

function encodeDefaultTab(target: SplitOpenTabTarget | null): string {
  if (!target) return "";
  return JSON.stringify({ paneId: target.paneId, index: target.index });
}

export function setSplitOpenDefaultTab(target: SplitOpenTabTarget | null): void {
  writePreference(
    defaultTab,
    setDefaultTab,
    target,
    (value) => backend().setAppString(KEY_DEFAULT_TAB, encodeDefaultTab(value)),
    msg("toast-save-split-open-default-tab-failed"),
  );
}

export function initSplitOpenSetting(): Promise<void> {
  const loadRegion = loadPreference(
    region,
    setRegion,
    () => backend().getAppString(KEY_REGION, DEFAULT_SPLIT_OPEN_REGION),
    normalizeSplitOpenRegion,
    renderEnglish(msg("settings-ui-split-open-region")),
  );
  const loadDefaultTab = loadPreference(
    defaultTab,
    setDefaultTab,
    () => backend().getAppString(KEY_DEFAULT_TAB, ""),
    (raw) => decodeDefaultTab(raw),
    renderEnglish(msg("settings-ui-split-open-region")),
  );
  return Promise.all([loadRegion, loadDefaultTab]).then(() => undefined);
}

/** Test seam: set both choices without persisting. */
export function resetSplitOpenSettingForTests(regionValue: SplitOpenRegion = DEFAULT_SPLIT_OPEN_REGION, defaultTabValue: SplitOpenTabTarget | null = null): void {
  const nextRegion = normalizeSplitOpenRegion(regionValue);
  setRegion(nextRegion);
  seedPreference(region);
  setDefaultTab(defaultTabValue);
  seedPreference(defaultTab);
}