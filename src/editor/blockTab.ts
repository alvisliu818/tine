/** Tab/Shift+Tab targets in a block editor: fenced-code indentation and the
 *  in-block list-line nudge. Kept out of Block.tsx, whose size is ratcheted. */
import { listLineAt } from "../components/blockParts";
import type { Format } from "../render/ast";
import { codeFences } from "./fences";
import { codeBodyForSelection, codeIndentEdit, type CodeIndentEdit } from "./codeIndent";

export interface CodeTabTarget {
  /** The selection sits in a fenced code body (the edit may still be null when
   *  outdent has nothing to remove). */
  inCode: boolean;
  edit: CodeIndentEdit | null;
}

/** What Tab/Shift+Tab do over the current selection: code indentation when it
 *  meets a code body (a selection that also covers the fence lines still
 *  indents the code between them), and whether this gesture belongs to code at
 *  all. */
export function codeTabTarget(
  text: string,
  start: number,
  end: number,
  bodyOnly: boolean,
  format: Format,
  outdent: boolean,
): CodeTabTarget {
  if (start === end) return { inCode: false, edit: null };
  if (bodyOnly) return { inCode: true, edit: codeIndentEdit(text, start, end, outdent) };
  const body = codeBodyForSelection(text, start, end, codeFences(text, format));
  if (!body) return { inCode: false, edit: null };
  return { inCode: true, edit: codeIndentEdit(text, start, end, outdent, body) };
}

/** The in-block list line at `caret`, or null when the text is code/calc.
 *  First-line Markdown markers keep OG outline Tab semantics (GH #632); later
 *  in-block list lines and Org retain their list-item nudges. */
export function tabListLine(text: string, caret: number, bodyOnly: boolean, calc: boolean, format: Format) {
  const line = bodyOnly || calc ? null : listLineAt(text, caret, format);
  return line && (format === "org" || line.lineStart > 0) ? line : null;
}

/** What Tab/Shift+Tab make of the selection before outline nesting asks the
 *  document: a code-body indent, or an in-block list nudge. `claimed` means the
 *  key belonged here; `edit` is null when there is nothing to change. */
export function tabTextEdit(
  text: string,
  start: number,
  end: number,
  outdent: boolean,
  bodyOnly: boolean,
  calc: boolean,
  format: Format,
): { claimed: boolean; edit: CodeIndentEdit | null } {
  const code = codeTabTarget(text, start, end, bodyOnly, format, outdent);
  if (code.inCode) return { claimed: true, edit: code.edit };
  const line = tabListLine(text, start, bodyOnly, calc, format);
  if (!line || (outdent && line.indent.length === 0)) return { claimed: false, edit: null };
  return { claimed: true, edit: nudgeListLine(text, start, line, outdent ? -2 : 2) };
}

/** ±2 leading spaces on one in-block list line, as a replacement edit. */
export function nudgeListLine(
  text: string,
  caret: number,
  line: { lineStart: number; indent: string },
  delta: number,
): { text: string; start: number; end: number } {
  if (delta > 0) {
    const c = caret + 2;
    return { text: text.slice(0, line.lineStart) + "  " + text.slice(line.lineStart), start: c, end: c };
  }
  const lead = Math.min(2, line.indent.length);
  const c = Math.max(line.lineStart, caret - lead);
  return { text: text.slice(0, line.lineStart) + text.slice(line.lineStart + lead), start: c, end: c };
}
