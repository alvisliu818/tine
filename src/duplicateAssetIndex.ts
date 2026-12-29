// Block-level duplicate-resource lookup. One graph-wide duplicate index is
// loaded lazily (the first rendered block that mentions an asset), reused by
// every block, and refreshed when asset files change or are written. It never
// depends on page text saves: a block's own text determines which resources it
// references, while duplicate group membership only changes when `assets/`
// changes.
import { createEffect, createRoot, createSignal } from "solid-js";
import { backend } from "./backend";
import { clearOnBindingInvalidated } from "./binding";
import { duplicateGroupKeyForCopies, ignoredDuplicateGroupKeySet } from "./duplicateAssetsIgnored";
import { graphEpoch } from "./graphSession";
import { graphOwner, latestOwner, readOwned } from "./owned";
import type { DuplicateAssetGroup } from "./types";

interface IndexedCopy {
  readonly name: string;
  readonly key: string;
  readonly referenced: boolean;
}

interface IndexedGroup {
  readonly key: string;
  readonly hasReferenced: boolean;
  readonly copies: readonly IndexedCopy[];
}

export interface DuplicateAssetIndex {
  readonly groups: readonly IndexedGroup[];
  readonly byKey: ReadonlyMap<string, readonly number[]>;
}

export interface BlockDuplicateAsset {
  readonly name: string;
  readonly source: string;
  /** Canonical key of the whole content-identical group in `assets/`. */
  readonly groupKey: string;
  /** Every member of that group, including copies the block itself references. */
  readonly groupNames: readonly string[];
  /** True when this copy is unreferenced and the group keeps a referenced copy,
   *  so moving this copy to the recoverable trash is safe. */
  readonly trashable: boolean;
}

let current: DuplicateAssetIndex | null = null;
const [version, setVersion] = createSignal(0);
const requestScope = {};

let started = false;
let loading = false;
let loadSeq = 0;
let requestRefresh: (() => void) | null = null;

clearOnBindingInvalidated(() => {
  current = null;
  setVersion((value) => value + 1);
});

/** Identity key matching the backend's filename fold closely enough to compare
 * references and `assets/` names. */
export function foldAssetName(name: string): string {
  const trimmed = name.trim();
  let start = 0;
  let end = trimmed.length;
  while (start < end && trimmed.charCodeAt(start) === 47) start++;
  while (end > start && trimmed.charCodeAt(end - 1) === 47) end--;
  const base = start === 0 && end === trimmed.length ? trimmed : trimmed.slice(start, end);
  let ascii = true;
  for (let index = 0; index < base.length; index++) {
    if (base.charCodeAt(index) > 127) {
      ascii = false;
      break;
    }
  }
  if (ascii) return base.toLowerCase();
  return base.toLowerCase().toUpperCase().toLowerCase().normalize("NFC");
}

function assetNameAt(raw: string, start: number, end: number): string | null {
  let rel = raw.slice(start + ASSETS_PREFIX.length, end).replace(BACKSLASH_RE, "/");
  const tail = rel.search(URL_TAIL_RE);
  if (tail >= 0) rel = rel.slice(0, tail);
  rel = rel.replace(TRAILING_PUNCT_RE, "");
  if (!rel || rel.endsWith("/")) return null;
  try {
    rel = decodeURIComponent(rel);
  } catch {
    // An invalid percent sequence is a literal filename character.
  }
  return rel;
}

const ASSETS_PREFIX = "assets/";

/** ASCII case-insensitive indexOf without allocating a lowercased copy of text. */
function indexOfAssetsPrefix(text: string, from: number): number {
  const last = text.length - ASSETS_PREFIX.length;
  for (let start = Math.max(0, from); start <= last; start++) {
    let matched = true;
    for (let offset = 0; offset < ASSETS_PREFIX.length; offset++) {
      let code = text.charCodeAt(start + offset);
      if (code >= 65 && code <= 90) code += 32;
      if (code !== ASSETS_PREFIX.charCodeAt(offset)) {
        matched = false;
        break;
      }
    }
    if (matched) return start;
  }
  return -1;
}

const HAS_ASSETS_RE = /assets\//i;
const ASSET_PREV_CHAR_RE = /[a-z0-9_-]/i;
const BACKSLASH_RE = /\\/g;
const WEB_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const URL_TAIL_RE = /[?#]/;
const TRAILING_PUNCT_RE = /[.,;:!?]+$/g;
const ANGLE_PREFIX_RE = /^[./\\A-Za-z0-9:_% -]*$/;
const QUOTE_PREFIX_RE = /^[./\\A-Za-z0-9:_%-]*$/;
const ASSET_DELIMITER_RE = /[\s)\]}"'<>`]/g;

function hasWebScheme(chunk: string): boolean {
  return WEB_SCHEME_RE.test(chunk);
}

function isAssetBoundaryChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (
    code === 40 || code === 91 || code === 34 || code === 39 || code === 60
    || code === 61 || code === 62 || code === 123 || code === 125
  ) {
    return true;
  }
  if (code <= 32) return code === 32 || (code >= 9 && code <= 13);
  return code === 0xa0 || code === 0x1680
    || (code >= 0x2000 && code <= 0x200a)
    || code === 0x2028 || code === 0x2029 || code === 0x202f
    || code === 0x205f || code === 0x3000 || code === 0xfeff;
}

/** Extract `assets/`-relative resource names from one block's raw text.
 * Handles Markdown images/links (including `<...>` destinations with spaces),
 * Org links, angle/quote destinations, macros and plain mentions. Remote URLs
 * that merely contain `assets/` are ignored. */
export function collectBlockAssetRefs(raw: string): string[] {
  if (!HAS_ASSETS_RE.test(raw)) return [];
  const refs: string[] = [];
  const seen = new Set<string>();
  let pos = 0;
  while (pos < raw.length) {
    const at = indexOfAssetsPrefix(raw, pos);
    if (at < 0) break;
    pos = at + ASSETS_PREFIX.length;
    if (at > 0 && ASSET_PREV_CHAR_RE.test(raw[at - 1]!)) continue;

    // A URL (https://host/assets/...) is not a graph resource.
    let boundary = at - 1;
    while (boundary >= 0 && !isAssetBoundaryChar(raw[boundary]!)) boundary--;
    if (hasWebScheme(raw.slice(boundary + 1, at))) continue;

    const lineStart = raw.lastIndexOf("\n", at) + 1;
    let end = -1;

    // Org link: [[../assets/a b.png]] or [[../assets/a.png][label]].
    const openOrg = raw.lastIndexOf("[[", at);
    if (openOrg >= lineStart && raw.indexOf("]]", openOrg + 2) >= at) {
      const closeLabel = raw.indexOf("][", at);
      const closeLink = raw.indexOf("]]", at);
      const candidates = [closeLabel, closeLink].filter((value) => value >= 0);
      if (candidates.length) end = Math.min(...candidates);
    }

    // Markdown angle destination: <../assets/a b.png>.
    if (end < 0) {
      const openAngle = raw.lastIndexOf("<", at);
      if (
        openAngle >= lineStart
        && ANGLE_PREFIX_RE.test(raw.slice(openAngle + 1, at))
        && raw.indexOf(">", at) >= 0
      ) {
        end = raw.indexOf(">", at);
      }
    }

    // Quoted destination/attribute: src="../assets/a b.png" or 'assets/a.png'.
    if (end < 0) {
      const doubleQuote = raw.lastIndexOf('"', at);
      const singleQuote = raw.lastIndexOf("'", at);
      const openQuote = Math.max(doubleQuote, singleQuote);
      const quote = openQuote === doubleQuote ? '"' : "'";
      if (openQuote >= lineStart && QUOTE_PREFIX_RE.test(raw.slice(openQuote + 1, at))) {
        const closeQuote = raw.indexOf(quote, at);
        if (closeQuote >= 0) end = closeQuote;
      }
    }

    // Ordinary destination or plain mention: stop at the first delimiter.
    if (end < 0) {
      end = at + ASSETS_PREFIX.length;
      ASSET_DELIMITER_RE.lastIndex = end;
      const delimiter = ASSET_DELIMITER_RE.exec(raw);
      end = delimiter ? delimiter.index : raw.length;
    }

    const name = assetNameAt(raw, at, end);
    if (name && !seen.has(name)) {
      seen.add(name);
      refs.push(name);
    }
    pos = Math.max(pos, end);
  }
  return refs;
}

export function buildDuplicateAssetIndex(groups: readonly DuplicateAssetGroup[]): DuplicateAssetIndex {
  const indexedGroups: IndexedGroup[] = [];
  const byKey = new Map<string, number[]>();
  for (const group of groups) {
    const copies: IndexedCopy[] = [];
    for (const copy of group.copies) {
      const key = foldAssetName(copy.name);
      if (!key) continue;
      copies.push({ name: copy.name, key, referenced: copy.referenced });
    }
    if (copies.length < 2) continue;
    const groupIndex = indexedGroups.length;
    indexedGroups.push({
      key: duplicateGroupKeyForCopies(group.copies),
      hasReferenced: copies.some((copy) => copy.referenced),
      copies,
    });
    for (const copy of copies) {
      const list = byKey.get(copy.key);
      if (list) {
        if (!list.includes(groupIndex)) list.push(groupIndex);
      } else {
        byKey.set(copy.key, [groupIndex]);
      }
    }
  }
  return { groups: indexedGroups, byKey };
}

/** Other copies in the duplicate groups of the resources this block references.
 * A copy the block already references itself is omitted, so a block showing
 * both copies of a pair does not repeat them below itself. Ignored duplicate
 * groups are skipped; only unreferenced copies of a group that keeps a
 * referenced copy are marked as safe for inline cleanup. */
export function duplicatesForBlock(
  index: DuplicateAssetIndex,
  raw: string,
  ignoredKeys?: ReadonlySet<string>,
): BlockDuplicateAsset[] {
  const refs = collectBlockAssetRefs(raw);
  if (refs.length === 0 || index.groups.length === 0) return [];
  const foldedRefs = refs.map(foldAssetName);
  const referenced = new Set(foldedRefs);
  const seen = new Set<string>();
  const out: BlockDuplicateAsset[] = [];
  const groupNames = new Map<number, readonly string[]>();
  for (let refIndex = 0; refIndex < refs.length; refIndex++) {
    const ref = refs[refIndex]!;
    const key = foldedRefs[refIndex]!;
    const groupIds = index.byKey.get(key);
    if (!groupIds) continue;
    for (const groupId of groupIds) {
      const group = index.groups[groupId];
      if (!group || ignoredKeys?.has(group.key)) continue;
      let names = groupNames.get(groupId);
      if (!names) {
        names = group.copies.map((member) => member.name);
        groupNames.set(groupId, names);
      }
      for (const copy of group.copies) {
        if (referenced.has(copy.key) || seen.has(copy.name)) continue;
        seen.add(copy.name);
        out.push({
          name: copy.name,
          source: ref,
          groupKey: group.key,
          groupNames: names,
          trashable: group.hasReferenced && !copy.referenced,
        });
      }
    }
  }
  return out;
}

export function duplicatesForBlockRaw(raw: string): BlockDuplicateAsset[] {
  if (!HAS_ASSETS_RE.test(raw)) return [];
  version();
  const ignored = ignoredDuplicateGroupKeySet();
  return current ? duplicatesForBlock(current, raw, ignored) : [];
}

function loadDuplicateAssetIndex(): void {
  const client = backend();
  if (typeof client.listDuplicateAssets !== "function") {
    loading = false;
    return;
  }
  const seq = ++loadSeq;
  loading = true;
  const owner = latestOwner(requestScope, "duplicate-assets", graphOwner());
  void readOwned(owner, client.listDuplicateAssets())
    .then((result) => {
      if (seq !== loadSeq) return;
      loading = false;
      if (result.kind === "current") {
        current = buildDuplicateAssetIndex(result.value);
        setVersion((value) => value + 1);
      }
    })
    .catch(() => {
      if (seq === loadSeq) loading = false;
    });
}

function startDuplicateAssetIndex(): void {
  if (started) return;
  started = true;
  createRoot(() => {
    const [revision, setRevision] = createSignal(0);
    requestRefresh = () => setRevision((value) => value + 1);
    createEffect(() => {
      graphEpoch();
      revision();
      loadDuplicateAssetIndex();
    });
  });
}

/** Start the shared index (lazily) and make sure a cleared binding reloads when
 * the next block using resources mounts. */
export function ensureBlockDuplicateAssetIndex(): void {
  if (!started) {
    startDuplicateAssetIndex();
    return;
  }
  if (!loading && current === null) requestRefresh?.();
}

/** Asset files changed (watcher or an own write/trash): refetch duplicate groups. */
export function refreshDuplicateAssetIndex(): void {
  if (!started) return;
  requestRefresh?.();
}

/** Test hook: drop the current value so the next lookup starts cleanly. */
export function resetBlockDuplicateAssetIndexForTest(): void {
  loadSeq++;
  loading = false;
  current = null;
  setVersion((value) => value + 1);
}