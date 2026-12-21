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
  node as docNode,
  pageByName,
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
