import { blockRegions, outlineMaxDepth as kernelOutlineMaxDepth } from "../render/parse";
import { utf8ToUtf16Cursor } from "../render/utf16Cursor";
import type { Format } from "../render/ast";

// Parse pasted text into an outline tree (paste-as-blocks). Handles both a
// Logseq outline (every line a `- ` bullet, indentation = nesting, continuation
// lines indented to the bullet's content column) AND arbitrary markdown / plain
// text where headings, paragraphs and `- ` list items are intermixed.
//
// The guiding rule is LOSSLESS: every non-blank line ends up in some block,
// never silently dropped or merged into an unrelated one. A non-bullet line is
// treated as a *continuation* of the preceding bullet only when it is indented
// to at least that bullet's content column with no blank line in between
// (matching how Logseq writes multi-line block bodies); otherwise it becomes
// its own block at its own indentation depth.

export interface OutlineNode {
  raw: string;
  children: OutlineNode[];
}

/** One-based outline nesting ceiling: the outline kernel's
 *  `outlineMaxDepth()`, which tine-store page admission also uses (twin 4).
 *  Inserters, indent and reparenting refuse a deeper result. Callouts, quote
 *  markers and inline delimiters have independent parser safety ceilings. Read
 *  from the kernel once; structural edits need the parser, so before it is
 *  ready this refuses as they do. */
let maxDepth: number | null = null;
export function outlineMaxDepth(): number {
  if (maxDepth === null) {
    const depth = kernelOutlineMaxDepth();
    if (depth === null) throw new Error("Structural edit refused: parser is not ready");
    maxDepth = depth;
  }
  return maxDepth;
}
/** Longest outline text parsed (UTF-16 units). A UTF-8 file is never shorter in
 *  bytes, so this cannot refuse anything the 64 MiB file admission accepts. */
export const OUTLINE_MAX_SOURCE_CHARS = 64 * 1024 * 1024;

/** Depth of an outline forest (1 for a flat list, 0 for none). Iterative. */
export function outlineDepth(nodes: readonly OutlineNode[]): number {
  let max = 0;
  const pending = nodes.map((node) => ({ node, depth: 1 }));
  while (pending.length) {
    const { node, depth } = pending.pop()!;
    max = Math.max(max, depth);
    for (const child of node.children) pending.push({ node: child, depth: depth + 1 });
  }
  return max;
}

// Zero-width characters pasted/exported at a line start are invisible formatting
// artifacts; they stay out of indentation levels and the block's text.
const INVISIBLE_INDENT = /[\u200B-\u200D\u2060\uFEFF]/;
const INVISIBLE_INDENT_ALL = /[\u200B-\u200D\u2060\uFEFF]/g;

function isInvisibleIndent(ch: string | undefined): boolean {
  return ch !== undefined && INVISIBLE_INDENT.test(ch);
}

/** Leading indentation of a line, and the string index where its content starts.
 *  `col` counts spaces/tabs only; zero-width prefix characters are skipped. */
function leadingIndent(line: string): { col: number; at: number } {
  let at = 0;
  let col = 0;
  while (at < line.length) {
    const ch = line[at];
    if (ch === " " || ch === "\t") {
      col++;
      at++;
    } else if (isInvisibleIndent(ch)) {
      at++;
    } else {
      break;
    }
  }
  return { col, at };
}

function leadingWs(line: string): number {
  return leadingIndent(line).col;
}

function leadingAt(line: string): number {
  return leadingIndent(line).at;
}

/** Line content without leading indentation or zero-width prefix characters. */
function unindented(line: string): string {
  return line.slice(leadingAt(line));
}

function trimmedLine(line: string): string {
  return unindented(line).trim();
}

function isBlankLine(line: string): boolean {
  return line.replace(INVISIBLE_INDENT_ALL, "").trim().length === 0;
}

function bullet(line: string, format: Format): { col: number; contentStart: number; content: string; ordered: boolean } | null {
  const { col, at } = leadingIndent(line);
  const rest = line.slice(at);
  // An Org headline's level is its stars, not its indentation (OG parses the
  // paste with mldoc). Level 1 falls through to the shared marker below.
  const stars = format === "org" ? /^\*{2,}(?:\s+|$)/.exec(rest) : null;
  if (stars) {
    const level = stars[0].trimEnd().length;
    return { col: col + level - 1, contentStart: col + stars[0].length, content: rest.slice(stars[0].length), ordered: false };
  }
  // Also accept Chinese-style compact numbered markers (`1.内容`, no space)
  // when the character after the delimiter is not a digit (so `1.5倍` stays prose).
  const marker = /^(?:[-+*]|\d+[.)])(?:\s+|$)/.exec(rest)
    ?? (format === "md" ? /^\d+[.)](?=[^\d\s])/.exec(rest) : null);
  if (marker) {
    return {
      col,
      contentStart: col + marker[0].length,
      content: rest.slice(marker[0].length),
      ordered: /^\d/.test(marker[0]),
    };
  }
  return null;
}

/** GFM task list items (`- [ ]` / `- [x]`) become Logseq task blocks: the
 *  outline bullet renders a leading TODO/DONE marker as a checkbox, while a
 *  bare `[ ]` at the start of block raw stays literal text. */
function withTaskMarker(content: string): string {
  const match = /^\[([ xX])\](?:[ \t]+|$)/.exec(content);
  if (!match) return content;
  const marker = match[1] === " " ? "TODO" : "DONE";
  const rest = content.slice(match[0].length);
  return rest.length ? `${marker} ${rest}` : marker;
}

/** Markdown/Org ordered list items become Tine ordered outline blocks: the
 *  item text is followed by the block-scoped order property (md `key:: value`,
 *  Org a property drawer). The property stays hidden in the editor/rendering. */
function withOrderedProperty(content: string, format: Format): string {
  const property = format === "org"
    ? ":PROPERTIES:\n:logseq.order-list-type: number\n:END:"
    : "logseq.order-list-type:: number";
  return content.trim().length === 0 ? property : `${content.replace(/[ \t]+$/, "")}\n${property}`;
}

const BLOCK_PROPERTY_LINE = /^[\p{L}\p{M}\p{N}_./-]+::(?:\s|$)/u;
const BLOCK_METADATA_LINE = /^(?::(?:LOGBOOK|PROPERTIES|END):|(?:CLOCK|SCHEDULED|DEADLINE|CLOSED):)/;

/** A block's own property/metadata line stays in its list item's raw text
 *  instead of becoming an indented child block. */
function isBlockMetadataLine(line: string): boolean {
  const trimmed = unindented(line).trimStart();
  return BLOCK_PROPERTY_LINE.test(trimmed) || BLOCK_METADATA_LINE.test(trimmed);
}

function fenceOpener(line: string): { char: string; length: number } | null {
  const trimmed = unindented(line).trimStart();
  const char = trimmed[0];
  if (char !== "`" && char !== "~") return null;
  const length = /^\s*([`~]+)/.exec(trimmed)?.[1].length ?? 0;
  if (length < 3) return null;
  if (char === "`" && trimmed.slice(length).includes("`")) return null;
  return { char, length };
}

function fenceCloser(line: string, fence: { char: string; length: number }): boolean {
  const trimmed = line.replace(INVISIBLE_INDENT_ALL, "").trim();
  return trimmed.length >= fence.length && [...trimmed].every((char) => char === fence.char);
}

function detailsDelta(line: string): number {
  const opens = (line.match(/<details\b/gi) ?? []).length;
  const closes = (line.match(/<\/details\s*>/gi) ?? []).length;
  return opens - closes;
}

function tableDelimiter(line: string): boolean {
  const cells = trimmedLine(line).replace(/^\|/, "").replace(/\|$/, "").split("|");
  return cells.length >= 2 && cells.every((cell) => /^\s*:?-{3,}:?\s*$/.test(cell));
}

function tableRow(line: string): boolean {
  return line.includes("|") && trimmedLine(line).length > 1;
}

function stripWs(line: string, n: number): string {
  let i = 0;
  let count = 0;
  while (i < line.length) {
    const ch = line[i];
    if (isInvisibleIndent(ch)) {
      i++;
      continue;
    }
    if (count >= n || (ch !== " " && ch !== "\t")) break;
    count++;
    i++;
  }
  return line.slice(i);
}

/** Strip at most `n` leading whitespace characters from every line; relative
 *  indentation inside a fenced/literal block stays untouched. */
function dedentLines(lines: readonly string[], n: number): string[] {
  return lines.map((line) => stripWs(line, n));
}

/** Parser literal containers this outline parser keeps whole: everything except
 *  fenced code, which is consumed explicitly so indented fences stay aligned. */
function keepParserLiteralRange(value: string): boolean {
  const text = unindented(value).trimStart();
  const allowed = (candidate: string) =>
    !candidate.startsWith("```") && !candidate.startsWith("~~~")
    && (candidate.startsWith("<") || candidate.startsWith("$$") || candidate.startsWith("\\") || candidate.startsWith("#+"));
  if (allowed(text)) return true;
  const marker = /^(?:[-+*]|\d+[.)])\s+/.exec(text);
  return marker ? allowed(text.slice(marker[0].length)) : false;
}

/** UTF-16 ranges of non-fence literal blocks (HTML, math, #+ blocks, escapes). */
function nonFenceLiteralRanges(text: string, format: Format): [number, number][] {
  const toUtf16 = utf8ToUtf16Cursor(text);
  return blockRegions(text, format).literals
    .filter(([a, b]) => keepParserLiteralRange(text.slice(toUtf16(a), toUtf16(b))))
    .map(([a, b]) => [toUtf16(a), toUtf16(b)]);
}

interface Frame {
  col: number; // indentation of this node's marker / first char
  contentStart: number; // column a continuation line must reach to join this node
  kind: "bullet" | "block" | "ordered";
  node: OutlineNode;
}

export interface ParseOutlineOptions {
  /** Paste turns an unordered item's indented content into child blocks; the
   *  default keeps it as continuation lines so capture/share round-trips stay
   *  one multi-line block. */
  splitItemContent?: boolean;
}

/** Returns no nodes for text over `OUTLINE_MAX_SOURCE_CHARS` (callers treat an
 *  empty outline as nothing to insert). */
export function parseOutline(text: string, format: Format = "md", options: ParseOutlineOptions = {}): OutlineNode[] {
  if (text.length > OUTLINE_MAX_SOURCE_CHARS) return [];
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const toUtf16 = utf8ToUtf16Cursor(normalized);
  // Fenced code is parsed explicitly below (the parser's document ranges can
  // get out of phase around fences indented under list items); keep only the
  // other literal containers it reports.
  const literals = blockRegions(normalized, format).literals
    .filter(([a, b]) => keepParserLiteralRange(normalized.slice(toUtf16(a), toUtf16(b))));
  const starts = [0];
  const utf8 = new TextEncoder();
  for (const line of lines) starts.push(starts.at(-1)! + utf8.encode(line).length + 1);
  let literalIndex = 0;
  const literalAt = (at: number) => {
    while (literalIndex < literals.length && literals[literalIndex][1] <= at) literalIndex++;
    const range = literals[literalIndex];
    return range && range[0] <= at && at < range[1] ? range : null;
  };
  const skipLiteralsBefore = (at: number) => {
    while (literalIndex < literals.length && literals[literalIndex][0] < at) literalIndex++;
  };
  const roots: OutlineNode[] = [];
  const stack: Frame[] = [];
  const headings: { level: number; node: OutlineNode }[] = [];
  let sawBlank = false;

  // Attach `node` at indentation `col`: pop deeper/equal frames, then nest under
  // the remaining top (or make it a root).
  const place = (col: number, node: OutlineNode) => {
    while (stack.length && stack[stack.length - 1].col >= col) stack.pop();
    if (stack.length) stack[stack.length - 1].node.children.push(node);
    else roots.push(node);
  };
  const nearestListFrame = (): Frame | null => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].kind === "bullet" || stack[i].kind === "ordered") return stack[i];
    }
    return null;
  };

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    // Fenced code blocks are parsed here instead of trusting the parser's
    // document-level literal ranges: those can get out of phase after fences
    // indented under list items, leaving stale ranges that swallow later text.
    const fence = fenceOpener(line);
    if (fence) {
      const rawLines = [line];
      let next = lineIndex + 1;
      while (next < lines.length) {
        rawLines.push(lines[next]);
        const closes = fenceCloser(lines[next], fence);
        next += 1;
        if (closes) break;
      }
      // Match the parser's literal range, which folds trailing blank lines in.
      while (next < lines.length && isBlankLine(lines[next])) {
        rawLines.push(lines[next]);
        next += 1;
      }
      const raw = rawLines.join("\n");
      const indent = leadingWs(line);
      const top = stack.at(-1);
      if (top?.kind === "bullet" && !sawBlank && indent >= top.contentStart && !options.splitItemContent) {
        top.node.raw += "\n" + raw;
      } else {
        const blockRaw = options.splitItemContent || (top && top.col < indent)
          ? dedentLines(rawLines, indent).join("\n")
          : raw;
        const node: OutlineNode = { raw: blockRaw, children: [] };
        place(indent, node);
        stack.push({ col: indent, contentStart: indent, kind: "block", node });
      }
      lineIndex = next - 1;
      skipLiteralsBefore(starts[next]);
      sawBlank = false;
      continue;
    }
    // Test the first content byte, so an inline literal after a list marker
    // does not hide that marker. Extents, including blank lines, are parser-owned.
    const literal = literalAt(starts[lineIndex] + leadingAt(line));
    if (literal) {
      let next = lineIndex + 1;
      while (next < lines.length && starts[next] < literal[1]) next++;
      const rawLines = lines.slice(lineIndex, next);
      const raw = rawLines.join("\n");
      const indent = leadingWs(line);
      const top = stack.at(-1);
      if (top?.kind === "bullet" && !sawBlank && indent >= top.contentStart && !options.splitItemContent) {
        top.node.raw += "\n" + raw;
      } else {
        const blockRaw = options.splitItemContent || (top && top.col < indent)
          ? dedentLines(rawLines, indent).join("\n")
          : raw;
        const node: OutlineNode = { raw: blockRaw, children: [] };
        place(indent, node);
        stack.push({ col: indent, contentStart: indent, kind: "block", node });
      }
      lineIndex = next - 1;
      sawBlank = false;
      continue;
    }
    // A GFM table is one Markdown content unit. Keeping its contiguous rows in a
    // single block prevents the generic line parser from turning every row into
    // unrelated sibling blocks (GH #58).
    const b = bullet(line, format);
    if (!b && tableRow(line) && lineIndex + 1 < lines.length && tableDelimiter(lines[lineIndex + 1])) {
      const indent = leadingWs(line);
      const table = [trimmedLine(line)];
      let next = lineIndex + 1;
      while (next < lines.length && !literalAt(starts[next] + leadingAt(lines[next])) && tableRow(lines[next]) && !bullet(lines[next], format)) {
        table.push(trimmedLine(lines[next]));
        next += 1;
      }
      const node: OutlineNode = { raw: table.join("\n"), children: [] };
      place(indent, node);
      stack.push({ col: indent, contentStart: indent, kind: "block", node });
      lineIndex = next - 1;
      sawBlank = false;
      continue;
    }
    if (b) {
      // A fenced code block may start on the list item's own line
      // (`- ```python`); keep the fence and its contents in that one block.
      let content = format === "md" ? withTaskMarker(b.content) : b.content;
      let next = lineIndex + 1;
      const fence = fenceOpener(content);
      if (fence) {
        const code = [content.trimEnd()];
        while (next < lines.length) {
          code.push(stripWs(lines[next], b.contentStart));
          const closes = fenceCloser(lines[next], fence);
          next += 1;
          if (closes) break;
        }
        content = code.join("\n");
        lineIndex = next - 1;
        skipLiteralsBefore(starts[next]);
      } else if (/^<details(?:\s|>|$)/i.test(content.trimStart())) {
        // A `<details>` HTML container starting on the list item line stays
        // in the same block with its summary/image/body lines.
        const details = [content.trimEnd()];
        let depth = detailsDelta(content);
        while (depth > 0 && next < lines.length) {
          details.push(stripWs(lines[next], b.contentStart).trimEnd());
          depth += detailsDelta(lines[next]);
          next += 1;
        }
        content = details.join("\n");
        if (next > lineIndex + 1) {
          lineIndex = next - 1;
          skipLiteralsBefore(starts[next]);
        }
      } else if (tableRow(content) && next < lines.length && !literalAt(starts[next] + leadingAt(lines[next])) && tableDelimiter(lines[next])) {
        // A table may start on the list item's own line (`- | a | b |`); keep
        // its header, delimiter and rows in that one block instead of splitting.
        const table = [content.trim()];
        while (next < lines.length && !literalAt(starts[next] + leadingAt(lines[next])) && tableRow(lines[next]) && !bullet(lines[next], format)) {
          table.push(trimmedLine(lines[next]));
          next += 1;
        }
        content = table.join("\n");
        lineIndex = next - 1;
        skipLiteralsBefore(starts[next]);
      }
      const node: OutlineNode = { raw: b.ordered ? withOrderedProperty(content, format) : content, children: [] };
      place(b.col, node);
      stack.push({ col: b.col, contentStart: b.contentStart, kind: b.ordered ? "ordered" : "bullet", node });
      sawBlank = false;
      continue;
    }
    if (isBlankLine(line)) {
      sawBlank = true;
      continue;
    }
    // A Markdown blockquote is one content unit: keep its `>` lines together
    // (including blank quote lines `>`) instead of splitting each line into a
    // separate block.
    if (format === "md" && /^\s*>/.test(unindented(line))) {
      const indent = leadingWs(line);
      const top = stack.length ? stack[stack.length - 1] : null;
      // A Logseq outline block holding a quote is written `- > first` with the
      // following quote lines indented to the bullet's content column. They are
      // continuation lines of that same block, not child blocks.
      if (top && top.kind !== "block" && !sawBlank && indent >= top.contentStart
          && /^\s*>/.test(top.node.raw)) {
        const quote = [stripWs(line, top.contentStart).trimEnd()];
        let next = lineIndex + 1;
        while (next < lines.length && !literalAt(starts[next] + leadingAt(lines[next]))
            && /^\s*>/.test(unindented(lines[next])) && leadingWs(lines[next]) >= top.contentStart) {
          quote.push(stripWs(lines[next], top.contentStart).trimEnd());
          next += 1;
        }
        top.node.raw += "\n" + quote.join("\n");
        lineIndex = next - 1;
        sawBlank = false;
        continue;
      }
      const quote = [trimmedLine(line)];
      let next = lineIndex + 1;
      while (next < lines.length && !literalAt(starts[next] + leadingAt(lines[next])) && /^\s*>/.test(unindented(lines[next]))) {
        quote.push(trimmedLine(lines[next]));
        next += 1;
      }
      const node: OutlineNode = { raw: quote.join("\n"), children: [] };
      place(indent, node);
      stack.push({ col: indent, contentStart: indent, kind: "block", node });
      lineIndex = next - 1;
      sawBlank = false;
      continue;
    }
    const indent = leadingWs(line);
    // A block's property/metadata line (id::, collapsed::, planning/clock,
    // drawer markers) stays in its list item's raw text, not a child block.
    const listTop = nearestListFrame();
    if (listTop && indent >= listTop.contentStart && isBlockMetadataLine(line)) {
      listTop.node.raw += "\n" + stripWs(line, listTop.contentStart).trim();
      sawBlank = false;
      continue;
    }
    const top = stack.length ? stack[stack.length - 1] : null;
    // Continuation of the current bullet: indented into its body, no blank gap.
    // Pasted unordered lists split each indented line into its own child block.
    if (top && top.kind === "bullet" && !options.splitItemContent && !sawBlank && indent >= top.contentStart) {
      top.node.raw += "\n" + stripWs(line, top.contentStart);
      continue;
    }
    // Markdown headings become outline parents: a heading nests under the
    // nearest open heading with a smaller level, and following content (until
    // the next heading of the same or higher level) becomes its children.
    // The heading marker text stays in the block so the renderer keeps heading
    // styling; the outline depth comes from the heading level.
    const heading = format === "md" ? /^(#{1,6})(?:[ \t]+|$)/.exec(trimmedLine(line)) : null;
    if (heading) {
      const level = heading[1].length;
      while (headings.length && headings[headings.length - 1].level >= level) headings.pop();
      const node: OutlineNode = { raw: trimmedLine(line), children: [] };
      if (headings.length) headings[headings.length - 1].node.children.push(node);
      else roots.push(node);
      headings.push({ level, node });
      // Replace the indentation stack with the heading ancestors (negative
      // columns), so any following block/bullet at column >= 0 nests inside the
      // current heading instead of becoming a root sibling.
      stack.length = 0;
      for (let h = 0; h < headings.length; h++) {
        stack.push({
          col: h - headings.length,
          contentStart: 0,
          kind: "block",
          node: headings[h].node,
        });
      }
      sawBlank = false;
      continue;
    }
    // Otherwise its own block (paragraph line / loose text). Like a flat
    // plain-text paste, a block never absorbs the lines that follow it.
    const node: OutlineNode = { raw: trimmedLine(line), children: [] };
    place(indent, node);
    stack.push({ col: indent, contentStart: indent, kind: "block", node });
    sawBlank = false;
  }
  return absorbBetweenOrdered(nestCompactNumbered(roots, format));
}

/** A numbered outline node (the Markdown `logseq.order-list-type:: number`
 *  property or its Org drawer). */
function isOrderedNode(node: OutlineNode): boolean {
  return /(?:^|\n)logseq\.order-list-type::\s*number(?:\n|$)/.test(node.raw)
    || /(?:^|\n):logseq\.order-list-type:\s*number(?:\n|$)/.test(node.raw);
}

function isHeadingNode(node: OutlineNode): boolean {
  return /^#{1,6}(?:[ \t]|$)/.test(node.raw.trimStart());
}

/** Bullet-wrapped compact numbered items (`- 1.内容`) written directly after a
 *  numbered item are a nested ordered list: nest them under that item as
 *  numbered child blocks. Other bullets keep their literal text. */
function nestCompactNumbered(nodes: OutlineNode[], format: Format): OutlineNode[] {
  for (const node of nodes) node.children = nestCompactNumbered(node.children, format);
  if (format !== "md") return nodes;
  const out: OutlineNode[] = [];
  for (const node of nodes) {
    const match = /^\d+[.)](?=[^\d\s])/.exec(node.raw);
    if (match && out.length > 0 && isOrderedNode(out[out.length - 1])) {
      out[out.length - 1].children.push({
        raw: `${node.raw.slice(match[0].length)}\nlogseq.order-list-type:: number`,
        children: node.children,
      });
      continue;
    }
    out.push(node);
  }
  return out;
}

/** Numbering counts consecutive numbered siblings. A top-level block written
 *  between two Markdown ordered items (a fenced code block, table, paragraph)
 *  would break that run and restart the next item at 1; fold those in-between
 *  blocks under the preceding item as its children so the items stay adjacent. */
function absorbBetweenOrdered(nodes: OutlineNode[]): OutlineNode[] {
  for (const node of nodes) node.children = absorbBetweenOrdered(node.children);
  const out: OutlineNode[] = [];
  let gap: OutlineNode[] = [];
  let afterOrdered = false;
  for (const node of nodes) {
    if (isOrderedNode(node)) {
      if (afterOrdered && gap.length > 0 && gap.every((item) => !isHeadingNode(item))) {
        out[out.length - 1].children.push(...gap);
      } else {
        out.push(...gap);
      }
      gap = [];
      out.push(node);
      afterOrdered = true;
    } else if (!afterOrdered) {
      out.push(node);
    } else if (isHeadingNode(node)) {
      out.push(...gap, node);
      gap = [];
      afterOrdered = false;
    } else {
      gap.push(node);
    }
  }
  out.push(...gap);
  return out;
}

// --- Plain-text paste classification. ONE module answers "what outline does pasted text hold", so the
// decision, the outline parse and the paragraph split agree on which text is literal (a bullet-looking
// or blank line inside a fenced payload is code, not structure; I-12). The classifier is OG's:
// 6e7afa8eb src/main/frontend/handler/paste.cljs:101-107 (Markdown: -, +, *, ATX headings; Org: stars),
// paragraphs split on blank lines and trimmed, paste.cljs:34-47,173-174. NAMED OG DIVERGENCE: OG applies
// both to the raw text; here a line or break inside literal source (lsdoc's answer) is not counted.

const BLOCKS_MD = /^[\u200B-\u200D\u2060\uFEFF]*\s*(?:[-+*]\s+|#+\s+|\d+[.)]\s+|\d+[.)](?=[^\d\s]))/gm;
const BLOCKS_ORG = /^[\u200B-\u200D\u2060\uFEFF]*\s*(?:\*+|\d+[.)])\s+/gm;
const PARAGRAPH_BREAK = /(?:\r?\n){2,}/g;

/** UTF-16 ranges of literal source in `text`, each ending at its last non-blank character. */
function literalSpans(text: string, format: Format): [number, number][] {
  const at = utf8ToUtf16Cursor(text);
  return blockRegions(text, format).literals.map(([a, b]) => {
    const start = at(a);
    return [start, start + text.slice(start, at(b)).trimEnd().length];
  });
}

/** Whether non-literal lines have more than one indentation level. Fenced and
 *  other literal payloads are skipped, except that the opener's own outer
 *  indentation is the level of its block; payload indentation never counts. */
function hasIndentedOutline(text: string, format: Format): boolean {
  const literals = nonFenceLiteralRanges(text, format);
  const lines = text.split("\n");
  const starts = [0];
  for (const line of lines) starts.push(starts[starts.length - 1] + line.length + 1);
  const indents = new Set<number>();
  let skipUntil = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const start = starts[i];
    if (start < skipUntil || isBlankLine(line)) continue;
    const indent = leadingWs(line);
    const contentAt = start + leadingAt(line);
    const literal = literals.find(([a, b]) => a <= contentAt && contentAt < b);
    if (literal) {
      indents.add(indent);
      skipUntil = literal[1];
      continue;
    }
    const fence = fenceOpener(line);
    if (fence) {
      indents.add(indent);
      let next = i + 1;
      while (next < lines.length && !fenceCloser(lines[next], fence)) next++;
      skipUntil = next < lines.length ? starts[next] + lines[next].length + 1 : Number.POSITIVE_INFINITY;
      continue;
    }
    indents.add(indent);
  }
  return indents.size > 1;
}

/** The blocks pasted plain text makes, or null when it should be inserted as text: an outline when a
 *  non-literal line starts a bullet/heading or indentation defines outline levels, else the
 *  blank-line-separated paragraphs when a break lies outside literal source, else null. At most
 *  `OUTLINE_MAX_SOURCE_CHARS` is considered. */
export function pastedPlainBlocks(text: string, format: Format): OutlineNode[] | null {
  text = text.replace(/\r\n?/g, "\n");
  const spans = literalSpans(text, format);
  const literalAt = (at: number) => spans.some(([a, b]) => a <= at && at < b);
  const marker = format === "org" ? BLOCKS_ORG : BLOCKS_MD;
  for (const hit of text.matchAll(marker)) {
    const markerStart = hit.index + (hit[0].length - hit[0].replace(/^[\u200B-\u200D\u2060\uFEFF]*/, "").trimStart().length);
    if (!literalAt(markerStart)) return parseOutline(text, format, { splitItemContent: true });
  }
  if (hasIndentedOutline(text, format)) return parseOutline(text, format, { splitItemContent: true });
  const paragraphs: OutlineNode[] = [];
  let from = 0;
  for (const hit of text.matchAll(PARAGRAPH_BREAK)) {
    if (spans.some(([a, b]) => a < hit.index && hit.index < b)) continue;
    paragraphs.push({ raw: text.slice(from, hit.index).trim(), children: [] });
    from = hit.index + hit[0].length;
  }
  if (!paragraphs.length) return null;
  paragraphs.push({ raw: text.slice(from).trim(), children: [] });
  return paragraphs;
}
