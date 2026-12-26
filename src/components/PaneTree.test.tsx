import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { PaneTree } from "../App";
import { focusPane, layoutRoot, paneRouter, resetPaneLayoutToSingle, restorePaneLayout, SEAM_GROUP_HOLD_MS, type LayoutNode } from "../panes";
import { setPaneSel } from "../paneSelect";
import { resetStore } from "../document";
import type { PaneSnapshot } from "../router";

const pageSnapshot = (name: string): PaneSnapshot => ({
  tabs: [{ history: [{ kind: "page", name, pageKind: "page" }], pos: 0, pinned: false }],
  activeIndex: 0,
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  setPaneSel(null);
  resetStore();
  resetPaneLayoutToSingle({
    tabs: [{ history: [{ kind: "journals" }], pos: 0, pinned: false }],
    activeIndex: 0,
  });
});

describe("PaneTree", () => {
  it("gives the lower stacked pane its own tab strip while the top pane uses the main top bar", () => {
    restorePaneLayout(
      {
        kind: "split",
        dir: "col",
        ratio: 0.5,
        children: [
          { kind: "pane", paneId: "main" },
          { kind: "pane", paneId: "pane-2" },
        ],
      },
      new Map([["main", pageSnapshot("Left")], ["pane-2", pageSnapshot("Right")]]),
      "main"
    );
    const root = document.createElement("div");
    document.body.appendChild(root);

    const dispose = render(() => <PaneTree node={layoutRoot()} path={[]} />, root);

    expect(root.querySelectorAll("[data-pane-id]")).toHaveLength(2);
    // The stacked top pane's tabs live in the main top bar; the pane below keeps its own strip.
    expect(root.querySelectorAll(".pane-tab-bar")).toHaveLength(1);
    expect(root.querySelector('[data-pane-id="main"] .pane-tab-bar')).toBeNull();
    expect(root.querySelector('[data-pane-id="pane-2"] .pane-tab-bar')).not.toBeNull();
    expect(root.querySelector('[data-pane-id="pane-2"] .tab-title')?.textContent).toContain("Right");
    dispose();
  });

  it("leaves side-by-side panes without a tab strip of their own (the top bar carries them)", () => {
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
      new Map([["main", pageSnapshot("Left")], ["pane-2", pageSnapshot("Right")]]),
      "main"
    );
    const root = document.createElement("div");
    document.body.appendChild(root);

    const dispose = render(() => <PaneTree node={layoutRoot()} path={[]} />, root);

    expect(root.querySelectorAll("[data-pane-id]")).toHaveLength(2);
    expect(root.querySelectorAll(".pane-tab-bar")).toHaveLength(0);
    dispose();
  });

  it("remounts a leaf whose paneId changes in place (frozen-router regression)", () => {
    const split = (second: string): Extract<ReturnType<typeof layoutRoot>, { kind: "split" }> => ({
      kind: "split",
      dir: "col",
      ratio: 0.5,
      children: [
        { kind: "pane", paneId: "main" },
        { kind: "pane", paneId: second },
      ],
    });
    restorePaneLayout(
      split("pane-2"),
      new Map([["main", pageSnapshot("Left")], ["pane-2", pageSnapshot("Right")]]),
      "main"
    );
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <PaneTree node={layoutRoot()} path={[]} />, root);
    expect(root.querySelector('[data-pane-id="pane-2"] .tab-title')?.textContent).toContain("Right");

    // Same tree POSITION, different pane identity: PaneLeaf must remount with
    // the new pane's router, not keep serving the old one's tabs.
    restorePaneLayout(
      split("pane-3"),
      new Map([["main", pageSnapshot("Left")], ["pane-3", pageSnapshot("Third")]]),
      "main"
    );
    expect(root.querySelector('[data-pane-id="pane-3"] .tab-title')?.textContent).toContain("Third");
    dispose();
  });

  it("short-presses and drags the shared seam of an aligned two-row grid to resize only the grabbed column", () => {
    const leaf = (paneId: string): LayoutNode => ({ kind: "pane", paneId });
    restorePaneLayout(
      {
        kind: "split",
        dir: "col",
        ratio: 0.4,
        children: [
          { kind: "split", dir: "row", ratio: 0.35, children: [leaf("main"), leaf("pane-2")] },
          { kind: "split", dir: "row", ratio: 0.35, children: [leaf("pane-3"), leaf("pane-4")] },
        ],
      },
      new Map([
        ["main", pageSnapshot("Top left")], ["pane-2", pageSnapshot("Top right")],
        ["pane-3", pageSnapshot("Bottom left")], ["pane-4", pageSnapshot("Bottom right")],
      ]),
      "main"
    );
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <PaneTree node={layoutRoot()} path={[]} />, root);
    try {
      const resizer = root.querySelector<HTMLElement>(".pane-resizer-col")!;
      resizer.parentElement!.getBoundingClientRect = () => ({
        left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON: () => ({}),
      });
      resizer.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 750, clientY: 320 }));
      expect(resizer.classList.contains("pane-resizer-active")).toBe(true);
      // Moving before the hold threshold commits to the single grabbed column.
      window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 750, clientY: 480 }));
      expect(root.querySelectorAll(".pane-resizer-active")).toHaveLength(1);
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 750, clientY: 480 }));
      expect(root.querySelectorAll(".pane-resizer-active")).toHaveLength(0);
      const tree = layoutRoot() as Extract<LayoutNode, { kind: "split" }>;
      expect(tree.dir).toBe("row");
      expect(tree.children[0]).toMatchObject({ kind: "split", dir: "col", ratio: 0.4 });
      expect(tree.children[1]).toMatchObject({ kind: "split", dir: "col", ratio: 0.6 });
    } finally {
      dispose();
    }
  });

  it("holding the shared seam of an aligned two-row grid turns it blue and drags both rows together", () => {
    vi.useFakeTimers();
    const leaf = (paneId: string): LayoutNode => ({ kind: "pane", paneId });
    restorePaneLayout(
      {
        kind: "split",
        dir: "col",
        ratio: 0.4,
        children: [
          { kind: "split", dir: "row", ratio: 0.35, children: [leaf("main"), leaf("pane-2")] },
          { kind: "split", dir: "row", ratio: 0.35, children: [leaf("pane-3"), leaf("pane-4")] },
        ],
      },
      new Map([
        ["main", pageSnapshot("Top left")], ["pane-2", pageSnapshot("Top right")],
        ["pane-3", pageSnapshot("Bottom left")], ["pane-4", pageSnapshot("Bottom right")],
      ]),
      "main"
    );
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <PaneTree node={layoutRoot()} path={[]} />, root);
    try {
      const resizer = root.querySelector<HTMLElement>(".pane-resizer-col")!;
      resizer.parentElement!.getBoundingClientRect = () => ({
        left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON: () => ({}),
      });
      resizer.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 750, clientY: 320 }));
      expect(resizer.classList.contains("pane-resizer-active")).toBe(true);
      vi.advanceTimersByTime(SEAM_GROUP_HOLD_MS);
      expect(root.querySelectorAll(".pane-resizer-active")).toHaveLength(1);
      window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 750, clientY: 480 }));
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 750, clientY: 480 }));
      expect(root.querySelectorAll(".pane-resizer-active")).toHaveLength(0);
      const tree = layoutRoot() as Extract<LayoutNode, { kind: "split" }>;
      expect(tree.dir).toBe("col");
      expect(tree.ratio).toBeCloseTo(0.6, 6);
      expect(tree.children[0]).toMatchObject({ kind: "split", dir: "row", ratio: 0.35 });
      expect(tree.children[1]).toMatchObject({ kind: "split", dir: "row", ratio: 0.35 });
    } finally {
      dispose();
    }
  });

  it("turns only the grabbed parallel divider blue on press and the whole aligned line blue after a long hold", () => {
    vi.useFakeTimers();
    const leaf = (paneId: string): LayoutNode => ({ kind: "pane", paneId });
    const alignedColumns = () => restorePaneLayout(
      {
        kind: "split",
        dir: "row",
        ratio: 0.5,
        children: [
          { kind: "split", dir: "col", ratio: 0.35, children: [leaf("main"), leaf("pane-2")] },
          { kind: "split", dir: "col", ratio: 0.35, children: [leaf("pane-3"), leaf("pane-4")] },
        ],
      },
      new Map([
        ["main", pageSnapshot("Top left")], ["pane-2", pageSnapshot("Bottom left")],
        ["pane-3", pageSnapshot("Top right")], ["pane-4", pageSnapshot("Bottom right")],
      ]),
      "main"
    );
    const root = document.createElement("div");
    document.body.appendChild(root);
    let dispose = render(() => <PaneTree node={layoutRoot()} path={[]} />, root);
    const prepare = () => {
      for (const resizer of root.querySelectorAll<HTMLElement>(".pane-resizer-col")) {
        resizer.parentElement!.getBoundingClientRect = () => ({
          left: 0, top: 0, right: 500, bottom: 800, width: 500, height: 800, x: 0, y: 0, toJSON: () => ({}),
        });
      }
      return root.querySelectorAll<HTMLElement>(".pane-resizer-col");
    };
    try {
      alignedColumns();
      let resizers = prepare();
      expect(resizers).toHaveLength(2);
      // A short press only highlights the grabbed divider and only moves it.
      resizers[0].dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 250, clientY: 280 }));
      resizers = root.querySelectorAll<HTMLElement>(".pane-resizer-col");
      expect(resizers[0].classList.contains("pane-resizer-active")).toBe(true);
      expect(resizers[1].classList.contains("pane-resizer-active")).toBe(false);
      window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 250, clientY: 400 }));
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 250, clientY: 400 }));
      expect(root.querySelectorAll(".pane-resizer-active")).toHaveLength(0);
      let tree = layoutRoot() as Extract<LayoutNode, { kind: "split" }>;
      expect(tree.children[0]).toMatchObject({ kind: "split", dir: "col", ratio: 0.5 });
      expect(tree.children[1]).toMatchObject({ kind: "split", dir: "col", ratio: 0.35 });

      // Reset, then hold past the threshold: both aligned dividers turn blue and move together.
      dispose();
      resetPaneLayoutToSingle();
      alignedColumns();
      dispose = render(() => <PaneTree node={layoutRoot()} path={[]} />, root);
      resizers = prepare();
      resizers[0].dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 250, clientY: 280 }));
      resizers = root.querySelectorAll<HTMLElement>(".pane-resizer-col");
      expect(root.querySelectorAll(".pane-resizer-active")).toHaveLength(1);
      vi.advanceTimersByTime(SEAM_GROUP_HOLD_MS);
      resizers = root.querySelectorAll<HTMLElement>(".pane-resizer-col");
      expect(resizers[0].classList.contains("pane-resizer-active")).toBe(true);
      expect(resizers[1].classList.contains("pane-resizer-active")).toBe(true);
      window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 250, clientY: 400 }));
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 250, clientY: 400 }));
      expect(root.querySelectorAll(".pane-resizer-active")).toHaveLength(0);
      tree = layoutRoot() as Extract<LayoutNode, { kind: "split" }>;
      expect(tree.children[0]).toMatchObject({ kind: "split", dir: "col", ratio: 0.5 });
      expect(tree.children[1]).toMatchObject({ kind: "split", dir: "col", ratio: 0.5 });
    } finally {
      dispose();
    }
  });

  it("renders pane-select ring and seam highlight targets", () => {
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
      new Map([["main", pageSnapshot("Left")], ["pane-2", pageSnapshot("Right")]]),
      "main"
    );
    setPaneSel({ kind: "pane", paneId: "pane-2" });
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <PaneTree node={layoutRoot()} path={[]} />, root);

    expect(root.querySelector('[data-pane-id="pane-2"]')?.classList.contains("pane-selected")).toBe(true);

    setPaneSel({ kind: "seam", path: [] });
    expect(root.querySelector(".pane-resizer")?.classList.contains("pane-seam-selected")).toBe(true);
    dispose();
  });

  it("wires query source focus to the active pane and route ID without stealing same-route control focus", async () => {
    const query = (id: string, source = ""): PaneSnapshot => ({
      tabs: [{ history: [{ kind: "query", id, sourceKind: "search", source, presentation: "search" }], pos: 0, pinned: false }],
      activeIndex: 0,
    });
    const rootNode: LayoutNode = {
      kind: "split" as const, dir: "row" as const, ratio: 0.5,
      children: [{ kind: "pane" as const, paneId: "main" }, { kind: "pane" as const, paneId: "pane-2" }],
    };
    const main: PaneSnapshot = {
      tabs: [
        { history: [{ kind: "query", id: "query-main-a", sourceKind: "search", source: "", presentation: "search" }], pos: 0, pinned: false },
        { history: [{ kind: "query", id: "query-main-b", sourceKind: "search", source: "beta", presentation: "search" }], pos: 0, pinned: false },
      ], activeIndex: 0,
    };
    restorePaneLayout(rootNode, new Map([["main", main], ["pane-2", query("query-side", "alpha")]]), "pane-2");
    const host = document.createElement("div"); document.body.append(host);
    const dispose = render(() => <PaneTree node={layoutRoot()} path={[]} />, host);
    await Promise.resolve(); await Promise.resolve();
    expect(document.activeElement).toBe(host.querySelector('[data-pane-id="pane-2"] .query-workspace-source'));

    focusPane("main");
    await Promise.resolve(); await Promise.resolve();
    // `query-main-a` mounted while pane-2 owned focus. Restoring/activating
    // main must focus that already-active route without requiring a tab change.
    expect(document.activeElement).toBe(host.querySelector('[data-pane-id="main"] .query-workspace-source'));
    paneRouter("main").setActiveTab(paneRouter("main").tabs()[1].id);
    await Promise.resolve(); await Promise.resolve();
    const activeSource = host.querySelector<HTMLInputElement>('[data-pane-id="main"] .query-workspace-source')!;
    expect(activeSource.value).toBe("beta");
    expect(document.activeElement).toBe(activeSource);
    const presentation = host.querySelector<HTMLButtonElement>('[data-pane-id="main"] .query-presentations button:not(.active)')!;
    presentation.focus();
    paneRouter("main").updateActiveQuery({ source: " beta ", presentation: "table" });
    await Promise.resolve(); await Promise.resolve();
    expect(document.activeElement).toBe(presentation);
    dispose();

    restorePaneLayout(rootNode, new Map([["main", main], ["pane-2", query("query-side", "alpha")]]), "main");
    const secondHost = document.createElement("div"); document.body.append(secondHost);
    const disposeSecond = render(() => <PaneTree node={layoutRoot()} path={[]} />, secondHost);
    await Promise.resolve(); await Promise.resolve();
    expect(document.activeElement).toBe(secondHost.querySelector('[data-pane-id="main"] .query-workspace-source'));
    disposeSecond();
  });

  it("renders the solo-pane edge highlight OUTSIDE the scroller (so it doesn't scroll away)", () => {
    // Single pane (the afterEach reset leaves exactly this). Target its right
    // edge, as ArrowRight in pane-select does on a solo pane.
    setPaneSel({ kind: "pane-edge", paneId: "main", side: "right" });
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <PaneTree node={layoutRoot()} path={[]} />, root);

    const seg = root.querySelector(".pane-edge-seg");
    expect(seg).not.toBeNull();
    // Regression guard: the highlight must NOT live inside .main-content (the
    // scroll container) — there it scrolled off-screen on a tall page and the
    // arrows looked dead. It belongs to the non-scrolling shell.
    const scroller = root.querySelector(".main-content");
    expect(scroller?.contains(seg)).toBe(false);
    expect(root.querySelector(".main-content-shell")?.contains(seg)).toBe(true);
    dispose();
  });
});
