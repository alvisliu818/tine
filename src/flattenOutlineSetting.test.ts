// A flat outline is a device preference, off by default as in Logseq; the level
// then rides on the bullet's colour, cycling through the six palette hues. Its
// three structure cues — level numbers, level-change arrows, bullet dots — are
// separate device choices, all on by default.

import { afterEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  FLAT_BULLET_LEVELS, flatBulletColor, flatLevelNumbers, flatOutlineArrows, flatOutlineBullets, flattenOutline, initFlattenOutline,
  resetFlattenOutlineForTests, setFlatLevelNumbers, setFlatOutlineArrows, setFlatOutlineBullets, setFlattenOutline,
} from "./flattenOutlineSetting";

afterEach(() => {
  resetFlattenOutlineForTests(false);
  vi.restoreAllMocks();
});

it("defaults to the indented outline, with its cues on", () => {
  resetFlattenOutlineForTests(false);
  expect(flattenOutline()).toBe(false);
  expect(flatLevelNumbers()).toBe(true);
  expect(flatOutlineArrows()).toBe(true);
  expect(flatOutlineBullets()).toBe(true);
});

it("applies the choice and persists it on this device", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setFlattenOutline(true);
  expect(flattenOutline()).toBe(true);
  // Persistence is queued by preferenceWrites; the choice applies immediately.
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(saved).toHaveBeenCalledWith("flatten_outline", true);
});

it("switches each cue independently and persists each on this device", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setFlatLevelNumbers(false);
  setFlatOutlineArrows(false);
  setFlatOutlineBullets(false);
  expect([flatLevelNumbers(), flatOutlineArrows(), flatOutlineBullets()]).toEqual([false, false, false]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(saved).toHaveBeenCalledWith("flatten_outline_numbers", false);
  expect(saved).toHaveBeenCalledWith("flatten_outline_arrows", false);
  expect(saved).toHaveBeenCalledWith("flatten_outline_bullets", false);
});

it("reads the device value at startup", async () => {
  vi.spyOn(backend(), "getAppBool").mockResolvedValue(true);
  await initFlattenOutline();
  expect(flattenOutline()).toBe(true);
  expect([flatLevelNumbers(), flatOutlineArrows(), flatOutlineBullets()]).toEqual([true, true, true]);
});

it("colours a bullet from its level and cycles the palette", () => {
  expect(flatBulletColor(0)).toBe("var(--flat-bullet-1)");
  expect(flatBulletColor(FLAT_BULLET_LEVELS - 1)).toBe(`var(--flat-bullet-${FLAT_BULLET_LEVELS})`);
  expect(flatBulletColor(FLAT_BULLET_LEVELS)).toBe("var(--flat-bullet-1)");
});
