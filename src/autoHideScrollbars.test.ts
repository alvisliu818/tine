// Scrollbars rest hidden by default; the device preference can restore
// always-visible scrollbars.

import { afterEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  autoHideScrollbars, initAutoHideScrollbars, resetAutoHideScrollbarsForTests, setAutoHideScrollbars,
} from "./autoHideScrollbars";

afterEach(() => {
  resetAutoHideScrollbarsForTests(true);
  vi.restoreAllMocks();
});

it("hides resting scrollbars by default", () => {
  resetAutoHideScrollbarsForTests(true);
  expect(autoHideScrollbars()).toBe(true);
});

it("applies the choice and persists it on this device", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setAutoHideScrollbars(false);
  expect(autoHideScrollbars()).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(saved).toHaveBeenCalledWith("auto_hide_scrollbars", false);
});

it("reads the device value at startup", async () => {
  vi.spyOn(backend(), "getAppBool").mockResolvedValue(false);
  await initAutoHideScrollbars();
  expect(autoHideScrollbars()).toBe(false);
});