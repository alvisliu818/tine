/** Block-text trims the person can switch on (Settings → Editor; both off by
 *  default) for every save and every Markdown import: blank lines at a block's
 *  edges, and spaces at each line's edges. What indentation means is never
 *  touched: a line inside a literal container (fence, source, example, math,
 *  raw HTML) keeps every byte, and a structure line keeps its indentation. */
import type { Format } from "../render/ast";
import { codeFences } from "./fences";

export interface BlockTrimOptions {
  /** Drop blank lines at the start and the end of a block. */
  blankLines: boolean;
  /** Drop spaces at the start and the end of each block line. */
  lineSpaces: boolean;
}

/** A bare list/checkbox marker: its one trailing space is what makes it a list
 *  item, so trimming must put it back (as `trimBlockTrailingSpace` does). */
const BARE_LIST_ITEM = /^\s*(?:[-+*]|\d+[.)])(?:\s+\[[ xX]\])?$/;
/** A line whose indent or marker carries meaning: a list item, a quote, a table
 *  row, a heading or an Org directive, and a definition (`term:: value`). */
const STRUCTURE_LINE = /^(?:[-+*](?:[ \t]|$)|\d+[.)](?:[ \t]|$)|[>|#]|:+)/;

/** `text` with the enabled trims applied. Both switches off returns the text
 *  itself, so a save or an import that never opted in is byte for byte. */
export function trimBlockText(text: string, options: BlockTrimOptions, format: Format = "md"): string {
  if (!options.blankLines && !options.lineSpaces) return text;
  const lines = options.lineSpaces ? trimmedLines(text, format) : text.split("\n");
  if (!options.blankLines) return lines.join("\n");
  let first = 0;
  let last = lines.length;
  while (first < last && lines[first].trim() === "") first += 1;
  while (last > first && lines[last - 1].trim() === "") last -= 1;
  return lines.slice(first, last).join("\n");
}

/** Every line with its trailing bytes removed and, outside structure, its
 *  leading ones: a continuation of a list item (indented deeper than the item
 *  it belongs to) keeps its indentation. */
function trimmedLines(text: string, format: Format): string[] {
  const code = codeFences(text, format);
  let structureIndent: number | null = null;
  let at = 0;
  return text.split("\n").map((line) => {
    const start = at;
    at += line.length + 1;
    if (code.some((fence) => fence.start <= start && start < fence.end)) {
      structureIndent = null;
      return line;
    }
    const trimmed = line.replace(/[ \t]+$/, "");
    const indent = trimmed.length - trimmed.replace(/^[ \t]+/, "").length;
    const body = trimmed.slice(indent);
    if (BARE_LIST_ITEM.test(trimmed)) {
      structureIndent = indent;
      return `${trimmed} `;
    }
    const structural = STRUCTURE_LINE.test(body);
    const continuation = indent > 0 && structureIndent !== null && indent > structureIndent;
    structureIndent = structural || continuation ? indent : null;
    return structural || continuation ? trimmed : body;
  });
}
