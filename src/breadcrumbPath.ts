// Shared page → root → … → focused block path used by the horizontal breadcrumb
// bar and the sidebar's vertical breadcrumb tree. Pure reads of the live
// document; callers supply the page and the block they consider current.
import { formatForBlock, node as docNode } from "./document";
import { visibleBody } from "./render/block";

/** Root first, anchor last. A block from another page (a stale selection after
 *  navigation) contributes nothing. */
export function breadcrumbPath(pageName: string, anchorId: string | null): string[] {
  if (!anchorId) return [];
  const ids: string[] = [];
  let cursor: string | null = anchorId;
  while (cursor !== null) {
    const node = docNode(cursor);
    if (!node || node.page !== pageName) break;
    ids.unshift(cursor);
    cursor = node.parent;
  }
  return ids;
}

/** The block's visible first line; a properties-only block falls back to its
 *  key, matching the trail's existing labels. */
export function breadcrumbLabel(id: string): string {
  const node = docNode(id);
  if (!node) return "…";
  const body = visibleBody(node.raw, formatForBlock(id))[0]?.trim();
  if (body) return body;
  const first = (node.raw.split("\n")[0] ?? "").trim();
  const property = /^([\w-]+)::/.exec(first)?.[1];
  return property ?? (first || "…");
}

/** One CJK character or one run of other letters/numbers counts as a word. */
const LABEL_WORD = /\p{Script=Han}|[\p{L}\p{N}_]+/gu;

/** Drop inline markup before counting/cutting an abbreviated label. Full labels
 *  keep their InlineText formatting; only the abbreviated prefix renders plain. */
function plainBreadcrumbText(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\{\{([^}]*)\}\}/g, "$1")
    .replace(/<[^>]*>/g, "")
    .replace(/(\*\*|__|~~|==|`|\*)/g, "")
    .trim();
}

/** Abbreviate a crumb label after `wordLimit` words with an ellipsis. Returns
 *  the full raw label (and preserves formatting) until the limit is exceeded;
 *  limit <= 0 disables abbreviation. */
export function abbreviateBreadcrumbLabel(raw: string, wordLimit: number): { text: string; abbreviated: boolean } {
  if (!Number.isFinite(wordLimit) || wordLimit <= 0) return { text: raw, abbreviated: false };
  const plain = plainBreadcrumbText(raw);
  let words = 0;
  for (const match of plain.matchAll(LABEL_WORD)) {
    words++;
    if (words <= wordLimit) continue;
    const prefix = plain.slice(0, match.index ?? plain.length).trimEnd();
    return { text: `${prefix}…`, abbreviated: true };
  }
  return { text: raw, abbreviated: false };
}
