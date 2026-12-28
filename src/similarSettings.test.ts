import { afterEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  ignoreBlankDuplicates, initSimilarSettings, resetSimilarSettingsForTests, setIgnoreBlankDuplicates,
} from "./similarSettings";

afterEach(() => {
  resetSimilarSettingsForTests(true);
  vi.restoreAllMocks();
});

it("defaults to treating blank pages as not duplicate", () => {
  resetSimilarSettingsForTests(true);
  expect(ignoreBlankDuplicates()).toBe(true);
});

it("applies the choice and persists it on this device", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setIgnoreBlankDuplicates(false);
  expect(ignoreBlankDuplicates()).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(saved).toHaveBeenCalledWith("similar_ignore_blank", false);
});

it("reads the device value at startup", async () => {
  const read = vi.spyOn(backend(), "getAppBool").mockResolvedValue(false);
  await initSimilarSettings();
  expect(read).toHaveBeenCalledWith("similar_ignore_blank", true);
  expect(ignoreBlankDuplicates()).toBe(false);
});