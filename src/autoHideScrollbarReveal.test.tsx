import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  AUTO_HIDE_HORIZONTAL_SCROLLBARS_ATTRIBUTE, AUTO_HIDE_SCROLLBARS_ATTRIBUTE, SCROLLBAR_REVEAL_ATTRIBUTE,
  SCROLLBAR_REVEAL_DELAY_MS, installAutoHideScrollbars, resetAutoHideScrollbarsForTests,
  scrollbarGutterAt, setAutoHideHorizontalScrollbars, setAutoHideScrollbars, setScrollbarRevealOnPressOnly,
} from "./autoHideScrollbars";

type PointerOptions = { x?: number; y?: number; pointerType?: string; pointerId?: number };

function pointer(type: string, options: PointerOptions = {}): Event {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: options.x ?? 0, clientY: options.y ?? 0 });
  Object.defineProperty(event, "pointerType", { value: options.pointerType ?? "mouse" });
  Object.defineProperty(event, "pointerId", { value: options.pointerId ?? 1 });
  return event;
}

function makeScroller(axis: "vertical" | "horizontal" | "both"): HTMLElement {
  const el = document.createElement("div");
  el.style.overflowY = axis === "horizontal" ? "hidden" : "auto";
  el.style.overflowX = axis === "vertical" ? "hidden" : "auto";
  document.body.append(el);
  const both = axis === "both";
  Object.defineProperties(el, {
    offsetWidth: { configurable: true, value: 200 },
    clientWidth: { configurable: true, value: axis === "vertical" || both ? 190 : 200 },
    offsetHeight: { configurable: true, value: 100 },
    clientHeight: { configurable: true, value: axis === "horizontal" || both ? 90 : 100 },
    scrollWidth: { configurable: true, value: axis === "horizontal" || both ? 400 : 190 },
    scrollHeight: { configurable: true, value: axis === "vertical" || both ? 400 : 100 },
  });
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
  return el;
}

describe("scrollbar gutter geometry", () => {
  afterEach(() => { document.body.innerHTML = ""; vi.restoreAllMocks(); });

  it("recognizes only the scrollbar bands, not the content beside them", () => {
    const vertical = makeScroller("vertical");
    expect(scrollbarGutterAt(vertical, 196, 50)).toBe("vertical");
    expect(scrollbarGutterAt(vertical, 185, 50)).toBeNull();
    expect(scrollbarGutterAt(vertical, 202, 50)).toBeNull();
    const horizontal = makeScroller("horizontal");
    expect(scrollbarGutterAt(horizontal, 50, 96)).toBe("horizontal");
    expect(scrollbarGutterAt(horizontal, 50, 80)).toBeNull();
  });

  it("falls back to a narrow edge band when the platform uses overlay scrollbars", () => {
    const el = makeScroller("vertical");
    Object.defineProperty(el, "clientWidth", { configurable: true, value: 200 });
    expect(scrollbarGutterAt(el, 196, 50)).toBe("vertical");
  });
});

describe("auto-hide scrollbar reveal controller", () => {
  beforeEach(() => { vi.useFakeTimers(); resetAutoHideScrollbarsForTests(true); });
  afterEach(() => {
    vi.useRealTimers();
    resetAutoHideScrollbarsForTests(true);
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    document.documentElement.removeAttribute(AUTO_HIDE_SCROLLBARS_ATTRIBUTE);
    document.documentElement.removeAttribute(AUTO_HIDE_HORIZONTAL_SCROLLBARS_ATTRIBUTE);
  });

  it("reveals a hovered vertical scrollbar only after the pointer rests in its gutter", () => {
    const el = makeScroller("vertical");
    const stop = installAutoHideScrollbars(window);
    try {
      expect(document.documentElement.getAttribute(AUTO_HIDE_SCROLLBARS_ATTRIBUTE)).toBe("true");
      expect(document.documentElement.getAttribute(AUTO_HIDE_HORIZONTAL_SCROLLBARS_ATTRIBUTE)).toBe("true");
      el.dispatchEvent(pointer("pointermove", { x: 120, y: 50 }));
      vi.advanceTimersByTime(SCROLLBAR_REVEAL_DELAY_MS * 2);
      expect(el.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);

      el.dispatchEvent(pointer("pointermove", { x: 196, y: 50 }));
      vi.advanceTimersByTime(SCROLLBAR_REVEAL_DELAY_MS - 1);
      expect(el.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);
      vi.advanceTimersByTime(1);
      expect(el.getAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe("vertical");

      el.dispatchEvent(pointer("pointermove", { x: 192, y: 60 }));
      expect(el.getAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe("vertical");
      el.dispatchEvent(pointer("pointermove", { x: 120, y: 60 }));
      expect(el.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);
    } finally { stop(); }
  });

  it("controls the horizontal scrollbar independently from the vertical setting", () => {
    resetAutoHideScrollbarsForTests(false, true);
    const el = makeScroller("horizontal");
    const stop = installAutoHideScrollbars(window);
    try {
      expect(document.documentElement.getAttribute(AUTO_HIDE_SCROLLBARS_ATTRIBUTE)).toBe("false");
      expect(document.documentElement.getAttribute(AUTO_HIDE_HORIZONTAL_SCROLLBARS_ATTRIBUTE)).toBe("true");
      el.dispatchEvent(pointer("pointermove", { x: 50, y: 96 }));
      vi.advanceTimersByTime(SCROLLBAR_REVEAL_DELAY_MS);
      expect(el.getAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe("horizontal");
      el.dispatchEvent(pointer("pointermove", { x: 50, y: 60 }));
      expect(el.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);
    } finally { stop(); }
  });

  it("does not reveal an axis whose auto-hide preference is off", () => {
    resetAutoHideScrollbarsForTests(true, false);
    const el = makeScroller("horizontal");
    const stop = installAutoHideScrollbars(window);
    try {
      el.dispatchEvent(pointer("pointermove", { x: 50, y: 96 }));
      vi.advanceTimersByTime(SCROLLBAR_REVEAL_DELAY_MS * 2);
      expect(el.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);
    } finally { stop(); }
  });

  it("reveals both axes after dwelling in the corner of a two-axis scroller", () => {
    const el = makeScroller("both");
    const stop = installAutoHideScrollbars(window);
    try {
      el.dispatchEvent(pointer("pointermove", { x: 196, y: 96 }));
      vi.advanceTimersByTime(SCROLLBAR_REVEAL_DELAY_MS);
      expect(el.getAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe("vertical horizontal");
    } finally { stop(); }
  });

  it("reveals immediately on mouse press and hides when released off the bar", () => {
    const el = makeScroller("vertical");
    const stop = installAutoHideScrollbars(window);
    try {
      el.dispatchEvent(pointer("pointerdown", { x: 196, y: 50 }));
      expect(el.getAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe("vertical");
      el.dispatchEvent(pointer("pointerup", { x: 196, y: 50 }));
      expect(el.getAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe("vertical");
      el.dispatchEvent(pointer("pointermove", { x: 100, y: 50 }));
      expect(el.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);
    } finally { stop(); }
  });

  it("hides hover-revealed bars and requires mouse press-and-hold in press-only mode", () => {
    resetAutoHideScrollbarsForTests(true, true, () => {}, true);
    const el = makeScroller("vertical");
    const stop = installAutoHideScrollbars(window);
    try {
      el.dispatchEvent(pointer("pointermove", { x: 196, y: 50 }));
      vi.advanceTimersByTime(SCROLLBAR_REVEAL_DELAY_MS * 2);
      expect(el.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);

      el.dispatchEvent(pointer("pointerdown", { x: 196, y: 50 }));
      expect(el.getAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe("vertical");
      el.dispatchEvent(pointer("pointermove", { x: 196, y: 70 }));
      expect(el.getAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe("vertical");
      el.dispatchEvent(pointer("pointerup", { x: 196, y: 70 }));
      expect(el.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);

      // Releasing over the gutter must not leave it revealed to hover either.
      el.dispatchEvent(pointer("pointermove", { x: 196, y: 50 }));
      vi.advanceTimersByTime(SCROLLBAR_REVEAL_DELAY_MS * 2);
      expect(el.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);
    } finally { stop(); }
  });

  it("clears a hover-revealed bar when press-only mode is switched on", async () => {
    vi.spyOn(backend(), "setAppBool").mockResolvedValue();
    const el = makeScroller("vertical");
    const stop = installAutoHideScrollbars(window);
    try {
      el.dispatchEvent(pointer("pointermove", { x: 196, y: 50 }));
      vi.advanceTimersByTime(SCROLLBAR_REVEAL_DELAY_MS);
      expect(el.getAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe("vertical");
      setScrollbarRevealOnPressOnly(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(el.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);
      el.dispatchEvent(pointer("pointermove", { x: 196, y: 50 }));
      vi.advanceTimersByTime(SCROLLBAR_REVEAL_DELAY_MS * 2);
      expect(el.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);
    } finally { stop(); }
  });

  it("shows on touch press-and-hold and hides when the hold ends or turns into a scroll", () => {
    const el = makeScroller("vertical");
    const stop = installAutoHideScrollbars(window);
    try {
      el.dispatchEvent(pointer("pointerdown", { x: 196, y: 50, pointerType: "touch", pointerId: 7 }));
      vi.advanceTimersByTime(SCROLLBAR_REVEAL_DELAY_MS - 1);
      expect(el.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);
      vi.advanceTimersByTime(1);
      expect(el.getAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe("vertical");
      el.dispatchEvent(pointer("pointerup", { x: 196, y: 50, pointerType: "touch", pointerId: 7 }));
      expect(el.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);

      el.dispatchEvent(pointer("pointerdown", { x: 196, y: 50, pointerType: "touch", pointerId: 8 }));
      el.dispatchEvent(pointer("pointermove", { x: 170, y: 50, pointerType: "touch", pointerId: 8 }));
      vi.advanceTimersByTime(SCROLLBAR_REVEAL_DELAY_MS);
      expect(el.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);
    } finally { stop(); }
  });

  it("clears the reveal and marks the matching root attribute off when a preference is disabled", async () => {
    vi.spyOn(backend(), "setAppBool").mockResolvedValue();
    const vertical = makeScroller("vertical");
    const horizontal = makeScroller("horizontal");
    const stop = installAutoHideScrollbars(window);
    try {
      vertical.dispatchEvent(pointer("pointerdown", { x: 196, y: 50 }));
      expect(vertical.getAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe("vertical");
      setAutoHideScrollbars(false);
      expect(document.documentElement.getAttribute(AUTO_HIDE_SCROLLBARS_ATTRIBUTE)).toBe("false");
      expect(document.documentElement.getAttribute(AUTO_HIDE_HORIZONTAL_SCROLLBARS_ATTRIBUTE)).toBe("true");
      expect(vertical.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);

      horizontal.dispatchEvent(pointer("pointerdown", { x: 50, y: 96 }));
      expect(horizontal.getAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe("horizontal");
      setAutoHideHorizontalScrollbars(false);
      expect(document.documentElement.getAttribute(AUTO_HIDE_HORIZONTAL_SCROLLBARS_ATTRIBUTE)).toBe("false");
      expect(horizontal.hasAttribute(SCROLLBAR_REVEAL_ATTRIBUTE)).toBe(false);
      await vi.advanceTimersByTimeAsync(0);
    } finally { stop(); }
  });
});