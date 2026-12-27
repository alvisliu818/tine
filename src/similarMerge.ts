/** Pure preview for merging one similar page into another through the existing
 *  page-merge path: the survivor keeps its body, then the merged page's body
 *  blocks are appended; aliases are united and references point at the survivor.
 *  Duplicate blocks are not dropped by that merge, so the preview marks them. */
import { compareSignature, flattenBlocks, type CompareBlock } from "./similarCompare";
import type { BlockDto } from "./types";

export interface MergePreviewBlock {
  block: CompareBlock;
  from: "keep" | "source";
  duplicate: boolean;
}

export interface MergePreview {
  keepCount: number;
  sourceCount: number;
  duplicateCount: number;
  blocks: MergePreviewBlock[];
}

/** Flatten both bodies into the merged order and flag every appended block whose
 *  normalized text already exists in the kept page (duplicates would repeat). */
export function mergeBlockPreview(keepBlocks: BlockDto[], sourceBlocks: BlockDto[]): MergePreview {
  const keep = flattenBlocks(keepBlocks);
  const source = flattenBlocks(sourceBlocks);
  const keepKeys = new Set(keep.map((block) => compareSignature(block.raw)).filter((key) => key.length > 0));
  const blocks: MergePreviewBlock[] = keep.map((block) => ({ block, from: "keep", duplicate: false }));
  let duplicateCount = 0;
  for (const block of source) {
    const duplicate = keepKeys.has(compareSignature(block.raw));
    if (duplicate) duplicateCount++;
    blocks.push({ block, from: "source", duplicate });
  }
  return { keepCount: keep.length, sourceCount: source.length, duplicateCount, blocks };
}