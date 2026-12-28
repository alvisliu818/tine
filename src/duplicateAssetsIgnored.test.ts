// @vitest-environment jsdom
// Device-local ignore list for duplicate-asset groups: sorted-name keys,
// per-graph persistence, and restore/clear.
import { afterEach, expect, it } from "vitest";
import {
  duplicateGroupKey, duplicateGroupKeyForCopies, ignoreDuplicateGroup,
  ignoredDuplicateGroups, restoreIgnoredDuplicateGroups, snapshotIgnoredDuplicateGroups,
  unignoreAllDuplicateGroups, unignoreDuplicateGroup,
} from "./duplicateAssetsIgnored";
import { setGraphMeta } from "./graphSession";

afterEach(() => {
  unignoreAllDuplicateGroups();
  setGraphMeta(null);
  localStorage.clear();
});

it("keys duplicate groups by their sorted member names", () => {
  expect(duplicateGroupKey(["b.png", "a.png"])).toBe(duplicateGroupKey(["a.png", "b.png"]));
  expect(duplicateGroupKeyForCopies([{ name: "b.png" }, { name: "a.png" }]))
    .toBe(duplicateGroupKey(["a.png", "b.png"]));
  expect(duplicateGroupKey(["a.png", "b.png"])).not.toBe(duplicateGroupKey(["a.png", "c.png"]));
});

it("ignores, persists and restores duplicate groups per graph root", () => {
  setGraphMeta({ root: "/graphs/a" } as never);
  expect(ignoreDuplicateGroup(["copy.png", "origin.png"])).toBe(true);
  expect(ignoreDuplicateGroup(["origin.png", "copy.png"])).toBe(false);
  expect(ignoreDuplicateGroup(["only.png"])).toBe(false);
  expect(ignoredDuplicateGroups()).toHaveLength(1);
  expect(ignoredDuplicateGroups()[0].names).toEqual(["copy.png", "origin.png"]);
  const saved = JSON.parse(localStorage.getItem("tine.duplicateAssetsIgnored")!);
  expect(saved["/graphs/a"]).toHaveLength(1);

  setGraphMeta({ root: "/graphs/b" } as never);
  expect(ignoredDuplicateGroups()).toEqual([]);

  setGraphMeta({ root: "/graphs/a" } as never);
  unignoreDuplicateGroup(duplicateGroupKey(["copy.png", "origin.png"]));
  expect(ignoredDuplicateGroups()).toEqual([]);
  expect(localStorage.getItem("tine.duplicateAssetsIgnored")).toBeNull();
});

it("snapshots ignored groups and restores them without duplicates", () => {
  setGraphMeta({ root: "/graphs/a" } as never);
  ignoreDuplicateGroup(["a.png", "b.png"]);
  ignoreDuplicateGroup(["a.png", "c.png"]);
  const snapshot = snapshotIgnoredDuplicateGroups();
  unignoreAllDuplicateGroups();
  expect(ignoredDuplicateGroups()).toEqual([]);
  ignoreDuplicateGroup(["b.png", "c.png"]);
  restoreIgnoredDuplicateGroups(snapshot);
  expect(ignoredDuplicateGroups()).toHaveLength(3);
  restoreIgnoredDuplicateGroups(snapshot);
  expect(ignoredDuplicateGroups()).toHaveLength(3);
});