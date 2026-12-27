// Merge preview order and duplicate flags: keep blocks first, then source
// blocks appended; source blocks matching a kept block are flagged.
import { expect, it } from "vitest";
import { mergeBlockPreview } from "./similarMerge";
import type { BlockDto } from "./types";

const block = (id: string, raw: string, children: BlockDto[] = []): BlockDto => ({
  id, raw, collapsed: false, children,
});

it("lists kept blocks then appended source blocks and flags duplicates", () => {
  const preview = mergeBlockPreview(
    [block("k1", "shared line"), block("k2", "keep only", [block("k2c", "nested keep")])],
    [block("s1", "shared line"), block("s2", "source only"), block("s3", "shared line  "), block("s4", "")],
  );
  expect(preview.keepCount).toBe(3);
  expect(preview.sourceCount).toBe(4);
  expect(preview.duplicateCount).toBe(2);
  expect(preview.blocks.map((item) => `${item.from}:${item.duplicate ? "dup" : "new"}:${item.block.depth}:${item.block.raw}`)).toEqual([
    "keep:new:0:shared line",
    "keep:new:0:keep only",
    "keep:new:1:nested keep",
    "source:dup:0:shared line",
    "source:new:0:source only",
    "source:dup:0:shared line  ",
    "source:new:0:",
  ]);
});

it("does not count empty blocks as duplicates and handles empty pages", () => {
  const preview = mergeBlockPreview([block("k1", "")], [block("s1", "  "), block("s2", "real")]);
  expect(preview.keepCount).toBe(1);
  expect(preview.sourceCount).toBe(2);
  expect(preview.duplicateCount).toBe(0);
  expect(mergeBlockPreview([], [])).toEqual({ keepCount: 0, sourceCount: 0, duplicateCount: 0, blocks: [] });
});