import { createSignal } from "solid-js";
import { PaneContext, type PaneContextValue } from "./paneContext";
import {
  createPaneRouter,
  installPaneRouterRegistry,
  installLastTabCloseHandler,
  installNavigationInterceptor,
  historyRouteContextAdapter,
  mainPaneRouter,
  makePdfRoute,
  routeTitle,
  tabRoute,
  type AdoptedTab,
  type PaneSnapshot,
  type PaneRouter,
  type Route,
  type PageFollower,
  type PageTarget,
  type PdfRoute,
} from "./router";
import { publishPdfNavigationIntent } from "./pdfNavigation";
import { installSidebarSplitOpener, type SidebarSplitOutcome } from "./routerBridge";
import { authorizeExternalPdf, type ExternalPdfRead } from "./externalPdfSource";
import { registerPaneFocusSetter, appendTabExtra, type SidebarItem } from "./ui";
import { splitOpenDefaultTab, splitOpenRegion, type SplitOpenRegion, type SplitOpenTarget } from "./splitOpenSetting";
import { paneSnapPx } from "./paneSnapSetting";
import { setCellSel } from "./sheet/selection";
import { clearSelection, pageByName, registerPaneRouteProvider, installHistoryRouteContextAdapter, node as docNode, feedNames } from "./document";
import { journalTitle, appNow } from "./journal";
import { isSinglePaneShell, pdfTakesOverPane, tabStripFits } from "./viewportClass";
import {
  nearestPane,
  nearestPaneInDirection,
  takeBlockSelectionForPaneReturn,
  type PaneDirection,
} from "./paneSelect";
import { graphScopedSignal } from "./binding";
import { dropViewFolds } from "./components/block/viewFold";
import { MAIN_WINDOW_ID, activeWindowId, setActiveWindowId, windowById, windowIdOf } from "./windowRealm";

export type LayoutNode =
  | {
      kind: "split";
      dir: "row" | "col";
      ratio: number;
      children: [LayoutNode, LayoutNode];
    }
  | { kind: "pane"; paneId: string };

// Workspace windows (OG-MULTIWINDOW P3): every Tine window owns its own pane
// tree, focused pane and maximized pane, keyed by its window id (src/windowRealm.ts).
// Pane ids are unique app-wide, so a pane belongs to exactly one window and
// `windowOfPane` recovers it. Calls without an explicit window act in the
// window the user is in (`activeWindowId`), which is what keyboard commands,
// the Quick Switcher and the palette mean by "here".
const MAIN_LAYOUT: LayoutNode = { kind: "pane", paneId: "main" };
const [layouts, setLayouts] = createSignal<Readonly<Record<string, LayoutNode>>>({ [MAIN_WINDOW_ID]: MAIN_LAYOUT });
const [focusedPanes, setFocusedPanes] = createSignal<Readonly<Record<string, string>>>({ [MAIN_WINDOW_ID]: "main" });
const maximizedPane = graphScopedSignal<Readonly<Record<string, string>>>();
const maximizedPanes = () => maximizedPane[0]() ?? {};
function setMaximizedPaneId(windowId: string, paneId: string | null) {
  const next = { ...maximizedPanes() };
  if (paneId === null) delete next[windowId];
  else next[windowId] = paneId;
  maximizedPane[1](Object.keys(next).length ? next : null);
}

/** The window the user is in, when it owns a pane tree (else main). */
export function currentLayoutWindowId(): string {
  const id = activeWindowId();
  return layouts()[id] ? id : MAIN_WINDOW_ID;
}

/** Ids of the windows that own a pane tree: main first, then workspace windows. */
export function layoutWindowIds(): string[] {
  return Object.keys(layouts());
}

/** The pane tree of `windowId` (the current window by default; main for an
 * unknown id). Reactive. */
export function layoutRoot(windowId = currentLayoutWindowId()): LayoutNode {
  const all = layouts();
  return all[windowId] ?? all[MAIN_WINDOW_ID] ?? MAIN_LAYOUT;
}

/** The window whose pane tree holds `paneId` (main when none does). O(panes). */
export function windowOfPane(paneId: string): string {
  const all = layouts();
  for (const id of Object.keys(all)) if (layoutPaneIds(all[id]).includes(paneId)) return id;
  return MAIN_WINDOW_ID;
}

/** Every pane id in every window, main's first. O(panes). */
export function allPaneIds(): string[] {
  return Object.values(layouts()).flatMap((node) => layoutPaneIds(node));
}

/** Return the pane tree shown on screen in `windowId`. Maximizing a pane leaves
 * the saved split tree and ratios intact; an unknown pane id falls back to that
 * tree. Cost: O(panes). No I/O or failure. */
export function visibleLayoutNode(windowId = currentLayoutWindowId()): LayoutNode {
  const id = maximizedPanes()[windowId];
  const root = layoutRoot(windowId);
  return id && layoutPaneIds(root).includes(id) ? { kind: "pane", paneId: id } : root;
}

/** Toggle a pane's transient full-area view. Returns false when no split or
 * target exists. Cost: O(panes); never changes the persisted layout. */
export function togglePaneMaximize(paneId = focusedPaneId()): boolean {
  const windowId = windowOfPane(paneId);
  if (maximizedPanes()[windowId] === paneId) {
    setMaximizedPaneId(windowId, null);
    return true;
  }
  const root = layoutRoot(windowId);
  if (!layoutHasMultiplePanes(root) || !layoutPaneIds(root).includes(paneId)) return false;
  setMaximizedPaneId(windowId, paneId);
  return true;
}

// Counts the USER's actions on the MAIN window's pane tree: a user split, a
// close, a dock or tab-to-split move, a session restore and a layout reset
// (graph switch). session.ts uses it to know whether the retained saved layout
// of a single-pane start is still the user's: only such an action releases the
// kept panes. Automatic pane creation (a PDF companion, an "open in other
// pane" that had no other pane) and a divider resize do not, so the kept panes
// are written back around whatever the live tree has grown into
// (D-20261018-W1, review r2).
let mainLayoutEpochValue = 0;
export const mainLayoutEpoch = () => mainLayoutEpochValue;

function commitLayout(node: LayoutNode, windowId: string, change: "user" | "automatic" = "user") {
  if (windowId === MAIN_WINDOW_ID && change === "user") mainLayoutEpochValue++;
  const id = maximizedPanes()[windowId];
  if (id && !layoutPaneIds(node).includes(id)) setMaximizedPaneId(windowId, null);
  setLayouts({ ...layouts(), [windowId]: node });
}

/** The focused pane of `windowId` (the current window by default). */
export function focusedPaneId(windowId = currentLayoutWindowId()): string {
  const all = focusedPanes();
  return all[windowId] ?? firstPaneId(layoutRoot(windowId)) ?? "main";
}

/**
 * The one focus-state boundary: records `paneId` as the focused pane of the
 * window that owns it, clearing block/cell selection when focus moves, and
 * un-maximizes any other pane of that window so the focused pane is always
 * visible (history/session adapters call this directly). Does not validate that
 * the pane exists, switch windows, or activate its route; see focusPane.
 */
export function setFocusedPaneId(paneId: string) {
  const windowId = windowOfPane(paneId);
  const maximized = maximizedPanes()[windowId];
  if (maximized && maximized !== paneId) setMaximizedPaneId(windowId, null);
  if (focusedPaneId() !== paneId) {
    clearSelection();
    setCellSel(null);
  }
  setFocusedPanes({ ...focusedPanes(), [windowId]: paneId });
}

const routers = new Map<string, PaneRouter>([["main", mainPaneRouter]]);
function dropRouter(id: string): void {
  routers.get(id)?.retireMobileHistory();
  routers.delete(id);
  if (id !== "main") dropViewFolds(`pane:${id}`);
}
let paneCounter = 1;

function freshPaneId(): string {
  let id = "";
  do {
    id = `pane-${paneCounter++}`;
  } while (routers.has(id));
  return id;
}

export function paneRouter(paneId: string): PaneRouter {
  const existing = routers.get(paneId);
  if (existing) return existing;
  const router = createPaneRouter(paneId);
  routers.set(paneId, router);
  return router;
}

export function mainRouter(): PaneRouter {
  return paneRouter("main");
}

export function focusedRouter(): PaneRouter {
  const paneId = focusedPaneId();
  if (paneId === "pdf") return mainRouter();
  return routers.has(paneId) ? paneRouter(paneId) : paneRouter(firstPaneId(layoutRoot()) ?? "main");
}

/** The focused pane's router of a given window. */
export function focusedRouterOf(windowId: string): PaneRouter {
  const paneId = focusedPaneId(windowId);
  return routers.has(paneId) ? paneRouter(paneId) : paneRouter(firstPaneId(layoutRoot(windowId)) ?? "main");
}

export { PaneContext, type PaneContextValue };

export function layoutPaneIds(node: LayoutNode = layoutRoot()): string[] {
  if (node.kind === "pane") return [node.paneId];
  return [...layoutPaneIds(node.children[0]), ...layoutPaneIds(node.children[1])];
}

export function layoutHasMultiplePanes(node: LayoutNode = layoutRoot()): boolean {
  return layoutPaneIds(node).length > 1;
}

export function firstPaneId(node: LayoutNode | null): string | null {
  if (!node) return null;
  return node.kind === "pane" ? node.paneId : firstPaneId(node.children[0]);
}

/** The panes of a layout that all sit side by side in one band, left to right;
 *  null once any pane is stacked above or below another. O(panes). */
export function layoutFlatRow(node: LayoutNode): string[] | null {
  if (node.kind === "pane") return [node.paneId];
  if (node.dir !== "row") return null;
  const left = layoutFlatRow(node.children[0]), right = layoutFlatRow(node.children[1]);
  return left && right ? [...left, ...right] : null;
}

/** Horizontal share of the visible layout each pane on the layout's top edge occupies. */
export interface TopbarPaneStrip {
  paneId: string;
  share: number;
}

function topEdgePaneStrips(node: LayoutNode, share: number): TopbarPaneStrip[] {
  if (node.kind === "pane") return [{ paneId: node.paneId, share }];
  if (node.dir === "row") {
    return [
      ...topEdgePaneStrips(node.children[0], share * node.ratio),
      ...topEdgePaneStrips(node.children[1], share * (1 - node.ratio)),
    ];
  }
  // Stacked panes: only the top child touches the top edge and uses the top
  // bar; panes underneath keep their own strip above the pane.
  return topEdgePaneStrips(node.children[0], share);
}

/** The panes whose tabs the main window's top bar shows, with each pane's share
 *  of the horizontal band: panes touching the top edge (all panes of one flat
 *  row; in mixed layouts the top pane of each stacked column). The strips divide
 *  the bar in proportion to the column widths below so their boundaries line up
 *  with the pane boundaries; stacked-under panes keep a strip of their own.
 *  O(panes). */
export function topbarPaneStrips(): TopbarPaneStrip[] | null {
  return tabStripFits() ? topEdgePaneStrips(visibleLayoutNode(MAIN_WINDOW_ID), 1) : null;
}

/** The panes whose tabs the main window's top bar shows, left to right. */
export function topbarPaneIds(): string[] | null {
  return topbarPaneStrips()?.map((strip) => strip.paneId) ?? null;
}

/** Routes shown in every window: a page open only in a workspace window stays
 * loaded exactly like one open in a main pane. */
export function activePaneRoutes(): Route[] {
  return allPaneIds().map((id) => paneRouter(id).route());
}

export function rewritePageTargetAcrossPanes(from: PageTarget, to: PageTarget) {
  for (const router of routers.values()) router.rewritePageTarget(from, to);
}

export function rewritePagesAcrossPanes(follow: PageFollower) {
  for (const router of routers.values()) router.rewritePages(follow);
}

export function removePageTargetAcrossPanes(target: PageTarget, match: "page" | "file" = "page") {
  for (const router of routers.values()) router.removePageTarget(target, match);
}

export function feedPaneId(windowId = currentLayoutWindowId()): string | null {
  return layoutPaneIds(layoutRoot(windowId)).find((id) => paneRouter(id).route().kind === "journals") ?? null;
}

/** Bring forward a Journals feed some tab of this window already shows, as a plain Journals click does for an
 *  active one: an active feed is `feedPaneId`'s answer and only its pane is focused; else the first background tab
 *  holding it is selected and its pane focused. False when no tab holds it. Background tabs are scanned only when
 *  no pane shows the feed. Asked by the modified Journals click (journalsNavigation.ts, GH #1050). */
export function revealOpenJournalsFeed(windowId = currentLayoutWindowId()): boolean {
  const active = feedPaneId(windowId);
  if (active) {
    focusPane(active);
    return true;
  }
  for (const paneId of layoutPaneIds(layoutRoot(windowId))) {
    const router = paneRouter(paneId);
    const tab = router.tabs().find((t) => tabRoute(t).kind === "journals");
    if (!tab) continue;
    router.setActiveTab(tab.id);
    focusPane(paneId);
    return true;
  }
  return false;
}

export function replacePaneInLayout(
  node: LayoutNode,
  paneId: string,
  replacement: LayoutNode
): LayoutNode {
  if (node.kind === "pane") return node.paneId === paneId ? replacement : node;
  return {
    ...node,
    children: [
      replacePaneInLayout(node.children[0], paneId, replacement),
      replacePaneInLayout(node.children[1], paneId, replacement),
    ],
  };
}

export function splitLayoutNode(
  node: LayoutNode,
  paneId: string,
  dir: "row" | "col",
  newPaneId: string
): LayoutNode {
  return splitLayoutNodeAt(node, paneId, dir, newPaneId, "after");
}

export function splitLayoutNodeAt(
  node: LayoutNode,
  paneId: string,
  dir: "row" | "col",
  newPaneId: string,
  position: "before" | "after" = "after"
): LayoutNode {
  const oldLeaf: LayoutNode = { kind: "pane", paneId };
  const newLeaf: LayoutNode = { kind: "pane", paneId: newPaneId };
  return replacePaneInLayout(node, paneId, {
    kind: "split",
    dir,
    ratio: 0.5,
    children: position === "before" ? [newLeaf, oldLeaf] : [oldLeaf, newLeaf],
  });
}

function findSiblingFocus(node: LayoutNode): string {
  return firstPaneId(node) ?? "main";
}

export function closeLayoutPane(
  node: LayoutNode,
  paneId: string
): { node: LayoutNode; focusedPaneId: string; closed: boolean } {
  if (node.kind === "pane") {
    return { node, focusedPaneId: node.paneId, closed: false };
  }
  const [a, b] = node.children;
  if (a.kind === "pane" && a.paneId === paneId) {
    return { node: b, focusedPaneId: findSiblingFocus(b), closed: true };
  }
  if (b.kind === "pane" && b.paneId === paneId) {
    return { node: a, focusedPaneId: findSiblingFocus(a), closed: true };
  }
  const ca = closeLayoutPane(a, paneId);
  if (ca.closed) {
    return { node: { ...node, children: [ca.node, b] }, focusedPaneId: ca.focusedPaneId, closed: true };
  }
  const cb = closeLayoutPane(b, paneId);
  if (cb.closed) {
    return { node: { ...node, children: [a, cb.node] }, focusedPaneId: cb.focusedPaneId, closed: true };
  }
  return { node, focusedPaneId: firstPaneId(node) ?? "main", closed: false };
}

function routeForJournalsDuplicate(anchor: string | null): Route {
  const selectedDay = anchor ? docNode(anchor)?.page : undefined;
  const today = journalTitle(appNow());
  const name =
    (selectedDay && feedNames().includes(selectedDay) ? selectedDay : undefined) ??
    (feedNames().includes(today) ? today : feedNames()[0] ?? today);
  return { kind: "page", name, pageKind: pageByName(name)?.kind ?? "journal" };
}

function splitSnapshotForNewPane(source: PaneRouter): PaneSnapshot {
  const snap = source.duplicateActiveSnapshot();
  const active = snap.tabs[0];
  if (active && tabRoute({ id: "snapshot", history: active.history, pos: active.pos, pinned: active.pinned, parent: null, collapsed: false }).kind === "journals") {
    active.history = [routeForJournalsDuplicate(takeBlockSelectionForPaneReturn())];
    active.pos = 0;
    active.pinned = false;
  }
  return snap;
}

function snapshotFromAdoptedTab(tab: AdoptedTab): PaneSnapshot {
  return {
    tabs: [{ history: tab.history, pos: tab.pos, pinned: tab.pinned }],
    activeIndex: 0,
    scrolls: [tab.scroll],
  };
}

/** The window's panes in reading order: rows top to bottom, each row left to
 *  right. Used for the numbered "move tab to pane" destinations. */
export function orderedPaneIds(windowId = currentLayoutWindowId()): string[] {
  const panes: { paneId: string; top: number; left: number }[] = [];
  const walk = (node: LayoutNode, left: number, top: number, width: number, height: number) => {
    if (node.kind === "pane") {
      panes.push({ paneId: node.paneId, top, left });
      return;
    }
    if (node.dir === "row") {
      const first = width * node.ratio;
      walk(node.children[0], left, top, first, height);
      walk(node.children[1], left + first, top, width - first, height);
    } else {
      const first = height * node.ratio;
      walk(node.children[0], left, top, width, first);
      walk(node.children[1], left, top + first, width, height - first);
    }
  };
  walk(layoutRoot(windowId), 0, 0, 1, 1);
  return panes
    .sort((a, b) => (Math.abs(a.top - b.top) > 1e-6 ? a.top - b.top : a.left - b.left))
    .map((pane) => pane.paneId);
}

export function splitPane(
  paneId = focusedPaneId(),
  dir: "row" | "col" = "row",
  opts: { focusNew?: boolean; position?: "before" | "after"; snapshot?: PaneSnapshot; automatic?: boolean; paneId?: string } = {}
): string | null {
  if (isSinglePaneShell()) return null;
  const windowId = windowOfPane(paneId);
  if (!layoutPaneIds(layoutRoot(windowId)).includes(paneId)) return null;
  const newPaneId = opts.paneId ?? freshPaneId();
  if (opts.paneId && (routers.has(newPaneId) || allPaneIds().includes(newPaneId))) return null;
  const source = paneRouter(paneId);
  const router = paneRouter(newPaneId);
  router.restoreSnapshot(opts.snapshot ?? splitSnapshotForNewPane(source));
  commitLayout(splitLayoutNodeAt(layoutRoot(windowId), paneId, dir, newPaneId, opts.position ?? "after"), windowId, opts.automatic ? "automatic" : "user");
  if (opts.focusNew !== false) focusPane(newPaneId);
  focusedRouter().scheduleSessionSave();
  return newPaneId;
}

function nodeAtPath(node: LayoutNode, path: number[]): LayoutNode | null {
  let cur: LayoutNode | null = node;
  for (const idx of path) {
    if (!cur || cur.kind === "pane") return null;
    cur = cur.children[idx] ?? null;
  }
  return cur;
}

function nodeContainsPane(node: LayoutNode, paneId: string): boolean {
  if (node.kind === "pane") return node.paneId === paneId;
  return nodeContainsPane(node.children[0], paneId) || nodeContainsPane(node.children[1], paneId);
}

export function splitPaneAtSeam(
  path: number[],
  sourcePaneId: string | null,
  opts: { focusNew?: boolean; snapshot?: PaneSnapshot; windowId?: string } = {}
): string | null {
  const windowId = opts.windowId ?? (sourcePaneId ? windowOfPane(sourcePaneId) : currentLayoutWindowId());
  const root = layoutRoot(windowId);
  const split = nodeAtPath(root, path);
  if (!split || split.kind === "pane") return null;
  const source = sourcePaneId && layoutPaneIds(root).includes(sourcePaneId) ? sourcePaneId : null;
  const sourceSide =
    source && nodeContainsPane(split.children[0], source)
      ? 0
      : source && nodeContainsPane(split.children[1], source)
        ? 1
        : 0;
  const paneId = source && nodeContainsPane(split.children[sourceSide], source)
    ? source
    : firstPaneId(split.children[sourceSide]);
  if (!paneId) return null;
  return splitPane(paneId, split.dir, {
    position: sourceSide === 0 ? "after" : "before",
    focusNew: opts.focusNew,
    snapshot: opts.snapshot,
  });
}

export function splitRootAtEdge(
  side: "left" | "right" | "top" | "bottom",
  sourcePaneId = focusedPaneId(),
  opts: { focusNew?: boolean; snapshot?: PaneSnapshot } = {}
): string | null {
  if (isSinglePaneShell()) return null;
  const windowId = allPaneIds().includes(sourcePaneId) ? windowOfPane(sourcePaneId) : currentLayoutWindowId();
  const ids = layoutPaneIds(layoutRoot(windowId));
  const sourceId = ids.includes(sourcePaneId) ? sourcePaneId : ids[0];
  if (!sourceId) return null;
  const newPaneId = freshPaneId();
  paneRouter(newPaneId).restoreSnapshot(opts.snapshot ?? splitSnapshotForNewPane(paneRouter(sourceId)));
  const oldRoot = layoutRoot(windowId);
  const newLeaf: LayoutNode = { kind: "pane", paneId: newPaneId };
  const dir = side === "left" || side === "right" ? "row" : "col";
  const newFirst = side === "left" || side === "top";
  commitLayout({
    kind: "split",
    dir,
    ratio: 0.5,
    children: newFirst ? [newLeaf, oldRoot] : [oldRoot, newLeaf],
  }, windowId);
  if (opts.focusNew !== false) focusPane(newPaneId);
  focusedRouter().scheduleSessionSave();
  return newPaneId;
}

let closeWindowHandler: ((windowId: string) => boolean) | undefined;
/** src/workspaceWindows.ts: closing a workspace window's last pane closes it. */
export function installWorkspaceWindowCloser(handler: (windowId: string) => boolean): () => void {
  closeWindowHandler = handler;
  return () => { if (closeWindowHandler === handler) closeWindowHandler = undefined; };
}

export function closePane(paneId = focusedPaneId()): boolean {
  const windowId = windowOfPane(paneId);
  const root = layoutRoot(windowId);
  if (layoutPaneIds(root).length <= 1) {
    return windowId !== MAIN_WINDOW_ID && layoutPaneIds(root).includes(paneId) && !!closeWindowHandler?.(windowId);
  }
  const closingFocusedPane = focusedPaneId(windowId) === paneId;
  const res = closeLayoutPane(root, paneId);
  if (!res.closed) return false;
  commitLayout(res.node, windowId);
  if (paneId !== "main") dropRouter(paneId);
  // Closing a background pane must not manufacture a foreground visit. When
  // the focused pane closes, however, its sibling becomes the page the user is
  // actually looking at and must pass through the same activation boundary as
  // a pointer-driven pane focus change.
  if (closingFocusedPane) focusPane(res.focusedPaneId);
  focusedRouter().scheduleSessionSave();
  return true;
}

export function focusPane(paneId: string) {
  const windowId = windowOfPane(paneId);
  if (!layoutPaneIds(layoutRoot(windowId)).includes(paneId)) return;
  const otherWindow = windowId !== currentLayoutWindowId();
  if (!otherWindow && focusedPaneId() === paneId) return;
  setFocusedPaneId(paneId);
  if (otherWindow) {
    // A pane in another Tine window: that window becomes the one the user is in.
    setActiveWindowId(windowId);
    try { windowById(windowId)?.focus(); } catch { /* closing */ }
  }
  paneRouter(paneId).activateCurrentRoute();
}

function finishMovedTab(sourcePaneId: string, targetPaneId: string, moved: { emptied: boolean }) {
  focusPane(targetPaneId);
  if (moved.emptied) {
    closePane(sourcePaneId);
    if (layoutPaneIds().includes(targetPaneId)) focusPane(targetPaneId);
  } else {
    focusedRouter().scheduleSessionSave();
  }
}

export function moveTabToPane(
  sourcePaneId: string,
  tabId: string,
  targetPaneId: string,
  index?: number
): boolean {
  // Tabs move within one window; pointer capture does not cross OS windows.
  const ids = layoutPaneIds(layoutRoot(windowOfPane(sourcePaneId)));
  if (!ids.includes(sourcePaneId) || !ids.includes(targetPaneId)) return false;
  const source = paneRouter(sourcePaneId);
  if (!source.tabs().some((t) => t.id === tabId)) return false;
  if (sourcePaneId === targetPaneId) {
    if (typeof index === "number") source.moveTabToIndex(tabId, index);
    else source.setActiveTab(tabId);
    focusPane(targetPaneId);
    return true;
  }
  const moved = source.extractTabForAdoption(tabId);
  if (!moved) return false;
  paneRouter(targetPaneId).adoptTab(moved.tab, true, index);
  finishMovedTab(sourcePaneId, targetPaneId, moved);
  return true;
}

export function moveActiveTabToPane(sourcePaneId: string, targetPaneId: string): boolean {
  if (sourcePaneId === targetPaneId) return false;
  return moveTabToPane(sourcePaneId, paneRouter(sourcePaneId).activeId(), targetPaneId);
}

/**
 * Directional "Move tab to pane" (GH #282). When a pane lies in `dir` from
 * `sourcePaneId`, moves the source's active tab into it. With no neighbor the
 * layout grows in that direction: a multi-tab source donates its active tab to
 * the new pane; a one-tab source cannot be emptied (there is no empty-pane
 * route), so the new pane opens as a mirror of the current tab and the original
 * stays. Returns the pane that received the tab, or null when nothing changed
 * (unknown source, a refused move, or a platform without split panes). O(panes).
 */
export function moveActiveTabInDirection(sourcePaneId: string, dir: PaneDirection): string | null {
  const root = layoutRoot(windowOfPane(sourcePaneId));
  if (!layoutPaneIds(root).includes(sourcePaneId)) return null;
  const target = nearestPaneInDirection(root, sourcePaneId, dir);
  if (target) return moveActiveTabToPane(sourcePaneId, target) ? target : null;
  const side: "left" | "right" | "top" | "bottom" =
    dir === "up" ? "top" : dir === "down" ? "bottom" : dir;
  const source = paneRouter(sourcePaneId);
  if (source.tabs().length > 1) {
    return moveTabToSplitPane(sourcePaneId, source.activeId(), sourcePaneId, side);
  }
  return splitPane(sourcePaneId, side === "left" || side === "right" ? "row" : "col", {
    position: side === "left" || side === "top" ? "before" : "after",
  });
}

export function moveTabToSplitPane(
  sourcePaneId: string,
  tabId: string,
  targetPaneId: string,
  side: "left" | "right" | "top" | "bottom"
): string | null {
  const ids = layoutPaneIds(layoutRoot(windowOfPane(sourcePaneId)));
  if (isSinglePaneShell() || !ids.includes(sourcePaneId) || !ids.includes(targetPaneId)) return null;
  const source = paneRouter(sourcePaneId);
  if (!source.tabs().some((t) => t.id === tabId)) return null;
  const moved = source.extractTabForAdoption(tabId);
  if (!moved) return null;
  const newPaneId = splitPane(targetPaneId, side === "left" || side === "right" ? "row" : "col", {
    position: side === "left" || side === "top" ? "before" : "after",
    snapshot: snapshotFromAdoptedTab(moved.tab),
  });
  if (!newPaneId) return null;
  finishMovedTab(sourcePaneId, newPaneId, moved);
  return newPaneId;
}

/** Split a tab out to a side of its pane. A pane with several tabs donates this
 *  tab to the new pane; a single-tab pane keeps its tab and seeds the new pane
 *  with a duplicated copy instead of leaving an empty pane. */
export function splitTabToSide(
  sourcePaneId: string,
  tabId: string,
  side: "left" | "right" | "top" | "bottom"
): string | null {
  const ids = layoutPaneIds(layoutRoot(windowOfPane(sourcePaneId)));
  if (isSinglePaneShell() || !ids.includes(sourcePaneId)) return null;
  const source = paneRouter(sourcePaneId);
  if (!source.tabs().some((t) => t.id === tabId)) return null;
  if (source.tabs().length > 1) return moveTabToSplitPane(sourcePaneId, tabId, sourcePaneId, side);
  const snapshot = source.snapshotTab(tabId);
  if (!snapshot) return null;
  return splitPane(sourcePaneId, side === "left" || side === "right" ? "row" : "col", {
    position: side === "left" || side === "top" ? "before" : "after",
    snapshot,
  });
}

export function moveTabToSeamSplit(sourcePaneId: string, tabId: string, path: number[]): string | null {
  const root = layoutRoot(windowOfPane(sourcePaneId));
  const ids = layoutPaneIds(root);
  const split = nodeAtPath(root, path);
  if (isSinglePaneShell() || !ids.includes(sourcePaneId) || !split || split.kind === "pane") return null;
  const source = paneRouter(sourcePaneId);
  if (!source.tabs().some((t) => t.id === tabId)) return null;
  const moved = source.extractTabForAdoption(tabId);
  if (!moved) return null;
  const newPaneId = splitPaneAtSeam(path, sourcePaneId, {
    snapshot: snapshotFromAdoptedTab(moved.tab),
  });
  if (!newPaneId) return null;
  finishMovedTab(sourcePaneId, newPaneId, moved);
  return newPaneId;
}

/** Flatten a pure row of panes into left-to-right leaves with their width shares. */
function rowPaneLeaves(node: LayoutNode, share = 1): { pane: LayoutNode; share: number }[] | null {
  if (node.kind === "pane") return [{ pane: node, share }];
  if (node.dir !== "row") return null;
  const left = rowPaneLeaves(node.children[0], share * node.ratio);
  const right = rowPaneLeaves(node.children[1], share * (1 - node.ratio));
  return left && right ? [...left, ...right] : null;
}

/** Flatten a pure column of panes into top-to-bottom leaves with their height shares. */
function columnPaneLeaves(node: LayoutNode, share = 1): { pane: LayoutNode; share: number }[] | null {
  if (node.kind === "pane") return [{ pane: node, share }];
  if (node.dir !== "col") return null;
  const top = columnPaneLeaves(node.children[0], share * node.ratio);
  const bottom = columnPaneLeaves(node.children[1], share * (1 - node.ratio));
  return top && bottom ? [...top, ...bottom] : null;
}

function replaceAtPath(node: LayoutNode, path: number[], replacement: LayoutNode): LayoutNode {
  if (path.length === 0) return replacement;
  if (node.kind === "pane") return node;
  const [head, ...rest] = path;
  return head === 0
    ? { ...node, children: [replaceAtPath(node.children[0], rest, replacement), node.children[1]] }
    : { ...node, children: [node.children[0], replaceAtPath(node.children[1], rest, replacement)] };
}

function buildRow(items: LayoutNode[], shares: number[]): LayoutNode {
  if (items.length === 1) return items[0];
  const total = shares.reduce((sum, share) => sum + share, 0);
  return {
    kind: "split",
    dir: "row",
    ratio: shares[0] / total,
    children: [items[0], buildRow(items.slice(1), shares.slice(1))],
  };
}

/** Path from a left-leaning row tree built by `buildRow` down to its index-th leaf. */
function rowLeafPath(count: number, index: number): number[] {
  if (count <= 1) return [];
  return index === 0 ? [0] : [1, ...rowLeafPath(count - 1, index - 1)];
}

function buildColumn(items: LayoutNode[], shares: number[]): LayoutNode {
  if (items.length === 1) return items[0];
  const total = shares.reduce((sum, share) => sum + share, 0);
  return {
    kind: "split",
    dir: "col",
    ratio: shares[0] / total,
    children: [items[0], buildColumn(items.slice(1), shares.slice(1))],
  };
}

/** Path from a left-leaning column tree built by `buildColumn` down to its index-th leaf. */
function columnLeafPath(count: number, index: number): number[] {
  if (count <= 1) return [];
  return index === 0 ? [0] : [1, ...columnLeafPath(count - 1, index - 1)];
}

/**
 * A `col(row(…), row(…))` whose top and bottom rows have identical column
 * boundaries draws the same 2-by-N grid as `row(col(…), col(…))`, but the
 * binary tree only has one shared horizontal seam: dragging it moves both
 * rows together. When the seam is grabbed inside one column, transpose this
 * subtree to columns so that column's top/bottom divider can move on its own.
 * Returns the split path of the grabbed column in the transposed tree, or
 * null when the rows do not line up (nothing is changed then). O(panes).
 */
export function detachAlignedColumn(
  path: number[],
  xFraction: number,
  windowId = currentLayoutWindowId()
): number[] | null {
  const root = layoutRoot(windowId);
  const node = nodeAtPath(root, path);
  if (!node || node.kind === "pane" || node.dir !== "col") return null;
  const top = rowPaneLeaves(node.children[0]);
  const bottom = rowPaneLeaves(node.children[1]);
  if (!top || !bottom || top.length < 2 || top.length !== bottom.length) return null;
  for (let i = 0; i < top.length; i++) {
    if (Math.abs(top[i].share - bottom[i].share) > 1e-6) return null;
  }
  const columns: LayoutNode[] = top.map((leaf, i) => ({
    kind: "split",
    dir: "col",
    ratio: node.ratio,
    children: [leaf.pane, bottom[i].pane],
  }));
  const separated = buildRow(columns, top.map((leaf) => leaf.share));
  commitLayout(replaceAtPath(root, path, separated), windowId, "automatic");
  focusedRouter().scheduleSessionSave();
  let targetByShare = 0;
  let boundary = 0;
  const x = Math.min(0.999999, Math.max(0, xFraction));
  for (let i = 0; i < top.length; i++) {
    boundary += top[i].share;
    targetByShare = i;
    if (x < boundary) break;
  }
  return [...path, ...rowLeafPath(top.length, targetByShare)];
}

/**
 * The vertical-seam counterpart of `detachAlignedColumn`: a `row(col(…),
 * col(…))` with identical column breaks draws the same 2-by-N grid as
 * `col(row(…), row(…))`, but the binary tree only has one shared vertical
 * divider: dragging it resizes every row together. When the vertical seam is
 * grabbed inside one row, transpose this subtree to rows so that row's
 * left/right divider can move on its own. Returns the split path of the
 * grabbed row in the transposed tree, or null when the columns do not line up
 * (nothing is changed then). O(panes).
 */
export function detachAlignedRow(
  path: number[],
  yFraction: number,
  windowId = currentLayoutWindowId()
): number[] | null {
  const root = layoutRoot(windowId);
  const node = nodeAtPath(root, path);
  if (!node || node.kind === "pane" || node.dir !== "row") return null;
  const left = columnPaneLeaves(node.children[0]);
  const right = columnPaneLeaves(node.children[1]);
  if (!left || !right || left.length < 2 || left.length !== right.length) return null;
  for (let i = 0; i < left.length; i++) {
    if (Math.abs(left[i].share - right[i].share) > 1e-6) return null;
  }
  const rows: LayoutNode[] = left.map((leaf, i) => ({
    kind: "split",
    dir: "row",
    ratio: node.ratio,
    children: [leaf.pane, right[i].pane],
  }));
  const separated = buildColumn(rows, left.map((leaf) => leaf.share));
  commitLayout(replaceAtPath(root, path, separated), windowId, "automatic");
  focusedRouter().scheduleSessionSave();
  let targetByShare = 0;
  let boundary = 0;
  const y = Math.min(0.999999, Math.max(0, yFraction));
  for (let i = 0; i < left.length; i++) {
    boundary += left[i].share;
    targetByShare = i;
    if (y < boundary) break;
  }
  return [...path, ...columnLeafPath(left.length, targetByShare)];
}

type PaneSeam = {
  path: number[];
  dir: "row" | "col";
  /** Seam coordinate in the root layout's normalized axis (0..1). */
  pos: number;
  /** Extent of the seam segment across the root layout, perpendicular to the seam. */
  perpStart: number;
  perpEnd: number;
  /** Extent of the owning split along the seam's resize axis, in root coordinates. */
  axisStart: number;
  axisEnd: number;
};

type SplitDragSeam = PaneSeam & { nodeSpan: number };

/** Captured once at pointer-down so every pointer move resolves from the same
 *  aligned group and starting geometry instead of chasing the already-moved
 *  layout. */
export type SplitDragPlan = {
  dir: "row" | "col";
  /** Index 0 is the grabbed divider; any other entries are dividers aligned
   *  with it that move along as a group. */
  seams: SplitDragSeam[];
  candidates: Array<{ pos: number; perpStart: number; perpEnd: number }>;
};

/** Hold a divider still this long before dragging to move its aligned group
 *  together; moving sooner drags only the grabbed divider. */
export const SEAM_GROUP_HOLD_MS = 400;
/** Pointer travel (CSS px) that commits a press to a single-divider drag
 *  before the group hold completes. */
export const SEAM_DRAG_SLOP_PX = 4;

const SEAM_OVERLAP_EPS = 1e-9;
const ALIGNED_SEAM_TOLERANCE_PX = 0.5;

function seamsOverlapPerp(
  a: { perpStart: number; perpEnd: number },
  b: { perpStart: number; perpEnd: number }
): boolean {
  return !(a.perpStart > b.perpEnd + SEAM_OVERLAP_EPS || a.perpEnd < b.perpStart - SEAM_OVERLAP_EPS);
}

function collectPaneSeams(
  node: LayoutNode,
  rect: { x0: number; y0: number; x1: number; y1: number },
  path: number[],
  out: PaneSeam[]
): void {
  if (node.kind === "pane") return;
  if (node.dir === "col") {
    const seam = rect.y0 + node.ratio * (rect.y1 - rect.y0);
    out.push({ path, dir: "col", pos: seam, perpStart: rect.x0, perpEnd: rect.x1, axisStart: rect.y0, axisEnd: rect.y1 });
    collectPaneSeams(node.children[0], { ...rect, y1: seam }, [...path, 0], out);
    collectPaneSeams(node.children[1], { ...rect, y0: seam }, [...path, 1], out);
  } else {
    const seam = rect.x0 + node.ratio * (rect.x1 - rect.x0);
    out.push({ path, dir: "row", pos: seam, perpStart: rect.y0, perpEnd: rect.y1, axisStart: rect.x0, axisEnd: rect.x1 });
    collectPaneSeams(node.children[0], { ...rect, x1: seam }, [...path, 0], out);
    collectPaneSeams(node.children[1], { ...rect, x0: seam }, [...path, 1], out);
  }
}

function pathStartsWith(path: number[], prefix: number[]): boolean {
  return prefix.length <= path.length && prefix.every((segment, index) => path[index] === segment);
}

/**
 * Capture the divider drag group for `path`: the grabbed seam plus every
 * parallel seam that touches/overlaps it across the perpendicular axis and is
 * already aligned with it (visually within half a pixel). Dragging the group
 * preserves existing alignments; pass `groupAligned = false` (Alt-drag) to move
 * only the grabbed seam. `spanPx` is the split's own box size along its resize
 * axis. O(splits²) only at pointer-down.
 */
export function beginSplitDrag(
  path: number[],
  dir: "row" | "col",
  spanPx: number,
  windowId = currentLayoutWindowId(),
  groupAligned = true
): SplitDragPlan | null {
  if (!(spanPx > 0)) return null;
  const seams: PaneSeam[] = [];
  collectPaneSeams(layoutRoot(windowId), { x0: 0, y0: 0, x1: 1, y1: 1 }, [], seams);
  const current = seams.find((seam) => seam.dir === dir && seam.path.length === path.length
    && seam.path.every((segment, index) => segment === path[index]));
  if (!current) return null;
  const nodeSpan = current.axisEnd - current.axisStart;
  if (!(nodeSpan > 1e-9)) return null;
  const pxPerRoot = spanPx / nodeSpan;
  const conflicts = (a: number[], b: number[]) => pathStartsWith(a, b) || pathStartsWith(b, a);
  const group: PaneSeam[] = [current];
  if (groupAligned) {
    let grew = true;
    while (grew) {
      grew = false;
      for (const candidate of seams) {
        if (group.includes(candidate) || candidate.dir !== dir) continue;
        if (group.some((member) => conflicts(candidate.path, member.path))) continue;
        const aligned = group.some((member) => Math.abs(candidate.pos - member.pos) * pxPerRoot
          <= ALIGNED_SEAM_TOLERANCE_PX + 1e-9 && seamsOverlapPerp(candidate, member));
        if (!aligned) continue;
        group.push(candidate);
        grew = true;
      }
    }
  }
  const perpStart = Math.min(...group.map((seam) => seam.perpStart));
  const perpEnd = Math.max(...group.map((seam) => seam.perpEnd));
  const union = { perpStart, perpEnd };
  const candidates = seams
    .filter((seam) => seam.dir === dir && !group.includes(seam)
      && !group.some((member) => conflicts(seam.path, member.path))
      && seamsOverlapPerp(seam, union))
    .map((seam) => ({ pos: seam.pos, perpStart: seam.perpStart, perpEnd: seam.perpEnd }));
  return {
    dir,
    seams: group.map((seam) => ({ ...seam, nodeSpan: seam.axisEnd - seam.axisStart })),
    candidates,
  };
}

type SplitDragResolution = {
  ratios: Array<{ path: number[]; ratio: number }>;
  driverRatio: number;
  snapped: boolean;
};

function resolveSplitDrag(
  plan: SplitDragPlan,
  rawRatio: number,
  spanPx: number,
  snapPx: number
): SplitDragResolution | null {
  const driver = plan.seams[0];
  if (!driver || !(spanPx > 0) || !(driver.nodeSpan > 1e-9)) return null;
  const pxPerRoot = spanPx / driver.nodeSpan;
  const clamped = Math.min(0.85, Math.max(0.15, rawRatio));
  const rawPos = driver.axisStart + clamped * driver.nodeSpan;
  let snappedPos: number | null = null;
  let bestPx = Infinity;
  if (snapPx > 0) {
    for (const candidate of plan.candidates) {
      const targetRatio = (candidate.pos - driver.axisStart) / driver.nodeSpan;
      if (targetRatio < 0.15 - 1e-9 || targetRatio > 0.85 + 1e-9) continue;
      const distancePx = Math.abs(candidate.pos - rawPos) * pxPerRoot;
      if (distancePx <= snapPx + 1e-6 && distancePx < bestPx) {
        bestPx = distancePx;
        snappedPos = candidate.pos;
      }
    }
  }
  let delta = (snappedPos ?? rawPos) - driver.pos;
  // Limit the shared movement so every member of the aligned group stays
  // inside the 15–85% divider clamp instead of drifting out of alignment.
  let minDelta = -Infinity;
  let maxDelta = Infinity;
  for (const seam of plan.seams) {
    const ratio = (seam.pos - seam.axisStart) / seam.nodeSpan;
    minDelta = Math.max(minDelta, (0.15 - ratio) * seam.nodeSpan);
    maxDelta = Math.min(maxDelta, (0.85 - ratio) * seam.nodeSpan);
  }
  delta = Math.min(maxDelta, Math.max(minDelta, delta));
  const alignedPos = driver.pos + delta;
  const ratios = plan.seams.map((seam) => ({
    path: seam.path,
    ratio: (alignedPos - seam.axisStart) / seam.nodeSpan,
  }));
  return { ratios, driverRatio: ratios[0].ratio, snapped: snappedPos !== null };
}

function withSplitRatios(node: LayoutNode, updates: Map<string, number>, path: number[] = []): LayoutNode {
  if (node.kind === "pane") return node;
  const ratio = updates.get(path.join(".")) ?? node.ratio;
  return {
    ...node,
    ratio,
    children: [
      withSplitRatios(node.children[0], updates, [...path, 0]),
      withSplitRatios(node.children[1], updates, [...path, 1]),
    ],
  };
}

/** Move a captured drag group to `rawRatio`, snapping it when another parallel
 *  seam is within `snapPx` CSS pixels. */
export function applySplitDrag(
  plan: SplitDragPlan,
  rawRatio: number,
  spanPx: number,
  windowId = currentLayoutWindowId(),
  snapPx = paneSnapPx()
): void {
  const resolved = resolveSplitDrag(plan, rawRatio, spanPx, snapPx);
  if (!resolved) return;
  const updates = new Map<string, number>();
  for (const { path, ratio } of resolved.ratios) updates.set(path.join("."), ratio);
  commitLayout(withSplitRatios(layoutRoot(windowId), updates), windowId, "automatic");
  focusedRouter().scheduleSessionSave();
}

/**
 * Magnetic snapping for a divider drag: when a dragging parallel seam comes
 * within the configured pixel distance (`snapPx`, defaulting to the setting,
 * normally 2px) of another seam segment that touches or overlaps it across the
 * perpendicular axis, snap the dragged split's ratio so both dividers line up
 * exactly. `spanPx` is the dragged split's own box size along its resize axis.
 * Ancestor/descendant dividers and alignments outside the 15–85% drag clamp
 * are ignored. O(splits).
 */
export function snapSplitRatio(
  path: number[],
  ratio: number,
  dir: "row" | "col",
  spanPx: number,
  windowId = currentLayoutWindowId(),
  snapPx = paneSnapPx()
): number {
  const plan = beginSplitDrag(path, dir, spanPx, windowId, false);
  if (!plan) return ratio;
  const resolved = resolveSplitDrag(plan, ratio, spanPx, snapPx);
  return resolved?.snapped ? resolved.driverRatio : ratio;
}

export function setSplitRatio(path: number[], ratio: number, windowId = currentLayoutWindowId()) {
  const clamp = Math.min(0.85, Math.max(0.15, ratio));
  const update = (node: LayoutNode, depth: number): LayoutNode => {
    if (node.kind === "pane") return node;
    if (depth === path.length) return { ...node, ratio: clamp };
    const idx = path[depth];
    return {
      ...node,
      children: idx === 0
        ? [update(node.children[0], depth + 1), node.children[1]]
        : [node.children[0], update(node.children[1], depth + 1)],
    };
  };
  // A divider drag moves no pane in or out of the tree: it never releases kept panes.
  commitLayout(update(layoutRoot(windowId), 0), windowId, "automatic");
  focusedRouter().scheduleSessionSave();
}

function panePath(node: LayoutNode, paneId: string, prefix: number[] = []): number[] | null {
  if (node.kind === "pane") return node.paneId === paneId ? prefix : null;
  return panePath(node.children[0], paneId, [...prefix, 0])
    ?? panePath(node.children[1], paneId, [...prefix, 1]);
}

/** Resize a pane by five percentage points at its nearest split on `axis`.
 * Returns false if no matching ancestor exists. Ratios clamp to 15–85% and
 * the normal session save persists the change. Cost: O(panes). */
export function adjustPaneSize(paneId: string, axis: "width" | "height", grow: boolean): boolean {
  const windowId = windowOfPane(paneId);
  const root = layoutRoot(windowId);
  const path = panePath(root, paneId);
  if (!path) return false;
  const dir = axis === "width" ? "row" : "col";
  for (let depth = path.length - 1; depth >= 0; depth--) {
    const ancestor = nodeAtPath(root, path.slice(0, depth));
    if (!ancestor || ancestor.kind !== "split" || ancestor.dir !== dir) continue;
    const delta = (grow ? 0.05 : -0.05) * (path[depth] === 0 ? 1 : -1);
    setSplitRatio(path.slice(0, depth), ancestor.ratio + delta, windowId);
    return true;
  }
  return false;
}

function showRouteInSeededTab(router: PaneRouter, route: Route) {
  if (route.kind === "journals") router.openJournals();
  else if (route.kind !== "page") router.replaceActiveRoute(route);
  else if (route.block) {
    // A block route means zoom, whereas openPageAtBlock is a whole-page
    // search-result scroll. Keep the same route semantics as an existing pane.
    router.openPageTarget(route, { inPlace: true });
    router.replaceActiveRoute(route);
  } else if (route.path) router.openFile(route.path, route.name, route.pageKind);
  else router.openPage(route.name, route.pageKind);
}

/** The pane that sits nearest the requested corner of `node`'s on-screen layout:
 *  each row split follows left/right and each column split follows top/bottom.
 *  O(panes) for the recursive shape, O(1) memory. */
export function paneAtLayoutCorner(node: LayoutNode, region: SplitOpenRegion): string | null {
  let current: LayoutNode = node;
  while (current.kind === "split") {
    if (current.dir === "row") {
      current = region === "top-left" || region === "bottom-left" ? current.children[0] : current.children[1];
    } else {
      current = region === "top-left" || region === "top-right" ? current.children[0] : current.children[1];
    }
  }
  return current.paneId;
}

/** Resolve the tab explicitly marked as the default split-open tab. An
 *  in-session marker follows its tab even if the tab moved panes; a restored
 *  marker (no tabId) resolves by the saved pane/index. */
function resolveDefaultSplitTab(): { paneId: string; tabId: string } | null {
  const target = splitOpenDefaultTab();
  if (!target) return null;
  if (target.tabId) {
    // Tab ids are per-pane (`tab-N`), so identity is (paneId, tabId).
    const tab = paneRouter(target.paneId).tabs().find((t) => t.id === target.tabId);
    return tab ? { paneId: target.paneId, tabId: tab.id } : null;
  }
  if (!allPaneIds().includes(target.paneId)) return null;
  const tab = paneRouter(target.paneId).tabs()[target.index];
  return tab ? { paneId: target.paneId, tabId: tab.id } : null;
}

function appendSplitOpenItem(paneId: string, tabId: string, item: SidebarItem): boolean {
  const router = paneRouter(paneId);
  if (!router.tabs().some((tab) => tab.id === tabId)) return false;
  router.setTabExtras(tabId, (items) => appendTabExtra(items, item));
  focusedRouter().scheduleSessionSave();
  return true;
}

export interface SplitOpenTabOption {
  id: string;
  title: string;
}

export interface SplitOpenPaneOption {
  number: number;
  paneId: string;
  tabs: SplitOpenTabOption[];
}

/** Current panes in the same reading-order numbering as the tab menu's
 *  "Move tab to pane" destinations, each with its tabs, for the block menu's
 *  nested "Open in split" submenus. Resolved from the live layout each time
 *  the menu opens so pane numbers follow layout changes. */
export function splitOpenPaneOptions(sourcePaneId = focusedPaneId()): SplitOpenPaneOption[] {
  const windowId = windowOfPane(sourcePaneId);
  return orderedPaneIds(windowId).map((paneId, index) => {
    const router = paneRouter(paneId);
    return {
      number: index + 1,
      paneId,
      tabs: router.tabs().map((tab, tabIndex) => ({
        id: tab.id,
        title: `${tabIndex + 1}. ${routeTitle(router.tabRoute(tab))}`,
      })),
    };
  });
}

/** "Open in split pane" (the split-open mode that replaces sidebar opening).
 *  Destination order:
 *   1. an explicit pane/region + tab chosen from the block menu (append to that tab);
 *   2. a tab marked via a tab's context menu ("set as default split-open tab");
 *   3. the first tab of the pane at the configured corner region.
 *  In a single-pane layout without an explicit target, split the source pane
 *  toward the configured corner first and show the target as a normal tab in
 *  the new pane. Returns "unavailable" on single-pane shells so the caller can
 *  keep the same-tab append fallback. */
function openSidebarItemInSplitPane(
  route: Route,
  item: SidebarItem,
  target?: SplitOpenTarget,
  sourcePaneId = focusedPaneId(),
): SidebarSplitOutcome {
  const root = layoutRoot(windowOfPane(sourcePaneId));
  const ids = layoutPaneIds(root);
  if (!ids.includes(sourcePaneId)) return "unavailable";
  if (target?.paneId && target.tabId) {
    if (!ids.includes(target.paneId) || !appendSplitOpenItem(target.paneId, target.tabId, item)) return "unavailable";
    return "appended";
  }
  if (target?.region && target.tabId) {
    const targetPane = paneAtLayoutCorner(root, target.region);
    if (targetPane && appendSplitOpenItem(targetPane, target.tabId, item)) return "appended";
    return "unavailable";
  }
  if (!target?.region) {
    const marked = resolveDefaultSplitTab();
    if (marked && appendSplitOpenItem(marked.paneId, marked.tabId, item)) return "appended";
  }
  if (isSinglePaneShell()) return "unavailable";
  const region = target?.region ?? splitOpenRegion();
  if (ids.length === 1) {
    const left = region === "top-left" || region === "bottom-left";
    const paneId = splitPane(sourcePaneId, "row", {
      focusNew: false,
      automatic: true,
      position: left ? "before" : "after",
    });
    if (!paneId) return "unavailable";
    showRouteInSeededTab(paneRouter(paneId), route);
    setFocusedPaneId(sourcePaneId);
    focusedRouter().scheduleSessionSave();
    return "created";
  }
  const targetPane = paneAtLayoutCorner(root, region);
  if (!targetPane || !ids.includes(targetPane)) return "unavailable";
  const firstTab = paneRouter(targetPane).tabs()[0];
  if (!firstTab || !appendSplitOpenItem(targetPane, firstTab.id, item)) return "unavailable";
  return "appended";
}

export function openRouteInOtherPane(route: Route, sourcePaneId = focusedPaneId()): string | null {
  const root = layoutRoot(windowOfPane(sourcePaneId));
  const ids = layoutPaneIds(root);
  let target = nearestPane(root, sourcePaneId) ?? ids.find((id) => id !== sourcePaneId) ?? null;
  const created = !target;
  if (!target) target = splitPane(sourcePaneId, "row", { focusNew: false, automatic: true });
  if (!target) return null;
  const router = paneRouter(target);
  if (created) {
    // The split seeded this pane with ONE duplicate tab; navigate it in
    // place so the pane ends up with a single tab whose back-history is the
    // source context (matching the embryo-switcher flow) — openInNewTab here
    // would leave a stray duplicate tab beside the target.
    showRouteInSeededTab(router, route);
  } else {
    router.openInNewTab(route, true);
  }
  setFocusedPaneId(sourcePaneId);
  return target;
}

function pdfTab(filename: string): { paneId: string; tabId: string; route: PdfRoute } | null {
  // A plain open reuses a view of the file in any window; views of one PDF
  // share its highlights, so any of them is the file's editor.
  for (const paneId of allPaneIds()) {
    for (const tab of paneRouter(paneId).tabs()) {
      const route = tabRoute(tab);
      if (route.kind === "pdf" && route.filename === filename) return { paneId, tabId: tab.id, route };
    }
  }
  return null;
}

export interface OpenPdfOptions {
  /** Memory-only authorization supplied by Tine's own outside-PDF link click. */
  externalRead?: ExternalPdfRead;
  sourcePaneId?: string;
  inPlace?: boolean;
  background?: boolean;
  /** Open a second view beside, even when one is open: its own page and zoom,
   * the same highlights (shared per PDF, pdfHighlightState.ts). */
  anotherView?: boolean;
  /** The new view's zoom (another view starts where its source is). */
  scale?: number;
}

/** Open a PDF as an ordinary route. A plain open reuses an existing view
 * of the file, keeping its page when no target is requested; anotherView always
 * opens a new one. Desktop uses a companion pane; mobile uses the current tab's
 * history (and has no second view). Cost O(open tabs), no graph I/O. */
export function openPdf(filename: string, label: string, page?: number,
  highlightId?: string, options: OpenPdfOptions = {}): PdfRoute | null {
  const sourcePaneId = options.sourcePaneId && allPaneIds().includes(options.sourcePaneId)
    ? options.sourcePaneId : focusedPaneId();
  const sourceRoot = layoutRoot(windowOfPane(sourcePaneId));
  const ids = layoutPaneIds(sourceRoot);
  const existing = options.anotherView ? null : pdfTab(filename);
  if (existing) {
    const router = paneRouter(existing.paneId);
    router.setActiveTab(existing.tabId);
    // A restored outside route has no read authorization. An explicit link
    // open refreshes its mount in the same tab, preserving page and zoom.
    const route = options.externalRead ? makePdfRoute(filename, label,
      { page: existing.route.page, scale: existing.route.scale }) : existing.route;
    if (options.externalRead) {
      authorizeExternalPdf(route.viewId, filename, options.externalRead);
      router.replaceActiveRoute(route);
    }
    if (page !== undefined) router.updateActivePdfViewState({ page });
    if (page !== undefined || highlightId !== undefined) {
      publishPdfNavigationIntent(route.viewId, { page, highlightId });
    }
    if (!options.background) focusPane(existing.paneId);
    return route;
  }
  // A phone shows one PDF per pane; a second view there would only replace it.
  if (options.anotherView && pdfTakesOverPane()) return null;
  const route = makePdfRoute(filename, label, { page, scale: options.scale });
  if (options.externalRead) authorizeExternalPdf(route.viewId, filename, options.externalRead);
  publishPdfNavigationIntent(route.viewId, { page, highlightId });
  if (pdfTakesOverPane() || options.inPlace) {
    paneRouter(sourcePaneId).openPdf(route);
    return route;
  }
  const companion = nearestPane(sourceRoot, sourcePaneId) ?? ids.find((id) => id !== sourcePaneId) ?? null;
  if (companion) {
    paneRouter(companion).openInNewTab(route, !options.background);
    if (!options.background) focusPane(companion);
    return route;
  }
  const created = splitPane(sourcePaneId, "row", { focusNew: !options.background, automatic: true,
    snapshot: { tabs: [{ history: [route], pos: 0, pinned: false }], activeIndex: 0, scrolls: [null] } });
  return created ? route : null;
}

/** Open a PDF's notes in the companion pane, reusing its existing page tab.
 * On mobile the notes enter the current route history. Cost O(open tabs). */
export function openPdfNotes(sourcePaneId: string, notesPage: string, block?: string): string | null {
  if (pdfTakesOverPane()) {
    const router = paneRouter(sourcePaneId);
    if (block) router.openPageAtBlock(notesPage, "page", block);
    else router.openPage(notesPage, "page");
    return sourcePaneId;
  }
  const targetPaneId = nearestPane(layoutRoot(windowOfPane(sourcePaneId)), sourcePaneId);
  if (targetPaneId) {
    const router = paneRouter(targetPaneId);
    const existing = router.tabs().find((tab) => {
      const route = tabRoute(tab);
      return route.kind === "page" && route.name === notesPage && route.pageKind === "page";
    });
    if (existing) {
      router.setActiveTab(existing.id);
      if (block) router.openPageAtBlock(notesPage, "page", block);
      focusPane(sourcePaneId);
      return targetPaneId;
    }
  }
  return openRouteInOtherPane({ kind: "page", name: notesPage, pageKind: "page",
    ...(block ? { block } : {}) }, sourcePaneId);
}

/** Reset the MAIN window to its single "main" pane. Workspace windows keep
 * their own trees (graph switch closes them first, src/workspaceWindows.ts). */
export function resetPaneLayoutToSingle(snapshot?: PaneSnapshot) {
  setMaximizedPaneId(MAIN_WINDOW_ID, null);
  commitLayout(MAIN_LAYOUT, MAIN_WINDOW_ID);
  if (snapshot) mainRouter().restoreSnapshot(snapshot);
  const kept = new Set(allPaneIds());
  for (const id of [...routers.keys()]) {
    if (id !== "main" && !kept.has(id)) dropRouter(id);
  }
  setFocusedPaneId("main");
}

/** Install a saved pane tree into `windowId` (main by default). Pane ids that
 * already belong to ANOTHER window are refused (returns false) so two windows
 * can never share a router. */
export function restorePaneLayout(
  root: LayoutNode,
  snapshots: Map<string, PaneSnapshot>,
  focused = "main",
  windowId: string = MAIN_WINDOW_ID,
): boolean {
  const ids = layoutPaneIds(root);
  const elsewhere = new Set(Object.entries(layouts()).filter(([id]) => id !== windowId)
    .flatMap(([, node]) => layoutPaneIds(node)));
  if (ids.some((id) => elsewhere.has(id)) || (windowId !== MAIN_WINDOW_ID && ids.includes("main"))) return false;
  for (const id of ids) {
    const snap = snapshots.get(id);
    if (snap) paneRouter(id).restoreSnapshot(snap);
    else paneRouter(id);
  }
  commitLayout(root, windowId);
  for (const id of [...routers.keys()]) {
    if (id !== "main" && !ids.includes(id) && !elsewhere.has(id)) dropRouter(id);
  }
  setFocusedPaneId(ids.includes(focused) ? focused : ids[0] ?? "main");
  return true;
}

/** Give a new workspace window a one-pane tree showing `snapshot`. Returns the
 * new pane id. */
export function createWindowLayout(windowId: string, snapshot: PaneSnapshot): string {
  const paneId = freshPaneId();
  paneRouter(paneId).restoreSnapshot(snapshot);
  commitLayout({ kind: "pane", paneId }, windowId);
  setFocusedPanes({ ...focusedPanes(), [windowId]: paneId });
  return paneId;
}

/** Forget a closed workspace window's pane tree and routers. Idempotent. */
export function dropWindowLayout(windowId: string) {
  if (windowId === MAIN_WINDOW_ID || !layouts()[windowId]) return;
  const ids = layoutPaneIds(layouts()[windowId]);
  const nextLayouts = { ...layouts() };
  delete nextLayouts[windowId];
  setLayouts(nextLayouts);
  const nextFocus = { ...focusedPanes() };
  delete nextFocus[windowId];
  setFocusedPanes(nextFocus);
  setMaximizedPaneId(windowId, null);
  for (const id of ids) if (id !== "main") dropRouter(id);
}

installPaneRouterRegistry({
  focusedRouter,
  mainRouter,
  routerForPane: (paneId) => routers.get(paneId),
  activatePane: (paneId) => {
    if (!allPaneIds().includes(paneId) || !routers.has(paneId)) return false;
    setFocusedPaneId(paneId);
    return true;
  },
  allRouters: () => [...routers.values()],
});
installHistoryRouteContextAdapter(historyRouteContextAdapter);
installLastTabCloseHandler((paneId) => closePane(paneId));
installNavigationInterceptor((paneId, r) => {
  if (r.kind !== "journals") return false;
  const existing = feedPaneId(windowOfPane(paneId));
  if (existing && existing !== paneId) {
    focusPane(existing);
    return true;
  }
  return false;
});
registerPaneRouteProvider(activePaneRoutes);
installSidebarSplitOpener((route, item, target, sourcePaneId) => openSidebarItemInSplitPane(route, item, target, sourcePaneId));
// Pointer/focus-driven pane changes are genuine foreground activations. Raw
// setFocusedPaneId remains for restore/preload/layout construction, which must
// not rewrite RECENT merely because a saved session was reconstructed.
registerPaneFocusSetter((paneId, win) => {
  const windowId = windowIdOf(win) ?? MAIN_WINDOW_ID;
  // A click outside every pane keeps the window's own default: "main" in the
  // main window, the window's first pane in a workspace window.
  focusPane(paneId ?? (windowId === MAIN_WINDOW_ID ? "main" : firstPaneId(layoutRoot(windowId)) ?? "main"));
});
