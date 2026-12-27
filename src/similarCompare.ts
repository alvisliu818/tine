/** Read-only block-level comparison for the similar-pages dialog.
 *
 *  Blocks are flattened in document order (iteratively, so a very deep outline
 *  cannot overflow the stack) and aligned with an LCS over normalized block
 *  text. Consecutive removals/additions pair up as "changed" rows; runs of
 *  identical blocks stay grouped so the view can fold them away and show only
 *  what differs. The page title is not a block, so two copies with different
 *  names still compare as identical bodies. */
import type { BlockDto } from "./types";

export interface CompareBlock {
  id: string;
  raw: string;
  depth: number;
}

export type CompareRowKind = "same" | "changed" | "removed" | "added";

export interface CompareRow {
  kind: CompareRowKind;
  left?: CompareBlock;
  right?: CompareBlock;
}

export interface CompareResult {
  rows: CompareRow[];
  same: number;
  diff: number;
}

export type CompareSegment =
  | { kind: "same"; key: string; rows: CompareRow[] }
  | { kind: "diff"; key: string; row: CompareRow };

/** Guards the LCS table at ~16 MB; past it the middle is compared positionally. */
const MAX_DP_CELLS = 4_000_000;

/** Trailing whitespace and line-ending differences are not content changes. */
export function compareSignature(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .trim();
}

/** Document-order flattening of the block tree, with nesting depth. */
export function flattenBlocks(blocks: BlockDto[]): CompareBlock[] {
  const out: CompareBlock[] = [];
  const pending: { block: BlockDto; depth: number }[] = [];
  for (let i = blocks.length - 1; i >= 0; i--) pending.push({ block: blocks[i], depth: 0 });
  while (pending.length) {
    const { block, depth } = pending.pop()!;
    out.push({ id: block.id, raw: block.raw, depth });
    const children = block.children ?? [];
    for (let i = children.length - 1; i >= 0; i--) pending.push({ block: children[i], depth: depth + 1 });
  }
  return out;
}

type Op =
  | { kind: "same"; left: CompareBlock; right: CompareBlock }
  | { kind: "removed"; left: CompareBlock }
  | { kind: "added"; right: CompareBlock };

function pairHunk(ops: Op[]): CompareRow[] {
  const left: CompareBlock[] = [];
  const right: CompareBlock[] = [];
  for (const op of ops) {
    if (op.kind === "removed") left.push(op.left);
    else if (op.kind === "added") right.push(op.right);
  }
  const rows: CompareRow[] = [];
  const paired = Math.min(left.length, right.length);
  for (let i = 0; i < paired; i++) rows.push({ kind: "changed", left: left[i], right: right[i] });
  for (let i = paired; i < left.length; i++) rows.push({ kind: "removed", left: left[i] });
  for (let i = paired; i < right.length; i++) rows.push({ kind: "added", right: right[i] });
  return rows;
}

function collapseRuns(ops: Op[]): CompareRow[] {
  const rows: CompareRow[] = [];
  let hunk: Op[] = [];
  const flush = () => {
    if (hunk.length) {
      rows.push(...pairHunk(hunk));
      hunk = [];
    }
  };
  for (const op of ops) {
    if (op.kind === "same") {
      flush();
      rows.push({ kind: "same", left: op.left, right: op.right });
    } else {
      hunk.push(op);
    }
  }
  flush();
  return rows;
}

/** Compare two pages' blocks. The prefix and suffix of identical blocks are
 *  matched without touching the DP table, so near duplicates stay O(changed²). */
export function compareBlocks(leftBlocks: BlockDto[], rightBlocks: BlockDto[]): CompareResult {
  const left = flattenBlocks(leftBlocks);
  const right = flattenBlocks(rightBlocks);
  const sigLeft = left.map((block) => compareSignature(block.raw));
  const sigRight = right.map((block) => compareSignature(block.raw));
  const rows: CompareRow[] = [];

  let prefix = 0;
  while (prefix < left.length && prefix < right.length && sigLeft[prefix] === sigRight[prefix]) {
    rows.push({ kind: "same", left: left[prefix], right: right[prefix] });
    prefix++;
  }
  let endLeft = left.length;
  let endRight = right.length;
  while (endLeft > prefix && endRight > prefix && sigLeft[endLeft - 1] === sigRight[endRight - 1]) {
    endLeft--;
    endRight--;
  }

  const midLeft = left.slice(prefix, endLeft);
  const midRight = right.slice(prefix, endRight);
  const sigMidLeft = sigLeft.slice(prefix, endLeft);
  const sigMidRight = sigRight.slice(prefix, endRight);
  const n = midLeft.length;
  const m = midRight.length;
  if (n > 0 || m > 0) {
    if (n > 0 && m > 0 && n * m <= MAX_DP_CELLS) {
      const width = m + 1;
      const table = new Uint32Array((n + 1) * width);
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          const at = i * width + j;
          table[at] = sigMidLeft[i] === sigMidRight[j]
            ? table[(i + 1) * width + j + 1] + 1
            : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
        }
      }
      const ops: Op[] = [];
      let i = 0;
      let j = 0;
      while (i < n || j < m) {
        if (i < n && j < m && sigMidLeft[i] === sigMidRight[j]) {
          ops.push({ kind: "same", left: midLeft[i], right: midRight[j] });
          i++;
          j++;
        } else if (j < m && (i === n || table[i * width + j + 1] >= table[(i + 1) * width + j])) {
          ops.push({ kind: "added", right: midRight[j] });
          j++;
        } else {
          ops.push({ kind: "removed", left: midLeft[i] });
          i++;
        }
      }
      rows.push(...collapseRuns(ops));
    } else {
      const paired = Math.min(n, m);
      for (let i = 0; i < paired; i++) {
        rows.push({
          kind: sigMidLeft[i] === sigMidRight[i] ? "same" : "changed",
          left: midLeft[i],
          right: midRight[i],
        });
      }
      for (let i = paired; i < n; i++) rows.push({ kind: "removed", left: midLeft[i] });
      for (let i = paired; i < m; i++) rows.push({ kind: "added", right: midRight[i] });
    }
  }
  for (let i = 0; i < left.length - endLeft; i++) {
    rows.push({ kind: "same", left: left[endLeft + i], right: right[endRight + i] });
  }

  let same = 0;
  for (const row of rows) if (row.kind === "same") same++;
  return { rows, same, diff: rows.length - same };
}

/** Group consecutive identical rows for folding; differing rows stay separate. */
export function compareSegments(rows: CompareRow[]): CompareSegment[] {
  const segments: CompareSegment[] = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i].kind !== "same") {
      segments.push({ kind: "diff", key: `d${i}`, row: rows[i] });
      i++;
      continue;
    }
    const start = i;
    while (i < rows.length && rows[i].kind === "same") i++;
    segments.push({ kind: "same", key: `s${start}`, rows: rows.slice(start, i) });
  }
  return segments;
}