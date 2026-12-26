// Scrollbars rest hidden by default; vertical and horizontal auto-hide are
// independent device preferences.

import { afterEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  autoHideHorizontalScrollbars, autoHideScrollbars, initAutoHideScrollbars,
  resetAutoHideScrollbarsForTests, scrollbarRevealOnPressOnly,
  setAutoHideHorizontalScrollbars, setAutoHideScrollbars, setScrollbarRevealOnPressOnly,
} from "./autoHideScrollbars";

afterEach(() => {
  resetAutoHideScrollbarsForTests(true);
  vi.restoreAllMocks();
});

it("hides resting vertical and horizontal scrollbars by default", () => {
  resetAutoHideScrollbarsForTests(true);
  expect(autoHideScrollbars()).toBe(true);
  expect(autoHideHorizontalScrollbars()).toBe(true);
  expect(scrollbarRevealOnPressOnly()).toBe(false);
});

it("applies the vertical choice and persists it on this device", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setAutoHideScrollbars(false);
  expect(autoHideScrollbars()).toBe(false);
  expect(autoHideHorizontalScrollbars()).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(saved).toHaveBeenCalledWith("auto_hide_scrollbars", false);
});

it("applies the horizontal choice separately and persists it on this device", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setAutoHideHorizontalScrollbars(false);
  expect(autoHideScrollbars()).toBe(true);
  expect(autoHideHorizontalScrollbars()).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(saved).toHaveBeenCalledWith("auto_hide_horizontal_scrollbars", false);
});

it("applies the press-only reveal choice and persists it on this device", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setScrollbarRevealOnPressOnly(true);
  expect(scrollbarRevealOnPressOnly()).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(saved).toHaveBeenCalledWith("scrollbar_reveal_on_press_only", true);
});

it("reads the device values at startup", async () => {
  vi.spyOn(backend(), "getAppBool").mockImplementation(async (key) =>
    key === "auto_hide_scrollbars" || key === "scrollbar_reveal_on_press_only");
  await initAutoHideScrollbars();
  expect(autoHideScrollbars()).toBe(true);
  expect(autoHideHorizontalScrollbars()).toBe(false);
  expect(scrollbarRevealOnPressOnly()).toBe(true);
});