import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { PaneTree } from "../App";
import { installKeybindings } from "../keybindings";
import { focusedPaneId, layoutPaneIds, layoutRoot, paneRouter, resetPaneLayoutToSingle, restorePaneLayout } from "../panes";
import { resetStore } from "../document";
import { clearTransientLayersForTest, registerTransientLayer } from "../transientLayers";
import { tabRoute, type PaneSnapshot } from "../router";
import { WindowContext } from "../windowRealm";
import { TabBar, tabDragState } from "./TabBar";
import { resetSplitOpenSettingForTests, splitOpenDefaultTab } from "../splitOpenSetting";

const floating = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("../workspaceWindows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../workspaceWindows")>()),
  workspaceWindowsSupported: () => true,
  openRouteInFloatingWindow: floating.open,
}));

const pageSnapshot = (names: string[], activeIndex = 0): PaneSnapshot => ({
  tabs: names.map((name) => ({ history: [{ kind: "page", name, pageKind: "page" }], pos: 0, pinned: false })),
  activeIndex,
});

const journalsSnapshot = (): PaneSnapshot => ({
  tabs: [{ history: [{ kind: "journals" }], pos: 0, pinned: false }],
  activeIndex: 0,
});

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

function setRect(el: Element | null, left: number, top: number, width: number, height: number) {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => rect(left, top, width, height),
  });
}

function pointer(type: string, x: number, y: number, init: PointerEventInit = {}): PointerEvent {
  const Ctor = window.PointerEvent ?? MouseEvent;
  const event = new Ctor(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: init.button ?? 0,
    buttons: init.buttons ?? 1,
  }) as PointerEvent;
  if (init.pointerId != null && event.pointerId !== init.pointerId) {
    Object.defineProperty(event, "pointerId", { value: init.pointerId });
  }
  return event;
}

function namesForPane(paneId: string): string[] {
  return paneRouter(paneId).tabs().map((t) => {
    const r = tabRoute(t);
    return r.kind === "page" ? r.name : "Journals";
  });
}

function renderSplit(mainNames = ["A", "B"], otherNames = ["X", "Y"]) {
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
      ["main", pageSnapshot(mainNames)],
      ["pane-2", pageSnapshot(otherNames)],
    ]),
    "main"
  );
  const root = document.createElement("div");
  document.body.appendChild(root);
  // A workspace window keeps a strip above each pane (the main window's top bar
  // carries the strips of side-by-side panes), so these pane-level drag tests
  // render the tree in one.
  const dispose = render(() => <WindowContext.Provider value="ws-tab-tests"><PaneTree node={layoutRoot()} path={[]} /></WindowContext.Provider>, root);
  return { root, dispose };
}

function tab(root: ParentNode, paneId: string, index: number): HTMLElement {
  return root.querySelectorAll<HTMLElement>(`[data-pane-id="${paneId}"] .tab`)[index];
}

afterEach(() => {
  clearTransientLayersForTest();
  document.body.innerHTML = "";
  resetStore();
  resetPaneLayoutToSingle(journalsSnapshot());
  resetSplitOpenSettingForTests();
});

describe("TabBar same-page tab labels (GH #528)", () => {
  it("a zoomed tab whose block is not loaded is distinguishable from the plain tab of the same page", () => {
    restorePaneLayout(
      { kind: "pane", paneId: "main" },
      new Map([["main", {
        tabs: [
          { history: [{ kind: "page", name: "Projects", pageKind: "page" }], pos: 0, pinned: false },
          { history: [{ kind: "page", name: "Projects", pageKind: "page", block: "6f1c0000-0000-4000-8000-000000000001" }], pos: 0, pinned: false },
        ],
        activeIndex: 0,
      } as PaneSnapshot]]),
      "main"
    );
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <TabBar router={paneRouter("main")} />, root);
    const labels = Array.from(root.querySelectorAll(".tab .tab-title")).map((n) => n.textContent);
    expect(labels).toHaveLength(2);
    expect(new Set(labels).size).toBe(2);
    expect(labels[1]).toContain("Projects");
    dispose();
  });
});

describe("TabBar close control (GH #340)", () => {
  it("is a real button with its own Close tab name, not the tab's pin tooltip", () => {
    resetPaneLayoutToSingle(pageSnapshot(["A", "B"]));
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <TabBar router={paneRouter("main")} />, root);
    const first = root.querySelector<HTMLElement>(".tab")!;
    const close = first.querySelector<HTMLElement>(".tab-close")!;

    // A hover tooltip is inherited from the tab's title attribute unless the
    // close control carries an explicit one of its own.
    expect(first.title).toContain("pin");
    expect(close.tagName).toBe("BUTTON");
    expect(close.getAttribute("type")).toBe("button");
    expect(close.title).toBe("Close tab");
    expect(close.getAttribute("aria-label")).toBe("Close tab");

    close.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(namesForPane("main")).toEqual(["B"]);
    dispose();
  });
});

describe("TabBar pointer tab drag", () => {
  it("keeps plain clicks under the drag threshold as tab activation and cancels window drag on tabs", () => {
    resetPaneLayoutToSingle(pageSnapshot(["A", "B"]));
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <TabBar router={paneRouter("main")} />, root);
    const strip = root.querySelector(".tab-bar") as HTMLElement;
    const second = root.querySelectorAll<HTMLElement>(".tab")[1];

    expect(strip.hasAttribute("data-tauri-drag-region")).toBe(true);
    expect(second.hasAttribute("data-tauri-drag-region")).toBe(false);

    const down = pointer("pointerdown", 50, 10);
    second.dispatchEvent(down);
    window.dispatchEvent(pointer("pointermove", 52, 10));
    window.dispatchEvent(pointer("pointerup", 52, 10, { buttons: 0 }));
    second.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    expect(down.defaultPrevented).toBe(true);
    expect(paneRouter("main").activeId()).toBe(paneRouter("main").tabs()[1].id);
    dispose();
  });

  it("keeps the visible close control out of tab drag pointer capture", () => {
    resetPaneLayoutToSingle(pageSnapshot(["A", "B"]));
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <TabBar router={paneRouter("main")} />, root);
    const first = root.querySelector<HTMLElement>(".tab")!;
    const close = first.querySelector<HTMLElement>(".tab-close")!;
    const setPointerCapture = vi.fn();
    Object.defineProperty(first, "setPointerCapture", { configurable: true, value: setPointerCapture });

    const down = pointer("pointerdown", 95, 10, { pointerId: 174 });
    close.dispatchEvent(down);

    expect(down.defaultPrevented).toBe(false);
    expect(setPointerCapture).not.toHaveBeenCalled();
    close.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(namesForPane("main")).toEqual(["B"]);
    dispose();
  });

  it("reorders a tab within the same strip after the pointer threshold", () => {
    const { root, dispose } = renderSplit(["A", "B", "C"], ["X"]);
    const first = tab(root, "main", 0);
    const third = tab(root, "main", 2);
    setRect(third, 100, 0, 50, 24);
    const prevElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => third;

    first.dispatchEvent(pointer("pointerdown", 10, 10));
    window.dispatchEvent(pointer("pointermove", 140, 10));
    window.dispatchEvent(pointer("pointerup", 140, 10, { buttons: 0 }));

    expect(namesForPane("main")).toEqual(["B", "C", "A"]);
    document.elementFromPoint = prevElementFromPoint;
    dispose();
  });

  it.each([false, true])("GH #756: element blur preserves tab dragging, window blur cancels (%s)", (leaveWindow) => {
    const { root, dispose } = renderSplit(["A", "B", "C"], ["X"]);
    const editor = document.createElement("textarea");
    document.body.append(editor);
    editor.focus();
    const third = tab(root, "main", 2);
    setRect(third, 100, 0, 50, 24);
    const previous = document.elementFromPoint;
    document.elementFromPoint = () => third;
    try {
      tab(root, "main", 0).dispatchEvent(pointer("pointerdown", 10, 10));
      editor.blur();
      window.dispatchEvent(pointer("pointermove", 140, 10));
      if (leaveWindow) window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(pointer("pointerup", 140, 10, { buttons: 0 }));
      expect(namesForPane("main")).toEqual(leaveWindow ? ["A", "B", "C"] : ["B", "C", "A"]);
    } finally {
      document.elementFromPoint = previous;
      editor.remove();
      dispose();
    }
  });

  it("adopts a dragged tab into another strip at the hit index", () => {
    const { root, dispose } = renderSplit(["A", "B"], ["X", "Y"]);
    const dragged = tab(root, "main", 1);
    const target = tab(root, "pane-2", 0);
    setRect(target, 200, 0, 60, 24);
    const prevElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => target;

    dragged.dispatchEvent(pointer("pointerdown", 70, 10));
    window.dispatchEvent(pointer("pointermove", 205, 10));
    window.dispatchEvent(pointer("pointerup", 205, 10, { buttons: 0 }));

    expect(namesForPane("main")).toEqual(["A"]);
    expect(namesForPane("pane-2")).toEqual(["B", "X", "Y"]);
    document.elementFromPoint = prevElementFromPoint;
    dispose();
  });

  it("GH #527: dropping on the empty space of another pane's tab bar places the tab last", () => {
    const { root, dispose } = renderSplit(["A", "B"], ["X", "Y"]);
    const dragged = tab(root, "main", 0);
    const bar = root.querySelector('[data-pane-id="pane-2"] .tab-bar') as HTMLElement;
    const strip = bar.querySelector(".tab-strip-scroll") as HTMLElement;
    setRect(tab(root, "pane-2", 1), 260, 0, 60, 24);
    const prevElementFromPoint = document.elementFromPoint;
    // The pointer is far right of the last tab: it hits the strip, not any tab.
    document.elementFromPoint = () => strip;

    dragged.dispatchEvent(pointer("pointerdown", 20, 10));
    window.dispatchEvent(pointer("pointermove", 480, 10));
    window.dispatchEvent(pointer("pointerup", 480, 10, { buttons: 0 }));

    expect(namesForPane("main")).toEqual(["B"]);
    expect(namesForPane("pane-2")).toEqual(["X", "Y", "A"]);
    document.elementFromPoint = prevElementFromPoint;
    dispose();
  });

  it("GH #527: dropping on empty tab-bar space within the same pane moves the tab last", () => {
    const { root, dispose } = renderSplit(["A", "B", "C"], ["X"]);
    const dragged = tab(root, "main", 0);
    const bar = root.querySelector('[data-pane-id="main"] .tab-bar') as HTMLElement;
    const prevElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => bar;

    dragged.dispatchEvent(pointer("pointerdown", 20, 10));
    window.dispatchEvent(pointer("pointermove", 400, 10));
    window.dispatchEvent(pointer("pointerup", 400, 10, { buttons: 0 }));

    expect(namesForPane("main")).toEqual(["B", "C", "A"]);
    document.elementFromPoint = prevElementFromPoint;
    dispose();
  });

  it("drops on a pane body by appending and activating the tab in that pane", () => {
    const { root, dispose } = renderSplit(["A", "B"], ["X"]);
    const dragged = tab(root, "main", 1);
    const targetPane = root.querySelector('[data-pane-id="pane-2"]') as HTMLElement;
    const body = root.querySelector('[data-pane-id="pane-2"] .pane-main-content') as HTMLElement;
    setRect(targetPane, 100, 0, 300, 300);
    const prevElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => body;

    dragged.dispatchEvent(pointer("pointerdown", 70, 10));
    window.dispatchEvent(pointer("pointermove", 240, 140));
    window.dispatchEvent(pointer("pointerup", 240, 140, { buttons: 0 }));

    expect(namesForPane("main")).toEqual(["A"]);
    expect(namesForPane("pane-2")).toEqual(["X", "B"]);
    expect(tabRoute(paneRouter("pane-2").activeTab())).toMatchObject({ kind: "page", name: "B" });
    document.elementFromPoint = prevElementFromPoint;
    dispose();
  });

  it.each(["top", "right"] as const)("GH #499: the %s content-edge preview matches the resulting local split", (side) => {
    const { root, dispose } = renderSplit(["A", "B"], ["X"]);
    const target = root.querySelector('[data-pane-id="pane-2"]')!;
    const body = target.querySelector(".pane-main-content")!;
    setRect(target, 300, 0, 300, 300);
    setRect(target.querySelector(".tab-bar"), 300, 0, 300, 32);
    const previous = document.elementFromPoint;
    document.elementFromPoint = () => body;
    try {
      const [x, y] = side === "top" ? [450, 80] : [550, 150];
      tab(root, "main", 1).dispatchEvent(pointer("pointerdown", 70, 10));
      window.dispatchEvent(pointer("pointermove", x, y));
      expect(target.querySelector(`.pane-tab-split-preview-${side}`)).not.toBeNull();
      window.dispatchEvent(pointer("pointerup", x, y, { buttons: 0 }));
      const created = layoutPaneIds().find((id) => id !== "main" && id !== "pane-2")!;
      expect(namesForPane(created)).toEqual(["B"]);
      expect(namesForPane("pane-2")).toEqual(["X"]);
      expect(layoutRoot()).toMatchObject({ kind: "split", dir: "row", children: [
        { kind: "pane", paneId: "main" },
        { kind: "split", dir: side === "top" ? "col" : "row", children: side === "top"
          ? [{ kind: "pane", paneId: created }, { kind: "pane", paneId: "pane-2" }]
          : [{ kind: "pane", paneId: "pane-2" }, { kind: "pane", paneId: created }] },
      ] });
    } finally {
      document.elementFromPoint = previous;
      dispose();
    }
  });

  it("drops on a seam by creating a split and moving the tab into the new pane", () => {
    const { root, dispose } = renderSplit(["A", "B"], ["X"]);
    const dragged = tab(root, "main", 1);
    const seam = root.querySelector(".pane-resizer") as HTMLElement;
    setRect(seam, 100, 0, 6, 300);
    const prevElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => seam;

    dragged.dispatchEvent(pointer("pointerdown", 70, 10));
    window.dispatchEvent(pointer("pointermove", 102, 140));
    window.dispatchEvent(pointer("pointerup", 102, 140, { buttons: 0 }));

    const created = layoutPaneIds().find((id) => id !== "main" && id !== "pane-2")!;
    expect(created).toBeTruthy();
    expect(namesForPane("main")).toEqual(["A"]);
    expect(namesForPane(created)).toEqual(["B"]);
    document.elementFromPoint = prevElementFromPoint;
    dispose();
  });

  it("the shared dispatcher gives an armed tab drag one Escape before a lower layer", () => {
    const { root, dispose } = renderSplit(["A", "B", "C"], ["X"]);
    const uninstall = installKeybindings();
    let lowerDismissals = 0;
    const lowerRoot = document.createElement("button");
    document.body.append(lowerRoot);
    const unregisterLower = registerTransientLayer({
      id: "tab-drag-lower",
      root: () => lowerRoot,
      dismiss: () => { lowerDismissals += 1; return true; },
    });
    const first = tab(root, "main", 0);
    const third = tab(root, "main", 2);
    setRect(third, 100, 0, 50, 24);
    const prevElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => third;

    first.dispatchEvent(pointer("pointerdown", 10, 10));
    window.dispatchEvent(pointer("pointermove", 140, 10));
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    first.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(lowerDismissals).toBe(0);
    expect(tabDragState()).toBeNull();
    window.dispatchEvent(pointer("pointerup", 140, 10, { buttons: 0 }));

    expect(namesForPane("main")).toEqual(["A", "B", "C"]);
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(lowerDismissals).toBe(1);
    document.elementFromPoint = prevElementFromPoint;
    unregisterLower();
    uninstall();
    dispose();
  });

  it.each([
    ["composing", { composing: true, keyCode: undefined }],
    ["keyCode 229", { composing: false, keyCode: 229 }],
  ] as const)("keeps an armed tab drag active for %s Escape", (_name, variant) => {
    const { root, dispose } = renderSplit(["A", "B", "C"], ["X"]);
    const uninstall = installKeybindings();
    const first = tab(root, "main", 0);
    const third = tab(root, "main", 2);
    setRect(third, 100, 0, 50, 24);
    const prevElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => third;

    first.dispatchEvent(pointer("pointerdown", 10, 10));
    window.dispatchEvent(pointer("pointermove", 140, 10));
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    if (variant.composing) Object.defineProperty(event, "isComposing", { value: true });
    if (variant.keyCode != null) Object.defineProperty(event, "keyCode", { value: variant.keyCode });
    first.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(tabDragState()).not.toBeNull();

    first.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(tabDragState()).toBeNull();
    document.elementFromPoint = prevElementFromPoint;
    uninstall();
    dispose();
  });

  it("makes replacement generation-safe so a retired pointer release cannot finish the newer strip drag", () => {
    const { root, dispose } = renderSplit(["A", "B", "C"], ["X", "Y"]);
    const uninstall = installKeybindings();
    const first = tab(root, "main", 0);
    const second = tab(root, "pane-2", 0);
    const target = tab(root, "main", 2);
    const prevElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => target;

    first.dispatchEvent(pointer("pointerdown", 10, 10, { pointerId: 11 }));
    window.dispatchEvent(pointer("pointermove", 140, 10, { pointerId: 11 }));
    expect(tabDragState()?.paneId).toBe("main");

    second.dispatchEvent(pointer("pointerdown", 210, 10, { pointerId: 22 }));
    window.dispatchEvent(pointer("pointermove", 140, 10, { pointerId: 22 }));
    expect(tabDragState()?.paneId).toBe("pane-2");

    window.dispatchEvent(pointer("pointerup", 140, 10, { pointerId: 11, buttons: 0 }));
    expect(tabDragState()?.paneId).toBe("pane-2");
    second.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    window.dispatchEvent(pointer("pointerup", 140, 10, { pointerId: 22, buttons: 0 }));
    expect(tabDragState()).toBeNull();
    expect(namesForPane("main")).toEqual(["A", "B", "C"]);
    expect(namesForPane("pane-2")).toEqual(["X", "Y"]);

    document.elementFromPoint = prevElementFromPoint;
    uninstall();
    dispose();
  });
});

describe("TabBar close control on a split pane's only tab (GH #207)", () => {
  it("shows the ✕ on a lone non-feed tab of a split pane and closes the pane directly", () => {
    const { dispose } = renderSplit(["A", "B"], ["Solo"]);
    const paneIdsBefore = layoutPaneIds();
    expect(paneIdsBefore).toEqual(["main", "pane-2"]);

    const solo = tab(document.body, "pane-2", 0);
    const close = solo.querySelector<HTMLElement>(".tab-close");
    expect(close).not.toBeNull(); // the pane/tab must be closable directly

    close!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(layoutPaneIds()).toEqual(["main"]);

    // Cleanup: dispose the render like the other tests, so no page under it
    // outlives the test environment.
    dispose();
    document.body.innerHTML = "";
  });

  it("hides the ✕ on the main window's last tab but offers it on a split pane's lone feed tab", () => {
    // Single-pane window: the one tab (journals feed) has nothing to close into.
    resetPaneLayoutToSingle(journalsSnapshot());
    const root = document.createElement("div");
    document.body.appendChild(root);
    let dispose = render(() => <TabBar router={paneRouter("main")} />, root);
    expect(root.querySelector<HTMLElement>(".tab-close")).toBeNull();
    dispose();

    // Split where THIS pane's only tab is the journals feed: closing it closes
    // the pane (the main window still keeps the other pane).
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
        ["main", pageSnapshot(["A"])],
        ["pane-2", journalsSnapshot()],
      ]),
      "main"
    );
    dispose = render(() => <TabBar router={paneRouter("pane-2")} paneStrip />, root);
    const close = root.querySelector<HTMLElement>(".tab-close");
    expect(close).not.toBeNull();
    close!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(layoutPaneIds()).toEqual(["main"]);
    dispose();

    // …and a multi-tab feed pane still closes each of its tabs individually.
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
        ["main", pageSnapshot(["A"])],
        ["pane-2", pageSnapshot(["X", "Y"])],
      ]),
      "main"
    );
    dispose = render(() => <TabBar router={paneRouter("pane-2")} paneStrip />, root);
    expect(root.querySelectorAll<HTMLElement>(".tab-close")).toHaveLength(2);
    dispose();
  });
});

describe("TabBar overflow overview", () => {
  it("keeps readable tabs scrollable and exposes every tab through an accessible overview", async () => {
    const callbacks: ResizeObserverCallback[] = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) { callbacks.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    resetPaneLayoutToSingle(pageSnapshot([
      "First readable page title",
      "Second readable page title",
      "Third readable page title",
      "Fourth readable page title",
      "Fifth readable page title",
      "Sixth readable page title",
    ]));
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <TabBar router={paneRouter("main")} />, root);
    try {
      const strip = root.querySelector<HTMLElement>(".tab-strip-scroll");
      expect(strip).not.toBeNull();
      Object.defineProperties(strip!, {
        clientWidth: { configurable: true, value: 240 },
        scrollWidth: { configurable: true, value: 900 },
      });
      root.querySelectorAll<HTMLElement>(".tab").forEach((element, index) => {
        Object.defineProperties(element, {
          offsetLeft: { configurable: true, value: index * 150 },
          offsetWidth: { configurable: true, value: 145 },
        });
      });
      callbacks.forEach((callback) => callback([], {} as ResizeObserver));
      await Promise.resolve();

      const trigger = root.querySelector<HTMLButtonElement>("[data-tab-overview-trigger]");
      expect(trigger).not.toBeNull();
      expect(trigger!.getAttribute("aria-expanded")).toBe("false");
      trigger!.click();
      const rows = document.querySelectorAll<HTMLElement>("[data-tab-overview-row]");
      expect(rows).toHaveLength(6);
      expect(rows[5].textContent).toContain("Sixth readable page title");
      expect(rows[0].getAttribute("aria-selected")).toBe("true");

      rows[5].click();
      expect(tabRoute(paneRouter("main").activeTab())).toMatchObject({ name: "Sixth readable page title" });
      expect(document.querySelector("[role=listbox]")).toBeNull();
      await Promise.resolve();
      expect(strip!.scrollLeft).toBeGreaterThan(0);

      trigger!.click();
      const list = document.querySelector<HTMLElement>("[role=listbox]")!;
      const firstRow = list.querySelector<HTMLElement>("[data-tab-overview-row]")!;
      firstRow.focus();
      list.dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowDown",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }));
      expect(namesForPane("main").slice(0, 2)).toEqual([
        "Second readable page title",
        "First readable page title",
      ]);

      const reorderedRows = [...list.querySelectorAll<HTMLElement>("[data-tab-overview-row]")];
      const draggedRow = reorderedRows.find((row) => row.textContent?.includes("First readable page title"))!;
      const targetRow = reorderedRows.find((row) => row.textContent?.includes("Third readable page title"))!;
      const handle = draggedRow.querySelector<HTMLElement>(".tab-overview-drag-handle")!;
      expect(handle.getAttribute("aria-label")).toContain("First readable page title");
      setRect(targetRow, 0, 100, 300, 32);
      const previousElementFromPoint = document.elementFromPoint;
      document.elementFromPoint = () => targetRow;
      handle.dispatchEvent(pointer("pointerdown", 10, 10));
      window.dispatchEvent(pointer("pointermove", 10, 130));
      window.dispatchEvent(pointer("pointerup", 10, 130, { buttons: 0 }));
      document.elementFromPoint = previousElementFromPoint;
      expect(namesForPane("main").slice(0, 3)).toEqual([
        "Second readable page title",
        "Third readable page title",
        "First readable page title",
      ]);

      const uninstall = installKeybindings();
      try {
        list.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        expect(document.querySelector("[role=listbox]")).toBeNull();
      } finally {
        uninstall();
      }
      trigger!.click();
      const reopenedList = document.querySelector<HTMLElement>("[role=listbox]")!;
      expect([...reopenedList.querySelectorAll<HTMLElement>("[data-tab-overview-row]")]
        .slice(0, 3).map((row) => row.textContent)).toEqual([
          expect.stringContaining("Second readable page title"),
          expect.stringContaining("Third readable page title"),
          expect.stringContaining("First readable page title"),
        ]);
      reopenedList.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(document.querySelectorAll("[data-tab-overview-row]")[5]);
      reopenedList.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
      await vi.waitFor(() => expect(paneRouter("main").tabs()).toHaveLength(5));
    } finally {
      dispose();
      globalThis.ResizeObserver = OriginalResizeObserver;
    }
  });

  it("shows overflow controls only in the pane whose strip actually overflows", async () => {
    const callbacks: ResizeObserverCallback[] = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) { callbacks.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    const { root, dispose } = renderSplit(["A", "B", "C", "D", "E"], ["X", "Y"]);
    try {
      const strips = root.querySelectorAll<HTMLElement>(".tab-strip-scroll");
      expect(strips).toHaveLength(2);
      Object.defineProperties(strips[0], {
        clientWidth: { configurable: true, value: 220 },
        scrollWidth: { configurable: true, value: 700 },
      });
      Object.defineProperties(strips[1], {
        clientWidth: { configurable: true, value: 320 },
        scrollWidth: { configurable: true, value: 250 },
      });
      callbacks.forEach((callback) => callback([], {} as ResizeObserver));
      await Promise.resolve();

      expect(root.querySelectorAll('[data-pane-id="main"] [data-tab-overview-trigger]')).toHaveLength(1);
      expect(root.querySelectorAll('[data-pane-id="pane-2"] [data-tab-overview-trigger]')).toHaveLength(0);
    } finally {
      dispose();
      globalThis.ResizeObserver = OriginalResizeObserver;
    }
  });

  it("keeps overview reordering pane-local and constrained by the pinned partition", async () => {
    const callbacks: ResizeObserverCallback[] = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) { callbacks.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    const { root, dispose } = renderSplit(["A", "B", "C"], ["X", "Y"]);
    try {
      const main = paneRouter("main");
      const activeId = main.activeId();
      main.togglePin(activeId);
      const strip = root.querySelector<HTMLElement>('[data-pane-id="main"] .tab-strip-scroll')!;
      Object.defineProperties(strip, {
        clientWidth: { configurable: true, value: 160 },
        scrollWidth: { configurable: true, value: 500 },
      });
      callbacks.forEach((callback) => callback([], {} as ResizeObserver));
      await Promise.resolve();

      root.querySelector<HTMLButtonElement>('[data-pane-id="main"] [data-tab-overview-trigger]')!.click();
      const list = document.querySelector<HTMLElement>("[role=listbox]")!;
      const rows = [...list.querySelectorAll<HTMLElement>("[data-tab-overview-row]")];
      rows[0].focus();
      rows[0].dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowDown", altKey: true, bubbles: true, cancelable: true,
      }));
      expect(namesForPane("main")).toEqual(["A", "B", "C"]);
      expect(main.tabs()[0].pinned).toBe(true);
      expect(main.activeId()).toBe(activeId);

      rows[1].focus();
      rows[1].dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowDown", altKey: true, bubbles: true, cancelable: true,
      }));
      expect(namesForPane("main")).toEqual(["A", "C", "B"]);
      expect(namesForPane("pane-2")).toEqual(["X", "Y"]);
      expect(main.activeId()).toBe(activeId);
    } finally {
      dispose();
      globalThis.ResizeObserver = OriginalResizeObserver;
    }
  });

  it("offers Open in floating window from a tab's context menu and opens that tab's route", async () => {
    resetPaneLayoutToSingle(pageSnapshot(["A", "B"]));
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <TabBar router={paneRouter("main")} />, root);
    try {
      const second = root.querySelectorAll<HTMLElement>(".tab")[1];
      const contextmenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 20 });
      second.dispatchEvent(contextmenu);
      expect(contextmenu.defaultPrevented).toBe(true);
      await vi.waitFor(() => expect(document.querySelector(".tab-context-menu")).toBeTruthy());
      const item = document.querySelector<HTMLButtonElement>('[data-tab-menu-action="floating"]')!;
      expect(item.textContent).toBe("Open in floating window");
      item.click();
      expect(floating.open).toHaveBeenCalledWith({ kind: "page", name: "B", pageKind: "page" });
      expect(document.querySelector(".tab-context-menu")).toBeNull();
    } finally {
      dispose();
      vi.clearAllMocks();
    }
  });
});

describe("TabBar tab context menu actions", () => {
  async function openMenuOn(root: HTMLElement, index: number): Promise<void> {
    const tabEl = root.querySelectorAll<HTMLElement>(".tab")[index]!;
    tabEl.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 20 }));
    await vi.waitFor(() => expect(document.querySelector(".tab-context-menu")).toBeTruthy());
  }
  const action = (id: string) => document.querySelector<HTMLButtonElement>(`[data-tab-menu-action="${id}"]`)!;
  const mount = (names: string[]) => {
    resetPaneLayoutToSingle(pageSnapshot(names));
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <TabBar router={paneRouter("main")} />, root);
    return { root, dispose };
  };

  it("lists the tab actions and duplicates the clicked tab in a new focused tab", async () => {
    const { root, dispose } = mount(["A", "B"]);
    try {
      await openMenuOn(root, 1);
      expect(
        [...document.querySelectorAll<HTMLButtonElement>(".tab-context-menu > button[data-tab-menu-action]")]
          .map((item) => item.dataset.tabMenuAction),
      ).toEqual(["new", "duplicate", "pin", "default-split-tab", "collapse-all", "floating", "close", "close-others", "close-left", "close-right"]);
      expect(action("duplicate").textContent).toBe("Duplicate tab");
      action("duplicate").click();
      const router = paneRouter("main");
      expect(document.querySelector(".tab-context-menu")).toBeNull();
      expect(namesForPane("main")).toEqual(["A", "B", "B"]);
      expect(router.activeId()).toBe(router.tabs()[2].id);
      expect(tabRoute(router.activeTab())).toMatchObject({ kind: "page", name: "B" });
    } finally {
      dispose();
    }
  });

  it("marks the clicked tab as the default split-open tab from its context menu", async () => {
    const { root, dispose } = mount(["A", "B"]);
    try {
      await openMenuOn(root, 1);
      expect(action("default-split-tab").textContent).toBe("Set as default split-open tab");
      action("default-split-tab").click();
      expect(splitOpenDefaultTab()).toMatchObject({
        paneId: "main",
        index: 1,
        tabId: paneRouter("main").tabs()[1].id,
      });
    } finally {
      dispose();
    }
  });

  it("disables close actions on the main window's lone journals tab", async () => {
    resetPaneLayoutToSingle(journalsSnapshot());
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <TabBar router={paneRouter("main")} />, root);
    try {
      await openMenuOn(root, 0);
      for (const id of ["close", "close-others", "close-left", "close-right"]) {
        expect(action(id).disabled, id).toBe(true);
        expect(action(id).getAttribute("aria-disabled")).toBe("true");
      }
      expect(action("pin").disabled).toBe(false);
      expect(action("duplicate").disabled).toBe(false);
    } finally {
      dispose();
    }
  });

  it("enables Close tab on a split pane's lone journals tab and closes that pane", async () => {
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
        ["main", pageSnapshot(["A"])],
        ["pane-2", journalsSnapshot()],
      ]),
      "main"
    );
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <TabBar router={paneRouter("pane-2")} />, root);
    try {
      await openMenuOn(root, 0);
      expect(action("close").disabled).toBe(false);
      expect(action("close").getAttribute("aria-disabled")).toBeNull();
      // Bulk closes are pane-local: this pane has no other/left/right tabs.
      for (const id of ["close-others", "close-left", "close-right"]) {
        expect(action(id).disabled, id).toBe(true);
      }
      action("close").click();
      expect(layoutPaneIds()).toEqual(["main"]);
    } finally {
      dispose();
    }
  });

  it("pins and unpins a tab, then closes the tabs to its right", async () => {
    const { root, dispose } = mount(["A", "B", "C"]);
    try {
      const router = paneRouter("main");
      await openMenuOn(root, 1); // B
      expect(action("pin").textContent).toBe("Pin tab");
      action("pin").click();
      expect(router.tabs()[0].pinned).toBe(true);
      await openMenuOn(root, 0); // pinned B is now first
      expect(action("pin").textContent).toBe("Unpin tab");
      action("pin").click();
      // Unpinned B stays first: [B, A, C].
      await openMenuOn(root, 0);
      expect(action("close-right").disabled).toBe(false);
      action("close-right").click();
      expect(namesForPane("main")).toEqual(["B"]);
      expect(router.activeId()).toBe(router.tabs()[0].id);
      await openMenuOn(root, 0);
      expect(action("close-others").disabled).toBe(true);
    } finally {
      dispose();
    }
  });

  it("closes the clicked tab and opens a new journals tab", async () => {
    const { root, dispose } = mount(["A", "B"]);
    try {
      const router = paneRouter("main");
      await openMenuOn(root, 1); // B
      action("close").click();
      expect(namesForPane("main")).toEqual(["A"]);
      expect(router.tabs()).toHaveLength(1);
      await openMenuOn(root, 0);
      expect(action("close").disabled).toBe(true);
      action("new").click();
      expect(namesForPane("main")).toEqual(["A", "Journals"]);
      expect(router.activeId()).toBe(router.tabs()[1].id);
      expect(tabRoute(router.activeTab())).toEqual({ kind: "journals" });
    } finally {
      dispose();
    }
  });

  it("closes the other tabs from a background tab and focuses the kept tab", async () => {
    const { root, dispose } = mount(["A", "B", "C"]);
    try {
      const router = paneRouter("main");
      expect(router.activeId()).toBe(router.tabs()[0].id); // A active
      await openMenuOn(root, 1); // right-click background B
      action("close-others").click();
      expect(namesForPane("main")).toEqual(["B"]);
      expect(router.activeId()).toBe(router.tabs()[0].id);
      expect(tabRoute(router.activeTab())).toMatchObject({ name: "B" });
    } finally {
      dispose();
    }
  });

  it("offers right, below, left and above split in a Split tab submenu and duplicates a single tab", async () => {
    const { root, dispose } = mount(["A"]);
    try {
      await openMenuOn(root, 0);
      const split = document.querySelector<HTMLElement>('[data-tab-menu-submenu="split"]')!;
      expect(split.textContent).toContain("Split tab");
      const items = [...split.querySelectorAll<HTMLButtonElement>("[data-tab-menu-action]")];
      // Right first: the usual direction to open a second page beside the first.
      expect(items.map((item) => item.textContent)).toEqual(["Split right", "Split below", "Split left", "Split above"]);
      action("split-right").click();
      const panes = layoutPaneIds(layoutRoot());
      expect(panes).toHaveLength(2);
      expect(layoutRoot()).toMatchObject({ kind: "split", dir: "row" });
      expect(namesForPane("main")).toEqual(["A"]);
      expect(namesForPane(panes[1]!)).toEqual(["A"]);
      expect(focusedPaneId()).toBe(panes[1]);
      expect(document.querySelector(".tab-context-menu")).toBeNull();
    } finally {
      dispose();
    }
  });

  it("moves the clicked tab into a new pane when the pane has multiple tabs", async () => {
    const { root, dispose } = mount(["A", "B"]);
    try {
      await openMenuOn(root, 1); // B
      action("split-down").click();
      const panes = layoutPaneIds(layoutRoot());
      expect(panes).toHaveLength(2);
      expect(layoutRoot()).toMatchObject({ kind: "split", dir: "col" });
      expect(namesForPane("main")).toEqual(["A"]);
      expect(namesForPane(panes[1]!)).toEqual(["B"]);
      expect(focusedPaneId()).toBe(panes[1]);
    } finally {
      dispose();
    }
  });

  it("lists panes by position from 1 in the Move tab to pane submenu and moves the tab there", async () => {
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
      new Map([["main", pageSnapshot(["A", "B"])], ["pane-2", pageSnapshot(["X"])]]),
      "main",
    );
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <TabBar router={paneRouter("main")} />, root);
    try {
      await openMenuOn(root, 1); // B
      const move = document.querySelector<HTMLElement>('[data-tab-menu-submenu="move-pane"]')!;
      expect(move.textContent).toContain("Move tab to pane");
      const items = [...move.querySelectorAll<HTMLButtonElement>("[data-tab-menu-action]")];
      expect(items.map((item) => item.textContent)).toEqual(["1", "2"]);
      expect(items[0]!.disabled).toBe(true); // this tab's own pane
      expect(items[1]!.disabled).toBe(false);
      items[1]!.click();
      expect(namesForPane("main")).toEqual(["A"]);
      expect(namesForPane("pane-2")).toEqual(["X", "B"]);
      expect(focusedPaneId()).toBe("pane-2");
    } finally {
      dispose();
    }
  });
});
