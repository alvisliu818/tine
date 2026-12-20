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

/** The lines a code indent may touch, as text offsets (the body, never the
 *  fence lines). */
export interface CodeBodyRange {
  from: number;
  to: number;
}

/** The code body [from, to] meets, or null when no line it covers starts
 *  inside one. A selection that also covers a fence line still meets the body
 *  between them, so selecting a whole code block indents its code (and leaves
 *  the fence lines alone) instead of doing nothing. */
export function codeBodyForSelection(
  text: string,
  from: number,
  to: number,
  fences: readonly CodeFenceBody[],
): CodeBodyRange | null {
  const start = Math.max(0, Math.min(from, text.length));
  const end = Math.max(start, Math.min(to, text.length));
  if (start === end) return null;
  // The first and last lines the selection covers, by line start. A selection
  // ending exactly at a line start does not take that next line.
  const firstLine = text.lastIndexOf("\n", start - 1) + 1;
  const lastTouched = text[end - 1] === "\n" ? end - 1 : end;
  const lastLine = text.lastIndexOf("\n", lastTouched - 1) + 1;
  for (const fence of fences) {
    const bodyEnd = Math.min(fence.closed ? fence.closeStart : text.length, text.length);
    if (bodyEnd <= fence.openEnd) continue;
    if (lastLine >= fence.openEnd && firstLine < bodyEnd) return { from: fence.openEnd, to: bodyEnd };
  }
  return null;
}

/** Indent (or outdent) every line the selection touches by two spaces — the
 *  editing behaviour a fenced code block gets instead of outline nesting.
 *  Outdent removes up to two leading spaces (or one tab) per line; a line with
 *  no indentation is left alone, so Shift+Tab on flush code changes nothing.
 *  A selection ending exactly at a line start does not take that next line.
 *  With `body`, only the lines inside it are touched: a selection that reaches
 *  a fence line never moves the fence itself. */
export function codeIndentEdit(
  text: string,
  from: number,
  to: number,
  outdent: boolean,
  body?: CodeBodyRange,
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
  let lineStart = firstLineStart;
  let changed = false;
  for (const line of lines) {
    const inside = !body || (lineStart >= body.from && lineStart < body.to);
    lineStart += line.length + 1;
    if (!inside) {
      deltas.push(0);
      rebuilt.push(line);
      continue;
    }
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
