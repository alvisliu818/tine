// The guide-line click preference is device-wide and on by default: clicking
// the vertical indent line after a block collapses all its descendants.

import { afterEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  collapseGuideLineAlwaysFold, initCollapseGuideLineSetting, resetCollapseGuideLineSettingForTests, setCollapseGuideLineAlwaysFold,
} from "./collapseGuideSetting";

afterEach(() => {
  resetCollapseGuideLineSettingForTests(true);
  vi.restoreAllMocks();
});

it("defaults to always folding descendants", () => {
  resetCollapseGuideLineSettingForTests(true);
  expect(collapseGuideLineAlwaysFold()).toBe(true);
});

it("applies the choice and persists it on this device", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setCollapseGuideLineAlwaysFold(false);
  expect(collapseGuideLineAlwaysFold()).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(saved).toHaveBeenCalledWith("collapse_guide_line_always_fold", false);
});

it("reads the device value at startup", async () => {
  vi.spyOn(backend(), "getAppBool").mockResolvedValue(false);
  await initCollapseGuideLineSetting();
  expect(collapseGuideLineAlwaysFold()).toBe(false);
});
