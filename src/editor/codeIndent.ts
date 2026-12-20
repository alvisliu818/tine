/** One code-indent edit: the whole text with the selected lines nudged by two
 *  spaces, and the selection inside that text. Null when nothing changes. */
export interface CodeIndentEdit {
  text: string;
  start: number;
  end: number;
}

/** The fence bodies a selection can sit in, as `codeFences` reports them. */
export interface CodeFenceBody {
  openEnd: number;
  closeStart: number;
  closed: boolean;
}

/** Whether [from, to] lies inside one closed fenced-code body (never on its
 *  opening or closing fence line). */
export function selectionInsideCode(
  from: number,
  to: number,
  fences: readonly CodeFenceBody[],
): boolean {
  return fences.some((fence) =>
    fence.closed && fence.closeStart > fence.openEnd && from >= fence.openEnd && to <= fence.closeStart);
}

/** Indent (or outdent) every line the selection touches by two spaces — the
 *  editing behaviour a fenced code block gets instead of outline nesting.
 *  Outdent removes up to two leading spaces (or one tab) per line; a line with
 *  no indentation is left alone, so Shift+Tab on flush code changes nothing.
 *  A selection ending exactly at a line start does not take that next line. */
export function codeIndentEdit(
  text: string,
  from: number,
  to: number,
  outdent: boolean,
): CodeIndentEdit | null {
  const start = Math.max(0, Math.min(from, text.length));
  const end = Math.max(start, Math.min(to, text.length));
  const firstLineStart = text.lastIndexOf("\n", start - 1) + 1;
  const lastTouched = end > start && text[end - 1] === "\n" ? end - 1 : end;
  const lineBreak = text.indexOf("\n", lastTouched);
  const blockEnd = lineBreak === -1 ? text.length : lineBreak;
  const lines = text.slice(firstLineStart, blockEnd).split("\n");
  const deltas: number[] = [];
  const rebuilt: string[] = [];
  let changed = false;
  for (const line of lines) {
    if (outdent) {
      const removed = line.startsWith("\t") ? 1 : line.startsWith("  ") ? 2 : line.startsWith(" ") ? 1 : 0;
      deltas.push(-removed);
      rebuilt.push(line.slice(removed));
      if (removed) changed = true;
    } else {
      deltas.push(2);
      rebuilt.push("  " + line);
      changed = true;
    }
  }
  if (!changed) return null;
  const total = deltas.reduce((sum, delta) => sum + delta, 0);
  const map = (position: number): number => {
    if (position <= firstLineStart) return position;
    if (position >= blockEnd) return position + total;
    let lineStart = firstLineStart;
    let shift = 0;
    for (let index = 0; index < lines.length; index += 1) {
      const lineEnd = lineStart + lines[index].length;
      if (position <= lineEnd) return position + shift + deltas[index];
      lineStart = lineEnd + 1;
      shift += deltas[index];
    }
    return position + total;
  };
  return {
    text: text.slice(0, firstLineStart) + rebuilt.join("\n") + text.slice(blockEnd),
    start: map(start),
    end: map(end),
  };
}
