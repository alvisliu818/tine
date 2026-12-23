// The fold-arrow hover scope is a device preference, off by default so the
// existing hover-anywhere reveal stays the default.

import { afterEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  collapseToggleHoverLeft, initCollapseToggleSetting, resetCollapseToggleSettingForTests, setCollapseToggleHoverLeft,
} from "./collapseToggleSetting";

afterEach(() => {
  resetCollapseToggleSettingForTests(false);
  vi.restoreAllMocks();
});

it("defaults to the existing hover-anywhere reveal", () => {
  resetCollapseToggleSettingForTests(false);
  expect(collapseToggleHoverLeft()).toBe(false);
});

it("applies the choice and persists it on this device", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setCollapseToggleHoverLeft(true);
  expect(collapseToggleHoverLeft()).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(saved).toHaveBeenCalledWith("collapse_toggle_hover_left", true);
});

it("reads the device value at startup", async () => {
  vi.spyOn(backend(), "getAppBool").mockResolvedValue(true);
  await initCollapseToggleSetting();
  expect(collapseToggleHoverLeft()).toBe(true);
});
