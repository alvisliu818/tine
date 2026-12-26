import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  adjustPaneSize,
  applySplitDrag,
  beginSplitDrag,
  closeLayoutPane,
  closePane,
  detachAlignedColumn,
  detachAlignedRow,
  focusPane,
  openRouteInOtherPane,
  openPdf,
  openPdfNotes,
  layoutFlatRow,
  layoutPaneIds,
  layoutRoot,
  focusedPaneId,
  moveActiveTabToPane,
  moveTabToSplitPane,
  orderedPaneIds,
  paneRouter,
  resetPaneLayoutToSingle,
  restorePaneLayout,
  setFocusedPaneId,
  setSplitRatio,
  snapSplitRatio,
  splitLayoutNode,
  splitPane,
  splitRootAtEdge,
  splitTabToSide,
  togglePaneMaximize,
  topbarPaneIds,
  topbarPaneStrips,
  visibleLayoutNode,
  type LayoutNode,
} from "./panes";
import { hasSelection, selectBlock } from "./document";
import { setDoc } from "./document/model";
import { cellSel, setCellSel } from "./sheet/selection";
import type { PaneSnapshot } from "./router";
import { clearRecent, recentPages } from "./ui";
import { journalTitle } from "./journal";
import { exitPaneSelect, rememberBlockSelectionForPaneReturn } from "./paneSelect";
import { resetPaneSnapSettingForTests } from "./paneSnapSetting";
import { pdfNavigationIntent, resetPdfNavigationForTest } from "./pdfNavigation";
import { invalidateBinding } from "./binding";
import { takeExternalPdfSource } from "./externalPdfSource";

const pageSnapshot = (name: string): PaneSnapshot => ({
  tabs: [{ history: [{ kind: "page", name, pageKind: "page" }], pos: 0, pinned: false }],
  activeIndex: 0,
});

const journalsSnapshot = (): PaneSnapshot => ({
  tabs: [{ history: [{ kind: "journals" }], pos: 0, pinned: false }],
  activeIndex: 0,
});

beforeEach(() => {
  resetPdfNavigationForTest();
  clearRecent();
  exitPaneSelect();
  resetPaneLayoutToSingle(journalsSnapshot());
  paneRouter("main").setScrollerElement(null);
});

it("an explicit outside link reauthorizes a restored reader in its existing tab", () => {
  const filename = "file:///tmp/outside.pdf";
  const first = openPdf(filename, "Outside")!;
  const reader = layoutPaneIds().find(id => paneRouter(id).route().kind === "pdf")!;
  paneRouter(reader).updateActivePdfViewState({ page: 2, scale: 1.75 });
  const before = paneRouter(reader).tabs().length;
  const read = async () => new Uint8Array([1]);
  const reopened = openPdf(filename, "Outside", undefined, undefined, { externalRead: read })!;
  expect(reopened.viewId).not.toBe(first.viewId);
  expect(reopened).toMatchObject({ filename, page: 2, scale: 1.75 });
  expect(paneRouter(reader).tabs()).toHaveLength(before);
  expect(takeExternalPdfSource(reopened.viewId, filename)).toBeTypeOf("function");
  expect(takeExternalPdfSource(reopened.viewId, filename)).toBeUndefined();
});

it("GH #499 splitting C right preserves the A/B row above it", () => {
  const leaf = (paneId: string): LayoutNode => ({ kind: "pane", paneId });
  const top: LayoutNode = { kind: "split", dir: "row", ratio: 0.3, children: [leaf("A"), leaf("B")] };
  const root: LayoutNode = { kind: "split", dir: "col", ratio: 0.6, children: [top, leaf("C")] };
  const result = splitLayoutNode(root, "C", "row", "D");
  expect(result).toEqual({ ...root, children: [top, { kind: "split", dir: "row", ratio: 0.5, children: [leaf("C"), leaf("D")] }] });
  const b = splitPane("main", "row")!;
  const c = splitRootAtEdge("bottom", "main")!;
  const before = layoutRoot();
  const d = splitPane(c, "row")!;
  expect(layoutRoot()).toEqual({ ...before, children: [before.kind === "split" ? before.children[0] : before, {
    kind: "split", dir: "row", ratio: 0.5, children: [leaf(c), leaf(d)],
  }] });
  expect(layoutPaneIds()).toEqual(["main", b, c, d]);
});

it("orders panes in reading order: rows top to bottom, each row left to right", () => {
  const rightTop = splitPane("main", "row")!;       // root row: [main, rightTop]
  const rightBottom = splitPane(rightTop, "col")!;  // right column: rightTop / rightBottom
  const leftBottom = splitPane("main", "col")!;     // left column: main / leftBottom
  expect(layoutRoot()).toMatchObject({ kind: "split", dir: "row" });
  // Visual grid: main | rightTop
  //              leftBottom | rightBottom
  expect(orderedPaneIds()).toEqual(["main", rightTop, leftBottom, rightBottom]);
});

it.each([
  ["top", "col", "before"],
  ["bottom", "col", "after"],
  ["left", "row", "before"],
  ["right", "row", "after"],
] as const)("splitTabToSide(%s) duplicates a single tab into a %s split on the %s side", (side, dir, position) => {
  resetPaneLayoutToSingle(pageSnapshot("Only"));
  const main = paneRouter("main");
  const tabId = main.activeId();
  const original = main.tabs()[0]!;
  const splitId = splitTabToSide("main", tabId, side)!;
  expect(splitId).toBeTruthy();
  const root = layoutRoot();
  expect(root).toMatchObject({ kind: "split", dir });
  if (root.kind === "split") {
    expect(root.children[position === "before" ? 0 : 1]).toEqual({ kind: "pane", paneId: splitId });
    expect(root.children[position === "before" ? 1 : 0]).toEqual({ kind: "pane", paneId: "main" });
  }
  expect(main.tabs()).toHaveLength(1);
  const splitRouter = paneRouter(splitId);
  expect(splitRouter.tabs()).toHaveLength(1);
  expect(splitRouter.tabRoute(splitRouter.tabs()[0]!)).toEqual({ kind: "page", name: "Only", pageKind: "page" });
  expect(splitRouter.tabs()[0]).not.toBe(original);
  expect(focusedPaneId()).toBe(splitId);
});

it("splitTabToSide moves the clicked tab out of a multi-tab pane", () => {
  resetPaneLayoutToSingle(pageSnapshot("A"));
  const main = paneRouter("main");
  main.openInNewTab({ kind: "page", name: "B", pageKind: "page" }, true);
  const bTab = main.tabs()[1]!;
  const splitId = splitTabToSide("main", bTab.id, "bottom")!;
  expect(splitId).toBeTruthy();
  expect(layoutRoot()).toMatchObject({ kind: "split", dir: "col" });
  expect(layoutPaneIds(layoutRoot())).toEqual(["main", splitId]);
  expect(main.tabs().map((tab) => main.tabRoute(tab))).toEqual([
    { kind: "page", name: "A", pageKind: "page" },
  ]);
  const splitRouter = paneRouter(splitId);
  expect(splitRouter.tabs().map((tab) => splitRouter.tabRoute(tab))).toEqual([
    { kind: "page", name: "B", pageKind: "page" },
  ]);
  expect(focusedPaneId()).toBe(splitId);
});

describe("PDF workspace routes", () => {
  it("opens a PDF in a companion tab and preserves its position on a plain reopen", () => {
    const route = openPdf("paper.pdf", "Paper")!;
    const readerId = layoutPaneIds().find((id) => paneRouter(id).route().kind === "pdf")!;
    expect(readerId).toBeTruthy();
    expect(paneRouter(readerId).route()).toMatchObject({ kind: "pdf", filename: "paper.pdf" });
    paneRouter(readerId).updateActivePdfViewState({ page: 7, scale: 1.75 });
    const serial = pdfNavigationIntent(route.viewId)()?.serial;

    openPdf("paper.pdf", "Paper");
    expect(paneRouter(readerId).route()).toMatchObject({ page: 7, scale: 1.75 });
    expect(pdfNavigationIntent(route.viewId)()?.serial).toBe(serial);
    expect(layoutPaneIds()).toHaveLength(2);

    openPdf("paper.pdf", "Paper", 3);
    expect(paneRouter(readerId).route()).toMatchObject({ page: 3 });
    expect(pdfNavigationIntent(route.viewId)()?.serial).not.toBe(serial);
  });

  it("opens another view of an open PDF beside it, at the source's page and zoom", () => {
    const first = openPdf("paper.pdf", "Paper")!;
    const readerId = layoutPaneIds().find((id) => paneRouter(id).route().kind === "pdf")!;
    const second = openPdf("paper.pdf", "Paper", 4, undefined, { anotherView: true, sourcePaneId: readerId, scale: 1.5 })!;
    expect(second).toMatchObject({ kind: "pdf", filename: "paper.pdf", page: 4, scale: 1.5 });
    expect(second.viewId).not.toBe(first.viewId);
    const besideId = layoutPaneIds().find((id) => id !== readerId && paneRouter(id).route().kind === "pdf")!;
    expect(paneRouter(besideId).route()).toMatchObject({ viewId: second.viewId });
    expect(paneRouter(readerId).route()).toMatchObject({ viewId: first.viewId });
    expect(focusedPaneId()).toBe(besideId);
    // A plain open still reuses a view rather than adding a third.
    expect([first.viewId, second.viewId]).toContain(openPdf("paper.pdf", "Paper")!.viewId);
    expect(layoutPaneIds().flatMap((id) => paneRouter(id).tabs())
      .filter((tab) => tab.history[tab.pos]?.kind === "pdf")).toHaveLength(2);
  });

  it("reuses an existing companion Notes tab", () => {
    const route = openPdf("paper.pdf", "Paper")!;
    const readerId = layoutPaneIds().find((id) => paneRouter(id).route().kind === "pdf")!;
    const notesId = openPdfNotes(readerId, "hls__paper.pdf")!;
    const tabsBefore = paneRouter(notesId).tabs().length;
    paneRouter(notesId).openJournals();
    openPdfNotes(readerId, "hls__paper.pdf");
    expect(paneRouter(notesId).tabs()).toHaveLength(tabsBefore);
    expect(paneRouter(notesId).route()).toMatchObject({ kind: "page", name: "hls__paper.pdf" });
    expect(route.kind).toBe("pdf");
  });
});

function setJournalFeed(entries: { name: string; blockId?: string }[]) {
  setDoc({
    byId: Object.fromEntries(entries.flatMap(({ name, blockId }) => blockId ? [[blockId, {
      id: blockId, raw: "Journal block", collapsed: false, parent: null, page: name, children: [],
    }]] : [])),
    pages: entries.map(({ name, blockId }) => ({
      name, kind: "journal" as const, title: name, preBlock: null,
      roots: blockId ? [blockId] : [], format: "md" as const, readOnly: false, guide: false,
    })),
    feed: entries.map(({ name }) => name),
    loaded: true,
  });
}

describe("pane layout mutations", () => {
  it("maximizes transiently and restores the exact split tree", () => {
    const other = splitPane("main", "row")!;
    const original = layoutRoot();
    expect(togglePaneMaximize(other)).toBe(true);
    expect(visibleLayoutNode()).toEqual({ kind: "pane", paneId: other });
    expect(layoutRoot()).toEqual(original);
    expect(togglePaneMaximize(other)).toBe(true);
    expect(visibleLayoutNode()).toEqual(original);
  });

  it("drops a transient maximize when its graph binding is retired", () => {
    const other = splitPane("main", "row")!;
    expect(togglePaneMaximize(other)).toBe(true);
    invalidateBinding();
    expect(visibleLayoutNode()).toEqual(layoutRoot());
  });

  it("grows and shrinks the focused branch at the nearest matching split", () => {
    const other = splitPane("main", "row")!;
    expect(adjustPaneSize(other, "height", true)).toBe(false);
    expect(adjustPaneSize(other, "width", true)).toBe(true);
    expect(layoutRoot()).toMatchObject({ kind: "split", ratio: 0.45 });
    expect(adjustPaneSize(other, "width", false)).toBe(true);
    expect(layoutRoot()).toMatchObject({ kind: "split", ratio: 0.5 });
  });
  it("redirects a journals split to the selected feed day's plain, unpinned page", () => {
    setJournalFeed([{ name: "Selected journal day", blockId: "selected-feed-block" }]);
    resetPaneLayoutToSingle({
      tabs: [{
        history: [
          { kind: "page", name: "Different journal day", pageKind: "journal", block: "old-zoomed-block" },
          { kind: "journals" },
        ],
        pos: 1,
        pinned: true,
      }],
      activeIndex: 0,
    });
    rememberBlockSelectionForPaneReturn("selected-feed-block");

    const split = splitPane("main", "row")!;
    const tab = paneRouter(split).snapshot().tabs[0];

    expect(tab).toEqual({
      history: [{ kind: "page", name: "Selected journal day", pageKind: "journal" }],
      pos: 0,
      pinned: false,
    });
  });

  it("falls back to today's visible journal, then the first visible feed day", () => {
    const today = journalTitle(new Date());
    setJournalFeed([{ name: "Older journal day" }, { name: today }]);
    resetPaneLayoutToSingle({
      tabs: [{ history: [{ kind: "journals" }], pos: 0, pinned: true }],
      activeIndex: 0,
    });

    const todaySplit = splitPane("main", "row")!;
    expect(paneRouter(todaySplit).snapshot().tabs[0]).toEqual({
      history: [{ kind: "page", name: today, pageKind: "journal" }],
      pos: 0,
      pinned: false,
    });

    resetPaneLayoutToSingle({
      tabs: [{ history: [{ kind: "journals" }], pos: 0, pinned: false }],
      activeIndex: 0,
    });
    setJournalFeed([{ name: "First visible feed day" }]);

    const firstVisibleSplit = splitPane("main", "row")!;
    expect(paneRouter(firstVisibleSplit).snapshot().tabs[0]).toEqual({
      history: [{ kind: "page", name: "First visible feed day", pageKind: "journal" }],
      pos: 0,
      pinned: false,
    });
  });

  it("keeps a non-journals split as an exact mirror", () => {
    const history = [
      { kind: "page" as const, name: "Source", pageKind: "page" as const },
      { kind: "page" as const, name: "Zoomed", pageKind: "page" as const, block: "zoomed-block" },
    ];
    resetPaneLayoutToSingle({
      tabs: [{ history, pos: 1, pinned: true }],
      activeIndex: 0,
    });

    const split = splitPane("main", "row")!;

    expect(paneRouter(split).snapshot().tabs[0]).toEqual({ history, pos: 1, pinned: true });
  });

  it("promotes the route exposed by creating and focusing a split, but not a background split", () => {
    resetPaneLayoutToSingle(pageSnapshot("Left"));
    clearRecent();

    const background = splitPane("main", "row", {
      focusNew: false,
      snapshot: pageSnapshot("Background"),
    })!;
    expect(focusedPaneId()).toBe("main");
    expect(recentPages()).toEqual([]);

    const foreground = splitPane(background, "col", {
      snapshot: pageSnapshot("Foreground"),
    })!;
    expect(focusedPaneId()).toBe(foreground);
    expect(recentPages().map((item) => item.name)).toEqual(["Foreground"]);
  });

  it("promotes the sibling route exposed by closing the focused pane only", () => {
    resetPaneLayoutToSingle(pageSnapshot("Left"));
    const right = splitPane("main", "row", {
      focusNew: false,
      snapshot: pageSnapshot("Right"),
    })!;

    focusPane(right);
    clearRecent();
    expect(closePane(right)).toBe(true);
    expect(focusedPaneId()).toBe("main");
    expect(recentPages().map((item) => item.name)).toEqual(["Left"]);

    const background = splitPane("main", "row", {
      focusNew: false,
      snapshot: pageSnapshot("Background"),
    })!;
    clearRecent();
    expect(closePane(background)).toBe(true);
    expect(focusedPaneId()).toBe("main");
    expect(recentPages()).toEqual([]);
  });

  it("promotes the moved route when a real tab move creates and focuses a split", () => {
    resetPaneLayoutToSingle({
      tabs: [
        { history: [{ kind: "page", name: "Moved", pageKind: "page" }], pos: 0, pinned: false },
        { history: [{ kind: "page", name: "Spare", pageKind: "page" }], pos: 0, pinned: false },
      ],
      activeIndex: 0,
    });
    const movedId = paneRouter("main").activeId();
    clearRecent();

    const target = moveTabToSplitPane("main", movedId, "main", "right");

    expect(target).not.toBeNull();
    expect(focusedPaneId()).toBe(target);
    expect(paneRouter(target!).route()).toEqual({ kind: "page", name: "Moved", pageKind: "page" });
    expect(recentPages().map((item) => item.name)).toEqual(["Moved"]);
  });

  it("clears a sheet selection when focus moves to another pane", () => {
    splitPane("main", "row");
    focusPane("main");
    setCellSel({ gridId: "sheet", row: 0, col: 0 });
    focusPane(layoutPaneIds().find((id) => id !== "main")!);
    expect(cellSel()).toBeNull();
  });
  it("splits a leaf into a binary split", () => {
    const root: LayoutNode = { kind: "pane", paneId: "main" };

    expect(splitLayoutNode(root, "main", "row", "pane-2")).toEqual({
      kind: "split",
      dir: "row",
      ratio: 0.5,
      children: [
        { kind: "pane", paneId: "main" },
        { kind: "pane", paneId: "pane-2" },
      ],
    });
  });

  it("closes a pane by collapsing its parent split", () => {
    const root: LayoutNode = {
      kind: "split",
      dir: "col",
      ratio: 0.5,
      children: [
        { kind: "pane", paneId: "main" },
        { kind: "pane", paneId: "pane-2" },
      ],
    };

    expect(closeLayoutPane(root, "pane-2")).toEqual({
      node: { kind: "pane", paneId: "main" },
      focusedPaneId: "main",
      closed: true,
    });
  });

  it("does not close the last remaining pane", () => {
    const root: LayoutNode = { kind: "pane", paneId: "main" };

    expect(closeLayoutPane(root, "main")).toEqual({
      node: root,
      focusedPaneId: "main",
      closed: false,
    });
  });

  it("closing the last tab of a page pane closes that pane", async () => {
    resetPaneLayoutToSingle(pageSnapshot("Source"));
    const newPaneId = splitPane("main", "row")!;

    await paneRouter(newPaneId).closeTab(paneRouter(newPaneId).activeId());

    expect(layoutPaneIds(layoutRoot())).toEqual(["main"]);
  });

  it("the main window's only feed pane keeps its last tab", async () => {
    resetPaneLayoutToSingle(journalsSnapshot());

    await paneRouter("main").closeTab(paneRouter("main").activeId());

    expect(layoutPaneIds(layoutRoot())).toEqual(["main"]);
    expect(paneRouter("main").tabs()).toHaveLength(1);
  });

  it("closing the lone journals tab of a split pane closes that pane", async () => {
    restorePaneLayout(
      {
        kind: "split",
        dir: "row",
        ratio: 0.5,
        children: [
          { kind: "pane", paneId: "main" },
          { kind: "pane", paneId: "pane-2" },
        ],
      },
      new Map([
        ["main", pageSnapshot("A")],
        ["pane-2", journalsSnapshot()],
      ]),
      "main"
    );

    await paneRouter("pane-2").closeTab(paneRouter("pane-2").activeId());

    expect(layoutPaneIds(layoutRoot())).toEqual(["main"]);
  });

  it("adopts the active tab into another pane preserving history, pin, and scroll", () => {
    resetPaneLayoutToSingle({
      tabs: [
        {
          history: [
            { kind: "page", name: "One", pageKind: "page" },
            { kind: "page", name: "Two", pageKind: "page" },
          ],
          pos: 1,
          pinned: true,
        },
        { history: [{ kind: "page", name: "Spare", pageKind: "page" }], pos: 0, pinned: false },
      ],
      activeIndex: 0,
    });
    const target = splitPane("main", "row")!;
    const scroller = { scrollTop: 0, scrollHeight: 1000, clientHeight: 500, isConnected: true } as HTMLElement;
    paneRouter("main").setScrollerElement(scroller);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });
    try {
      paneRouter("main").restoreScrollFor(paneRouter("main").route());
    } finally {
      vi.unstubAllGlobals();
    }
    scroller.scrollTop = 73;

    expect(moveActiveTabToPane("main", target)).toBe(true);

    const snap = paneRouter(target).snapshot();
    const adopted = snap.tabs[snap.activeIndex];
    expect(adopted).toMatchObject({
      history: [
        { kind: "page", name: "One", pageKind: "page" },
        { kind: "page", name: "Two", pageKind: "page" },
      ],
      pos: 1,
      pinned: true,
    });
    expect(snap.scrolls?.[snap.activeIndex]).toBe(73);
  });

  it("adopts an empty query route without changing its identity/source or the intended focus", () => {
    resetPaneLayoutToSingle({
      tabs: [{ history: [{ kind: "query", id: "query-empty-adopt", sourceKind: "search", source: "", presentation: "search" }], pos: 0, pinned: false }],
      activeIndex: 0,
    });
    const target = splitPane("main", "row", { focusNew: false })!;
    focusPane("main");
    expect(moveActiveTabToPane("main", target)).toBe(true);
    expect(paneRouter(target).route()).toEqual({ kind: "query", id: "query-empty-adopt", sourceKind: "search", source: "", presentation: "search" });
    expect(focusedPaneId()).toBe(target);
  });

  it("moving the last page tab out closes the emptied pane", () => {
    resetPaneLayoutToSingle(pageSnapshot("Source"));
    const target = splitPane("main", "row")!;

    expect(moveActiveTabToPane("main", target)).toBe(true);

    expect(layoutPaneIds(layoutRoot())).toEqual([target]);
    expect(focusedPaneId()).toBe(target);
  });

  it("does not move the feed pane's last journals tab", () => {
    resetPaneLayoutToSingle(journalsSnapshot());
    const target = splitPane("main", "row")!;

    expect(moveActiveTabToPane("main", target)).toBe(false);

    expect(layoutPaneIds(layoutRoot())).toEqual(["main", target]);
    expect(paneRouter("main").route()).toEqual({ kind: "journals" });
  });

  it("clears block selection when focus moves to another pane", () => {
    resetPaneLayoutToSingle(pageSnapshot("Source"));
    const target = splitPane("main", "row")!;
    focusPane("main");
    selectBlock("selected-block");

    focusPane(target);

    expect(hasSelection()).toBe(false);
  });
});

describe("openRouteInOtherPane", () => {
  it("a freshly-created pane ends with a SINGLE tab (target replaces the split duplicate)", () => {
    resetPaneLayoutToSingle(pageSnapshot("Source"));

    const target = openRouteInOtherPane({ kind: "page", name: "Dest", pageKind: "page" }, "main");

    expect(target).not.toBeNull();
    const tabs = paneRouter(target!).tabs();
    expect(tabs).toHaveLength(1);
    expect(tabs[0].history[tabs[0].pos]).toMatchObject({ kind: "page", name: "Dest" });
    // Back-history keeps the source context (the duplicated entry).
    expect(tabs[0].history.length).toBeGreaterThan(1);
    expect(focusedPaneId()).toBe("main");
  });

  it("an EXISTING other pane gets the route as a new foreground tab", () => {
    resetPaneLayoutToSingle(pageSnapshot("Source"));
    const other = splitPane("main", "row", { focusNew: false })!;
    const before = paneRouter(other).tabs().length;

    openRouteInOtherPane({ kind: "page", name: "Dest", pageKind: "page" }, "main");

    expect(paneRouter(other).tabs().length).toBe(before + 1);
  });
});

// Master 4fdb9253b (GH #285 follow-up): every focus route, including the
// session/history adapters that call setFocusedPaneId directly, reveals the pane
// it focuses; a hidden pane never becomes the logical target under a maximize.
describe("top bar pane tabs", () => {
  const leaf = (paneId: string): LayoutNode => ({ kind: "pane", paneId });
  const row = (left: LayoutNode, right: LayoutNode): LayoutNode => ({ kind: "split", dir: "row", ratio: 0.5, children: [left, right] });
  const col = (top: LayoutNode, bottom: LayoutNode): LayoutNode => ({ kind: "split", dir: "col", ratio: 0.5, children: [top, bottom] });

  it("lists the panes of one horizontal band left to right, and nothing once any pane is stacked", () => {
    expect(layoutFlatRow(leaf("A"))).toEqual(["A"]);
    expect(layoutFlatRow(row(row(leaf("A"), leaf("B")), leaf("C")))).toEqual(["A", "B", "C"]);
    expect(layoutFlatRow(col(leaf("A"), leaf("B")))).toBeNull();
    expect(layoutFlatRow(row(leaf("A"), col(leaf("B"), leaf("C"))))).toBeNull();
  });

  it("gives the top bar the tabs of a left-right split and of a maximized pane, not of stacked-below panes", () => {
    resetPaneLayoutToSingle(pageSnapshot("Main"));
    expect(topbarPaneIds()).toEqual(["main"]);
    const right = splitPane("main", "row")!;
    expect(topbarPaneIds()).toEqual(["main", right]);
    // Three panes side by side share the bar too.
    const third = splitPane(right, "row")!;
    expect(topbarPaneIds()).toEqual(["main", right, third]);
    // Maximized: only the pane on screen keeps its tabs in the bar.
    expect(togglePaneMaximize(right)).toBe(true);
    expect(topbarPaneIds()).toEqual([right]);
    expect(togglePaneMaximize(right)).toBe(true);
    expect(topbarPaneIds()).toEqual(["main", right, third]);
    // A stacked layout keeps the top pane's tab in the top bar; the pane below
  // keeps a strip of its own.
    expect(restorePaneLayout(
      col(leaf("main"), leaf("pane-9")),
      new Map([["main", pageSnapshot("Main")], ["pane-9", pageSnapshot("Below")]]),
      "main"
    )).toBe(true);
    expect(topbarPaneIds()).toEqual(["main"]);
    expect(topbarPaneStrips()).toEqual([{ paneId: "main", share: 1 }]);
  });

  it("keeps the top pane of each stacked column in the top bar with the column's width share", () => {
    restorePaneLayout(
      {
        kind: "split",
        dir: "row",
        ratio: 0.4,
        children: [
          leaf("main"),
          { kind: "split", dir: "col", ratio: 0.5, children: [leaf("pane-2"), leaf("pane-3")] },
        ],
      },
      new Map([
        ["main", pageSnapshot("Main")],
        ["pane-2", pageSnapshot("Top right")],
        ["pane-3", pageSnapshot("Bottom right")],
      ]),
      "main"
    );
    expect(topbarPaneIds()).toEqual(["main", "pane-2"]);
    const strips = topbarPaneStrips()!;
    expect(strips[0].share).toBeCloseTo(0.4);
    expect(strips[1].share).toBeCloseTo(0.6);
    expect(strips.map((strip) => strip.paneId)).not.toContain("pane-3");

    // A horizontal band inside the top of a stacked layout also shows in the bar.
    restorePaneLayout(
      {
        kind: "split",
        dir: "col",
        ratio: 0.4,
        children: [
          { kind: "split", dir: "row", ratio: 0.25, children: [leaf("main"), leaf("pane-2")] },
          leaf("pane-3"),
        ],
      },
      new Map([
        ["main", pageSnapshot("Top left")],
        ["pane-2", pageSnapshot("Top right")],
        ["pane-3", pageSnapshot("Bottom")],
      ]),
      "main"
    );
    expect(topbarPaneIds()).toEqual(["main", "pane-2"]);
    expect(topbarPaneStrips()!.map((strip) => strip.share)).toEqual([0.25, 0.75]);
  });

  it("weights top-bar strips by the pane widths, including nested and dragged splits", () => {
    restorePaneLayout(
      {
        kind: "split",
        dir: "row",
        ratio: 0.7,
        children: [
          leaf("main"),
          { kind: "split", dir: "row", ratio: 0.5, children: [leaf("pane-2"), leaf("pane-3")] },
        ],
      },
      new Map([
        ["main", pageSnapshot("Main")],
        ["pane-2", pageSnapshot("Second")],
        ["pane-3", pageSnapshot("Third")],
      ]),
      "main"
    );
    const strips = topbarPaneStrips()!;
    expect(strips.map((strip) => strip.paneId)).toEqual(["main", "pane-2", "pane-3"]);
    expect(strips[0].share).toBeCloseTo(0.7);
    expect(strips[1].share).toBeCloseTo(0.15);
    expect(strips[2].share).toBeCloseTo(0.15);
    expect(strips.reduce((sum, strip) => sum + strip.share, 0)).toBeCloseTo(1);

    // Dragging the outer divider updates the shares immediately.
    setSplitRatio([], 0.4);
    const dragged = topbarPaneStrips()!;
    expect(dragged[0].share).toBeCloseTo(0.4);
    expect(dragged[1].share).toBeCloseTo(0.3);
    expect(dragged[2].share).toBeCloseTo(0.3);

    // Maximized: the one visible pane takes the whole bar.
    togglePaneMaximize("main");
    expect(topbarPaneStrips()).toEqual([{ paneId: "main", share: 1 }]);
  });
});

describe("independent top/bottom splits in aligned pane grids", () => {
  const leaf = (paneId: string): LayoutNode => ({ kind: "pane", paneId });
  const grid = (rowRatio = 0.35, bottomRowRatio = rowRatio): LayoutNode => ({
    kind: "split",
    dir: "col",
    ratio: 0.4,
    children: [
      { kind: "split", dir: "row", ratio: rowRatio, children: [leaf("main"), leaf("pane-2")] },
      { kind: "split", dir: "row", ratio: bottomRowRatio, children: [leaf("pane-3"), leaf("pane-4")] },
    ],
  });
  const snapshots = () => new Map([
    ["main", pageSnapshot("Top left")],
    ["pane-2", pageSnapshot("Top right")],
    ["pane-3", pageSnapshot("Bottom left")],
    ["pane-4", pageSnapshot("Bottom right")],
  ]);

  it("splits an aligned two-row grid into columns and resizes only the grabbed column", () => {
    expect(restorePaneLayout(grid(), snapshots(), "main")).toBe(true);
    const leftPath = detachAlignedColumn([], 0.2);
    expect(leftPath).toEqual([0]);
    expect(layoutRoot()).toEqual({
      kind: "split",
      dir: "row",
      ratio: 0.35,
      children: [
        { kind: "split", dir: "col", ratio: 0.4, children: [leaf("main"), leaf("pane-3")] },
        { kind: "split", dir: "col", ratio: 0.4, children: [leaf("pane-2"), leaf("pane-4")] },
      ],
    });
    setSplitRatio(leftPath!, 0.7);
    const root = layoutRoot() as Extract<LayoutNode, { kind: "split" }>;
    expect(root.children[0]).toMatchObject({ dir: "col", ratio: 0.7 });
    expect(root.children[1]).toMatchObject({ dir: "col", ratio: 0.4 });
  });

  it("picks the right column when the seam is grabbed on its side", () => {
    expect(restorePaneLayout(grid(), snapshots(), "main")).toBe(true);
    expect(detachAlignedColumn([], 0.8)).toEqual([1]);
    setSplitRatio([1], 0.6);
    const root = layoutRoot() as Extract<LayoutNode, { kind: "split" }>;
    expect(root.children[0]).toMatchObject({ dir: "col", ratio: 0.4 });
    expect(root.children[1]).toMatchObject({ dir: "col", ratio: 0.6 });
  });

  it("leaves non-aligned rows on their shared horizontal split", () => {
    const original = grid(0.35, 0.5);
    expect(restorePaneLayout(original, snapshots(), "main")).toBe(true);
    expect(detachAlignedColumn([], 0.2)).toBeNull();
    expect(layoutRoot()).toEqual(original);
  });
});

describe("independent left/right splits in aligned pane grids", () => {
  const leaf = (paneId: string): LayoutNode => ({ kind: "pane", paneId });
  const columnGrid = (topRatio = 0.35, rightTopRatio = topRatio): LayoutNode => ({
    kind: "split",
    dir: "row",
    ratio: 0.4,
    children: [
      { kind: "split", dir: "col", ratio: topRatio, children: [leaf("main"), leaf("pane-3")] },
      { kind: "split", dir: "col", ratio: rightTopRatio, children: [leaf("pane-2"), leaf("pane-4")] },
    ],
  });
  const snapshots = () => new Map([
    ["main", pageSnapshot("Top left")],
    ["pane-2", pageSnapshot("Top right")],
    ["pane-3", pageSnapshot("Bottom left")],
    ["pane-4", pageSnapshot("Bottom right")],
  ]);

  it("splits an aligned two-column grid into rows and resizes only the grabbed row", () => {
    expect(restorePaneLayout(columnGrid(), snapshots(), "main")).toBe(true);
    const topPath = detachAlignedRow([], 0.2);
    expect(topPath).toEqual([0]);
    expect(layoutRoot()).toEqual({
      kind: "split",
      dir: "col",
      ratio: 0.35,
      children: [
        { kind: "split", dir: "row", ratio: 0.4, children: [leaf("main"), leaf("pane-2")] },
        { kind: "split", dir: "row", ratio: 0.4, children: [leaf("pane-3"), leaf("pane-4")] },
      ],
    });
    setSplitRatio(topPath!, 0.7);
    const root = layoutRoot() as Extract<LayoutNode, { kind: "split" }>;
    expect(root.children[0]).toMatchObject({ dir: "row", ratio: 0.7 });
    expect(root.children[1]).toMatchObject({ dir: "row", ratio: 0.4 });
  });

  it("picks the bottom row when the vertical seam is grabbed there", () => {
    expect(restorePaneLayout(columnGrid(), snapshots(), "main")).toBe(true);
    expect(detachAlignedRow([], 0.8)).toEqual([1]);
    setSplitRatio([1], 0.6);
    const root = layoutRoot() as Extract<LayoutNode, { kind: "split" }>;
    expect(root.children[0]).toMatchObject({ dir: "row", ratio: 0.4 });
    expect(root.children[1]).toMatchObject({ dir: "row", ratio: 0.6 });
  });

  it("leaves non-aligned columns on their shared vertical split", () => {
    const original = columnGrid(0.35, 0.5);
    expect(restorePaneLayout(original, snapshots(), "main")).toBe(true);
    expect(detachAlignedRow([], 0.2)).toBeNull();
    expect(layoutRoot()).toEqual(original);
  });
});

describe("magnetic snapping between parallel pane dividers", () => {
  const leaf = (paneId: string): LayoutNode => ({ kind: "pane", paneId });
  const snapshots = () => new Map([
    ["main", pageSnapshot("Top left")],
    ["pane-2", pageSnapshot("Top right")],
    ["pane-3", pageSnapshot("Bottom left")],
    ["pane-4", pageSnapshot("Bottom right")],
  ]);
  const columnsGrid = (leftRatio: number, rightRatio: number): LayoutNode => ({
    kind: "split",
    dir: "row",
    ratio: 0.5,
    children: [
      { kind: "split", dir: "col", ratio: leftRatio, children: [leaf("main"), leaf("pane-3")] },
      { kind: "split", dir: "col", ratio: rightRatio, children: [leaf("pane-2"), leaf("pane-4")] },
    ],
  });

  it("snaps horizontally split columns when their dividers are within 2px by default", () => {
    expect(restorePaneLayout(columnsGrid(0.4, 0.4), snapshots(), "main")).toBe(true);
    const height = 600;
    // Exactly 2px away → snapped into alignment with the right column's 0.4.
    expect(snapSplitRatio([0], 0.4 + 2 / height, "col", height)).toBeCloseTo(0.4, 10);
    // Inverse drag from the other column snaps to the left column's 0.4.
    expect(snapSplitRatio([1], 0.4 - 2 / height, "col", height)).toBeCloseTo(0.4, 10);
    // Just over 2px away → untouched, leaving the dividers slightly apart.
    const further = 0.4 + 2.01 / height;
    expect(snapSplitRatio([0], further, "col", height)).toBeCloseTo(further, 10);
  });

  it("snaps horizontally split columns at a configurable snap distance", () => {
    expect(restorePaneLayout(columnsGrid(0.4, 0.4), snapshots(), "main")).toBe(true);
    const height = 600;
    try {
      resetPaneSnapSettingForTests(4);
      expect(snapSplitRatio([0], 0.4 + 3.5 / height, "col", height)).toBeCloseTo(0.4, 10);
      expect(snapSplitRatio([0], 0.4 + 4.5 / height, "col", height)).toBeCloseTo(0.4 + 4.5 / height, 10);
      resetPaneSnapSettingForTests(0);
      const moved = 0.4 + 0.5 / height;
      expect(snapSplitRatio([0], moved, "col", height)).toBeCloseTo(moved, 10);
      // An explicit override wins over the stored preference.
      expect(snapSplitRatio([0], 0.4 + 5 / height, "col", height, "main", 6)).toBeCloseTo(0.4, 10);
    } finally {
      resetPaneSnapSettingForTests();
    }
  });

  it("aligns slightly off aligned parallel dividers exactly on the first drag", () => {
    expect(restorePaneLayout(
      {
        kind: "split",
        dir: "row",
        ratio: 0.5,
        children: [
          { kind: "split", dir: "col", ratio: 0.4, children: [{ kind: "pane", paneId: "main" }, { kind: "pane", paneId: "pane-2" }] },
          { kind: "split", dir: "col", ratio: 0.4 + 0.3 / 600, children: [{ kind: "pane", paneId: "pane-3" }, { kind: "pane", paneId: "pane-4" }] },
        ],
      },
      snapshots(),
      "main"
    )).toBe(true);
    const plan = beginSplitDrag([0], "col", 600)!;
    expect(plan.seams).toHaveLength(2);
    applySplitDrag(plan, 0.5, 600);
    const root = layoutRoot() as Extract<LayoutNode, { kind: "split" }>;
    expect(root.children[0]).toMatchObject({ kind: "split", dir: "col", ratio: 0.5 });
    expect(root.children[1]).toMatchObject({ kind: "split", dir: "col", ratio: 0.5 });
  });

  it("drags aligned parallel dividers together unless the drag is detached", () => {
    expect(restorePaneLayout(columnsGrid(0.4, 0.4), snapshots(), "main")).toBe(true);
    const height = 600;
    const group = beginSplitDrag([0], "col", height)!;
    expect(group.seams).toHaveLength(2);
    applySplitDrag(group, 0.5, height);
    expect(layoutRoot()).toMatchObject({
      kind: "split",
      dir: "row",
      children: [
        { kind: "split", dir: "col", ratio: 0.5 },
        { kind: "split", dir: "col", ratio: 0.5 },
      ],
    });

    // Alt-style single drag moves only the grabbed column's divider.
    const single = beginSplitDrag([0], "col", height, "main", false)!;
    expect(single.seams).toHaveLength(1);
    applySplitDrag(single, 0.3, height);
    expect(layoutRoot()).toMatchObject({
      kind: "split",
      dir: "row",
      children: [
        { kind: "split", dir: "col", ratio: 0.3 },
        { kind: "split", dir: "col", ratio: 0.5 },
      ],
    });
  });

  it("snaps vertically split rows within 2px and ignores non-adjacent lines", () => {
    const rows: LayoutNode = {
      kind: "split",
      dir: "col",
      ratio: 0.5,
      children: [
        { kind: "split", dir: "row", ratio: 0.35, children: [leaf("main"), leaf("pane-2")] },
        { kind: "split", dir: "row", ratio: 0.35, children: [leaf("pane-3"), leaf("pane-4")] },
      ],
    };
    expect(restorePaneLayout(rows, snapshots(), "main")).toBe(true);
    const width = 800;
    expect(snapSplitRatio([0], 0.35 + 2 / width, "row", width)).toBeCloseTo(0.35, 10);
    const further = 0.35 + 2.01 / width;
    expect(snapSplitRatio([0], further, "row", width)).toBeCloseTo(further, 10);

    // A third column only touching the middle column does not attract the left one.
    const three: LayoutNode = {
      kind: "split",
      dir: "row",
      ratio: 0.33,
      children: [
        { kind: "split", dir: "col", ratio: 0.4, children: [leaf("main"), leaf("pane-3")] },
        {
          kind: "split",
          dir: "row",
          ratio: 0.5,
          children: [
            { kind: "split", dir: "col", ratio: 0.5, children: [leaf("pane-2"), leaf("pane-4")] },
            { kind: "split", dir: "col", ratio: 0.4, children: [leaf("pane-5"), leaf("pane-6")] },
          ],
        },
      ],
    };
    expect(restorePaneLayout(three, new Map([
      ...snapshots(),
      ["pane-5", pageSnapshot("Far top")],
      ["pane-6", pageSnapshot("Far bottom")],
    ]), "main")).toBe(true);
    const moved = 0.4 + 0.5 / 600;
    expect(snapSplitRatio([0], moved, "col", 600)).toBeCloseTo(moved, 10);
  });
});

describe("pane maximize at the focus-state boundary", () => {
  it("restores the full layout when a hidden pane is focused through setFocusedPaneId", () => {
    resetPaneLayoutToSingle(pageSnapshot("Source"));
    const right = splitPane("main", "row")!;
    focusPane("main");
    expect(togglePaneMaximize("main")).toBe(true);
    expect(visibleLayoutNode()).toEqual({ kind: "pane", paneId: "main" });

    setFocusedPaneId(right);

    expect(visibleLayoutNode()).toEqual(layoutRoot());
    expect(focusedPaneId()).toBe(right);
  });
});
