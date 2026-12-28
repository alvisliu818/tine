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

const MIN_DUPLICATE_FRAGMENT_CHARS = 4;
const MAX_PARTIAL_DIFF_CELLS = 500_000;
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

function meaningfulCount(text: string): number {
  return text.match(MEANINGFUL_RE)?.length ?? 0;
}

function tokenizeText(text: string): CompareToken[] {
  const tokens: CompareToken[] = [];
  const re = new RegExp(TOKEN_RE.source, TOKEN_RE.flags);
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const value = match[0];
    tokens.push({
      start: match.index,
      end: match.index + value.length,
      key: /^\s+$/.test(value) ? " " : value.toLowerCase(),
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
      tokens.push({ start: start + raw.indexOf(trimmed), end: start + raw.lastIndexOf(trimmed) + trimmed.length, key: trimmed.replace(/\s+/g, " ").toLowerCase() });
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

function sharedTextSpans(leftRaw: string, rightRaw: string, caches: TokenCaches): SharedSpans {
  let leftTokens = tokenizeCached(leftRaw, caches);
  let rightTokens = tokenizeCached(rightRaw, caches);
  if (leftTokens.length * rightTokens.length > MAX_PARTIAL_DIFF_CELLS) {
    leftTokens = lineTokensCached(leftRaw, caches);
    rightTokens = lineTokensCached(rightRaw, caches);
  }
  if (!leftTokens.length || !rightTokens.length || leftTokens.length * rightTokens.length > MAX_PARTIAL_DIFF_CELLS) {
    return { left: [], right: [] };
  }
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
    if (meaningfulCount(leftRaw.slice(leftSpan.start, leftSpan.end)) < MIN_DUPLICATE_FRAGMENT_CHARS) return;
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
  const signatureCache = new Map<string, string>();
  const caches: TokenCaches = { tokens: new Map(), lineTokens: new Map() };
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
  for (const row of rows) {
    if (row.left) leftSignatures.add(signatureOf(row.left.raw));
    if (row.right) rightSignatures.add(signatureOf(row.right.raw));
  }
  const byRow = new Map<CompareRow, DuplicateRowMark>();
  let blocks = 0;
  let partial = 0;
  for (const row of rows) {
    const leftWhole = !!row.left && rightSignatures.has(signatureOf(row.left.raw));
    const rightWhole = !!row.right && leftSignatures.has(signatureOf(row.right.raw));
    let leftMark: DuplicateSideMark | undefined = leftWhole ? { whole: true, spans: [] } : undefined;
    let rightMark: DuplicateSideMark | undefined = rightWhole ? { whole: true, spans: [] } : undefined;
    if (row.left && row.right && !(leftWhole && rightWhole)) {
      const shared = sharedTextSpans(row.left.raw, row.right.raw, caches);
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