// A flat outline is a device preference, off by default as in Logseq; the level
// then rides on the bullet's colour, cycling through the six palette hues.

import { afterEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  FLAT_BULLET_LEVELS, flatBulletColor, flattenOutline, initFlattenOutline, resetFlattenOutlineForTests, setFlattenOutline,
} from "./flattenOutlineSetting";

afterEach(() => {
  resetFlattenOutlineForTests(false);
  vi.restoreAllMocks();
});

it("defaults to the indented outline", () => {
  resetFlattenOutlineForTests(false);
  expect(flattenOutline()).toBe(false);
});

it("applies the choice and persists it on this device", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setFlattenOutline(true);
  expect(flattenOutline()).toBe(true);
  // Persistence is queued by preferenceWrites; the choice applies immediately.
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(saved).toHaveBeenCalledWith("flatten_outline", true);
});

it("reads the device value at startup", async () => {
  vi.spyOn(backend(), "getAppBool").mockResolvedValue(true);
  await initFlattenOutline();
  expect(flattenOutline()).toBe(true);
});

it("colours a bullet from its level and cycles the palette", () => {
  expect(flatBulletColor(0)).toBe("var(--flat-bullet-1)");
  expect(flatBulletColor(FLAT_BULLET_LEVELS - 1)).toBe(`var(--flat-bullet-${FLAT_BULLET_LEVELS})`);
  expect(flatBulletColor(FLAT_BULLET_LEVELS)).toBe("var(--flat-bullet-1)");
});
