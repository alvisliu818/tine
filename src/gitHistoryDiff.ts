/** Line-level diff for the page Git-history dialog.
 *
 * Old text is the left/earlier version and new text is the right/later one.
 * Identical prefix/suffix lines bypass the LCS table; the remaining window is
 * aligned with an LCS over exact lines (ignoring CRLF/LF and a final newline)
 * and falls back to a whole-block remove + add when the DP table would grow
 * past its memory bound. */

export type GitDiffKind = "same" | "added" | "removed";

export interface GitDiffRow {
  kind: GitDiffKind;
  /** 1-based line number in the old version; null on added rows. */
  oldLine: number | null;
  /** 1-based line number in the new version; null on removed rows. */
  newLine: number | null;
  text: string;
}

export interface GitDiffResult {
  rows: GitDiffRow[];
  added: number;
  removed: number;
  same: number;
}

/** One aligned row of the side-by-side split view: the earlier version on
 * the left and the later version on the right. A `null` side is a placeholder
 * opposite a removed/added line so both panels keep the same line heights. */
export interface GitSplitRow {
  left: GitDiffRow | null;
  right: GitDiffRow | null;
}

/** Split unified diff rows into paired left/right rows. Consecutive changed
 * lines pair removed old lines with added new lines in order; the shorter side
 * is padded with `null` placeholders. */
export function splitDiffRows(rows: readonly GitDiffRow[]): GitSplitRow[] {
  const paired: GitSplitRow[] = [];
  const removed: GitDiffRow[] = [];
  const added: GitDiffRow[] = [];
  let index = 0;
  while (index < rows.length) {
    const row = rows[index];
    if (row.kind === "same") {
      paired.push({ left: row, right: row });
      index++;
      continue;
    }
    removed.length = 0;
    added.length = 0;
    while (index < rows.length && rows[index].kind !== "same") {
      const current = rows[index++];
      if (current.kind === "removed") removed.push(current);
      else added.push(current);
    }
    const count = Math.max(removed.length, added.length);
    for (let offset = 0; offset < count; offset++) {
      paired.push({ left: removed[offset] ?? null, right: added[offset] ?? null });
    }
  }
  return paired;
}

/** Guard the LCS table at ~16 MB; past it the changed window is replaced. */
const MAX_DP_CELLS = 4_000_000;

const CRLF_RE = /\r\n?/g;

export function splitVersionLines(text: string): string[] {
  const normalized = text.includes("\r") ? text.replace(CRLF_RE, "\n") : text;
  if (normalized === "") return [];
  const lines = normalized.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

type MiddleOp =
  | { kind: "same"; text: string }
  | { kind: "removed"; text: string }
  | { kind: "added"; text: string };

function middleOps(
  oldLines: string[],
  newLines: string[],
  oldStart: number,
  oldEnd: number,
  newStart: number,
  newEnd: number,
): MiddleOp[] {
  const n = oldEnd - oldStart;
  const m = newEnd - newStart;
  const ops: MiddleOp[] = [];
  if (n === 0) {
    for (let j = newStart; j < newEnd; j++) ops.push({ kind: "added", text: newLines[j] });
    return ops;
  }
  if (m === 0) {
    for (let i = oldStart; i < oldEnd; i++) ops.push({ kind: "removed", text: oldLines[i] });
    return ops;
  }
  if (n * m > MAX_DP_CELLS) {
    for (let i = oldStart; i < oldEnd; i++) ops.push({ kind: "removed", text: oldLines[i] });
    for (let j = newStart; j < newEnd; j++) ops.push({ kind: "added", text: newLines[j] });
    return ops;
  }
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    const oldText = oldLines[oldStart + i];
    for (let j = m - 1; j >= 0; j--) {
      const at = i * width + j;
      table[at] = oldText === newLines[newStart + j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && oldLines[oldStart + i] === newLines[newStart + j]) {
      ops.push({ kind: "same", text: oldLines[oldStart + i] });
      i++;
      j++;
    } else if (i < n && (j === m || table[(i + 1) * width + j] >= table[i * width + j + 1])) {
      // Removals first on a tie, so a replaced line reads "- old" then "+ new".
      ops.push({ kind: "removed", text: oldLines[oldStart + i] });
      i++;
    } else {
      ops.push({ kind: "added", text: newLines[newStart + j] });
      j++;
    }
  }
  return ops;
}

function middleCounts(
  oldLines: string[],
  newLines: string[],
  oldStart: number,
  oldEnd: number,
  newStart: number,
  newEnd: number,
): { added: number; removed: number; same: number } {
  const n = oldEnd - oldStart;
  const m = newEnd - newStart;
  if (n === 0) return { added: m, removed: 0, same: 0 };
  if (m === 0) return { added: 0, removed: n, same: 0 };
  if (n * m > MAX_DP_CELLS) return { added: m, removed: n, same: 0 };
  // Counts only need the LCS length; two rolling rows use O(min(n,m)) memory
  // instead of the full backtracking table.
  let a = oldLines;
  let aStart = oldStart;
  let aLength = n;
  let b = newLines;
  let bStart = newStart;
  let bLength = m;
  if (n > m) {
    a = newLines;
    aStart = newStart;
    aLength = m;
    b = oldLines;
    bStart = oldStart;
    bLength = n;
  }
  const width = bLength + 1;
  let previous = new Uint32Array(width);
  let current = new Uint32Array(width);
  for (let i = 1; i <= aLength; i++) {
    const aText = a[aStart + i - 1];
    for (let j = 1; j <= bLength; j++) {
      current[j] = aText === b[bStart + j - 1]
        ? previous[j - 1]! + 1
        : Math.max(previous[j]!, current[j - 1]!);
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  const lcs = previous[bLength]!;
  return { added: m - lcs, removed: n - lcs, same: lcs };
}

export function diffLines(oldText: string, newText: string): GitDiffResult {
  if (oldText === newText) {
    const lines = splitVersionLines(oldText);
    const rows = lines.map((text, index): GitDiffRow => ({
      kind: "same",
      oldLine: index + 1,
      newLine: index + 1,
      text,
    }));
    return { rows, added: 0, removed: 0, same: lines.length };
  }
  const oldLines = splitVersionLines(oldText);
  const newLines = splitVersionLines(newText);
  const rows: GitDiffRow[] = [];
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let endOld = oldLines.length;
  let endNew = newLines.length;
  while (endOld > prefix && endNew > prefix && oldLines[endOld - 1] === newLines[endNew - 1]) {
    endOld--;
    endNew--;
  }
  let oldLine = 1;
  let newLine = 1;
  let added = 0;
  let removed = 0;
  let same = 0;
  for (let i = 0; i < prefix; i++) {
    rows.push({ kind: "same", oldLine: oldLine++, newLine: newLine++, text: oldLines[i] });
    same++;
  }
  for (const op of middleOps(oldLines, newLines, prefix, endOld, prefix, endNew)) {
    if (op.kind === "same") {
      rows.push({ kind: "same", oldLine: oldLine++, newLine: newLine++, text: op.text });
      same++;
    } else if (op.kind === "removed") {
      rows.push({ kind: "removed", oldLine: oldLine++, newLine: null, text: op.text });
      removed++;
    } else {
      rows.push({ kind: "added", oldLine: null, newLine: newLine++, text: op.text });
      added++;
    }
  }
  for (let i = endOld; i < oldLines.length; i++) {
    rows.push({ kind: "same", oldLine: oldLine++, newLine: newLine++, text: oldLines[i] });
    same++;
  }
  return { rows, added, removed, same };
}

/** Added/removed/same line counts without materializing the full row array.
 *  Used by live diff statistics where only totals are needed. */
/** Line count matching splitVersionLines without allocating the line array:
 * every LF or CR/CRLF sequence ends a line; a final newline does not add an
 * empty trailing line. */
function countVersionLines(text: string): number {
  if (text === "") return 0;
  let lines = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 13) {
      lines++;
      if (text.charCodeAt(i + 1) === 10) i++;
    } else if (code === 10) {
      lines++;
    }
  }
  const last = text.charCodeAt(text.length - 1);
  return lines + (last === 10 || last === 13 ? 0 : 1);
}

export function diffLineCounts(oldText: string, newText: string): { added: number; removed: number; same: number } {
  if (oldText === newText) {
    return { added: 0, removed: 0, same: countVersionLines(oldText) };
  }
  const oldLines = splitVersionLines(oldText);
  const newLines = splitVersionLines(newText);
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let endOld = oldLines.length;
  let endNew = newLines.length;
  while (endOld > prefix && endNew > prefix && oldLines[endOld - 1] === newLines[endNew - 1]) {
    endOld--;
    endNew--;
  }
  const middle = middleCounts(oldLines, newLines, prefix, endOld, prefix, endNew);
  return {
    added: middle.added,
    removed: middle.removed,
    same: prefix + (oldLines.length - endOld) + middle.same,
  };
}