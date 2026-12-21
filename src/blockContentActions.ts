// Split a block's content into sibling blocks, and convert a block into a page.
import { backend } from "./backend";
import { captureBinding } from "./binding";
import { bindingOwner, readOwned, writeOwned } from "./owned";
import {
  blockWritable,
  createPage,
  CreatePageRefusal,
  deleteBlock,
  formatForBlock,
  graphRewriteFrozen,
  insertOutlineAfter,
  insertOutlineChildren,
  node as docNode,
  pageByName,
  replaceChildOrders,
  setRaw,
  switcherPage,
  withUndoUnit,
} from "./document";
import { HIDE_ALL, joinProps, splitProps, type PropFormat } from "./editor/properties";
import { blockRegions } from "./render/parse";
import { utf8ToUtf16Cursor } from "./render/utf16Cursor";
import { visibleBody } from "./render/block";
import { pushToast } from "./toasts";
import { msg } from "./i18n";
import type { BlockDto } from "./types";

const FENCE_OPEN = /^(`{3,}|~{3,})/;

function fenceOf(trimmed: string): { char: string; length: number } | null {
  const match = FENCE_OPEN.exec(trimmed);
  if (!match) return null;
  return { char: match[1]![0]!, length: match[1]!.length };
}

function trimBlankEdges(lines: readonly string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start]!.trim() === "") start++;
  while (end > start && lines[end - 1]!.trim() === "") end--;
  return lines.slice(start, end);
}

// Org tables may be preceded by name/caption directives and carry formula
// lines; all of them belong to the same table block.
const TABLE_DIRECTIVE = /^#\+(?:NAME|CAPTION|TBLNAME):/i;
const TABLE_FORMULA = /^#\+TBLFM:/i;
const isTableRow = (trimmed: string): boolean => trimmed.startsWith("|");
const DETAILS_OPEN = /^<details(?:\s[^>]*)?>/i;
const DETAILS_TAG = /<(\/?)details(?:\s[^>]*)?>/gi;

/** Net `<details>` nesting change of one line (open tags minus close tags). */
function detailsDepthChange(line: string): number {
  let change = 0;
  for (const match of line.matchAll(DETAILS_TAG)) change += match[1] ? -1 : 1;
  return change;
}

/** Split raw block content into blocks: one block per non-empty line, with a
 *  multiline blockquote, a fenced code block, a complete table (contiguous
 *  pipe rows plus Org table directives/formulas), and an HTML `<details>`
 *  container (to its matching `</details>`, nested containers included) each
 *  kept as one block. Leading/trailing whitespace is trimmed on ordinary,
 *  quote and table lines (code indentation and the `<details>` markup are
 *  preserved), and blank lines before/after content or around code edges are
 *  dropped. */
export function splitBlockContent(raw: string): string[] {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const chunks: string[] = [];
  let i = 0;
  const collectTable = (from: number): { chunk: string; next: number } | null => {
    if (!isTableRow(lines[from]?.trim() ?? "")) return null;
    const table: string[] = [];
    let at = from;
    while (at < lines.length) {
      const t = lines[at]!.trim();
      if (t && (isTableRow(t) || TABLE_FORMULA.test(t))) {
        table.push(t);
        at++;
      } else break;
    }
    return { chunk: table.join("\n"), next: at };
  };
  while (i < lines.length) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) {
      i++;
      continue;
    }
    if (DETAILS_OPEN.test(trimmed)) {
      const details: string[] = [];
      let depth = 0;
      while (i < lines.length) {
        const line = lines[i]!;
        details.push(line);
        depth += detailsDepthChange(line);
        i++;
        if (depth <= 0) break;
      }
      chunks.push(details.join("\n"));
      continue;
    }
    const fence = fenceOf(trimmed);
    if (fence) {
      const opener = trimmed;
      const closer = new RegExp(`^${fence.char === "`" ? "`" : "~"}{${fence.length},}$`);
      const code: string[] = [];
      let closing: string | null = null;
      i++;
      while (i < lines.length) {
        const line = lines[i]!;
        const t = line.trim();
        if (closer.test(t)) {
          closing = t;
          i++;
          break;
        }
        code.push(line.replace(/[ \t]+$/, ""));
        i++;
      }
      const body = trimBlankEdges(code);
      const parts = [opener, ...body];
      if (closing !== null) parts.push(closing);
      chunks.push(parts.join("\n"));
      continue;
    }
    if (trimmed.startsWith(">")) {
      const quote: string[] = [trimmed];
      i++;
      while (i < lines.length) {
        const t = lines[i]!.trim();
        if (!t.startsWith(">")) break;
        quote.push(t);
        i++;
      }
      chunks.push(quote.join("\n"));
      continue;
    }
    const leading: string[] = [];
    let tableFrom = i;
    while (tableFrom < lines.length && TABLE_DIRECTIVE.test(lines[tableFrom]!.trim())) {
      leading.push(lines[tableFrom]!.trim());
      tableFrom++;
    }
    const table = collectTable(tableFrom);
    if (table) {
      chunks.push([...leading, table.chunk].join("\n"));
      i = table.next;
      continue;
    }
    chunks.push(trimmed);
    i++;
  }
  return chunks;
}

// ------------------------------------------------------------ details outline

interface HtmlTagToken {
  start: number;
  end: number;
  closing: boolean;
  name: string;
}

/** Read one HTML tag starting at `at` (quotes respected so a `>` inside an
 *  attribute value stays inside the tag), or null when it is not a tag. */
function readHtmlTag(source: string, at: number): HtmlTagToken | null {
  if (source[at] !== "<") return null;
  let p = at + 1;
  let closing = false;
  if (source[p] === "/") {
    closing = true;
    p++;
  }
  const nameStart = p;
  while (p < source.length && /[A-Za-z0-9:-]/.test(source[p]!)) p++;
  if (p === nameStart) return null;
  const name = source.slice(nameStart, p).toLowerCase();
  if (p < source.length && !/[\s/>]/.test(source[p]!)) return null;
  let quote: string | null = null;
  while (p < source.length) {
    const ch = source[p]!;
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return { start: at, end: p + 1, closing, name };
    }
    p++;
  }
  return null;
}

function nextHtmlTag(source: string, from: number): HtmlTagToken | null {
  let at = source.indexOf("<", from);
  while (at >= 0) {
    const tag = readHtmlTag(source, at);
    if (tag) return tag;
    at = source.indexOf("<", at + 1);
  }
  return null;
}

export interface DetailsOutlineParts {
  /** The `<summary>` inner markup, trimmed — becomes the parent block text. */
  summary: string;
  /** Everything inside `<details>` other than the summary element. */
  body: string;
}

/** Parse a block whose whole visible content is one `<details>` container with
 *  a non-empty `<summary>`; null when it is anything else. */
export function parseDetailsBlock(raw: string): DetailsOutlineParts | null {
  const text = raw.replace(/\r\n?/g, "\n").trim();
  if (!text) return null;
  const open = readHtmlTag(text, 0);
  if (!open || open.closing || open.name !== "details") return null;
  let depth = 1;
  let closeStart = -1;
  let closeEnd = -1;
  let pos = open.end;
  while (pos < text.length) {
    const tag = nextHtmlTag(text, pos);
    if (!tag) break;
    if (tag.name === "details") {
      if (tag.closing) {
        depth--;
        if (depth === 0) {
          closeStart = tag.start;
          closeEnd = tag.end;
          break;
        }
      } else {
        depth++;
      }
    }
    pos = tag.end;
  }
  if (closeStart < 0 || text.slice(closeEnd).trim() !== "") return null;
  const inner = text.slice(open.end, closeStart);
  let summaryOpen: HtmlTagToken | null = null;
  let nestedDetails = 0;
  pos = 0;
  while (pos < inner.length) {
    const tag = nextHtmlTag(inner, pos);
    if (!tag) break;
    if (tag.name === "details") {
      nestedDetails = Math.max(0, nestedDetails + (tag.closing ? -1 : 1));
    } else if (tag.name === "summary" && !tag.closing && nestedDetails === 0) {
      summaryOpen = tag;
      break;
    }
    pos = tag.end;
  }
  if (!summaryOpen) return null;
  let summaryClose: HtmlTagToken | null = null;
  let summaryDepth = 1;
  pos = summaryOpen.end;
  while (pos < inner.length) {
    const tag = nextHtmlTag(inner, pos);
    if (!tag) break;
    if (tag.name === "summary") {
      if (tag.closing) {
        summaryDepth--;
        if (summaryDepth === 0) {
          summaryClose = tag;
          break;
        }
      } else {
        summaryDepth++;
      }
    }
    pos = tag.end;
  }
  if (!summaryClose) return null;
  const summary = inner.slice(summaryOpen.end, summaryClose.start).trim();
  if (!summary) return null;
  const body = `${inner.slice(0, summaryOpen.start)}\n${inner.slice(summaryClose.end)}`;
  return { summary, body };
}

function parseHtmlAttributes(tagSource: string): Map<string, string> {
  const attrs = new Map<string, string>();
  let p = 1;
  while (p < tagSource.length && /[A-Za-z0-9:-]/.test(tagSource[p]!)) p++;
  while (p < tagSource.length) {
    while (p < tagSource.length && /[\s/]/.test(tagSource[p]!)) p++;
    if (p >= tagSource.length || tagSource[p] === ">") break;
    const nameStart = p;
    while (p < tagSource.length && !/[\s=/>]/.test(tagSource[p]!)) p++;
    if (p === nameStart) {
      p++;
      continue;
    }
    const name = tagSource.slice(nameStart, p).toLowerCase();
    while (p < tagSource.length && /\s/.test(tagSource[p]!)) p++;
    let value = "";
    if (tagSource[p] === "=") {
      p++;
      while (p < tagSource.length && /\s/.test(tagSource[p]!)) p++;
      if (tagSource[p] === '"' || tagSource[p] === "'") {
        const quote = tagSource[p++]!;
        const valueStart = p;
        while (p < tagSource.length && tagSource[p] !== quote) p++;
        value = tagSource.slice(valueStart, p);
        if (p < tagSource.length) p++;
      } else {
        const valueStart = p;
        while (p < tagSource.length && !/[\s>]/.test(tagSource[p]!)) p++;
        value = tagSource.slice(valueStart, p);
      }
    }
    if (!attrs.has(name)) attrs.set(name, value);
  }
  return attrs;
}

function markdownImageAlt(raw: string): string {
  let out = "";
  for (const ch of raw) {
    if (ch === "\n" || ch === "\r" || ch === "\t") out += " ";
    else if (ch === "\\" || ch === "[" || ch === "]") out += `\\${ch}`;
    else out += ch;
  }
  return out;
}

function markdownImageDest(src: string): string {
  if (/[\s()<>]/.test(src)) return `<${src.replace(/</g, "%3C").replace(/>/g, "%3E")}>`;
  return src;
}

function htmlImageSize(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const match = /^(\d+(?:\.\d+)?)(px|%)?$/i.exec(value);
  if (!match) return null;
  const size = Number(match[1]);
  if (!Number.isFinite(size) || size <= 0) return null;
  return match[2] ? `${match[1]}${match[2].toLowerCase()}` : `${match[1]}px`;
}

function imgTagToMarkdown(tagSource: string): string | null {
  const attrs = parseHtmlAttributes(tagSource);
  const src = attrs.get("src")?.trim();
  if (!src) return null;
  const alt = markdownImageAlt(attrs.get("alt") ?? "");
  const width = htmlImageSize(attrs.get("width"));
  const height = htmlImageSize(attrs.get("height"));
  const meta = [width ? `:width "${width}"` : "", height ? `:height "${height}"` : ""]
    .filter(Boolean)
    .join(" ");
  return `![${alt}](${markdownImageDest(src)})${meta ? `{${meta}}` : ""}`;
}

function findClosingBackticks(text: string, from: number, run: number): number {
  let i = from;
  while (i < text.length) {
    if (text[i] === "`") {
      let count = 0;
      while (text[i + count] === "`") count++;
      if (count === run) return i;
      i += count;
    } else {
      i++;
    }
  }
  return -1;
}

/** Turn HTML `<img>` tags in block text into Markdown images `![alt](src)`.
 *  Fenced code blocks and inline code spans are left untouched; a tag without
 *  a `src` is kept as written. */
export function imgTagsToMarkdownImages(text: string): string {
  if (fenceOf(text.trim())) return text;
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "`") {
      let run = 1;
      while (text[i + run] === "`") run++;
      const close = findClosingBackticks(text, i + run, run);
      if (close >= 0) {
        const end = close + run;
        out += text.slice(i, end);
        i = end;
      } else {
        out += "`".repeat(run);
        i += run;
      }
      continue;
    }
    if (text[i] === "<") {
      const tag = readHtmlTag(text, i);
      if (tag) {
        if (tag.name === "img" && !tag.closing) {
          const converted = imgTagToMarkdown(text.slice(tag.start, tag.end));
          if (converted !== null) {
            out += converted;
            i = tag.end;
            continue;
          }
        }
        out += text.slice(tag.start, tag.end);
        i = tag.end;
        continue;
      }
    }
    out += text[i];
    i++;
  }
  return out;
}

export function canConvertDetailsToOutline(id: string): boolean {
  const node = docNode(id);
  if (!node || !blockWritable(id)) return false;
  const format = formatForBlock(id);
  if (format !== "md") return false;
  const { visible } = splitProps(node.raw, HIDE_ALL, format);
  return parseDetailsBlock(visible) !== null;
}

/** Convert a standalone `<details>` block into outline blocks: the summary
 *  becomes the block's text, its content becomes child blocks, and `<img>`
 *  tags in those children become Markdown images. Keeps the block id, hidden
 *  properties and existing children; one undo unit. */
export function convertDetailsToOutline(id: string): boolean {
  const node = docNode(id);
  if (!node || !blockWritable(id)) return false;
  const format = formatForBlock(id);
  if (format !== "md") return false;
  const { visible, hidden } = splitProps(node.raw, HIDE_ALL, format);
  const parsed = parseDetailsBlock(visible);
  if (!parsed) return false;
  const parentRaw = joinProps(parsed.summary, hidden, format);
  const children = splitBlockContent(parsed.body).map((chunk) => imgTagsToMarkdownImages(chunk));
  const existingChildren = [...node.children];
  if (parentRaw === node.raw && !children.length) return false;
  const applied = withUndoUnit("convert-details-to-outline", [node.page], () => {
    if (parentRaw !== docNode(id)!.raw) setRaw(id, parentRaw);
    if (children.length) {
      const inserted = insertOutlineChildren(id, children.map((raw) => ({ raw, children: [] })));
      if (!inserted) return false;
      if (existingChildren.length) {
        const current = docNode(id)!.children;
        const next = [...current.slice(existingChildren.length), ...existingChildren];
        if (!replaceChildOrders({ [id]: next })) return false;
      }
    }
    return true;
  });
  return applied === true;
}

/** Split one block in place (caller owns the undo unit). Keeps its id, hidden
 *  properties and children on the first chunk. */
function splitBlockInPlace(id: string): boolean {
  const node = docNode(id);
  if (!node || !blockWritable(id)) return false;
  const format = formatForBlock(id);
  // Every property line (and LOGBOOK) stays on the original block: splitting
  // must not turn a property into a block of its own.
  const { visible, hidden } = splitProps(node.raw, HIDE_ALL, format);
  const chunks = splitBlockContent(visible);
  if (!chunks.length) return false;
  const first = joinProps(chunks[0]!, hidden, format);
  const rest = chunks.slice(1);
  if (first === node.raw && !rest.length) return false;
  if (first !== docNode(id)!.raw) setRaw(id, first);
  if (rest.length && !insertOutlineAfter(id, rest.map((raw) => ({ raw, children: [] })))) return false;
  return true;
}

/** Split the contents of `ids` into sibling blocks as one undo unit. */
export function splitBlocks(ids: readonly string[]): boolean {
  const targets = [...new Set(ids)].filter((id) => !!docNode(id) && blockWritable(id));
  if (!targets.length) return false;
  const pages = [...new Set(targets.map((id) => docNode(id)!.page))];
  let changed = false;
  const applied = withUndoUnit("split-block-content", pages, () => {
    for (const id of targets) if (splitBlockInPlace(id)) changed = true;
    return changed;
  });
  return applied === true;
}

/** Split the content of every block on a loaded page (skipping the page header)
 *  as one undo unit. */
export function splitPageBlockContents(pageName: string): boolean {
  const page = pageByName(pageName);
  if (!page) return false;
  const ids: string[] = [];
  const visit = (id: string) => {
    const node = docNode(id);
    if (!node) return;
    if (!node.originatedFromPageHeader) ids.push(id);
    node.children.forEach(visit);
  };
  page.roots.forEach(visit);
  return splitBlocks(ids);
}

export interface BlockPageParts {
  title: string;
  body: string;
  hidden: string;
  /** Planning lines and non-LOGBOOK drawers that `visibleBody` strips but
   *  `splitProps` does not hold as properties; kept on the reference block. */
  trailing: string;
}

/** Metadata lines `visibleBody` removes that are not block properties (planning
 *  lines and non-LOGBOOK/non-PROPERTIES drawers), in raw order. */
function strippedMetadata(raw: string, format: PropFormat): string {
  if (!raw.includes("\n") && !raw.includes(":")) return "";
  const regions = blockRegions(raw, format);
  if (regions.quarantined) return "";
  const at = utf8ToUtf16Cursor(raw);
  const lines = raw.split("\n");
  const starts: number[] = [];
  let pos = 0;
  for (const line of lines) {
    starts.push(pos);
    pos += line.length + 1;
  }
  const picked = new Set<number>();
  const mark = (range: readonly [number, number]) => {
    const start = at(range[0]);
    const end = at(range[1]);
    for (let index = 0; index < lines.length; index++) {
      const lineStart = starts[index]!;
      const lineEnd = lineStart + lines[index]!.length;
      if (lineStart < end && start <= lineEnd) picked.add(index);
    }
  };
  for (const planning of regions.planning) mark(planning.line);
  for (const drawer of regions.drawers) {
    const name = drawer.name.toLowerCase();
    if (name === "logbook" || name === "properties") continue;
    mark(drawer.range);
  }
  return [...picked].sort((a, b) => a - b).map((index) => lines[index]!).join("\n");
}

/** Derive a page title (first visible body line) and the remaining content of a
 *  block. Null when the block has no visible text. */
export function blockPageParts(raw: string, format: PropFormat): BlockPageParts | null {
  const { hidden } = splitProps(raw, HIDE_ALL, format);
  const bodyLines = visibleBody(raw, format);
  const titleIndex = bodyLines.findIndex((line) => line.trim() !== "");
  if (titleIndex < 0) return null;
  let title = bodyLines[titleIndex]!.trim();
  if (!title) return null;
  if (format === "md" && /^#{1,6}\s+/.test(title)) title = title.replace(/^#{1,6}\s+/, "").trim();
  if (!title) return null;
  const remaining = [...bodyLines];
  remaining.splice(titleIndex, 1);
  const trimmed = trimBlankEdges(remaining);
  return { title, body: trimmed.join("\n"), hidden, trailing: strippedMetadata(raw, format) };
}

function blockToDto(id: string): BlockDto | null {
  const node = docNode(id);
  if (!node) return null;
  return {
    id: "",
    raw: node.raw,
    collapsed: node.collapsed,
    children: node.children.map(blockToDto).filter((child): child is BlockDto => child !== null),
  };
}

/** Convert a block into a new page: its first visible line names the page, the
 *  remaining content and children move to the page, and the original position
 *  keeps a `[[page]]` reference (with its hidden properties). A duplicate page
 *  name is refused with a message. */
export async function convertBlockToPage(id: string): Promise<boolean> {
  const node = docNode(id);
  if (!node || !blockWritable(id) || graphRewriteFrozen()) return false;
  const format = formatForBlock(id);
  const parts = blockPageParts(node.raw, format);
  if (!parts) {
    pushToast(msg("context-menu-ui-block-is-empty-cannot-convert-to-page"), "error");
    return false;
  }
  const { title, body, hidden, trailing } = parts;
  const childIds = [...node.children];
  const moved: BlockDto[] = [];
  if (body.trim()) moved.push({ id: "", raw: body, collapsed: false, children: [] });
  for (const childId of childIds) {
    const dto = blockToDto(childId);
    if (dto) moved.push(dto);
  }
  const dto = { ...switcherPage(title, moved), format };
  const binding = captureBinding();
  const owner = bindingOwner();
  try {
    const resolution = await readOwned(owner, backend().resolvePage(title, "page"));
    if (resolution.kind === "stale") return false;
    if (resolution.value.kind !== "absent" || pageByName(title)) {
      if (owner()) pushToast(msg("context-menu-ui-page-already-exists", { name: title }), "error");
      return false;
    }
    const saved = await writeOwned(owner, createPage(title, dto, { bindingGeneration: binding.backendGeneration }));
    if (saved.kind === "stale") return false;
  } catch (error) {
    if (owner()) {
      const duplicate = (error instanceof CreatePageRefusal && error.reason === "alias") || /conflict/i.test(String(error));
      if (duplicate) pushToast(msg("context-menu-ui-page-already-exists", { name: title }), "error");
      else pushToast(msg("context-menu-ui-convert-block-to-page-failed", { error: String(error) }), "error");
    }
    return false;
  }
  const current = docNode(id);
  if (!owner() || !current || !blockWritable(id)) return false;
  const joined = joinProps(`[[${title}]]`, hidden, format);
  const reference = trailing ? `${joined}\n${trailing}` : joined;
  const applied = withUndoUnit("convert-block-to-page", [current.page], () => {
    setRaw(id, reference);
    for (const childId of childIds) if (docNode(childId)) deleteBlock(childId);
    return true;
  });
  if (applied === undefined) return false;
  if (owner()) pushToast(msg("context-menu-ui-converted-block-to-page", { name: title }), "success");
  return true;
}
