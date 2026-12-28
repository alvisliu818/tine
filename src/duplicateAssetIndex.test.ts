import { describe, expect, it } from "vitest";
import {
  buildDuplicateAssetIndex,
  collectBlockAssetRefs,
  duplicatesForBlock,
  foldAssetName,
} from "./duplicateAssetIndex";
import { duplicateGroupKey } from "./duplicateAssetsIgnored";
import type { DuplicateAssetGroup } from "./types";

const group = (hash: string, names: string[], referenced: string[] = []): DuplicateAssetGroup => ({
  hash,
  size: 10,
  wasted_bytes: 10 * (names.length - 1),
  copies: names.map((name) => ({
    name, size: 10, modified: null,
    referenced: referenced.includes(name),
    referenced_by: referenced.includes(name) ? [{ name: "P", kind: "page" }] : [],
  })),
});

describe("collectBlockAssetRefs", () => {
  it("extracts Markdown, Org, macro, HTML and encoded asset references", () => {
    expect(collectBlockAssetRefs("![photo](../assets/photo.png)")).toEqual(["photo.png"]);
    expect(collectBlockAssetRefs("[pdf](../assets/nested/doc%20one.pdf)")).toEqual(["nested/doc one.pdf"]);
    expect(collectBlockAssetRefs("![photo](<../assets/my photo.png>)")).toEqual(["my photo.png"]);
    expect(collectBlockAssetRefs("[[../assets/org photo.png][label]]")).toEqual(["org photo.png"]);
    expect(collectBlockAssetRefs("{{img ../assets/macro.png}}")).toEqual(["macro.png"]);
    expect(collectBlockAssetRefs('<img src="../assets/html photo.png">')).toEqual(["html photo.png"]);
    expect(collectBlockAssetRefs("see assets/plain.png.")).toEqual(["plain.png"]);
    expect(collectBlockAssetRefs("![a](../assets/a.png) and ![b](../assets/a.png)")).toEqual(["a.png"]);
  });

  it("ignores remote URLs and non-assets paths", () => {
    expect(collectBlockAssetRefs("![remote](https://example.com/assets/remote.png)")).toEqual([]);
    expect(collectBlockAssetRefs('<img src="https://cdn.example/assets/x.png">')).toEqual([]);
    expect(collectBlockAssetRefs("plain prose with myassets/photo.png")).toEqual([]);
    expect(collectBlockAssetRefs("empty assets/ and nothing else")).toEqual([]);
  });
});

describe("duplicatesForBlock", () => {
  const photoNames = ["photo.png", "photo-copy.png", "nested/photo-2.png"];
  const photoGroup = { groupKey: duplicateGroupKey(photoNames), groupNames: photoNames };
  const abcNames = ["a.png", "b.png", "c.png"];
  const abcGroup = { groupKey: duplicateGroupKey(abcNames), groupNames: abcNames };
  const index = buildDuplicateAssetIndex([
    group("a".repeat(64), photoNames, ["photo.png"]),
    group("b".repeat(64), abcNames, ["a.png"]),
  ]);

  it("returns the other copies of the referenced resource, not the referenced one", () => {
    expect(duplicatesForBlock(index, "![photo](../assets/photo.png)")).toEqual([
      { name: "photo-copy.png", source: "photo.png", ...photoGroup, trashable: true },
      { name: "nested/photo-2.png", source: "photo.png", ...photoGroup, trashable: true },
    ]);
  });

  it("omits copies the block already references itself", () => {
    expect(duplicatesForBlock(index, "![a](../assets/a.png) ![b](../assets/b.png)")).toEqual([
      { name: "c.png", source: "a.png", ...abcGroup, trashable: true },
    ]);
    expect(duplicatesForBlock(index, "![a](../assets/a.png) ![b](../assets/b.png) ![c](../assets/c.png)")).toEqual([]);
  });

  it("matches case-insensitively and deduplicates across multiple references", () => {
    expect(foldAssetName(" Photo.PNG ")).toBe("photo.png");
    expect(duplicatesForBlock(index, "![one](../assets/photo.png) ![two](../assets/PHOTO.PNG)")).toEqual([
      { name: "photo-copy.png", source: "photo.png", ...photoGroup, trashable: true },
      { name: "nested/photo-2.png", source: "photo.png", ...photoGroup, trashable: true },
    ]);
  });

  it("skips ignored duplicate groups", () => {
    const ignored = new Set([duplicateGroupKey(["photo.png", "photo-copy.png", "nested/photo-2.png"])]);
    expect(duplicatesForBlock(index, "![photo](../assets/photo.png)", ignored)).toEqual([]);
    expect(duplicatesForBlock(index, "![a](../assets/a.png)", ignored)).toEqual([
      { name: "b.png", source: "a.png", ...abcGroup, trashable: true },
      { name: "c.png", source: "a.png", ...abcGroup, trashable: true },
    ]);
  });

  it("marks copies as not trashable when no copy in the group is referenced", () => {
    const names = ["one.png", "two.png"];
    const unreferenced = buildDuplicateAssetIndex([group("c".repeat(64), names)]);
    expect(duplicatesForBlock(unreferenced, "![one](../assets/one.png)")).toEqual([
      {
        name: "two.png",
        source: "one.png",
        groupKey: duplicateGroupKey(names),
        groupNames: names,
        trashable: false,
      },
    ]);
  });

  it("returns nothing for blocks without a duplicated resource", () => {
    expect(duplicatesForBlock(index, "![other](../assets/other.png)")).toEqual([]);
    expect(duplicatesForBlock(index, "no assets here")).toEqual([]);
  });
});