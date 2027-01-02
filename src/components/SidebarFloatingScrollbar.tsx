import { onCleanup, onMount, type JSX } from "solid-js";
import { isElementNode, isHTMLElementNode, newResizeObserver, requestFrame, windowOf } from "../windowRealm";
import "../styles/sidebarHorizontalScroll.css";

export const SIDEBAR_HSCROLL_PORT_SELECTOR = ".sidebar-hscroll-port";
export const SIDEBAR_FLOATING_SCROLLBAR_SELECTOR = "[data-sidebar-floating-scrollbar]";
export const SIDEBAR_FIXED_SCROLLBAR_SELECTOR = "[data-sidebar-fixed-scrollbar]";
export const MIN_FLOATING_THUMB_WIDTH = 32;

type VerticalBounds = { top: number; bottom: number };

/** True once the port's own horizontal scrollbar has scrolled below the sidebar
 *  viewport (or above it): the floating mirror should take over only then. */
export function shouldFloatHorizontalBar(port: VerticalBounds, viewport: VerticalBounds, overflow: boolean): boolean {
  if (!overflow) return false;
  if (port.bottom <= viewport.top || port.top >= viewport.bottom) return false;
  const nativeBarVisible = port.bottom <= viewport.bottom + 0.5 && port.bottom >= viewport.top - 0.5;
  return !nativeBarVisible;
}

export function sidebarScrollPorts(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(SIDEBAR_HSCROLL_PORT_SELECTOR));
}

export function hasHorizontalOverflow(port: HTMLElement): boolean {
  return port.scrollWidth > port.clientWidth + 1;
}

export function clampScrollProgress(value: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
}

function isRtl(port: HTMLElement): boolean {
  return windowOf(port).getComputedStyle(port).direction === "rtl";
}

// WebView2/Chromium exposes negative scrollLeft in RTL containers while older
// WebKit uses a positive range; detect once per port so both families pan the
// right direction.
const rtlScrollModes = new WeakMap<HTMLElement, "negative" | "positive">();
function rtlScrollMode(port: HTMLElement): "negative" | "positive" {
  const cached = rtlScrollModes.get(port);
  if (cached) return cached;
  const before = port.scrollLeft;
  port.scrollLeft = -1;
  const mode = port.scrollLeft < 0 ? "negative" : "positive";
  port.scrollLeft = before;
  rtlScrollModes.set(port, mode);
  return mode;
}

export function scrollProgressOf(port: HTMLElement): number {
  const max = port.scrollWidth - port.clientWidth;
  if (max <= 1) return 0;
  if (!isRtl(port)) return clampScrollProgress(port.scrollLeft / max);
  return clampScrollProgress(rtlScrollMode(port) === "negative" ? -port.scrollLeft / max : port.scrollLeft / max);
}

export function setScrollProgressOf(port: HTMLElement, progress: number): void {
  const max = Math.max(0, port.scrollWidth - port.clientWidth);
  const clamped = clampScrollProgress(progress);
  if (!isRtl(port)) {
    port.scrollLeft = clamped * max;
    return;
  }
  port.scrollLeft = rtlScrollMode(port) === "negative" ? -clamped * max : clamped * max;
}

function portKind(port: HTMLElement): string {
  if (port.id === "sidebar-favorites-list") return "favorites";
  if (port.id === "sidebar-breadcrumb-list") return "breadcrumb";
  if (port.id === "sidebar-recent-list") return "recent";
  if (port.classList.contains("ns-tree")) return "namespaces";
  return "sidebar";
}

type ThumbMetrics = { thumbWidth: number; left: number; progress: number; rtl: boolean; trackWidth: number };

function thumbMetrics(port: HTMLElement, trackWidth: number): ThumbMetrics {
  const ratio = Math.min(1, Math.max(0, port.clientWidth / Math.max(1, port.scrollWidth)));
  const thumbWidth = Math.max(MIN_FLOATING_THUMB_WIDTH, Math.min(trackWidth, Math.round(trackWidth * ratio)));
  const progress = scrollProgressOf(port);
  const rtl = isRtl(port);
  const travel = Math.max(0, trackWidth - thumbWidth);
  const left = Math.round((rtl ? 1 - progress : progress) * travel);
  return { thumbWidth, left, progress, rtl, trackWidth };
}

type DragState = {
  port: HTMLElement;
  pointerId: number | undefined;
  startX: number;
  startProgress: number;
  thumbWidth: number;
  trackWidth: number;
  rtl: boolean;
  surface: HTMLElement;
};

type FixedBar = {
  root: HTMLDivElement;
  track: HTMLDivElement;
  thumb: HTMLDivElement;
  cleanup: () => void;
};

/** A fixed horizontal scrollbar under each sidebar collection plus a floating
 *  mirror pinned to the bottom of the left sidebar scrollport. The fixed bar
 *  stays visible whenever the collection overflows; the floating bar takes over
 *  only while that fixed bar is outside the sidebar viewport. */
export function SidebarFloatingScrollbar(props: { container: () => HTMLElement | undefined }): JSX.Element {
  let rootEl!: HTMLDivElement;
  let trackEl!: HTMLDivElement;
  let thumbEl!: HTMLDivElement;
  let active: HTMLElement | null = null;
  let selected: HTMLElement | null = null;
  let cancelFrame: (() => void) | undefined;
  let drag: DragState | null = null;
  let removeDragListeners: (() => void) | undefined;
  let resizeObserverRef: ReturnType<typeof newResizeObserver> = null;
  const fixedBars = new Map<HTMLElement, FixedBar>();
  const observedPorts = new Set<Element>();

  const hideFloating = () => {
    selected = null;
    if (!rootEl) return;
    rootEl.dataset.visible = "false";
    rootEl.removeAttribute("data-sidebar-floating-port");
  };

  const onDragMove = (event: PointerEvent) => {
    if (!drag) return;
    if (drag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== drag.pointerId) return;
    const travel = Math.max(1, drag.trackWidth - drag.thumbWidth);
    const dx = event.clientX - drag.startX;
    const delta = (drag.rtl ? -dx : dx) / travel;
    setScrollProgressOf(drag.port, clampScrollProgress(drag.startProgress + delta));
    schedule();
  };

  const endDrag = (event?: PointerEvent) => {
    if (!drag) return;
    if (event && drag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== drag.pointerId) return;
    const surface = drag.surface;
    drag = null;
    removeDragListeners?.();
    removeDragListeners = undefined;
    surface.dataset.dragging = "false";
    schedule();
  };

  const beginDrag = (event: PointerEvent, port: HTMLElement, track: HTMLElement, thumb: HTMLElement, surface: HTMLElement) => {
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault?.();
    const rect = track.getBoundingClientRect();
    const trackWidth = track.clientWidth || rect.width;
    if (trackWidth <= 0) return;
    const metrics = thumbMetrics(port, trackWidth);
    const x = event.clientX - rect.left;
    const thumbLeft = parseFloat(thumb.style.left) || 0;
    const onThumb = event.target === thumb || (x >= thumbLeft && x <= thumbLeft + metrics.thumbWidth);
    const rtl = isRtl(port);
    let startProgress = scrollProgressOf(port);
    active = port;
    if (!onThumb) {
      const travel = Math.max(1, trackWidth - metrics.thumbWidth);
      const desiredLeft = Math.min(travel, Math.max(0, x - metrics.thumbWidth / 2));
      const progress = rtl ? 1 - desiredLeft / travel : desiredLeft / travel;
      setScrollProgressOf(port, progress);
      startProgress = progress;
    }
    drag = { port, pointerId: event.pointerId, startX: event.clientX, startProgress, thumbWidth: metrics.thumbWidth, trackWidth, rtl, surface };
    surface.dataset.dragging = "true";
    const win = windowOf(surface);
    win.addEventListener("pointermove", onDragMove, true);
    win.addEventListener("pointerup", endDrag, true);
    win.addEventListener("pointercancel", endDrag, true);
    removeDragListeners = () => {
      win.removeEventListener("pointermove", onDragMove, true);
      win.removeEventListener("pointerup", endDrag, true);
      win.removeEventListener("pointercancel", endDrag, true);
    };
    try { track.setPointerCapture?.(event.pointerId); } catch { /* unsupported */ }
    schedule();
  };

  const onTrackPointerDown = (event: PointerEvent) => {
    if (!selected || !rootEl || rootEl.dataset.visible !== "true") return;
    beginDrag(event, selected, trackEl, thumbEl, rootEl);
  };

  const createFixedBar = (port: HTMLElement): FixedBar | null => {
    const parent = port.parentNode;
    if (!parent) return null;
    const doc = port.ownerDocument ?? document;
    const root = doc.createElement("div");
    root.className = "sidebar-fixed-hscroll";
    root.dataset.visible = "false";
    root.dataset.dragging = "false";
    root.dataset.sidebarFixedPort = portKind(port);
    root.setAttribute("data-sidebar-fixed-scrollbar", "");
    root.setAttribute("aria-hidden", "true");
    const track = doc.createElement("div");
    track.className = "sidebar-fixed-hscroll-track";
    const thumb = doc.createElement("div");
    thumb.className = "sidebar-fixed-hscroll-thumb";
    track.append(thumb);
    root.append(track);
    const onDown = (event: PointerEvent) => {
      if (root.dataset.visible !== "true") return;
      beginDrag(event, port, track, thumb, root);
    };
    track.addEventListener("pointerdown", onDown);
    parent.insertBefore(root, port.nextSibling);
    return { root, track, thumb, cleanup: () => track.removeEventListener("pointerdown", onDown) };
  };

  const syncSidebarStructure = (container: HTMLElement) => {
    const ports = sidebarScrollPorts(container);
    const portSet = new Set(ports);
    for (const [port, bar] of fixedBars) {
      if (!portSet.has(port) || !bar.root.isConnected || !container.contains(port)) {
        bar.cleanup();
        bar.root.remove();
        fixedBars.delete(port);
        observedPorts.delete(port);
        resizeObserverRef?.unobserve(port);
      }
    }
    for (const port of ports) {
      if (!observedPorts.has(port)) {
        observedPorts.add(port);
        resizeObserverRef?.observe(port);
      }
      if (fixedBars.has(port)) continue;
      const bar = createFixedBar(port);
      if (bar) fixedBars.set(port, bar);
    }
  };

  const updateFixedBars = (ports: HTMLElement[]) => {
    for (const port of ports) {
      const bar = fixedBars.get(port);
      if (!bar) continue;
      const overflow = hasHorizontalOverflow(port);
      bar.root.dataset.visible = overflow ? "true" : "false";
      if (!overflow) continue;
      const trackWidth = bar.track.clientWidth || bar.track.getBoundingClientRect().width;
      if (trackWidth <= 0) continue;
      const metrics = thumbMetrics(port, trackWidth);
      bar.thumb.style.width = `${metrics.thumbWidth}px`;
      bar.thumb.style.left = `${metrics.left}px`;
      bar.root.style.setProperty("--sidebar-fixed-progress", metrics.progress.toFixed(4));
    }
  };

  const fixedBarViewportState = (port: HTMLElement, viewportRect: VerticalBounds): boolean | null => {
    const bar = fixedBars.get(port);
    if (!bar || bar.root.dataset.visible !== "true") return false;
    const rect = bar.root.getBoundingClientRect();
    if (rect.height <= 0) return null;
    return rect.top >= viewportRect.top - 0.5 && rect.bottom <= viewportRect.bottom + 0.5;
  };

  const update = () => {
    const container = props.container();
    if (!container || !rootEl) { hideFloating(); return; }
    syncSidebarStructure(container);
    const viewport = container.closest<HTMLElement>(".left-sidebar-scroll") ?? container;
    const viewportRect = viewport.getBoundingClientRect();
    const ports = sidebarScrollPorts(container);
    updateFixedBars(ports);
    if (active && (!ports.includes(active) || !active.isConnected)) active = null;

    const visiblePorts = ports.filter((port) => {
      const rect = port.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > viewportRect.top && rect.top < viewportRect.bottom;
    });
    // A section scrolled entirely above/below the viewport stops owning the bar;
    // the fallback below then picks the collection now in view.
    if (active && !visiblePorts.includes(active)) active = null;

    let port: HTMLElement | null = null;
    if (active && visiblePorts.includes(active)) port = active;
    else {
      const overflowing = visiblePorts.filter(hasHorizontalOverflow);
      overflowing.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
      port = overflowing[0] ?? null;
    }
    if (!port) { hideFloating(); return; }

    const overflow = hasHorizontalOverflow(port);
    if (!overflow) { hideFloating(); return; }
    const fixedState = fixedBarViewportState(port, viewportRect);
    if (fixedState === true) { hideFloating(); return; }
    if (fixedState === null) {
      // Test/headless DOMs can report a zero-height fixed bar; fall back to the
      // port's own bottom edge as the visibility proxy there.
      const portRect = port.getBoundingClientRect();
      if (!shouldFloatHorizontalBar(portRect, viewportRect, overflow)) { hideFloating(); return; }
    }

    const trackWidth = trackEl.clientWidth || trackEl.getBoundingClientRect().width;
    if (trackWidth <= 0) { hideFloating(); return; }
    const metrics = thumbMetrics(port, trackWidth);

    selected = port;
    rootEl.dataset.visible = "true";
    rootEl.dataset.sidebarFloatingPort = portKind(port);
    rootEl.style.setProperty("--sidebar-floating-progress", metrics.progress.toFixed(4));
    thumbEl.style.width = `${metrics.thumbWidth}px`;
    thumbEl.style.left = `${metrics.left}px`;
  };

  const schedule = () => {
    if (cancelFrame || !rootEl) return;
    cancelFrame = requestFrame(rootEl, () => {
      cancelFrame = undefined;
      update();
    });
  };

  const setActive = (port: HTMLElement) => {
    if (active === port) { schedule(); return; }
    active = port;
    schedule();
  };

  const onPointerOver = (event: PointerEvent) => {
    if (drag) return;
    const target = event.target;
    if (!isElementNode(target)) return;
    const port = target.closest<HTMLElement>(SIDEBAR_HSCROLL_PORT_SELECTOR);
    const container = props.container();
    if (!port || !container || !container.contains(port)) return;
    setActive(port);
  };

  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (!isElementNode(target)) return;
    const port = target.closest<HTMLElement>(SIDEBAR_HSCROLL_PORT_SELECTOR);
    const container = props.container();
    if (!port || !container || !container.contains(port)) return;
    setActive(port);
  };

  const onScroll = (event: Event) => {
    const target = event.target;
    if (!isHTMLElementNode(target)) return;
    if (!target.matches(SIDEBAR_HSCROLL_PORT_SELECTOR)) {
      const container = props.container();
      const viewport = container?.closest<HTMLElement>(".left-sidebar-scroll") ?? container;
      if (target === viewport) schedule();
      return;
    }
    if (!drag) setActive(target);
  };

  onMount(() => {
    const container = props.container();
    if (!container) return;
    const viewport = container.closest<HTMLElement>(".left-sidebar-scroll") ?? container;
    const win = windowOf(rootEl);
    const resizeObserver = newResizeObserver(viewport, () => {
      const current = props.container();
      if (current) syncSidebarStructure(current);
      schedule();
    });
    resizeObserverRef = resizeObserver;
    resizeObserver?.observe(viewport);
    syncSidebarStructure(container);

    const MutationCtor = (win as Window & { MutationObserver?: typeof MutationObserver }).MutationObserver;
    const mutationObserver = typeof MutationCtor === "function" ? new MutationCtor((records: MutationRecord[]) => {
      const relevant = records.some((record) => {
        if (rootEl.contains(record.target)) return false;
        const targetEl = isElementNode(record.target) ? record.target : isHTMLElementNode(record.target) ? record.target : null;
        if (targetEl?.closest(SIDEBAR_FIXED_SCROLLBAR_SELECTOR)) return false;
        return true;
      });
      if (relevant) {
        syncSidebarStructure(container);
        schedule();
      }
    }) : null;
    mutationObserver?.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "aria-expanded"],
    });

    viewport.addEventListener("pointerover", onPointerOver, true);
    viewport.addEventListener("focusin", onFocusIn, true);
    viewport.addEventListener("scroll", onScroll, true);
    win.addEventListener("resize", schedule);

    onCleanup(() => {
      endDrag();
      viewport.removeEventListener("pointerover", onPointerOver, true);
      viewport.removeEventListener("focusin", onFocusIn, true);
      viewport.removeEventListener("scroll", onScroll, true);
      win.removeEventListener("resize", schedule);
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
      resizeObserverRef = null;
      for (const bar of fixedBars.values()) {
        bar.cleanup();
        bar.root.remove();
      }
      fixedBars.clear();
      observedPorts.clear();
      cancelFrame?.();
      cancelFrame = undefined;
    });

    schedule();
  });

  return (
    <div ref={rootEl} class="sidebar-floating-hscroll" data-visible="false" data-dragging="false"
      data-sidebar-floating-scrollbar="" aria-hidden="true">
      <div ref={trackEl} class="sidebar-floating-hscroll-track" onPointerDown={onTrackPointerDown}>
        <div ref={thumbEl} class="sidebar-floating-hscroll-thumb" />
      </div>
    </div>
  );
}
