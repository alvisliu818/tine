import { afterEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  ignoreBlankDuplicates, initSimilarSettings, resetSimilarSettingsForTests, setIgnoreBlankDuplicates,
  SIMILAR_ROW_CONTROLS, setSimilarRowVisible, similarRowPageProperty, similarRowVisible,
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

it("defaults every page-title similar row to visible", () => {
  resetSimilarSettingsForTests(true);
  expect(SIMILAR_ROW_CONTROLS.map((row) => `${row.id}:${row.settingKey}:${row.pageProperty}`)).toEqual([
    "exact:similar_show_exact:tine.hide-similar-exact",
    "near:similar_show_near:tine.hide-similar-near",
    "name:similar_show_name:tine.hide-similar-name",
    "topic:similar_show_topic:tine.hide-similar-topic",
  ]);
  for (const row of SIMILAR_ROW_CONTROLS) {
    expect(similarRowVisible(row.id)).toBe(true);
    expect(similarRowPageProperty(row.id)).toBe(row.pageProperty);
  }
});

it("applies and persists each similar-row visibility choice", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  for (const row of SIMILAR_ROW_CONTROLS) {
    setSimilarRowVisible(row.id, false);
    expect(similarRowVisible(row.id)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(saved).toHaveBeenCalledWith(row.settingKey, false);
    setSimilarRowVisible(row.id, true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(saved).toHaveBeenCalledWith(row.settingKey, true);
  }
});

it("reads all four similar-row visibility choices at startup", async () => {
  const read = vi.spyOn(backend(), "getAppBool").mockImplementation(async (key, fallback) =>
    key === "similar_show_near" ? false : fallback);
  await initSimilarSettings();
  expect(read).toHaveBeenCalledWith("similar_show_exact", true);
  expect(read).toHaveBeenCalledWith("similar_show_near", true);
  expect(read).toHaveBeenCalledWith("similar_show_name", true);
  expect(read).toHaveBeenCalledWith("similar_show_topic", true);
  expect(similarRowVisible("exact")).toBe(true);
  expect(similarRowVisible("near")).toBe(false);
  expect(similarRowVisible("name")).toBe(true);
  expect(similarRowVisible("topic")).toBe(true);
});