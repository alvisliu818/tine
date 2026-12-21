// Wide tables scroll sideways only when the device preference says so; the
// default matches Logseq (wrap to fit the pane).

import { afterEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  initTableHorizontalScroll, resetTableHorizontalScrollForTests, setTableHorizontalScroll, tableHorizontalScroll,
} from "./tableLayoutSetting";

afterEach(() => {
  resetTableHorizontalScrollForTests(false);
  vi.restoreAllMocks();
});

it("defaults to wrapping wide tables to fit the pane", () => {
  resetTableHorizontalScrollForTests(false);
  expect(tableHorizontalScroll()).toBe(false);
});

it("applies the choice and persists it on this device", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setTableHorizontalScroll(true);
  expect(tableHorizontalScroll()).toBe(true);
  // Persistence is queued by preferenceWrites; the choice applies immediately.
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(saved).toHaveBeenCalledWith("table_horizontal_scroll", true);
});

it("reads the device value at startup", async () => {
  vi.spyOn(backend(), "getAppBool").mockResolvedValue(true);
  await initTableHorizontalScroll();
  expect(tableHorizontalScroll()).toBe(true);
});
