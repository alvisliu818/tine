import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { render } from "solid-js/web";
import { resetLeftSidebarSections, seedFavorites, setFavorites, setRecentPages } from "../ui";
import { Sidebar } from "./Sidebar";
import {
  clampScrollProgress,
  scrollProgressOf,
  setScrollProgressOf,
  shouldFloatHorizontalBar,
  SidebarFloatingScrollbar,
  SIDEBAR_FIXED_SCROLLBAR_SELECTOR,
  SIDEBAR_FLOATING_SCROLLBAR_SELECTOR,
} from "./SidebarFloatingScrollbar";

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { x: left, y: top, width, height, left, top, right: left + width, bottom: top + height, toJSON: () => ({}) } as DOMRect;
}
function setBox(el: Element, left: number, top: number, width: number, height: number) {
  const box = rect(left, top, width, height);
  Object.defineProperty(el, "getBoundingClientRect", { configurable: true, value: () => box });
}
function setOverflow(el: HTMLElement, clientWidth: number, scrollWidth: number) {
  Object.defineProperty(el, "clientWidth", { configurable: true, value: clientWidth });
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
}
function setScrollLeft(el: HTMLElement, value: number) {
  Object.defineProperty(el, "scrollLeft", { configurable: true, writable: true, value });
}
const settleFrame = () => new Promise((resolve) => setTimeout(resolve, 35));

afterEach(() => {
  resetLeftSidebarSections();
  setFavorites([]);
  setRecentPages([]);
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("sidebar floating horizontal scrollbar", () => {
  it("only floats when a port overflows and its own bottom scrollbar is out of view", () => {
    const viewport = { top: 0, bottom: 600 };
    expect(shouldFloatHorizontalBar({ top: 20, bottom: 900 }, viewport, true)).toBe(true);
    expect(shouldFloatHorizontalBar({ top: 20, bottom: 600 }, viewport, true)).toBe(false);
    expect(shouldFloatHorizontalBar({ top: 20, bottom: 590 }, viewport, true)).toBe(false);
    expect(shouldFloatHorizontalBar({ top: 20, bottom: 900 }, viewport, false)).toBe(false);
    expect(shouldFloatHorizontalBar({ top: 620, bottom: 900 }, viewport, true)).toBe(false);
    expect(shouldFloatHorizontalBar({ top: -40, bottom: -4 }, viewport, true)).toBe(false);
  });

  it("clamps progress and maps it onto scrollLeft", () => {
    expect(clampScrollProgress(Number.NaN)).toBe(0);
    expect(clampScrollProgress(-1)).toBe(0);
    expect(clampScrollProgress(0.5)).toBe(0.5);
    expect(clampScrollProgress(2)).toBe(1);
    const port = document.createElement("div");
    document.body.append(port);
    setOverflow(port, 100, 400);
    setScrollLeft(port, 0);
    setScrollProgressOf(port, 0.5);
    expect(port.scrollLeft).toBe(150);
    expect(scrollProgressOf(port)).toBeCloseTo(0.5, 4);
  });

  it("marks every sidebar collection as a horizontal scroll port and mounts the floating bar", () => {
    seedFavorites(["Alpha"]);
    setFavorites([{ name: "Alpha", kind: "page" }]);
    setRecentPages([{ name: "Recent destination", kind: "page" }]);
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Sidebar />, root);
    try {
      expect(root.querySelector("#sidebar-favorites-list")?.classList.contains("sidebar-hscroll-port")).toBe(true);
      expect(root.querySelector("#sidebar-recent-list")?.classList.contains("sidebar-hscroll-port")).toBe(true);
      expect(root.querySelector(SIDEBAR_FLOATING_SCROLLBAR_SELECTOR)).not.toBeNull();
      const breadcrumb = readFileSync("src/components/SidebarBreadcrumb.tsx", "utf8");
      const namespace = readFileSync("src/components/Namespace.tsx", "utf8");
      expect(breadcrumb).toContain('id="sidebar-breadcrumb-list" class="sidebar-breadcrumb-tree sidebar-hscroll-port"');
      expect(namespace).toContain('class="ns-tree sidebar-hscroll-port"');
      expect(breadcrumb).toContain('class="sidebar-breadcrumb-label"');
      expect(namespace).toContain('clipWithin=".ns-tree"');
    } finally { dispose(); }
  });

  it("shows for the top overflowing collection while its native bar is below the viewport, hides once visible, and mirrors scrollLeft", async () => {
    const wrap = document.createElement("div");
    wrap.className = "left-sidebar-scroll";
    document.body.append(wrap);
    let container!: HTMLDivElement;
    const dispose = render(() => (
      <div class="left-sidebar-inner" ref={container}>
        <div id="sidebar-favorites-list" class="sidebar-hscroll-port"><span>fav</span></div>
        <div id="sidebar-recent-list" class="sidebar-hscroll-port"><span>recent</span></div>
        <SidebarFloatingScrollbar container={() => container} />
      </div>
    ), wrap);
    try {
      const favorites = wrap.querySelector<HTMLElement>("#sidebar-favorites-list")!;
      const recent = wrap.querySelector<HTMLElement>("#sidebar-recent-list")!;
      const bar = wrap.querySelector<HTMLElement>(SIDEBAR_FLOATING_SCROLLBAR_SELECTOR)!;
      const track = bar.querySelector<HTMLElement>(".sidebar-floating-hscroll-track")!;
      const thumb = bar.querySelector<HTMLElement>(".sidebar-floating-hscroll-thumb")!;

      setBox(wrap, 0, 0, 260, 600);
      setBox(favorites, 0, 20, 240, 880);
      setOverflow(favorites, 220, 550);
      setScrollLeft(favorites, 0);
      setBox(recent, 0, 900, 240, 30);
      setOverflow(recent, 220, 220);
      setScrollLeft(recent, 0);
      setBox(track, 10, 591, 220, 6);
      Object.defineProperty(track, "clientWidth", { configurable: true, value: 220 });
      await settleFrame();

      expect(bar.dataset.visible).toBe("true");
      expect(bar.dataset.sidebarFloatingPort).toBe("favorites");
      expect(thumb.style.width).toBe("88px");
      expect(thumb.style.left).toBe("0px");

      // Panning the collection moves the floating thumb by the proportional travel.
      favorites.scrollLeft = 165;
      favorites.dispatchEvent(new Event("scroll"));
      await settleFrame();
      expect(bar.dataset.visible).toBe("true");
      expect(thumb.style.left).toBe("66px");

      // Once the collection's own native scrollbar sits inside the viewport, the
      // floating duplicate retreats.
      setBox(favorites, 0, 20, 240, 570);
      wrap.dispatchEvent(new Event("scroll"));
      await settleFrame();
      expect(bar.dataset.visible).toBe("false");

      // A visible overflowing recent list takes over when the favorites list
      // scrolled away.
      setBox(favorites, 0, -1000, 240, 300);
      setBox(recent, 0, 100, 240, 800);
      setOverflow(recent, 220, 440);
      setScrollLeft(recent, 0);
      recent.dispatchEvent(new Event("scroll"));
      await settleFrame();
      expect(bar.dataset.visible).toBe("true");
      expect(bar.dataset.sidebarFloatingPort).toBe("recent");
      expect(thumb.style.width).toBe("110px");

      // Dragging the thumb pans the active port.
      thumb.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 20, clientY: 594, button: 0 }));
      window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 75, clientY: 594 }));
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 75, clientY: 594 }));
      await settleFrame();
      expect(recent.scrollLeft).toBeGreaterThan(0);
      expect(bar.dataset.dragging).toBe("false");
    } finally { dispose(); }
  });

  it("renders fixed horizontal scrollbars under outline, recent and namespace collections and floats only once the fixed bar scrolls out of view", async () => {
    const wrap = document.createElement("div");
    wrap.className = "left-sidebar-scroll";
    document.body.append(wrap);
    let container!: HTMLDivElement;
    const dispose = render(() => (
      <div class="left-sidebar-inner" ref={container}>
        <div class="nav-section sidebar-breadcrumb">
          <div id="sidebar-breadcrumb-list" class="sidebar-breadcrumb-tree sidebar-hscroll-port"><span>heading</span></div>
        </div>
        <div class="nav-section">
          <div id="sidebar-recent-list" class="sidebar-hscroll-port"><span>recent</span></div>
        </div>
        <div class="nav-section">
          <div class="ns-tree sidebar-hscroll-port"><span>namespace</span></div>
        </div>
        <SidebarFloatingScrollbar container={() => container} />
      </div>
    ), wrap);
    try {
      const outline = wrap.querySelector<HTMLElement>("#sidebar-breadcrumb-list")!;
      const recent = wrap.querySelector<HTMLElement>("#sidebar-recent-list")!;
      const ns = wrap.querySelector<HTMLElement>(".ns-tree")!;
      const bars = Array.from(wrap.querySelectorAll<HTMLElement>(SIDEBAR_FIXED_SCROLLBAR_SELECTOR));
      expect(bars.map((bar) => bar.dataset.sidebarFixedPort)).toEqual(["breadcrumb", "recent", "namespaces"]);
      const outlineBar = bars[0];
      const recentBar = bars[1];
      const nsBar = bars[2];
      const outlineTrack = outlineBar.querySelector<HTMLElement>(".sidebar-fixed-hscroll-track")!;
      const outlineThumb = outlineBar.querySelector<HTMLElement>(".sidebar-fixed-hscroll-thumb")!;
      const outlineFixedBox = (left: number, top: number, width: number, height: number) => {
        setBox(outlineBar, left, top, width, height);
        setBox(outlineTrack, left, top + 3, width, 6);
        Object.defineProperty(outlineTrack, "clientWidth", { configurable: true, value: width });
      };
      const floatBar = wrap.querySelector<HTMLElement>(SIDEBAR_FLOATING_SCROLLBAR_SELECTOR)!;
      const floatTrack = floatBar.querySelector<HTMLElement>(".sidebar-floating-hscroll-track")!;
      setBox(floatTrack, 10, 591, 220, 6);
      Object.defineProperty(floatTrack, "clientWidth", { configurable: true, value: 220 });

      setBox(wrap, 0, 0, 260, 600);
      setBox(outline, 0, 20, 240, 100);
      setOverflow(outline, 220, 600);
      setScrollLeft(outline, 0);
      setBox(recent, 0, 140, 240, 30);
      setOverflow(recent, 220, 220);
      setBox(ns, 0, 190, 240, 40);
      setOverflow(ns, 220, 550);
      outlineFixedBox(0, 120, 240, 12);
      setBox(recentBar, 0, 170, 240, 12);
      Object.defineProperty(recentBar.querySelector<HTMLElement>(".sidebar-fixed-hscroll-track")!, "clientWidth", { configurable: true, value: 240 });
      setBox(nsBar, 0, 230, 240, 12);
      Object.defineProperty(nsBar.querySelector<HTMLElement>(".sidebar-fixed-hscroll-track")!, "clientWidth", { configurable: true, value: 240 });
      wrap.dispatchEvent(new Event("scroll"));
      await settleFrame();

      expect(outlineBar.dataset.visible).toBe("true");
      expect(recentBar.dataset.visible).toBe("false");
      expect(nsBar.dataset.visible).toBe("true");
      expect(outlineThumb.style.width).toBe("88px");
      expect(outlineThumb.style.left).toBe("0px");
      // The outline fixed bar is inside the viewport, so the floating mirror stays hidden.
      expect(floatBar.dataset.visible).toBe("false");

      outline.scrollLeft = 190;
      outline.dispatchEvent(new Event("scroll"));
      await settleFrame();
      expect(outlineThumb.style.left).toBe("76px");

      // Dragging the fixed thumb pans its own collection.
      outlineTrack.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 100, clientY: 126, button: 0 }));
      window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 140, clientY: 126 }));
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 140, clientY: 126 }));
      await settleFrame();
      expect(outline.scrollLeft).toBeGreaterThan(190);
      expect(outlineBar.dataset.dragging).toBe("false");

      // Once the namespace port is long enough that its fixed bar sits below the
      // viewport, the floating mirror takes over for that collection.
      setBox(ns, 0, 190, 240, 500);
      setBox(nsBar, 0, 650, 240, 12);
      Object.defineProperty(nsBar.querySelector<HTMLElement>(".sidebar-fixed-hscroll-track")!, "clientWidth", { configurable: true, value: 240 });
      ns.dispatchEvent(new Event("scroll"));
      await settleFrame();
      expect(nsBar.dataset.visible).toBe("true");
      expect(floatBar.dataset.visible).toBe("true");
      expect(floatBar.dataset.sidebarFloatingPort).toBe("namespaces");

      // Bringing the fixed bar back into view retires the floating mirror.
      setBox(nsBar, 0, 570, 240, 12);
      wrap.dispatchEvent(new Event("scroll"));
      await settleFrame();
      expect(floatBar.dataset.visible).toBe("false");
    } finally { dispose(); }
  });
});
