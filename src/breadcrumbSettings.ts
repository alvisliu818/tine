import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg, renderEnglish } from "./i18n";
import { loadPreference, seedPreference, writePreference } from "./preferenceWrites";

// Device-local breadcrumb-popup preferences (tine-settings.json via app_bool /
// app_string, like navSettings; localStorage does not survive a restart on
// WebKitGTK).

const KEY_AUTO_EXPAND = "breadcrumb_auto_expand";
const KEY_SCROLL_EXPANDED_TO_LEFT = "breadcrumb_scroll_expanded_to_left";
const KEY_HEADINGS_ONLY = "breadcrumb_headings_only";
const KEY_PANEL_WIDTH = "breadcrumb_panel_width";
const KEY_PANEL_HEIGHT = "breadcrumb_panel_height";
const KEY_STICKY = "breadcrumb_sticky";
const KEY_LABEL_WORDS = "breadcrumb_label_words";
const KEY_SCROLL_TO_END = "breadcrumb_scroll_to_end";
const KEY_SIDEBAR_HEADINGS_ONLY = "sidebar_breadcrumb_headings_only";
const KEY_HIGHLIGHT_LAST = "breadcrumb_highlight_last";
const KEY_HIGHLIGHT_COLORS = "breadcrumb_highlight_colors";

/** Pixel bounds for the panel size preferences. The renderer still caps the
 *  panel to the viewport, so a large stored value never spills off-screen. */
const PANEL_WIDTH_MIN = 360;
const PANEL_WIDTH_MAX = 1400;
const PANEL_HEIGHT_MIN = 240;
const PANEL_HEIGHT_MAX = 1400;
const PANEL_WIDTH_DEFAULT = 560;
const PANEL_HEIGHT_DEFAULT = 480;
const LABEL_WORDS_MIN = 0;
const LABEL_WORDS_MAX = 200;
const LABEL_WORDS_DEFAULT = 12;
const HIGHLIGHT_LAST_MIN = 0;
const HIGHLIGHT_LAST_MAX = 50;
const HIGHLIGHT_LAST_DEFAULT = 1;

const [autoExpandSig, setAutoExpandSig] = createSignal(true);
const [scrollExpandedToLeftSig, setScrollExpandedToLeftSig] = createSignal(true);
const [headingsOnlySig, setHeadingsOnlySig] = createSignal(false);
const [panelWidthSig, setPanelWidthSig] = createSignal(PANEL_WIDTH_DEFAULT);
const [panelHeightSig, setPanelHeightSig] = createSignal(PANEL_HEIGHT_DEFAULT);
const [stickySig, setStickySig] = createSignal(true);
const [labelWordsSig, setLabelWordsSig] = createSignal(LABEL_WORDS_DEFAULT);
const [scrollToEndSig, setScrollToEndSig] = createSignal(true);
const [sidebarHeadingsOnlySig, setSidebarHeadingsOnlySig] = createSignal(true);
const [highlightLastSig, setHighlightLastSig] = createSignal(HIGHLIGHT_LAST_DEFAULT);
const [highlightColorsSig, setHighlightColorsSig] = createSignal("");

/** Hovering a menu row opens its next level after a beat. Off leaves the ▸
 *  button as the only way to expand a branch. */
export const breadcrumbAutoExpand = autoExpandSig;

/** Clicking ▸ slides the expanded row to the panel's left edge so its new
 *  children are reachable without horizontal scrolling. Off keeps the current
 *  horizontal position. */
export const breadcrumbScrollExpandedToLeft = scrollExpandedToLeftSig;

/** The popup lists only heading blocks (`heading::` or an ATX prefix); plain
 *  body blocks are navigation noise in this mode. */
export const breadcrumbHeadingsOnly = headingsOnlySig;

/** Preferred panel width in CSS pixels; the CSS `min()` caps it to the window. */
export const breadcrumbPanelWidth = panelWidthSig;

/** Preferred panel max-height in CSS pixels; content and the window can shrink it. */
export const breadcrumbPanelHeight = panelHeightSig;

/** Keep the bar pinned to the top of the page scroller while reading below it. */
export const breadcrumbSticky = stickySig;

/** Abbreviate each crumb after this many words (0 = full labels). */
export const breadcrumbLabelWords = labelWordsSig;

/** Follow the trail's right end when the current block or path changes. */
export const breadcrumbScrollToEnd = scrollToEndSig;

/** The sidebar lists every heading on the page as an outline, independent of
 *  the popup's own headings-only filter. Off returns it to the current path. */
export const sidebarBreadcrumbHeadingsOnly = sidebarHeadingsOnlySig;

/** How many of the trail's last crumbs are highlighted; 0 highlights the whole trail. */
export const breadcrumbHighlightLast = highlightLastSig;

/** The highlight colours as typed: CSS colours separated by commas, in trail order. Empty is the rainbow. */
export const breadcrumbHighlightColors = highlightColorsSig;

/** The default highlight colours, a rainbow from the page down. Each step has a light-theme and a
 *  dark-theme value in breadcrumb.css, so yellow and cyan stay readable on either. */
export const BREADCRUMB_RAINBOW: readonly string[] = [
  "var(--crumb-hue-1)", "var(--crumb-hue-2)", "var(--crumb-hue-3)", "var(--crumb-hue-4)",
  "var(--crumb-hue-5)", "var(--crumb-hue-6)", "var(--crumb-hue-7)",
];

/** The highlight colours in trail order: the setting's where it lists colours the engine can draw,
 *  else the rainbow. */
export function breadcrumbHighlightPalette(raw: string = highlightColorsSig()): string[] {
  const colors = raw.split(",").map((color) => color.trim()).filter((color) => color !== "");
  const drawable = typeof CSS === "undefined" ? colors : colors.filter((color) => CSS.supports("color", color));
  return drawable.length ? drawable : [...BREADCRUMB_RAINBOW];
}

const clampWidth = (value: number) => Math.min(PANEL_WIDTH_MAX, Math.max(PANEL_WIDTH_MIN, Math.round(value)));
const clampHeight = (value: number) => Math.min(PANEL_HEIGHT_MAX, Math.max(PANEL_HEIGHT_MIN, Math.round(value)));
const clampLabelWords = (value: number) => Math.min(LABEL_WORDS_MAX, Math.max(LABEL_WORDS_MIN, Math.round(value)));
const clampHighlightLast = (value: number) => Math.min(HIGHLIGHT_LAST_MAX, Math.max(HIGHLIGHT_LAST_MIN, Math.round(value)));

/** Apply now and queue a device-local write; failure rolls back and toasts. */
export function setBreadcrumbAutoExpand(on: boolean): void {
  writePreference(autoExpandSig, setAutoExpandSig, on, next => backend().setAppBool(KEY_AUTO_EXPAND, next), msg("toast-save-breadcrumb-auto-expand-failed"));
}

/** Apply now and queue a device-local write; failure rolls back and toasts. */
export function setBreadcrumbScrollExpandedToLeft(on: boolean): void {
  writePreference(scrollExpandedToLeftSig, setScrollExpandedToLeftSig, on, next => backend().setAppBool(KEY_SCROLL_EXPANDED_TO_LEFT, next), msg("toast-save-breadcrumb-scroll-expanded-to-left-failed"));
}

/** Apply now and queue a device-local write; failure rolls back and toasts. */
export function setBreadcrumbHeadingsOnly(on: boolean): void {
  writePreference(headingsOnlySig, setHeadingsOnlySig, on, next => backend().setAppBool(KEY_HEADINGS_ONLY, next), msg("toast-save-breadcrumb-headings-only-failed"));
}

/** Apply now and queue a device-local write; failure rolls back and toasts. */
export function setBreadcrumbSticky(on: boolean): void {
  writePreference(stickySig, setStickySig, on, next => backend().setAppBool(KEY_STICKY, next), msg("toast-save-breadcrumb-sticky-failed"));
}

/** Apply a clamped word limit now and queue persistence; failed writes roll back. */
export function setBreadcrumbLabelWords(value: number): void {
  if (!Number.isFinite(value)) return;
  writePreference(labelWordsSig, setLabelWordsSig, clampLabelWords(value), next => backend().setAppString(KEY_LABEL_WORDS, String(next)), msg("toast-save-breadcrumb-label-words-failed"));
}

/** Apply now and queue a device-local write; failure rolls back and toasts. */
export function setBreadcrumbScrollToEnd(on: boolean): void {
  writePreference(scrollToEndSig, setScrollToEndSig, on, next => backend().setAppBool(KEY_SCROLL_TO_END, next), msg("toast-save-breadcrumb-scroll-to-end-failed"));
}

/** Apply now and queue a device-local write; failure rolls back and toasts. */
export function setSidebarBreadcrumbHeadingsOnly(on: boolean): void {
  writePreference(sidebarHeadingsOnlySig, setSidebarHeadingsOnlySig, on, next => backend().setAppBool(KEY_SIDEBAR_HEADINGS_ONLY, next), msg("toast-save-sidebar-breadcrumb-headings-only-failed"));
}

/** Apply a clamped highlight count now and queue persistence; failed writes roll back. */
export function setBreadcrumbHighlightLast(value: number): void {
  if (!Number.isFinite(value)) return;
  writePreference(highlightLastSig, setHighlightLastSig, clampHighlightLast(value), next => backend().setAppString(KEY_HIGHLIGHT_LAST, String(next)), msg("toast-save-breadcrumb-highlight-last-failed"));
}

/** Apply the highlight colours now and queue persistence; failed writes roll back. */
export function setBreadcrumbHighlightColors(value: string): void {
  writePreference(highlightColorsSig, setHighlightColorsSig, value, next => backend().setAppString(KEY_HIGHLIGHT_COLORS, next), msg("toast-save-breadcrumb-highlight-colors-failed"));
}

/** Apply a clamped width now and queue persistence; failed writes roll back. */
export function setBreadcrumbPanelWidth(value: number): void {
  if (!Number.isFinite(value)) return;
  writePreference(panelWidthSig, setPanelWidthSig, clampWidth(value), next => backend().setAppString(KEY_PANEL_WIDTH, String(next)), msg("toast-save-breadcrumb-panel-width-failed"));
}

/** Apply a clamped height now and queue persistence; failed writes roll back. */
export function setBreadcrumbPanelHeight(value: number): void {
  if (!Number.isFinite(value)) return;
  writePreference(panelHeightSig, setPanelHeightSig, clampHeight(value), next => backend().setAppString(KEY_PANEL_HEIGHT, String(next)), msg("toast-save-breadcrumb-panel-height-failed"));
}

/** Load all device preferences at startup; a read failure toasts and resolves. */
export async function initBreadcrumbSettings(): Promise<void> {
  loadPreference(autoExpandSig, setAutoExpandSig, () => backend().getAppBool(KEY_AUTO_EXPAND, true), v => v, renderEnglish(msg("settings-breadcrumb-auto-expand")));
  loadPreference(scrollExpandedToLeftSig, setScrollExpandedToLeftSig, () => backend().getAppBool(KEY_SCROLL_EXPANDED_TO_LEFT, true), v => v, renderEnglish(msg("settings-breadcrumb-scroll-expanded-to-left")));
  loadPreference(headingsOnlySig, setHeadingsOnlySig, () => backend().getAppBool(KEY_HEADINGS_ONLY, false), v => v, renderEnglish(msg("settings-breadcrumb-headings-only")));
  loadPreference(stickySig, setStickySig, () => backend().getAppBool(KEY_STICKY, true), v => v, renderEnglish(msg("settings-breadcrumb-sticky")));
  loadPreference(labelWordsSig, setLabelWordsSig, () => backend().getAppString(KEY_LABEL_WORDS, String(LABEL_WORDS_DEFAULT)), v => {
    const parsed = v.trim() === "" ? NaN : Number(v);
    return Number.isFinite(parsed) ? clampLabelWords(parsed) : LABEL_WORDS_DEFAULT;
  }, renderEnglish(msg("settings-breadcrumb-label-words")));
  loadPreference(scrollToEndSig, setScrollToEndSig, () => backend().getAppBool(KEY_SCROLL_TO_END, true), v => v, renderEnglish(msg("settings-breadcrumb-scroll-to-end")));
  loadPreference(sidebarHeadingsOnlySig, setSidebarHeadingsOnlySig, () => backend().getAppBool(KEY_SIDEBAR_HEADINGS_ONLY, true), v => v, renderEnglish(msg("settings-sidebar-breadcrumb-headings-only")));
  loadPreference(panelWidthSig, setPanelWidthSig, () => backend().getAppString(KEY_PANEL_WIDTH, String(PANEL_WIDTH_DEFAULT)), v => {
    const parsed = v.trim() === "" ? NaN : Number(v);
    return Number.isFinite(parsed) ? clampWidth(parsed) : PANEL_WIDTH_DEFAULT;
  }, renderEnglish(msg("settings-breadcrumb-panel-width")));
  loadPreference(panelHeightSig, setPanelHeightSig, () => backend().getAppString(KEY_PANEL_HEIGHT, String(PANEL_HEIGHT_DEFAULT)), v => {
    const parsed = v.trim() === "" ? NaN : Number(v);
    return Number.isFinite(parsed) ? clampHeight(parsed) : PANEL_HEIGHT_DEFAULT;
  }, renderEnglish(msg("settings-breadcrumb-panel-height")));
  loadPreference(highlightLastSig, setHighlightLastSig, () => backend().getAppString(KEY_HIGHLIGHT_LAST, String(HIGHLIGHT_LAST_DEFAULT)), v => {
    const parsed = v.trim() === "" ? NaN : Number(v);
    return Number.isFinite(parsed) ? clampHighlightLast(parsed) : HIGHLIGHT_LAST_DEFAULT;
  }, renderEnglish(msg("settings-breadcrumb-highlight-last")));
  loadPreference(highlightColorsSig, setHighlightColorsSig, () => backend().getAppString(KEY_HIGHLIGHT_COLORS, ""), v => v, renderEnglish(msg("settings-breadcrumb-highlight-colors")));
}

/** Test seam: set values without persisting. */
export function resetBreadcrumbSettingsForTests(
  autoExpand = true,
  headingsOnly = false,
  panelWidth = PANEL_WIDTH_DEFAULT,
  panelHeight = PANEL_HEIGHT_DEFAULT,
  sticky = true,
  sidebarHeadingsOnly = true,
  scrollExpandedToLeft = true,
  labelWords = LABEL_WORDS_DEFAULT,
  scrollToEnd = true,
  highlightLast = HIGHLIGHT_LAST_DEFAULT,
  highlightColors = "",
): void {
  setAutoExpandSig(autoExpand);
  seedPreference(autoExpandSig);
  setScrollExpandedToLeftSig(scrollExpandedToLeft);
  seedPreference(scrollExpandedToLeftSig);
  setHeadingsOnlySig(headingsOnly);
  seedPreference(headingsOnlySig);
  setPanelWidthSig(clampWidth(panelWidth));
  seedPreference(panelWidthSig);
  setPanelHeightSig(clampHeight(panelHeight));
  seedPreference(panelHeightSig);
  setStickySig(sticky);
  seedPreference(stickySig);
  setLabelWordsSig(clampLabelWords(labelWords));
  seedPreference(labelWordsSig);
  setScrollToEndSig(scrollToEnd);
  seedPreference(scrollToEndSig);
  setSidebarHeadingsOnlySig(sidebarHeadingsOnly);
  seedPreference(sidebarHeadingsOnlySig);
  setHighlightLastSig(clampHighlightLast(highlightLast));
  seedPreference(highlightLastSig);
  setHighlightColorsSig(highlightColors);
  seedPreference(highlightColorsSig);
}
