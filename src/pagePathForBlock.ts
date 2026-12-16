import { node, pageByName } from "./document";

/** Graph-relative file path of the page that owns a rendered block. `undefined`
 * when there is no block context or the page is not loaded yet, letting
 * resource resolution fall back to its legacy assets-relative names. */
export function pagePathForBlock(blockId?: string): string | undefined {
  if (!blockId) return undefined;
  const block = node(blockId);
  if (!block) return undefined;
  return pageByName(block.page)?.id ?? block.page;
}