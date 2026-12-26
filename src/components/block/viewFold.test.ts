import { afterEach, describe, expect, it } from "vitest";
import { bumpGraphEpoch } from "../../graphSession";
import { resetStore } from "../../document";
import { dropViewFolds, viewFoldSurface } from "./viewFold";

afterEach(() => {
  resetStore();
  bumpGraphEpoch();
});

describe("presentation-only view folds", () => {
  it("snapshots the first stored fold per view and keeps toggles in that view only", () => {
    const a = viewFoldSurface("sidebar:a");
    const b = viewFoldSurface("sidebar:b");
    expect(a.collapsed("parent", true)).toBe(true);
    // A later document change does not move the already-read view.
    expect(a.collapsed("parent", false)).toBe(true);
    // Another view snapshots its own opening state.
    expect(b.collapsed("parent", false)).toBe(false);

    a.toggle("parent", true);
    expect(a.collapsed("parent", true)).toBe(false);
    expect(b.collapsed("parent", false)).toBe(false);

    a.setMany(["child-1", "child-2"], true);
    expect(a.collapsed("child-1", false)).toBe(true);
    expect(b.collapsed("child-1", false)).toBe(false);
    // Only a fold this view made counts as its own: the source state it merely read is not one.
    expect(a.collapsed("untouched", true)).toBe(true);
    expect(a.foldedHere?.("untouched")).toBeUndefined();
    expect(a.foldedHere?.("parent")).toBe(false);
    expect(a.foldedHere?.("child-1")).toBe(true);
    expect(b.foldedHere?.("parent")).toBeUndefined();
    expect(b.foldedHere?.("child-1")).toBeUndefined();
  });

  it("drops one closed view and starts over on a graph epoch change", () => {
    const a = viewFoldSurface("pane:one");
    const b = viewFoldSurface("pane:two");
    a.toggle("parent", false);
    b.toggle("parent", false);
    expect(a.collapsed("parent", false)).toBe(true);
    expect(b.collapsed("parent", false)).toBe(true);

    dropViewFolds("pane:one");
    expect(a.collapsed("parent", true)).toBe(true);
    expect(b.collapsed("parent", false)).toBe(true);

    bumpGraphEpoch();
    expect(a.collapsed("parent", true)).toBe(true);
    expect(b.collapsed("parent", true)).toBe(true);
  });
});
