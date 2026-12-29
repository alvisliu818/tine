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

export interface DuplicateTextSpan {
  start: number;
  end: number;
}

export interface DuplicateSideMark {
  /** The whole block text occurs on the other page. */
  whole: boolean;
  /** Shared text fragments inside a block that is not itself an exact copy. */
  spans: readonly DuplicateTextSpan[];
}

export interface DuplicateRowMark {
  left?: DuplicateSideMark;
  right?: DuplicateSideMark;
}

export interface DuplicateEvidence {
  byRow: ReadonlyMap<CompareRow, DuplicateRowMark>;
  /** Compare rows containing at least one whole duplicate block. */
  blocks: number;
  /** Compare rows whose differing block contains shared text fragments. */
  partial: number;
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

const TRAILING_SPACE_RE = /[ \t]+$/m;
const MULTISPACE_RE = /\s+/g;
const CRLF_RE = /\r\n?/g;

/** Trailing whitespace and line-ending differences are not content changes. */
export function compareSignature(raw: string): string {
  const normalized = raw.includes("\r") ? raw.replace(CRLF_RE, "\n") : raw;
  if (!TRAILING_SPACE_RE.test(normalized)) return normalized.trim();
  return normalized
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .trim();
}

/** Document-order flattening of the block tree, with nesting depth. */
export function flattenBlocks(blocks: BlockDto[]): CompareBlock[] {
  const out: CompareBlock[] = [];
  const pendingBlocks: BlockDto[] = [];
  const pendingDepths: number[] = [];
  for (let i = blocks.length - 1; i >= 0; i--) {
    pendingBlocks.push(blocks[i]);
    pendingDepths.push(0);
  }
  while (pendingBlocks.length) {
    const block = pendingBlocks.pop()!;
    const depth = pendingDepths.pop()!;
    out.push({ id: block.id, raw: block.raw, depth });
    const children = block.children ?? [];
    for (let i = children.length - 1; i >= 0; i--) {
      pendingBlocks.push(children[i]);
      pendingDepths.push(depth + 1);
    }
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

function pushPositionalOps(
  left: CompareBlock[],
  right: CompareBlock[],
  sigLeft: string[],
  sigRight: string[],
  l0: number,
  l1: number,
  r0: number,
  r1: number,
  ops: Op[],
): void {
  const n = l1 - l0;
  const m = r1 - r0;
  const paired = Math.min(n, m);
  for (let i = 0; i < paired; i++) {
    if (sigLeft[l0 + i] === sigRight[r0 + i]) {
      ops.push({ kind: "same", left: left[l0 + i], right: right[r0 + i] });
    } else {
      ops.push({ kind: "removed", left: left[l0 + i] });
      ops.push({ kind: "added", right: right[r0 + i] });
    }
  }
  for (let i = paired; i < n; i++) ops.push({ kind: "removed", left: left[l0 + i] });
  for (let i = paired; i < m; i++) ops.push({ kind: "added", right: right[r0 + i] });
}

/** Unique block signatures that appear once on each side, ordered by a LIS
 *  over their right-side positions. Large near-duplicate pages often exceed
 *  the DP cell budget; anchoring on these blocks keeps one inserted heading
 *  from shifting every following block into a false "changed" row. */
function uniqueAnchors(
  sigLeft: string[],
  sigRight: string[],
  l0: number,
  l1: number,
  r0: number,
  r1: number,
): [number, number][] {
  const rightIndex = new Map<string, number>();
  const rightDuplicate = new Set<string>();
  for (let j = r0; j < r1; j++) {
    const key = sigRight[j];
    if (rightIndex.has(key)) rightDuplicate.add(key);
    else rightIndex.set(key, j);
  }
  const leftCounts = new Map<string, number>();
  for (let i = l0; i < l1; i++) {
    const key = sigLeft[i];
    leftCounts.set(key, (leftCounts.get(key) ?? 0) + 1);
  }
  const pairs: { l: number; r: number }[] = [];
  for (let i = l0; i < l1; i++) {
    const key = sigLeft[i];
    if (leftCounts.get(key) !== 1 || rightDuplicate.has(key)) continue;
    const j = rightIndex.get(key);
    if (j !== undefined) pairs.push({ l: i, r: j });
  }
  if (!pairs.length) return [];
  const tails: number[] = [];
  const previous = new Int32Array(pairs.length).fill(-1);
  for (let p = 0; p < pairs.length; p++) {
    const r = pairs[p].r;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]].r < r) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) previous[p] = tails[lo - 1];
    tails[lo] = p;
  }
  const anchors: [number, number][] = [];
  let cursor = tails[tails.length - 1];
  while (cursor >= 0) {
    anchors.push([pairs[cursor].l, pairs[cursor].r]);
    cursor = previous[cursor];
  }
  anchors.reverse();
  return anchors;
}

function diffRange(
  left: CompareBlock[],
  right: CompareBlock[],
  sigLeft: string[],
  sigRight: string[],
  l0: number,
  l1: number,
  r0: number,
  r1: number,
  ops: Op[],
  depth: number,
): void {
  while (l0 < l1 && r0 < r1 && sigLeft[l0] === sigRight[r0]) {
    ops.push({ kind: "same", left: left[l0], right: right[r0] });
    l0++;
    r0++;
  }
  let sl = l1;
  let sr = r1;
  while (sl > l0 && sr > r0 && sigLeft[sl - 1] === sigRight[sr - 1]) {
    sl--;
    sr--;
  }
  const n = sl - l0;
  const m = sr - r0;
  if (n === 0) {
    for (let j = r0; j < sr; j++) ops.push({ kind: "added", right: right[j] });
  } else if (m === 0) {
    for (let i = l0; i < sl; i++) ops.push({ kind: "removed", left: left[i] });
  } else if (n * m <= MAX_DP_CELLS) {
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        const at = i * width + j;
        table[at] = sigLeft[l0 + i] === sigRight[r0 + j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && sigLeft[l0 + i] === sigRight[r0 + j]) {
        ops.push({ kind: "same", left: left[l0 + i], right: right[r0 + j] });
        i++;
        j++;
      } else if (j < m && (i === n || table[i * width + j + 1] >= table[(i + 1) * width + j])) {
        ops.push({ kind: "added", right: right[r0 + j] });
        j++;
      } else {
        ops.push({ kind: "removed", left: left[l0 + i] });
        i++;
      }
    }
  } else {
    const anchors = depth < 32 ? uniqueAnchors(sigLeft, sigRight, l0, sl, r0, sr) : [];
    if (anchors.length) {
      let cursorLeft = l0;
      let cursorRight = r0;
      for (const [anchorLeft, anchorRight] of anchors) {
        diffRange(left, right, sigLeft, sigRight, cursorLeft, anchorLeft, cursorRight, anchorRight, ops, depth + 1);
        ops.push({ kind: "same", left: left[anchorLeft], right: right[anchorRight] });
        cursorLeft = anchorLeft + 1;
        cursorRight = anchorRight + 1;
      }
      diffRange(left, right, sigLeft, sigRight, cursorLeft, sl, cursorRight, sr, ops, depth + 1);
    } else {
      pushPositionalOps(left, right, sigLeft, sigRight, l0, sl, r0, sr, ops);
    }
  }
  for (let k = 0; k < l1 - sl; k++) {
    ops.push({ kind: "same", left: left[sl + k], right: right[sr + k] });
  }
}

/** Signature cache shared from a preceding compareBlocks call, keyed by its
 *  returned rows array so evidence marking can skip rescanning every block. */
const rowSignatures = new WeakMap<readonly CompareRow[], Map<string, string>>();

/** Compare two pages' blocks. Identical prefix/suffix blocks are matched
 *  without touching a DP table, so near duplicates stay cheap; oversized
 *  middle sections align on unique blocks before falling back to positional
 *  pairing, keeping large near-duplicate diffs fast and readable. */
export function compareBlocks(leftBlocks: BlockDto[], rightBlocks: BlockDto[]): CompareResult {
  const left = flattenBlocks(leftBlocks);
  const right = flattenBlocks(rightBlocks);
  const signatureCache = new Map<string, string>();
  const signatureOf = (raw: string): string => {
    let signature = signatureCache.get(raw);
    if (signature === undefined) {
      signature = compareSignature(raw);
      signatureCache.set(raw, signature);
    }
    return signature;
  };
  const sigLeft = left.map((block) => signatureOf(block.raw));
  const sigRight = right.map((block) => signatureOf(block.raw));
  const ops: Op[] = [];
  diffRange(left, right, sigLeft, sigRight, 0, left.length, 0, right.length, ops, 0);
  const rows = collapseRuns(ops);
  let same = 0;
  for (const row of rows) if (row.kind === "same") same++;
  rowSignatures.set(rows, signatureCache);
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

const MIN_DUPLICATE_FRAGMENT_CHARS = 4;
const MAX_PARTIAL_DIFF_CELLS = 500_000;
/** Whole-comparison budget for token-level partial-fragment LCS tables, so a
 *  huge page with many differing rows cannot spend seconds highlighting spans. */
const MAX_PARTIAL_TOTAL_CELLS = 2_000_000;
const TOKEN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[A-Za-z0-9_]+|[ \t\r\n\f]+|[^\s]/gu;
const MEANINGFUL_RE = /[\p{L}\p{N}]/gu;

interface CompareToken {
  start: number;
  end: number;
  key: string;
}

interface SharedSpans {
  left: DuplicateTextSpan[];
  right: DuplicateTextSpan[];
}

function hasMeaningfulFragment(text: string): boolean {
  MEANINGFUL_RE.lastIndex = 0;
  let count = 0;
  while (count < MIN_DUPLICATE_FRAGMENT_CHARS) {
    if (!MEANINGFUL_RE.exec(text)) return false;
    count++;
  }
  return true;
}

function tokenizeText(text: string): CompareToken[] {
  const tokens: CompareToken[] = [];
  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(text))) {
    const value = match[0];
    const first = value.charCodeAt(0);
    const whitespace = first === 32 || first === 9 || first === 10 || first === 13 || first === 12;
    tokens.push({
      start: match.index,
      end: match.index + value.length,
      key: whitespace ? " " : value.toLowerCase(),
    });
  }
  return tokens;
}

function lineTokens(text: string): CompareToken[] {
  const tokens: CompareToken[] = [];
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const rawEnd = newline === -1 ? text.length : newline;
    const end = rawEnd > start && text[rawEnd - 1] === "\r" ? rawEnd - 1 : rawEnd;
    const raw = text.slice(start, end);
    const trimmed = raw.trim();
    if (trimmed) {
      tokens.push({ start: start + raw.indexOf(trimmed), end: start + raw.lastIndexOf(trimmed) + trimmed.length, key: trimmed.replace(MULTISPACE_RE, " ").toLowerCase() });
    }
    start = newline === -1 ? text.length : newline + 1;
  }
  return tokens;
}

interface TokenCaches {
  tokens: Map<string, CompareToken[]>;
  lineTokens: Map<string, CompareToken[]>;
}

function tokenizeCached(text: string, caches: TokenCaches): CompareToken[] {
  let tokens = caches.tokens.get(text);
  if (!tokens) {
    tokens = tokenizeText(text);
    caches.tokens.set(text, tokens);
  }
  return tokens;
}

function lineTokensCached(text: string, caches: TokenCaches): CompareToken[] {
  let tokens = caches.lineTokens.get(text);
  if (!tokens) {
    tokens = lineTokens(text);
    caches.lineTokens.set(text, tokens);
  }
  return tokens;
}

function sharedTextSpans(
  leftRaw: string,
  rightRaw: string,
  caches: TokenCaches,
  budget?: { remaining: number },
): SharedSpans {
  let leftTokens = tokenizeCached(leftRaw, caches);
  let rightTokens = tokenizeCached(rightRaw, caches);
  const exceedsBudget = (cells: number) => budget !== undefined && cells > budget.remaining;
  if (leftTokens.length * rightTokens.length > MAX_PARTIAL_DIFF_CELLS
    || exceedsBudget(leftTokens.length * rightTokens.length)) {
    leftTokens = lineTokensCached(leftRaw, caches);
    rightTokens = lineTokensCached(rightRaw, caches);
  }
  const cells = leftTokens.length * rightTokens.length;
  if (!leftTokens.length || !rightTokens.length
    || cells > MAX_PARTIAL_DIFF_CELLS || exceedsBudget(cells)) {
    return { left: [], right: [] };
  }
  if (budget) budget.remaining -= cells;
  const n = leftTokens.length;
  const m = rightTokens.length;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const at = i * width + j;
      table[at] = leftTokens[i].key === rightTokens[j].key
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const matches: { left: number; right: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (leftTokens[i].key === rightTokens[j].key) {
      matches.push({ left: i, right: j });
      i++;
      j++;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  const left: DuplicateTextSpan[] = [];
  const right: DuplicateTextSpan[] = [];
  let start = 0;
  const flush = (end: number) => {
    const first = matches[start];
    const last = matches[end - 1];
    if (!first || !last) return;
    const leftSpan = {
      start: leftTokens[first.left].start,
      end: leftTokens[last.left].end,
    };
    const rightSpan = {
      start: rightTokens[first.right].start,
      end: rightTokens[last.right].end,
    };
    if (!hasMeaningfulFragment(leftRaw.slice(leftSpan.start, leftSpan.end))) return;
    left.push(leftSpan);
    right.push(rightSpan);
  };
  for (let k = 1; k <= matches.length; k++) {
    const previous = matches[k - 1];
    const next = matches[k];
    if (!next || next.left !== previous.left + 1 || next.right !== previous.right + 1) {
      flush(k);
      start = k;
    }
  }
  return { left, right };
}

/** Shared text fragments (meaningful, at least 4 letters/digits/CJK chars) between
 *  two differing blocks. Token-level LCS keeps Chinese text and code identifiers
 *  intact; very large blocks fall back to line-level matching to stay bounded. */
export function commonTextSpans(leftRaw: string, rightRaw: string): SharedSpans {
  return sharedTextSpans(leftRaw, rightRaw, { tokens: new Map(), lineTokens: new Map() });
}

/** Mark which compared blocks and text fragments are recognized as duplicates:
 *  whole blocks that occur on the other page (including moved blocks), plus
 *  shared meaningful fragments inside differing blocks. */
export function duplicateEvidence(rows: readonly CompareRow[]): DuplicateEvidence {
  // A changed row often reuses whole unchanged blocks' raw text; hash each
  // distinct raw once and share tokenization across rows instead of redoing
  // both for every compared pair.
  const signatureCache = rowSignatures.get(rows) ?? new Map<string, string>();
  const caches: TokenCaches = { tokens: new Map(), lineTokens: new Map() };
  const partialBudget = { remaining: MAX_PARTIAL_TOTAL_CELLS };
  const signatureOf = (raw: string): string => {
    let signature = signatureCache.get(raw);
    if (signature === undefined) {
      signature = compareSignature(raw);
      signatureCache.set(raw, signature);
    }
    return signature;
  };
  const leftSignatures = new Set<string>();
  const rightSignatures = new Set<string>();
  const leftRowSignatures: (string | undefined)[] = new Array(rows.length);
  const rightRowSignatures: (string | undefined)[] = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.left) {
      const signature = signatureOf(row.left.raw);
      leftRowSignatures[i] = signature;
      leftSignatures.add(signature);
    }
    if (row.right) {
      const signature = signatureOf(row.right.raw);
      rightRowSignatures[i] = signature;
      rightSignatures.add(signature);
    }
  }
  const byRow = new Map<CompareRow, DuplicateRowMark>();
  let blocks = 0;
  let partial = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const leftWhole = !!row.left && rightSignatures.has(leftRowSignatures[i]!);
    const rightWhole = !!row.right && leftSignatures.has(rightRowSignatures[i]!);
    let leftMark: DuplicateSideMark | undefined = leftWhole ? { whole: true, spans: [] } : undefined;
    let rightMark: DuplicateSideMark | undefined = rightWhole ? { whole: true, spans: [] } : undefined;
    if (row.left && row.right && !(leftWhole && rightWhole)) {
      const shared = sharedTextSpans(row.left.raw, row.right.raw, caches, partialBudget);
      if (!leftWhole && shared.left.length) leftMark = { whole: false, spans: shared.left };
      if (!rightWhole && shared.right.length) rightMark = { whole: false, spans: shared.right };
    }
    if (!leftMark && !rightMark) continue;
    byRow.set(row, { left: leftMark, right: rightMark });
    if (leftWhole || rightWhole) blocks++;
    if ((leftMark && !leftMark.whole) || (rightMark && !rightMark.whole)) partial++;
  }
  return { byRow, blocks, partial };
}