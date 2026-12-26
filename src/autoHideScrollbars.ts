// Device-local scrollbar preferences: vertical and horizontal scrollbars rest
// hidden independently and reveal when the pointer rests on their gutter
// (desktop) or presses and holds it (touch). An optional press-only preference
// replaces the desktop hover-dwell with press-and-hold: the bar stays hidden
// until the mouse button is down on its gutter and hides again on release.
// Native scrollbars stay in place and keep their layout/geometry for dragging;
// only their thumb/track colour is transparent until revealed. The controller
// marks the revealed scroll container `data-scrollbar-reveal` with the
// revealed axis/axes ("vertical", "horizontal", or both separated by a space),
// and CSS in theme.css/app.css (plus the custom code-card/table strips) owns
// the drawing. Saved on this device; both hide switches are ON by default and
// press-only is OFF by default.

import { createEffect, createRoot, createSignal } from "solid-js";
import { backend } from "./backend";
import { msg } from "./i18n";
import { preferenceReadCurrent, preferenceRevision, seedPreference, writePreference } from "./preferenceWrites";
import { pushToast } from "./toasts";

const KEY = "auto_hide_scrollbars";
const HORIZONTAL_KEY = "auto_hide_horizontal_scrollbars";
const PRESS_ONLY_KEY = "scrollbar_reveal_on_press_only";

/** Root attributes CSS keys the hidden (default) vertical/horizontal scrollbar
 *  state on. */
export const AUTO_HIDE_SCROLLBARS_ATTRIBUTE = "data-auto-hide-scrollbars";
export const AUTO_HIDE_HORIZONTAL_SCROLLBARS_ATTRIBUTE = "data-auto-hide-horizontal-scrollbars";
/** Set on the one scroll container whose bar is currently revealed; the value
 *  lists the revealed axes so either axis can show independently. */
export const SCROLLBAR_REVEAL_ATTRIBUTE = "data-scrollbar-reveal";
/** How long the pointer must rest on a hidden scrollbar (or a finger must hold
 *  it) before the bar appears. */
export const SCROLLBAR_REVEAL_DELAY_MS = 350;

const [hiddenByDefault, setHiddenByDefault] = createSignal(true);
const [horizontalHiddenByDefault, setHorizontalHiddenByDefault] = createSignal(true);
const [pressOnlyReveal, setPressOnlyReveal] = createSignal(false);

/** Reactive: true when vertical scrollbars rest hidden and reveal on
 *  hover-dwell or touch press-and-hold. ON by default. */
export const autoHideScrollbars = hiddenByDefault;

/** Reactive: true when horizontal scrollbars rest hidden and reveal on
 *  hover-dwell or touch press-and-hold. Independent of the vertical choice.
 *  ON by default. */
export const autoHideHorizontalScrollbars = horizontalHiddenByDefault;

/** Reactive: true when hidden scrollbars must stay hidden until the mouse is
 *  pressed on their gutter (hover-dwell is disabled). OFF by default. */
export const scrollbarRevealOnPressOnly = pressOnlyReveal;

/** Apply the vertical choice now and queue its persistence. A failed write
 *  rolls back and toasts; return does not confirm persistence. */
export function setAutoHideScrollbars(on: boolean): void {
  writePreference(hiddenByDefault, setHiddenByDefault, on, (value) => backend().setAppBool(KEY, value), msg("toast-save-auto-hide-scrollbars-failed"));
}

/** Apply the horizontal choice now and queue its persistence. A failed write
 *  rolls back and toasts; return does not confirm persistence. */
export function setAutoHideHorizontalScrollbars(on: boolean): void {
  writePreference(horizontalHiddenByDefault, setHorizontalHiddenByDefault, on, (value) => backend().setAppBool(HORIZONTAL_KEY, value),
    msg("toast-save-auto-hide-horizontal-scrollbars-failed"));
}

/** Apply the press-only choice now and queue its persistence. A failed write
 *  rolls back and toasts; return does not confirm persistence. */
export function setScrollbarRevealOnPressOnly(on: boolean): void {
  writePreference(pressOnlyReveal, setPressOnlyReveal, on, (value) => backend().setAppBool(PRESS_ONLY_KEY, value),
    msg("toast-save-scrollbar-press-only-reveal-failed"));
}

/** Load the device choices at startup. A read failure toasts and resolves; a
 *  later user write wins. */
export async function initAutoHideScrollbars(): Promise<void> {
  const revision = preferenceRevision(hiddenByDefault);
  const horizontalRevision = preferenceRevision(horizontalHiddenByDefault);
  const pressOnlyRevision = preferenceRevision(pressOnlyReveal);
  try {
    const [vertical, horizontal, pressOnly] = await Promise.all([
      backend().getAppBool(KEY, true),
      backend().getAppBool(HORIZONTAL_KEY, true),
      backend().getAppBool(PRESS_ONLY_KEY, false),
    ]);
    if (preferenceReadCurrent(hiddenByDefault, revision)) {
      setHiddenByDefault(vertical);
      seedPreference(hiddenByDefault);
    }
    if (preferenceReadCurrent(horizontalHiddenByDefault, horizontalRevision)) {
      setHorizontalHiddenByDefault(horizontal);
      seedPreference(horizontalHiddenByDefault);
    }
    if (preferenceReadCurrent(pressOnlyReveal, pressOnlyRevision)) {
      setPressOnlyReveal(pressOnly);
      seedPreference(pressOnlyReveal);
    }
  } catch {
    pushToast(msg("settings-could-not-load-auto-hide-scrollbars"), "error");
  }
}

/** Test seam: set the choices without persisting. `store`, when given, also
 *  holds the device values a mounted app reads back at startup. */
export function resetAutoHideScrollbarsForTests(
  on = true,
  horizontalOn = on,
  store: (key: string, value: boolean) => void = () => {},
  pressOnlyOn = false,
): void {
  setHiddenByDefault(on);
  seedPreference(hiddenByDefault);
  store(KEY, on);
  setHorizontalHiddenByDefault(horizontalOn);
  seedPreference(horizontalHiddenByDefault);
  store(HORIZONTAL_KEY, horizontalOn);
  setPressOnlyReveal(pressOnlyOn);
  seedPreference(pressOnlyReveal);
  store(PRESS_ONLY_KEY, pressOnlyOn);
}

function scrollable(value: string): boolean {
  return value === "auto" || value === "scroll" || value === "overlay";
}

export type ScrollbarAxis = "vertical" | "horizontal" | "both";

/** Whether (x, y), in client coordinates, falls in a scrollbar gutter of `el`.
 *  Classic scrollbars reserve layout space, so the band is the actual
 *  scrollbar width; overlay bars reserve none, so a narrow edge band keeps
 *  the hidden bar discoverable. Returns the axis hit, or null outside the bar. */
export function scrollbarGutterAt(el: HTMLElement, x: number, y: number): ScrollbarAxis | null {
  const view = el.ownerDocument.defaultView ?? window;
  const style = view.getComputedStyle(el);
  const canY = scrollable(style.overflowY) && el.scrollHeight > el.clientHeight + 1;
  const canX = scrollable(style.overflowX) && el.scrollWidth > el.clientWidth + 1;
  if (!canX && !canY) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0 || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
  const px = (value: string) => parseFloat(value) || 0;
  const scaleX = el.offsetWidth > 0 ? rect.width / el.offsetWidth : 1;
  const scaleY = el.offsetHeight > 0 ? rect.height / el.offsetHeight : 1;
  const rawV = canY ? el.offsetWidth - el.clientWidth - px(style.borderLeftWidth) - px(style.borderRightWidth) : 0;
  const rawH = canX ? el.offsetHeight - el.clientHeight - px(style.borderTopWidth) - px(style.borderBottomWidth) : 0;
  const fallback = 14;
  const vBand = canY ? (rawV > 0 ? rawV : fallback) * scaleX : 0;
  const hBand = canX ? (rawH > 0 ? rawH : fallback) * scaleY : 0;
  const left = rect.left + px(style.borderLeftWidth) * scaleX;
  const right = rect.right - px(style.borderRightWidth) * scaleX;
  const top = rect.top + px(style.borderTopWidth) * scaleY;
  const bottom = rect.bottom - px(style.borderBottomWidth) * scaleY;
  const rtl = style.direction === "rtl";
  const inVertical = canY && (rtl ? x >= left && x <= left + vBand : x >= right - vBand && x <= right) && y >= top && y <= bottom;
  const inHorizontal = canX && y >= bottom - hBand && y <= bottom && x >= left && x <= right;
  if (inVertical && inHorizontal) return "both";
  if (inVertical) return "vertical";
  if (inHorizontal) return "horizontal";
  return null;
}

function elementTarget(target: EventTarget | null): Element | null {
  if (!target) return null;
  if (typeof Element !== "undefined" && target instanceof Element) return target;
  if (typeof Node !== "undefined" && target instanceof Node) return target.parentElement;
  return null;
}

type ScrollbarHit = { el: HTMLElement; axis: ScrollbarAxis };

/** The nearest scroll container whose own scrollbar gutter contains (x, y). */
function scrollbarHitAt(target: EventTarget | null, x: number, y: number): ScrollbarHit | null {
  for (let el = elementTarget(target); el; el = el.parentElement) {
    if (el instanceof HTMLElement) {
      const axis = scrollbarGutterAt(el, x, y);
      if (axis) return { el, axis };
    }
  }
  return null;
}

/** The axes of `axis` whose auto-hide preference is enabled, formatted for
 *  `data-scrollbar-reveal` (`~=` matches each word). */
function revealValue(axis: ScrollbarAxis): string {
  const parts: string[] = [];
  if (autoHideScrollbars() && axis !== "horizontal") parts.push("vertical");
  if (autoHideHorizontalScrollbars() && axis !== "vertical") parts.push("horizontal");
  return parts.join(" ");
}

type Press = {
  el: HTMLElement;
  axis: ScrollbarAxis;
  pointerId: number;
  touch: boolean;
  x: number;
  y: number;
  timer: number | undefined;
};

/** Watch pointer/touch input and set `data-scrollbar-reveal` on the scroll
 *  container whose bar the user is resting on / holding. Returns the cleanup.
 *  Applies the root attributes too, so disabling a preference clears it. */
export function installAutoHideScrollbars(win: Window = window): () => void {
  const doc = win.document;
  const root = doc.documentElement;
  let revealed: { el: HTMLElement; value: string } | null = null;
  let hovered: ScrollbarHit | null = null;
  let dwell: number | undefined;
  let press: Press | null = null;

  const clearDwell = () => {
    if (dwell !== undefined) { win.clearTimeout(dwell); dwell = undefined; }
  };
  const clearPressTimer = () => {
    if (press?.timer !== undefined) { win.clearTimeout(press.timer); press.timer = undefined; }
  };
  const hideReveal = () => {
    clearDwell();
    hovered = null;
    if (revealed) {
      revealed.el.removeAttribute(SCROLLBAR_REVEAL_ATTRIBUTE);
      revealed = null;
    }
  };
  const dropPress = () => {
    clearPressTimer();
    press = null;
  };
  const showReveal = (el: HTMLElement, axis: ScrollbarAxis) => {
    const value = revealValue(axis);
    if (!value) return;
    hovered = { el, axis };
    if (revealed && revealed.el === el && revealed.value === value) return;
    if (revealed) revealed.el.removeAttribute(SCROLLBAR_REVEAL_ATTRIBUTE);
    el.setAttribute(SCROLLBAR_REVEAL_ATTRIBUTE, value);
    revealed = { el, value };
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!autoHideScrollbars() && !autoHideHorizontalScrollbars()) return;
    if (press && event.pointerId === press.pointerId) {
      // Touch: moving the finger turns the hold into a scroll gesture.
      if (press.touch && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) {
        const touching = press.touch;
        dropPress();
        if (touching) hideReveal();
      }
      // Mouse: keep the bar visible while its thumb/track is being dragged.
      return;
    }
    if (event.pointerType === "touch") return;
    if (scrollbarRevealOnPressOnly()) {
      // Press-only mode: hovering must not reveal (or keep revealed) the bar.
      hideReveal();
      return;
    }
    const hit = scrollbarHitAt(event.target, event.clientX, event.clientY);
    if (!hit) { hideReveal(); return; }
    const value = revealValue(hit.axis);
    if (!value) { hideReveal(); return; }
    if (revealed && revealed.el === hit.el) {
      const shown = revealed.value.split(" ");
      const next = value.split(" ");
      if (next.every((axis) => shown.includes(axis))) {
        // Moving within an already-revealed bar keeps its visible axes; drop
        // an axis the pointer has left without re-running the dwell delay.
        if (value !== revealed.value) {
          hit.el.setAttribute(SCROLLBAR_REVEAL_ATTRIBUTE, value);
          revealed.value = value;
        }
        hovered = hit;
        return;
      }
    }
    if (hovered && hovered.el === hit.el && hovered.axis === hit.axis) return;
    clearDwell();
    hovered = hit;
    if (revealed) { revealed.el.removeAttribute(SCROLLBAR_REVEAL_ATTRIBUTE); revealed = null; }
    dwell = win.setTimeout(() => {
      dwell = undefined;
      if (hovered && hovered.el === hit.el && hovered.axis === hit.axis && revealValue(hit.axis)) showReveal(hit.el, hit.axis);
    }, SCROLLBAR_REVEAL_DELAY_MS);
  };

  const onPointerDown = (event: PointerEvent) => {
    if (!autoHideScrollbars() && !autoHideHorizontalScrollbars()) return;
    const hit = scrollbarHitAt(event.target, event.clientX, event.clientY);
    if (!hit || !revealValue(hit.axis)) return;
    dropPress();
    clearDwell();
    const touch = event.pointerType === "touch" || event.pointerType === "pen";
    const held: Press = { el: hit.el, axis: hit.axis, pointerId: event.pointerId, touch, x: event.clientX, y: event.clientY, timer: undefined };
    press = held;
    if (touch) {
      held.timer = win.setTimeout(() => {
        held.timer = undefined;
        if (press === held && revealValue(hit.axis)) showReveal(hit.el, hit.axis);
      }, SCROLLBAR_REVEAL_DELAY_MS);
      return;
    }
    showReveal(hit.el, hit.axis);
  };

  const onPointerUp = (event: PointerEvent) => {
    if (!press || event.pointerId !== press.pointerId) return;
    const wasTouch = press.touch;
    dropPress();
    if (wasTouch || scrollbarRevealOnPressOnly()) { hideReveal(); return; }
    // A mouse release still over an auto-hidden bar keeps it shown until the
    // pointer moves off (the default hover-dwell mode).
    const hit = scrollbarHitAt(event.target, event.clientX, event.clientY);
    if (!hit || !revealValue(hit.axis)) hideReveal();
  };

  const onPointerCancel = (event: PointerEvent) => {
    if (!press || event.pointerId !== press.pointerId) return;
    dropPress();
    hideReveal();
  };

  const onPointerOut = (event: PointerEvent) => {
    if (event.relatedTarget) return;
    dropPress();
    hideReveal();
  };

  const onBlur = () => {
    dropPress();
    hideReveal();
  };

  const onVisibility = () => {
    if (doc.visibilityState === "hidden") {
      dropPress();
      hideReveal();
    }
  };

  const setRootState = (vertical: boolean, horizontal: boolean) => {
    root.setAttribute(AUTO_HIDE_SCROLLBARS_ATTRIBUTE, vertical ? "true" : "false");
    root.setAttribute(AUTO_HIDE_HORIZONTAL_SCROLLBARS_ATTRIBUTE, horizontal ? "true" : "false");
    if (!vertical || !horizontal) {
      dropPress();
      hideReveal();
    }
  };
  setRootState(autoHideScrollbars(), autoHideHorizontalScrollbars());
  let disposeEffect = () => {};
  createRoot((dispose) => {
    disposeEffect = dispose;
    createEffect(() => {
      const vertical = autoHideScrollbars();
      const horizontal = autoHideHorizontalScrollbars();
      const pressOnly = scrollbarRevealOnPressOnly();
      setRootState(vertical, horizontal);
      if (pressOnly && !press) hideReveal();
    });
  });

  doc.addEventListener("pointermove", onPointerMove, true);
  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("pointerup", onPointerUp, true);
  doc.addEventListener("pointercancel", onPointerCancel, true);
  doc.addEventListener("pointerout", onPointerOut, true);
  win.addEventListener("blur", onBlur);
  doc.addEventListener("visibilitychange", onVisibility);

  return () => {
    disposeEffect();
    doc.removeEventListener("pointermove", onPointerMove, true);
    doc.removeEventListener("pointerdown", onPointerDown, true);
    doc.removeEventListener("pointerup", onPointerUp, true);
    doc.removeEventListener("pointercancel", onPointerCancel, true);
    doc.removeEventListener("pointerout", onPointerOut, true);
    win.removeEventListener("blur", onBlur);
    doc.removeEventListener("visibilitychange", onVisibility);
    dropPress();
    hideReveal();
    root.removeAttribute(AUTO_HIDE_SCROLLBARS_ATTRIBUTE);
    root.removeAttribute(AUTO_HIDE_HORIZONTAL_SCROLLBARS_ATTRIBUTE);
  };
}