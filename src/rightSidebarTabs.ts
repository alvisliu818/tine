import { createSignal } from "solid-js";

/**
 * The right sidebar's tabbed panes view.
 *
 * The tabbed view is the default: the top of the sidebar is its own tab strip
 * (matching the main topbar height), and a pane can be split right/down so
 * several references stay visible side by side. The historical stack of
 * reference cards remains available through the sidebar toggle. Item identity
 * stays in ui.ts (`rightSidebar()`); this state only references
 * `sidebarItemKey()` strings and is reconciled against the item list on every
 * change.
 */

export type SidebarTabsLayoutNode =
  | {
      kind: "split";
      dir: "row" | "col";
      ratio: number;
      children: [SidebarTabsLayoutNode, SidebarTabsLayoutNode];
    }
  | { kind: "pane"; paneId: string };

export interface SidebarTabPaneState {
  tabKeys: string[];
  activeKey: string | null;
}

export interface SidebarTabsState {
  layout: SidebarTabsLayoutNode;
  panes: Record<string, SidebarTabPaneState>;
  focusedPaneId: string;
  /** Extra item keys shown below each tab's primary item, keyed by the tab's
   * primary item key. A tab can therefore hold several blocks/pages/queries. */
  tabExtras: Record<string, string[]>;
}

export type SidebarTabSplitSide = "left" | "right" | "top" | "bottom";

const MAIN_PANE_ID = "rs-main";
const TABS_MODE_KEY = "logseq-claude.rightSidebarTabsMode";
const TABS_STATE_KEY = "logseq-claude.rightSidebarTabsState";

function paneLeaf(paneId: string): SidebarTabsLayoutNode {
  return { kind: "pane", paneId };
}

function defaultState(): SidebarTabsState {
  return {
    layout: paneLeaf(MAIN_PANE_ID),
    panes: { [MAIN_PANE_ID]: { tabKeys: [], activeKey: null } },
    focusedPaneId: MAIN_PANE_ID,
    tabExtras: {},
  };
}

/** Every item key displayed by a tab: its primary item first, then appended items. */
export function rightSidebarTabItemKeys(
  tabKey: string,
  state: SidebarTabsState = tabsState(),
): string[] {
  const extras = (state.tabExtras?.[tabKey] ?? []).filter((key) => key !== tabKey);
  return [tabKey, ...new Set(extras)];
}

/** The primary tab key that currently displays `itemKey` in any pane. */
export function rightSidebarTabKeyForItem(
  itemKey: string,
  state: SidebarTabsState = tabsState(),
): string | null {
  for (const paneId of collectSidebarPaneIds(state.layout)) {
    const pane = state.panes[paneId];
    if (!pane) continue;
    for (const tabKey of pane.tabKeys) {
      if (rightSidebarTabItemKeys(tabKey, state).includes(itemKey)) return tabKey;
    }
  }
  return null;
}

function hasStorage(): boolean {
  return typeof localStorage !== "undefined";
}

function loadMode(): boolean {
  if (!hasStorage()) return true;
  try {
    // Missing key keeps the new tabbed default; only an explicit "0" selects
    // the legacy list view.
    return localStorage.getItem(TABS_MODE_KEY) !== "0";
  } catch {
    return true;
  }
}

function saveMode(enabled: boolean) {
  if (!hasStorage()) return;
  try {
    localStorage.setItem(TABS_MODE_KEY, enabled ? "1" : "0");
  } catch {
    // best-effort display preference, like the rest of the right sidebar state
  }
}

export function collectSidebarPaneIds(node: SidebarTabsLayoutNode): string[] {
  return node.kind === "pane" ? [node.paneId] : [
    ...collectSidebarPaneIds(node.children[0]),
    ...collectSidebarPaneIds(node.children[1]),
  ];
}

function isLayoutNode(value: unknown): value is SidebarTabsLayoutNode {
  if (!value || typeof value !== "object") return false;
  const node = value as Record<string, unknown>;
  if (node.kind === "pane") return typeof node.paneId === "string" && node.paneId.length > 0;
  if (node.kind !== "split") return false;
  if (node.dir !== "row" && node.dir !== "col") return false;
  if (typeof node.ratio !== "number" || !Number.isFinite(node.ratio)) return false;
  return Array.isArray(node.children) && node.children.length === 2
    && isLayoutNode(node.children[0]) && isLayoutNode(node.children[1]);
}

function normalizeLoadedState(value: unknown): SidebarTabsState {
  if (!value || typeof value !== "object") return defaultState();
  const raw = value as Partial<SidebarTabsState>;
  if (!isLayoutNode(raw.layout)) return defaultState();
  const layoutIds = new Set(collectSidebarPaneIds(raw.layout));
  const rawPanes = raw.panes && typeof raw.panes === "object" ? raw.panes as Record<string, unknown> : {};
  const panes: Record<string, SidebarTabPaneState> = {};
  for (const paneId of layoutIds) {
    const candidate = rawPanes[paneId] as Partial<SidebarTabPaneState> | undefined;
    if (!candidate || !Array.isArray(candidate.tabKeys)) continue;
    const tabKeys = candidate.tabKeys.filter((key): key is string => typeof key === "string");
    if (!tabKeys.length) continue;
    const activeKey = typeof candidate.activeKey === "string" && tabKeys.includes(candidate.activeKey)
      ? candidate.activeKey
      : tabKeys[0] ?? null;
    panes[paneId] = { tabKeys, activeKey };
  }
  let layout = raw.layout;
  for (const paneId of layoutIds) {
    if (!panes[paneId]) layout = removePaneFromLayout(layout, paneId) ?? paneLeaf(MAIN_PANE_ID);
  }
  const survivingIds = collectSidebarPaneIds(layout);
  if (!survivingIds.length || !survivingIds.every((id) => panes[id])) return defaultState();
  const focused = typeof raw.focusedPaneId === "string" && survivingIds.includes(raw.focusedPaneId)
    ? raw.focusedPaneId
    : survivingIds[0]!;
  const rawExtras = raw.tabExtras && typeof raw.tabExtras === "object"
    ? raw.tabExtras as Record<string, unknown>
    : {};
  const tabExtras: Record<string, string[]> = {};
  const tabKeys = new Set(Object.values(panes).flatMap((pane) => pane.tabKeys));
  for (const tabKey of tabKeys) {
    const list = rawExtras[tabKey];
    if (!Array.isArray(list)) continue;
    const extras = [...new Set(list.filter((key): key is string => typeof key === "string" && key.length > 0 && key !== tabKey))];
    if (extras.length) tabExtras[tabKey] = extras;
  }
  return { layout, panes, focusedPaneId: focused, tabExtras };
}

function loadState(): SidebarTabsState {
  if (!hasStorage()) return defaultState();
  try {
    const raw = localStorage.getItem(TABS_STATE_KEY);
    if (!raw) return defaultState();
    return normalizeLoadedState(JSON.parse(raw));
  } catch {
    return defaultState();
  }
}

function saveState(state: SidebarTabsState) {
  if (!hasStorage()) return;
  try {
    localStorage.setItem(TABS_STATE_KEY, JSON.stringify(state));
  } catch {
    // ignore quota/storage failures; the in-memory layout remains usable
  }
}

const [mode, setMode] = createSignal(loadMode());
export { mode as rightSidebarTabsMode };
const [tabsState, setTabsState] = createSignal<SidebarTabsState>(loadState());
export { tabsState as rightSidebarTabsState };

function commitState(next: SidebarTabsState) {
  setTabsState(next);
  saveState(next);
}

export function setRightSidebarTabsMode(enabled: boolean) {
  const next = !!enabled;
  if (mode() === next) return;
  setMode(next);
  saveMode(next);
}

let paneSeq = 2;
function resetPaneSeq(state: SidebarTabsState) {
  let max = 1;
  for (const id of collectSidebarPaneIds(state.layout)) {
    const match = /^rs-pane-(\d+)$/.exec(id);
    if (match) max = Math.max(max, parseInt(match[1]!, 10));
  }
  paneSeq = max + 1;
}
resetPaneSeq(tabsState());

function nextPaneId(state: SidebarTabsState): string {
  const used = new Set(collectSidebarPaneIds(state.layout));
  let id = `rs-pane-${paneSeq++}`;
  while (used.has(id)) id = `rs-pane-${paneSeq++}`;
  return id;
}

/** Every pane id in spatial reading order (left-to-right / top-to-bottom). */
export function orderedRightSidebarPaneIds(layout: SidebarTabsLayoutNode = tabsState().layout): string[] {
  return collectSidebarPaneIds(layout);
}

function insertSplitAtPane(
  node: SidebarTabsLayoutNode,
  targetPaneId: string,
  newPaneId: string,
  side: SidebarTabSplitSide,
): SidebarTabsLayoutNode | null {
  if (node.kind === "pane") {
    if (node.paneId !== targetPaneId) return null;
    const existing = paneLeaf(node.paneId);
    const created = paneLeaf(newPaneId);
    const before = side === "left" || side === "top";
    return {
      kind: "split",
      dir: side === "left" || side === "right" ? "row" : "col",
      ratio: 0.5,
      children: before ? [created, existing] : [existing, created],
    };
  }
  const left = insertSplitAtPane(node.children[0], targetPaneId, newPaneId, side);
  if (left) return { ...node, children: [left, node.children[1]] };
  const right = insertSplitAtPane(node.children[1], targetPaneId, newPaneId, side);
  if (right) return { ...node, children: [node.children[0], right] };
  return null;
}

function removePaneFromLayout(node: SidebarTabsLayoutNode, paneId: string): SidebarTabsLayoutNode | null {
  if (node.kind === "pane") return node.paneId === paneId ? null : node;
  const left = removePaneFromLayout(node.children[0], paneId);
  const right = removePaneFromLayout(node.children[1], paneId);
  if (!left) return right;
  if (!right) return left;
  if (left === node.children[0] && right === node.children[1]) return node;
  return { ...node, children: [left, right] };
}

function setLayoutRatioAtPath(
  node: SidebarTabsLayoutNode,
  path: readonly number[],
  ratio: number,
): SidebarTabsLayoutNode {
  if (node.kind !== "split") return node;
  if (path.length === 0) return { ...node, ratio };
  const branch = path[0];
  if (branch !== 0 && branch !== 1) return node;
  const children: [SidebarTabsLayoutNode, SidebarTabsLayoutNode] = [node.children[0], node.children[1]];
  children[branch] = setLayoutRatioAtPath(children[branch], path.slice(1), ratio);
  return { ...node, children };
}

export function setRightSidebarSplitRatio(path: readonly number[], ratio: number) {
  const state = tabsState();
  if (!Number.isFinite(ratio)) return;
  const clamped = Math.max(0.1, Math.min(0.9, ratio));
  const layout = setLayoutRatioAtPath(state.layout, path, clamped);
  if (layout === state.layout) return;
  commitState({ ...state, layout });
}

/** Remove layout panes that disappeared, keep focus on a live pane, and drop
 * extras no longer attached to any live tab. */
function normalizeState(state: SidebarTabsState): SidebarTabsState {
  let layout: SidebarTabsLayoutNode | null = state.layout;
  const panes: Record<string, SidebarTabPaneState> = { ...state.panes };
  for (const paneId of collectSidebarPaneIds(state.layout)) {
    const pane = panes[paneId];
    if (!pane || pane.tabKeys.length === 0) {
      delete panes[paneId];
      if (layout) layout = removePaneFromLayout(layout, paneId);
    }
  }
  if (!layout) return defaultState();
  const ids = collectSidebarPaneIds(layout);
  if (!ids.length || !ids.every((id) => panes[id])) return defaultState();
  for (const id of Object.keys(panes)) if (!ids.includes(id)) delete panes[id];
  const focusedPaneId = ids.includes(state.focusedPaneId) ? state.focusedPaneId : ids[0]!;
  const liveTabKeys = new Set(Object.values(panes).flatMap((pane) => pane.tabKeys));
  const tabExtras: Record<string, string[]> = {};
  for (const [tabKey, list] of Object.entries(state.tabExtras ?? {})) {
    if (!liveTabKeys.has(tabKey)) continue;
    const extras = [...new Set(list.filter((key) => key !== tabKey))];
    if (extras.length) tabExtras[tabKey] = extras;
  }
  return { layout, panes, focusedPaneId, tabExtras };
}

function tabKeyReferencedInState(state: SidebarTabsState, itemKey: string): boolean {
  return Object.values(state.panes).some((pane) =>
    pane.tabKeys.some((tabKey) => rightSidebarTabItemKeys(tabKey, state).includes(itemKey))
  );
}

function sameState(a: SidebarTabsState, b: SidebarTabsState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Reconcile the pane layout with the live right-sidebar item keys.
 * Existing (including duplicated split) tabs keep their positions; keys no
 * longer open disappear; new keys are appended to the focused pane and focused.
 * Called by `RightSidebar` whenever `rightSidebar()` changes.
 */
export function syncRightSidebarTabs(keys: readonly string[]): SidebarTabsState {
  const valid = new Set(keys);
  const prev = tabsState();
  const prevExtras = prev.tabExtras ?? {};
  // Previous tab groups with vanished members filtered out. If a tab's primary
  // item disappeared but appended items remain, the first remaining item is
  // promoted to primary so the tab (and the user's view) survives.
  const groups = new Map<string, string[]>();
  for (const pane of Object.values(prev.panes)) {
    for (const tabKey of pane.tabKeys) {
      if (groups.has(tabKey)) continue;
      const members = [tabKey, ...(prevExtras[tabKey] ?? [])]
        .filter((key, index, list) => valid.has(key) && list.indexOf(key) === index);
      groups.set(tabKey, members);
    }
  }
  const remap = new Map<string, string>();
  const membersByNewKey = new Map<string, string[]>();
  for (const [oldKey, members] of groups) {
    if (!members.length) continue;
    const newKey = members[0]!;
    remap.set(oldKey, newKey);
    const merged = membersByNewKey.get(newKey);
    if (!merged) membersByNewKey.set(newKey, [...members]);
    else for (const member of members) if (!merged.includes(member)) merged.push(member);
  }
  const nextExtras: Record<string, string[]> = {};
  for (const [tabKey, members] of membersByNewKey) {
    const extras = members.slice(1).filter((key) => key !== tabKey);
    if (extras.length) nextExtras[tabKey] = extras;
  }

  let layout: SidebarTabsLayoutNode | null = prev.layout;
  const panes: Record<string, SidebarTabPaneState> = {};
  for (const [paneId, pane] of Object.entries(prev.panes)) {
    const tabKeys: string[] = [];
    for (const oldKey of pane.tabKeys) {
      const newKey = remap.get(oldKey);
      if (!newKey || !membersByNewKey.has(newKey)) continue;
      if (!tabKeys.includes(newKey)) tabKeys.push(newKey);
    }
    if (!tabKeys.length) {
      if (layout) layout = removePaneFromLayout(layout, paneId);
      continue;
    }
    let activeKey = pane.activeKey ? remap.get(pane.activeKey) ?? null : null;
    if (!activeKey || !tabKeys.includes(activeKey)) activeKey = tabKeys[0]!;
    panes[paneId] = { tabKeys, activeKey };
  }

  if (!layout) {
    layout = paneLeaf(MAIN_PANE_ID);
    panes[MAIN_PANE_ID] = { tabKeys: [], activeKey: null };
  }

  let state: SidebarTabsState = {
    layout,
    panes,
    focusedPaneId: prev.focusedPaneId,
    tabExtras: nextExtras,
  };
  state = normalizeState(state);
  if (!collectSidebarPaneIds(state.layout).length) state = defaultState();

  // All keys that were not represented before (primary or appended) are new.
  const present = new Set<string>();
  for (const pane of Object.values(state.panes)) {
    for (const tabKey of pane.tabKeys) {
      for (const itemKey of rightSidebarTabItemKeys(tabKey, state)) present.add(itemKey);
    }
  }
  const newKeys: string[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    if (present.has(key) || seen.has(key)) continue;
    seen.add(key);
    newKeys.push(key);
  }
  if (newKeys.length) {
    const targetId = state.panes[state.focusedPaneId]
      ? state.focusedPaneId
      : collectSidebarPaneIds(state.layout)[0] ?? MAIN_PANE_ID;
    const target = state.panes[targetId] ?? { tabKeys: [], activeKey: null };
    const nextPanes = {
      ...state.panes,
      [targetId]: { tabKeys: [...target.tabKeys, ...newKeys], activeKey: newKeys[0]! },
    };
    state = { ...state, focusedPaneId: targetId, panes: nextPanes };
  }

  if (!sameState(prev, state)) commitState(state);
  return state;
}

/** Append a newly opened item to the focused pane's active tab. Returns false
 * when there is no active tab yet so sync creates a normal first tab. */
export function appendRightSidebarItemToActiveTab(itemKey: string): boolean {
  const state = tabsState();
  const paneId = state.panes[state.focusedPaneId]
    ? state.focusedPaneId
    : orderedRightSidebarPaneIds(state.layout).find((id) => state.panes[id]);
  const pane = paneId ? state.panes[paneId] : undefined;
  const tabKey = pane?.activeKey;
  if (!paneId || !tabKey || !pane?.tabKeys.includes(tabKey)) return false;
  return appendRightSidebarItemToRightSidebarTab(tabKey, itemKey);
}

/** Append `itemKey` to the tab `tabKey` (shared by any pane showing that tab). */
export function appendRightSidebarItemToRightSidebarTab(tabKey: string, itemKey: string): boolean {
  const state = tabsState();
  const pane = Object.values(state.panes).find((candidate) => candidate.tabKeys.includes(tabKey));
  if (!pane) return false;
  if (tabKey === itemKey) return true;
  if (tabKeyReferencedInState(state, itemKey)) return false;
  const extras = state.tabExtras[tabKey] ?? [];
  if (extras.includes(itemKey)) return true;
  commitState({
    ...state,
    tabExtras: { ...state.tabExtras, [tabKey]: [...extras, itemKey] },
  });
  return true;
}

export function focusRightSidebarPane(paneId: string) {
  const state = tabsState();
  if (state.focusedPaneId === paneId || !state.panes[paneId]) return;
  commitState({ ...state, focusedPaneId: paneId });
}

export function activateRightSidebarTab(paneId: string, key: string) {
  const state = tabsState();
  const pane = state.panes[paneId];
  if (!pane || !pane.tabKeys.includes(key)) return;
  if (pane.activeKey === key && state.focusedPaneId === paneId) return;
  commitState({
    ...state,
    focusedPaneId: paneId,
    panes: { ...state.panes, [paneId]: { ...pane, activeKey: key } },
  });
}

/** Bring the tab showing `key` (primary or appended) forward. Returns its pane id. */
export function revealRightSidebarTab(key: string): string | null {
  const state = tabsState();
  for (const paneId of collectSidebarPaneIds(state.layout)) {
    const pane = state.panes[paneId];
    if (!pane) continue;
    const tabKey = pane.tabKeys.find((candidate) =>
      rightSidebarTabItemKeys(candidate, state).includes(key)
    );
    if (!tabKey) continue;
    if (pane.activeKey !== tabKey || state.focusedPaneId !== paneId) {
      commitState({
        ...state,
        focusedPaneId: paneId,
        panes: { ...state.panes, [paneId]: { ...pane, activeKey: tabKey } },
      });
    }
    return paneId;
  }
  return null;
}

export function splitRightSidebarTab(
  paneId: string,
  key: string,
  side: SidebarTabSplitSide,
): string | null {
  const state = tabsState();
  const pane = state.panes[paneId];
  if (!pane || !pane.tabKeys.includes(key)) return null;
  const newPaneId = nextPaneId(state);
  const index = pane.tabKeys.indexOf(key);
  // Splitting a lone tab duplicates its view so the new pane is not empty;
  // splitting a multi-tab pane moves the clicked tab out, as in the main pane.
  const sourceKeys = pane.tabKeys.length > 1 ? pane.tabKeys.filter((item) => item !== key) : [...pane.tabKeys];
  let sourceActive = pane.activeKey;
  if (pane.tabKeys.length > 1 && pane.activeKey === key) {
    sourceActive = sourceKeys[Math.min(index, sourceKeys.length - 1)] ?? null;
  }
  if (sourceActive && !sourceKeys.includes(sourceActive)) sourceActive = sourceKeys[0] ?? null;
  const layout = insertSplitAtPane(state.layout, paneId, newPaneId, side);
  if (!layout) return null;
  const panes = {
    ...state.panes,
    [paneId]: { tabKeys: sourceKeys, activeKey: sourceActive },
    [newPaneId]: { tabKeys: [key], activeKey: key },
  };
  commitState({ layout, panes, focusedPaneId: newPaneId, tabExtras: state.tabExtras });
  return newPaneId;
}

/** Where a dragged tab lands when dropped before/after `targetKey` in
 * `toPaneId`. For same-pane reorders the index passed to
 * `moveRightSidebarTab` is measured after removing the dragged tab. */
export function rightSidebarTabDropIndex(
  state: SidebarTabsState,
  fromPaneId: string,
  key: string,
  toPaneId: string,
  targetKey: string,
  after: boolean,
): number | null {
  const from = state.panes[fromPaneId];
  const to = state.panes[toPaneId];
  if (!from || !to || !from.tabKeys.includes(key)) return null;
  const targetIndex = to.tabKeys.indexOf(targetKey);
  if (targetIndex < 0) return null;
  let index = targetIndex + (after ? 1 : 0);
  if (fromPaneId === toPaneId) {
    const fromIndex = from.tabKeys.indexOf(key);
    if (fromIndex < index) index -= 1;
  }
  return index;
}

export function moveRightSidebarTab(
  fromPaneId: string,
  key: string,
  toPaneId: string,
  index?: number,
): boolean {
  const state = tabsState();
  const from = state.panes[fromPaneId];
  const to = state.panes[toPaneId];
  if (!from || !to || !from.tabKeys.includes(key)) return false;
  if (fromPaneId === toPaneId) {
    const nextKeys = from.tabKeys.filter((item) => item !== key);
    const at = index === undefined ? nextKeys.length : Math.max(0, Math.min(nextKeys.length, index));
    nextKeys.splice(at, 0, key);
    if (nextKeys.every((item, i) => item === from.tabKeys[i]) && from.activeKey === key && state.focusedPaneId === fromPaneId) {
      return false;
    }
    commitState({
      ...state,
      focusedPaneId: fromPaneId,
      panes: { ...state.panes, [fromPaneId]: { tabKeys: nextKeys, activeKey: key } },
    });
    return true;
  }

  const fromIndex = from.tabKeys.indexOf(key);
  const sourceKeys = from.tabKeys.filter((item) => item !== key);
  let sourceActive = from.activeKey;
  if (from.activeKey === key) {
    sourceActive = sourceKeys[Math.min(fromIndex, sourceKeys.length - 1)] ?? null;
  }
  if (sourceActive && !sourceKeys.includes(sourceActive)) sourceActive = sourceKeys[0] ?? null;

  const targetKeys = [...to.tabKeys];
  const at = index === undefined ? targetKeys.length : Math.max(0, Math.min(targetKeys.length, index));
  targetKeys.splice(at, 0, key);

  let layout: SidebarTabsLayoutNode | null = state.layout;
  const panes: Record<string, SidebarTabPaneState> = {
    ...state.panes,
    [toPaneId]: { tabKeys: targetKeys, activeKey: key },
  };
  if (sourceKeys.length) panes[fromPaneId] = { tabKeys: sourceKeys, activeKey: sourceActive };
  else {
    delete panes[fromPaneId];
    layout = removePaneFromLayout(layout, fromPaneId);
  }
  if (!layout) return false;
  const next = normalizeState({ layout, panes, focusedPaneId: toPaneId, tabExtras: state.tabExtras });
  commitState(next);
  return true;
}

/** Close one tab (including its appended items) in a pane. Returns every item
 * key that is no longer shown anywhere so the caller can drop those items. */
export function closeRightSidebarTabGroup(paneId: string, key: string): string[] {
  const state = tabsState();
  const pane = state.panes[paneId];
  if (!pane || !pane.tabKeys.includes(key)) return [];
  const groupKeys = rightSidebarTabItemKeys(key, state);
  const index = pane.tabKeys.indexOf(key);
  const remaining = pane.tabKeys.filter((item) => item !== key);
  let layout: SidebarTabsLayoutNode | null = state.layout;
  const panes: Record<string, SidebarTabPaneState> = { ...state.panes };
  if (remaining.length) {
    const activeKey = pane.activeKey === key
      ? remaining[Math.min(index, remaining.length - 1)] ?? remaining[0]!
      : pane.activeKey ?? remaining[0]!;
    panes[paneId] = { tabKeys: remaining, activeKey };
  } else {
    delete panes[paneId];
    layout = removePaneFromLayout(layout, paneId);
  }
  let next: SidebarTabsState;
  if (!layout) {
    next = defaultState();
  } else {
    next = normalizeState({ layout, panes, focusedPaneId: state.focusedPaneId, tabExtras: state.tabExtras });
  }
  commitState(next);
  return groupKeys.filter((itemKey) => !tabKeyReferencedInState(next, itemKey));
}

/** Close one tab view in a pane. Returns whether its primary item is still
 * shown in another pane or appended to another tab. */
export function closeRightSidebarTab(paneId: string, key: string): boolean {
  const state = tabsState();
  const pane = state.panes[paneId];
  if (!pane || !pane.tabKeys.includes(key)) return rightSidebarTabKeyReferenced(key);
  const orphans = closeRightSidebarTabGroup(paneId, key);
  return !orphans.includes(key);
}

/** Close several tabs in one pane and return the removed item keys that are no
 * longer shown in any pane (callers remove those items from rightSidebar()). */
function closeRightSidebarTabKeys(paneId: string, removeKeys: readonly string[]): string[] {
  const state = tabsState();
  const pane = state.panes[paneId];
  if (!pane || removeKeys.length === 0) return [];
  const remove = new Set(removeKeys);
  const removedTabs = pane.tabKeys.filter((key) => remove.has(key));
  if (!removedTabs.length) return [];
  const removedItems = [...new Set(removedTabs.flatMap((key) => rightSidebarTabItemKeys(key, state)))];
  const remaining = pane.tabKeys.filter((key) => !remove.has(key));
  let layout = state.layout;
  const panes: Record<string, SidebarTabPaneState> = { ...state.panes };
  if (remaining.length) {
    const activeKey = pane.activeKey && remaining.includes(pane.activeKey) ? pane.activeKey : remaining[0]!;
    panes[paneId] = { tabKeys: remaining, activeKey };
  } else {
    delete panes[paneId];
    layout = removePaneFromLayout(layout, paneId) ?? paneLeaf(MAIN_PANE_ID);
  }
  const next = normalizeState({ layout, panes, focusedPaneId: state.focusedPaneId, tabExtras: state.tabExtras });
  commitState(next);
  return removedItems.filter((key) => !tabKeyReferencedInState(next, key));
}

/** Close every tab in `paneId` except `keepKey`. Returns orphaned item keys. */
export function closeOtherRightSidebarTabs(paneId: string, keepKey: string): string[] {
  const pane = tabsState().panes[paneId];
  if (!pane || !pane.tabKeys.includes(keepKey)) return [];
  return closeRightSidebarTabKeys(paneId, pane.tabKeys.filter((key) => key !== keepKey));
}

/** Close every tab to the left of `key` in `paneId`. Returns orphaned item keys. */
export function closeLeftRightSidebarTabs(paneId: string, key: string): string[] {
  const pane = tabsState().panes[paneId];
  const index = pane?.tabKeys.indexOf(key) ?? -1;
  if (!pane || index < 0) return [];
  return closeRightSidebarTabKeys(paneId, pane.tabKeys.slice(0, index));
}

/** Close every tab to the right of `key` in `paneId`. Returns orphaned item keys. */
export function closeRightSidebarTabsToRight(paneId: string, key: string): string[] {
  const pane = tabsState().panes[paneId];
  const index = pane?.tabKeys.indexOf(key) ?? -1;
  if (!pane || index < 0) return [];
  return closeRightSidebarTabKeys(paneId, pane.tabKeys.slice(index + 1));
}

/** Close every tab in `paneId` and collapse the pane. Returns orphaned item keys. */
export function closeAllRightSidebarTabsInPane(paneId: string): string[] {
  const pane = tabsState().panes[paneId];
  if (!pane || pane.tabKeys.length === 0) return [];
  return closeRightSidebarTabKeys(paneId, pane.tabKeys);
}

/** Keep only `keepItemKey` inside a multi-item tab (item menu "close others").
 * Returns every removed item key no longer shown anywhere. */
export function retainRightSidebarTabItem(tabKey: string, keepItemKey: string): string[] {
  const state = tabsState();
  const pane = Object.values(state.panes).find((candidate) => candidate.tabKeys.includes(tabKey));
  if (!pane) return [];
  const members = rightSidebarTabItemKeys(tabKey, state);
  if (!members.includes(keepItemKey)) return [];
  const dropped = members.filter((key) => key !== keepItemKey);
  const panes: Record<string, SidebarTabPaneState> = {};
  for (const [paneId, current] of Object.entries(state.panes)) {
    const tabKeys = current.tabKeys
      .map((key) => (key === tabKey ? keepItemKey : key))
      .filter((key, index, list) => list.indexOf(key) === index);
    const activeKey = current.activeKey === tabKey ? keepItemKey : current.activeKey;
    panes[paneId] = {
      tabKeys,
      activeKey: activeKey && tabKeys.includes(activeKey) ? activeKey : tabKeys[0] ?? null,
    };
  }
  const tabExtras = { ...state.tabExtras };
  delete tabExtras[tabKey];
  delete tabExtras[keepItemKey];
  const next = normalizeState({
    layout: state.layout,
    panes,
    focusedPaneId: state.focusedPaneId,
    tabExtras,
  });
  commitState(next);
  return dropped.filter((key) => !tabKeyReferencedInState(next, key));
}

export function rightSidebarTabKeyReferenced(key: string): boolean {
  return tabKeyReferencedInState(tabsState(), key);
}

export function closeAllRightSidebarTabs() {
  commitState(defaultState());
}

/** Test-only reset: clears the pane layout and restores the default tabbed mode. */
export function resetRightSidebarTabsForTests() {
  setMode(true);
  if (hasStorage()) {
    try {
      localStorage.removeItem(TABS_MODE_KEY);
      localStorage.removeItem(TABS_STATE_KEY);
    } catch {
      // ignore
    }
  }
  const fresh = defaultState();
  paneSeq = 2;
  setTabsState(fresh);
}