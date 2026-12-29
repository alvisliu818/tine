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
  let index = 0;
  while (index < rows.length) {
    const row = rows[index];
    if (row.kind === "same") {
      paired.push({ left: row, right: row });
      index++;
      continue;
    }
    const removed: GitDiffRow[] = [];
    const added: GitDiffRow[] = [];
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

export function splitVersionLines(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, "\n");
  if (normalized === "") return [];
  const lines = normalized.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

type MiddleOp =
  | { kind: "same"; text: string }
  | { kind: "removed"; text: string }
  | { kind: "added"; text: string };

function middleOps(oldLines: string[], newLines: string[]): MiddleOp[] {
  const n = oldLines.length;
  const m = newLines.length;
  const ops: MiddleOp[] = [];
  if (n === 0) {
    for (const text of newLines) ops.push({ kind: "added", text });
    return ops;
  }
  if (m === 0) {
    for (const text of oldLines) ops.push({ kind: "removed", text });
    return ops;
  }
  if (n * m > MAX_DP_CELLS) {
    for (const text of oldLines) ops.push({ kind: "removed", text });
    for (const text of newLines) ops.push({ kind: "added", text });
    return ops;
  }
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const at = i * width + j;
      table[at] = oldLines[i] === newLines[j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && oldLines[i] === newLines[j]) {
      ops.push({ kind: "same", text: oldLines[i] });
      i++;
      j++;
    } else if (i < n && (j === m || table[(i + 1) * width + j] >= table[i * width + j + 1])) {
      // Removals first on a tie, so a replaced line reads "- old" then "+ new".
      ops.push({ kind: "removed", text: oldLines[i] });
      i++;
    } else {
      ops.push({ kind: "added", text: newLines[j] });
      j++;
    }
  }
  return ops;
}

function middleCounts(oldLines: string[], newLines: string[]): { added: number; removed: number; same: number } {
  const n = oldLines.length;
  const m = newLines.length;
  if (n === 0) return { added: m, removed: 0, same: 0 };
  if (m === 0) return { added: 0, removed: n, same: 0 };
  if (n * m > MAX_DP_CELLS) return { added: m, removed: n, same: 0 };
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const at = i * width + j;
      table[at] = oldLines[i] === newLines[j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  let same = 0;
  while (i < n || j < m) {
    if (i < n && j < m && oldLines[i] === newLines[j]) {
      same++;
      i++;
      j++;
    } else if (i < n && (j === m || table[(i + 1) * width + j] >= table[i * width + j + 1])) {
      removed++;
      i++;
    } else {
      added++;
      j++;
    }
  }
  return { added, removed, same };
}

export function diffLines(oldText: string, newText: string): GitDiffResult {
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
  for (const op of middleOps(oldLines.slice(prefix, endOld), newLines.slice(prefix, endNew))) {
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
export function diffLineCounts(oldText: string, newText: string): { added: number; removed: number; same: number } {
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
  const middle = middleCounts(oldLines.slice(prefix, endOld), newLines.slice(prefix, endNew));
  return {
    added: middle.added,
    removed: middle.removed,
    same: prefix + (oldLines.length - endOld) + middle.same,
  };
}