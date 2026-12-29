import { afterEach, describe, expect, it, vi } from "vitest";
import type { LayoutNode } from "./panes";
import type { PaneSnapshot } from "./router";

// The main window's top bar carries the tab strips of panes that sit side by
// side in one band: its room between the controls splits evenly between them,
// with no strip above the panes. Stacked layouts keep a strip per pane.
async function load(narrow = false) {
  vi.resetModules();
  globalThis.__TINE_PLATFORM__ = "desktop";
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: narrow && query === "(max-width: 639px)",
    addEventListener: () => {}, removeEventListener: () => {},
  }));
  const { initParser } = await import("./render/parse");
  await initParser();
  const panes = await import("./panes");
  return panes;
}

async function mountApp() {
  const { render } = await import("solid-js/web");
  const { App } = await import("./App");
  const { cm6EditorEnabled } = await import("./editor/cm6Setting");
  if (cm6EditorEnabled()) await (await import("./components/EditorGate")).preloadCm6Editor();
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <App />, host);
  return { host, dispose };
}

const pageSnapshot = (name: string): PaneSnapshot => ({
  tabs: [{ history: [{ kind: "page", name, pageKind: "page" }], pos: 0, pinned: false }],
  activeIndex: 0,
});

const leaf = (paneId: string): LayoutNode => ({ kind: "pane", paneId });
const row = (left: LayoutNode, right: LayoutNode): LayoutNode => ({ kind: "split", dir: "row", ratio: 0.5, children: [left, right] });
const col = (top: LayoutNode, bottom: LayoutNode): LayoutNode => ({ kind: "split", dir: "col", ratio: 0.5, children: [top, bottom] });

describe("top bar tabs for panes side by side", { timeout: 60_000 }, () => {
  afterEach(() => {
    delete globalThis.__TINE_PLATFORM__;
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("divides the top bar between the strips of left-right panes in proportion to their pane widths and leaves stacked panes their own strip", async () => {
    const panes = await load();
    const { host, dispose } = await mountApp();
    try {
      // Single pane: one strip in the top bar, unchanged.
      expect(host.querySelectorAll("header.topbar .topbar-tabs > .tab-bar")).toHaveLength(1);
      expect(host.querySelectorAll(".pane-tab-bar")).toHaveLength(0);

      const pair = new Map([["main", pageSnapshot("Left")], ["pane-2", pageSnapshot("Right")]]);
      panes.restorePaneLayout(row(leaf("main"), leaf("pane-2")), pair, "main");
      const strips = () => [...host.querySelectorAll<HTMLElement>("header.topbar .topbar-tabs > .tab-bar")];
      expect(strips()).toHaveLength(2);
      expect(strips().map((strip) => strip.dataset.tabStripPaneId)).toEqual(["main", "pane-2"]);
      expect(strips().map((strip) => strip.querySelector(".tab-title")?.textContent)).toEqual(["Left", "Right"]);
      // The strips split the bar in proportion to the pane widths below.
      expect(strips().map((strip) => strip.style.flexGrow)).toEqual(["0.5", "0.5"]);
      panes.setSplitRatio([], 0.25);
      expect(strips().map((strip) => strip.style.flexGrow)).toEqual(["0.25", "0.75"]);
      panes.setSplitRatio([], 0.5);
      // No strips under the top bar for these panes.
      expect(host.querySelectorAll(".pane-tab-bar")).toHaveLength(0);
      // The focused pane's strip is underlined, and following focus moves the underline.
      expect(strips()[0].classList.contains("pane-tab-focused")).toBe(true);
      expect(strips()[1].classList.contains("pane-tab-focused")).toBe(false);
      panes.focusPane("pane-2");
      expect(strips()[0].classList.contains("pane-tab-focused")).toBe(false);
      expect(strips()[1].classList.contains("pane-tab-focused")).toBe(true);

      // Clicking a top-bar tab focuses its pane, including an already-active tab.
      panes.focusPane("main");
      strips()[1].querySelector<HTMLElement>(".tab")!.click();
      expect(panes.focusedPaneId()).toBe("pane-2");
      expect(strips()[1].classList.contains("pane-tab-focused")).toBe(true);

      // Maximized: only the pane on screen keeps its tabs in the top bar.
      panes.togglePaneMaximize("pane-2");
      expect(strips().map((strip) => strip.dataset.tabStripPaneId)).toEqual(["pane-2"]);
      expect(host.querySelectorAll(".pane-tab-bar")).toHaveLength(0);
      panes.togglePaneMaximize("pane-2");
      expect(strips()).toHaveLength(2);

      // Stacked panes: the top pane keeps its strip in the top bar, and only the
      // pane below keeps its own strip above the pane.
      panes.restorePaneLayout(col(leaf("main"), leaf("pane-2")), pair, "main");
      expect(strips().map((strip) => strip.dataset.tabStripPaneId)).toEqual(["main"]);
      expect(strips()[0].querySelector(".tab-title")?.textContent).toBe("Left");
      expect(host.querySelector("header.topbar .topbar-spacer")).toBeNull();
      const bars = [...host.querySelectorAll<HTMLElement>(".pane-leaf > .tab-bar.pane-tab-bar")];
      expect(bars.map((bar) => bar.dataset.tabStripPaneId)).toEqual(["pane-2"]);
      expect(bars.map((bar) => bar.querySelector(".tab-title")?.textContent)).toEqual(["Right"]);

      // A mixed tree (a pane beside a stacked pair): the top-edge panes (left
      // and right-top) share the top bar, the stacked-below pane keeps its own.
      panes.restorePaneLayout(
        row(leaf("main"), col(leaf("pane-2"), leaf("pane-3"))),
        new Map([["main", pageSnapshot("Left")], ["pane-2", pageSnapshot("Right")], ["pane-3", pageSnapshot("Third")]]),
        "main"
      );
      expect(strips().map((strip) => strip.dataset.tabStripPaneId)).toEqual(["main", "pane-2"]);
      expect(strips().map((strip) => strip.querySelector(".tab-title")?.textContent)).toEqual(["Left", "Right"]);
      expect(strips().map((strip) => strip.style.flexGrow)).toEqual(["0.5", "0.5"]);
      expect(host.querySelector("header.topbar .topbar-spacer")).toBeNull();
      const mixedBars = [...host.querySelectorAll<HTMLElement>(".pane-leaf > .tab-bar.pane-tab-bar")];
      expect(mixedBars.map((bar) => bar.dataset.tabStripPaneId)).toEqual(["pane-3"]);
      expect(mixedBars.map((bar) => bar.querySelector(".tab-title")?.textContent)).toEqual(["Third"]);
    } finally { dispose(); }
  });

  it("renders the right sidebar as a full-height sibling of the main column, outside the topbar's column", async () => {
    await load();
    const ui = await import("./ui");
    const { host, dispose } = await mountApp();
    try {
      const app = host.querySelector<HTMLElement>(".app-container")!;
      const main = host.querySelector<HTMLElement>(".main-container")!;
      const header = host.querySelector<HTMLElement>("header.topbar")!;
      expect(main.contains(header)).toBe(true);
      expect(header.style.getPropertyValue("--topbar-tab-inset-end")).toBe("");
      ui.setRightSidebarOpen(true);
      const right = host.querySelector<HTMLElement>(".right-sidebar")!;
      expect(right).not.toBeNull();
      expect(right.parentElement).toBe(app);
      expect(right.previousElementSibling).toBe(main);
      expect(main.contains(right)).toBe(false);
      expect(right.closest(".content-row")).toBeNull();
      const left = host.querySelector<HTMLElement>(".left-sidebar");
      if (left) expect(left.parentElement).toBe(app);
      ui.setRightSidebarOpen(false);
    } finally { dispose(); }
  });

  it("keeps each pane's own strip when the window is too narrow for a tab strip in the top bar", async () => {
    const panes = await load(true);
    panes.restorePaneLayout(
      row(leaf("main"), leaf("pane-2")),
      new Map([["main", pageSnapshot("Left")], ["pane-2", pageSnapshot("Right")]]),
      "main"
    );
    const { host, dispose } = await mountApp();
    try {
      expect(host.querySelectorAll("header.topbar .tab-bar")).toHaveLength(0);
      expect(host.querySelector("header.topbar .topbar-spacer")).not.toBeNull();
      const bars = [...host.querySelectorAll<HTMLElement>(".pane-leaf > .tab-bar.pane-tab-bar")];
      expect(bars.map((bar) => bar.dataset.tabStripPaneId)).toEqual(["main", "pane-2"]);
      expect(bars.map((bar) => bar.querySelector(".tab-title")?.textContent)).toEqual(["Left", "Right"]);
    } finally { dispose(); }
  });
});