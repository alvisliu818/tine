import { beforeEach, expect, it } from "vitest";
import {
  activateRightSidebarTab,
  appendRightSidebarItemToActiveTab,
  closeAllRightSidebarTabs,
  closeAllRightSidebarTabsInPane,
  closeLeftRightSidebarTabs,
  closeOtherRightSidebarTabs,
  closeRightSidebarTab,
  closeRightSidebarTabGroup,
  closeRightSidebarTabsToRight,
  collectSidebarPaneIds,
  focusRightSidebarPane,
  moveRightSidebarTab,
  orderedRightSidebarPaneIds,
  resetRightSidebarTabsForTests,
  retainRightSidebarTabItem,
  revealRightSidebarTab,
  rightSidebarTabDropIndex,
  rightSidebarTabItemKeys,
  rightSidebarTabKeyReferenced,
  rightSidebarTabsMode,
  rightSidebarTabsState,
  setRightSidebarSplitRatio,
  setRightSidebarTabsMode,
  splitRightSidebarTab,
  syncRightSidebarTabs,
} from "./rightSidebarTabs";

beforeEach(() => {
  resetRightSidebarTabsForTests();
});

it("seeds a pane with sync, focuses new tabs, and drops closed items", () => {
  syncRightSidebarTabs(["page:page:A", "page:page:B"]);
  expect(collectSidebarPaneIds(rightSidebarTabsState().layout)).toEqual(["rs-main"]);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({
    tabKeys: ["page:page:A", "page:page:B"],
    activeKey: "page:page:A",
  });

  syncRightSidebarTabs(["page:page:A", "page:page:B", "page:page:C"]);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({
    tabKeys: ["page:page:A", "page:page:B", "page:page:C"],
    activeKey: "page:page:C",
  });

  syncRightSidebarTabs(["page:page:B", "page:page:C"]);
  expect(rightSidebarTabsState().panes["rs-main"]?.tabKeys).toEqual(["page:page:B", "page:page:C"]);
  expect(rightSidebarTabsState().panes["rs-main"]?.activeKey).toBe("page:page:C");

  syncRightSidebarTabs([]);
  expect(collectSidebarPaneIds(rightSidebarTabsState().layout)).toEqual(["rs-main"]);
  expect(rightSidebarTabsState().panes["rs-main"]?.tabKeys).toEqual([]);
});

it("moves a tab out of a multi-tab pane and nestles a down split inside a right split", () => {
  syncRightSidebarTabs(["A", "B", "C"]);
  const rightPane = splitRightSidebarTab("rs-main", "A", "right")!;
  expect(rightPane).not.toBeNull();
  expect(collectSidebarPaneIds(rightSidebarTabsState().layout)).toEqual(["rs-main", rightPane]);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: ["B", "C"], activeKey: "B" });
  expect(rightSidebarTabsState().panes[rightPane]).toEqual({ tabKeys: ["A"], activeKey: "A" });
  expect(rightSidebarTabsState().focusedPaneId).toBe(rightPane);

  const bottomPane = splitRightSidebarTab("rs-main", "B", "bottom")!;
  expect(bottomPane).not.toBeNull();
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: ["C"], activeKey: "C" });
  expect(rightSidebarTabsState().panes[bottomPane]).toEqual({ tabKeys: ["B"], activeKey: "B" });

  const layout = rightSidebarTabsState().layout;
  expect(layout.kind).toBe("split");
  if (layout.kind === "split") {
    expect(layout.dir).toBe("row");
    expect(layout.children[0].kind === "split" && layout.children[0].dir).toBe("col");
  }
  expect(orderedRightSidebarPaneIds()).toEqual(["rs-main", bottomPane, rightPane]);
});

it("duplicates a lone tab when split and keeps the item while another pane still shows it", () => {
  syncRightSidebarTabs(["A"]);
  const rightPane = splitRightSidebarTab("rs-main", "A", "right")!;
  expect(rightPane).not.toBeNull();
  expect(rightSidebarTabsState().panes["rs-main"]?.tabKeys).toEqual(["A"]);
  expect(rightSidebarTabsState().panes[rightPane]?.tabKeys).toEqual(["A"]);

  // A newly opened item joins the focused pane (the right pane after the split).
  syncRightSidebarTabs(["A", "B"]);
  expect(rightSidebarTabsState().panes[rightPane]).toEqual({ tabKeys: ["A", "B"], activeKey: "B" });
  expect(rightSidebarTabsState().panes["rs-main"]?.tabKeys).toEqual(["A"]);

  expect(closeRightSidebarTab(rightPane, "B")).toBe(false);
  expect(rightSidebarTabKeyReferenced("B")).toBe(false);
  expect(closeRightSidebarTab(rightPane, "A")).toBe(true);
  expect(collectSidebarPaneIds(rightSidebarTabsState().layout)).toEqual(["rs-main"]);
  expect(rightSidebarTabsState().panes["rs-main"]?.tabKeys).toEqual(["A"]);
  expect(closeRightSidebarTab("rs-main", "A")).toBe(false);
});

it("moves a lone tab out of a pane and collapses that pane; activates/reveals and resizes splits", () => {
  syncRightSidebarTabs(["A", "B"]);
  const rightPane = splitRightSidebarTab("rs-main", "B", "right")!;
  expect(rightSidebarTabsState().panes["rs-main"]?.tabKeys).toEqual(["A"]);
  expect(rightSidebarTabsState().panes[rightPane]?.tabKeys).toEqual(["B"]);

  expect(moveRightSidebarTab(rightPane, "B", "rs-main")).toBe(true);
  expect(collectSidebarPaneIds(rightSidebarTabsState().layout)).toEqual(["rs-main"]);
  expect(rightSidebarTabsState().panes["rs-main"]?.tabKeys).toEqual(["A", "B"]);
  expect(rightSidebarTabsState().panes["rs-main"]?.activeKey).toBe("B");

  activateRightSidebarTab("rs-main", "A");
  expect(rightSidebarTabsState().panes["rs-main"]?.activeKey).toBe("A");
  focusRightSidebarPane("rs-main");
  expect(revealRightSidebarTab("B")).toBe("rs-main");
  expect(rightSidebarTabsState().panes["rs-main"]?.activeKey).toBe("B");

  const splitPane = splitRightSidebarTab("rs-main", "A", "right")!;
  expect(splitPane).not.toBeNull();
  setRightSidebarSplitRatio([], 0.3);
  const layout = rightSidebarTabsState().layout;
  expect(layout.kind === "split" && layout.ratio).toBe(0.3);
  setRightSidebarSplitRatio([], 0.01);
  const clamped = rightSidebarTabsState().layout;
  expect(clamped.kind).toBe("split");
  if (clamped.kind === "split") expect(clamped.ratio).toBe(0.1);

  closeAllRightSidebarTabs();
  expect(collectSidebarPaneIds(rightSidebarTabsState().layout)).toEqual(["rs-main"]);
  expect(rightSidebarTabsState().panes["rs-main"]?.tabKeys).toEqual([]);
});

it("computes drop indexes for reorders within a pane and moves across panes", () => {
  syncRightSidebarTabs(["A", "B", "C"]);
  const state = rightSidebarTabsState();
  expect(rightSidebarTabDropIndex(state, "rs-main", "A", "rs-main", "C", true)).toBe(2);
  expect(rightSidebarTabDropIndex(state, "rs-main", "C", "rs-main", "A", false)).toBe(0);
  expect(rightSidebarTabDropIndex(state, "rs-main", "A", "rs-main", "B", false)).toBe(0);
  expect(rightSidebarTabDropIndex(state, "rs-main", "C", "rs-main", "B", true)).toBe(2);

  expect(moveRightSidebarTab("rs-main", "A", "rs-main", 2)).toBe(true);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: ["B", "C", "A"], activeKey: "A" });

  const rightPane = splitRightSidebarTab("rs-main", "A", "right")!;
  syncRightSidebarTabs(["A", "B", "C", "D"]);
  const splitState = rightSidebarTabsState();
  expect(rightSidebarTabDropIndex(splitState, "rs-main", "B", rightPane, "A", false)).toBe(0);
  expect(rightSidebarTabDropIndex(splitState, "rs-main", "B", rightPane, "A", true)).toBe(1);
  expect(rightSidebarTabDropIndex(splitState, "rs-main", "missing", rightPane, "A", false)).toBeNull();
  expect(rightSidebarTabDropIndex(splitState, "rs-main", "B", rightPane, "missing", false)).toBeNull();
});

it("closes other tabs and tabs to the right while reporting only orphaned keys", () => {
  syncRightSidebarTabs(["A", "B", "C", "D"]);
  expect(closeOtherRightSidebarTabs("rs-main", "B")).toEqual(["A", "C", "D"]);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: ["B"], activeKey: "B" });
  expect(closeRightSidebarTabsToRight("rs-main", "B")).toEqual([]);

  // Keep B in a second pane: closing B's view in the first pane must not orphan it.
  closeAllRightSidebarTabs();
  syncRightSidebarTabs(["A", "B"]);
  const rightPane = splitRightSidebarTab("rs-main", "B", "right")!;
  const bottomPane = splitRightSidebarTab(rightPane, "B", "bottom")!;
  expect(rightSidebarTabsState().panes[rightPane]?.tabKeys).toEqual(["B"]);
  expect(rightSidebarTabsState().panes[bottomPane]?.tabKeys).toEqual(["B"]);
  expect(moveRightSidebarTab(bottomPane, "B", "rs-main")).toBe(true);
  expect(rightSidebarTabsState().panes["rs-main"]?.tabKeys).toEqual(["A", "B"]);
  expect(rightSidebarTabsState().panes[rightPane]?.tabKeys).toEqual(["B"]);
  expect(closeOtherRightSidebarTabs("rs-main", "A")).toEqual([]);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: ["A"], activeKey: "A" });
  expect(rightSidebarTabsState().panes[rightPane]?.tabKeys).toEqual(["B"]);

  // Tabs to the right of A in a fresh multi-tab pane are orphaned and removed.
  closeAllRightSidebarTabs();
  syncRightSidebarTabs(["A", "B", "C"]);
  expect(closeRightSidebarTabsToRight("rs-main", "A")).toEqual(["B", "C"]);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: ["A"], activeKey: "A" });
  expect(closeOtherRightSidebarTabs("rs-main", "missing")).toEqual([]);
  expect(closeRightSidebarTabsToRight("rs-main", "missing")).toEqual([]);

  // Symmetric left close and whole-pane close report orphaned keys.
  closeAllRightSidebarTabs();
  syncRightSidebarTabs(["A", "B", "C"]);
  expect(closeLeftRightSidebarTabs("rs-main", "missing")).toEqual([]);
  expect(closeLeftRightSidebarTabs("rs-main", "A")).toEqual([]);
  expect(closeLeftRightSidebarTabs("rs-main", "C")).toEqual(["A", "B"]);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: ["C"], activeKey: "C" });
  expect(closeAllRightSidebarTabsInPane("rs-main")).toEqual(["C"]);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: [], activeKey: null });
  expect(closeAllRightSidebarTabsInPane("rs-main")).toEqual([]);

  // Closing a whole pane keeps shared items visible in the other pane.
  syncRightSidebarTabs(["A"]);
  const duplicatePane = splitRightSidebarTab("rs-main", "A", "right")!;
  expect(rightSidebarTabsState().panes[duplicatePane]?.tabKeys).toEqual(["A"]);
  expect(closeAllRightSidebarTabsInPane("rs-main")).toEqual([]);
  expect(collectSidebarPaneIds(rightSidebarTabsState().layout)).toEqual([duplicatePane]);
  expect(rightSidebarTabsState().panes[duplicatePane]).toEqual({ tabKeys: ["A"], activeKey: "A" });
  expect(closeAllRightSidebarTabsInPane(duplicatePane)).toEqual(["A"]);
  expect(collectSidebarPaneIds(rightSidebarTabsState().layout)).toEqual(["rs-main"]);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: [], activeKey: null });
});

it("defaults to tabbed mode and persists switching to the list view", () => {
  expect(rightSidebarTabsMode()).toBe(true);
  setRightSidebarTabsMode(false);
  expect(rightSidebarTabsMode()).toBe(false);
  resetRightSidebarTabsForTests();
  expect(rightSidebarTabsMode()).toBe(true);
  expect(collectSidebarPaneIds(rightSidebarTabsState().layout)).toEqual(["rs-main"]);
});

it("appends opened items to the active tab, promotes a surviving item, and closes the whole group", () => {
  syncRightSidebarTabs(["A"]);
  expect(appendRightSidebarItemToActiveTab("B")).toBe(true);
  expect(appendRightSidebarItemToActiveTab("A")).toBe(true);
  expect(appendRightSidebarItemToActiveTab("C")).toBe(true);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: ["A"], activeKey: "A" });
  expect(rightSidebarTabItemKeys("A")).toEqual(["A", "B", "C"]);

  // Syncing the same keys keeps the single multi-item tab instead of adding tabs.
  syncRightSidebarTabs(["A", "B", "C"]);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: ["A"], activeKey: "A" });
  expect(rightSidebarTabsState().tabExtras).toEqual({ A: ["B", "C"] });

  // Revealing an appended item activates its owning tab.
  activateRightSidebarTab("rs-main", "A");
  focusRightSidebarPane("rs-main");
  expect(revealRightSidebarTab("B")).toBe("rs-main");
  expect(rightSidebarTabsState().panes["rs-main"]?.activeKey).toBe("A");

  // When the primary item disappears, the first surviving appended item is promoted.
  syncRightSidebarTabs(["B", "C"]);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: ["B"], activeKey: "B" });
  expect(rightSidebarTabItemKeys("B")).toEqual(["B", "C"]);
  expect(rightSidebarTabsState().tabExtras).toEqual({ B: ["C"] });

  syncRightSidebarTabs(["C"]);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: ["C"], activeKey: "C" });
  expect(rightSidebarTabsState().tabExtras).toEqual({});

  // Closing a tab reports every orphaned item in its group.
  syncRightSidebarTabs(["A", "B", "C", "D"]);
  activateRightSidebarTab("rs-main", "A");
  expect(appendRightSidebarItemToActiveTab("D")).toBe(false);
  expect(appendRightSidebarItemToActiveTab("E")).toBe(true);
  expect(rightSidebarTabItemKeys("A")).toEqual(["A", "E"]);
  expect(closeRightSidebarTabGroup("rs-main", "A")).toEqual(["A", "E"]);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: ["C", "B", "D"], activeKey: "B" });
  expect(rightSidebarTabsState().tabExtras).toEqual({});
});

it("keeps only one item from a multi-item tab with close-others", () => {
  syncRightSidebarTabs(["A", "B"]);
  appendRightSidebarItemToActiveTab("C");
  appendRightSidebarItemToActiveTab("D");
  expect(rightSidebarTabItemKeys("A")).toEqual(["A", "C", "D"]);
  expect(retainRightSidebarTabItem("A", "C")).toEqual(["A", "D"]);
  expect(rightSidebarTabsState().panes["rs-main"]).toEqual({ tabKeys: ["C", "B"], activeKey: "C" });
  expect(rightSidebarTabItemKeys("C")).toEqual(["C"]);
  expect(rightSidebarTabsState().tabExtras).toEqual({});
  expect(rightSidebarTabKeyReferenced("A")).toBe(false);
  expect(rightSidebarTabKeyReferenced("D")).toBe(false);
});