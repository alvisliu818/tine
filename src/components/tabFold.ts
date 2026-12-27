// Tab-level fold coordination. TabBar owns the tab context menu while PageView
// owns the per-pane fold state, so the menu asks the pane's PageView to fold its
// routed page/block (or journal days) while the tab's appended items are folded
// directly through the router.

import type { PaneRouter, Route } from "../router";

type FoldAllHandler = (tabId: string) => void;
const foldAllHandlers = new WeakMap<PaneRouter, FoldAllHandler>();

export function mainFoldKeyForRoute(tabId: string, route: Route): string {
  if (route.kind !== "page") return "";
  return `${tabId}\u0000${route.name}\u0000${route.pageKind}\u0000${route.path ?? ""}\u0000${route.block ?? ""}\u0000${(route.blockPos ?? []).join(",")}`;
}

export function journalFoldKeyForDay(tabId: string, name: string): string {
  return `${tabId}\u0000journals\u0000${name}`;
}

/** Let `router`'s mounted PageView fold its routed page/block or journal days for a tab. */
export function registerTabFoldAllHandler(router: PaneRouter, handler: FoldAllHandler): () => void {
  foldAllHandlers.set(router, handler);
  return () => {
    if (foldAllHandlers.get(router) === handler) foldAllHandlers.delete(router);
  };
}

/** Fold every page and block shown in one tab: its appended items plus its
 *  routed page, zoomed block, or journal days. */
export function foldAllInTab(router: PaneRouter, tabId: string): void {
  const tab = router.tabs().find((item) => item.id === tabId);
  if (!tab) return;
  if (tab.extras?.some((item) => !item.collapsed)) {
    router.setTabExtras(tabId, (items) => items.map((item) => item.collapsed ? item : { ...item, collapsed: true }));
  }
  foldAllHandlers.get(router)?.(tabId);
}