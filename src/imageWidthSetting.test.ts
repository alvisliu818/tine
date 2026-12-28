import { afterEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  imageMaxWidthEditor,
  initImageWidthSetting,
  resetImageWidthSettingForTests,
  setImageMaxWidthEditor,
} from "./imageWidthSetting";

afterEach(() => {
  resetImageWidthSettingForTests(true);
  vi.restoreAllMocks();
});

it("caps images at the editor width by default", () => {
  resetImageWidthSettingForTests(true);
  expect(imageMaxWidthEditor()).toBe(true);
});

it("applies the choice and persists it on this device", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setImageMaxWidthEditor(false);
  expect(imageMaxWidthEditor()).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(saved).toHaveBeenCalledWith("image_max_width_editor", false);
});

it("reads the device value at startup", async () => {
  const read = vi.spyOn(backend(), "getAppBool").mockResolvedValue(false);
  await initImageWidthSetting();
  expect(read).toHaveBeenCalledWith("image_max_width_editor", true);
  expect(imageMaxWidthEditor()).toBe(false);
});