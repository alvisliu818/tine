import { backend } from "./backend";
import { msg } from "./i18n";
import { readOwned, type Owner } from "./owned";
import { pushToastUnique } from "./toasts";
import { openDuplicateAssetSettings } from "./ui";
import { duplicateGroupKeyForCopies, ignoredDuplicateGroups } from "./duplicateAssetsIgnored";
import { isSimilarPairIgnored } from "./similarIgnored";
import { ignoreBlankDuplicates } from "./similarSettings";
import { openSimilarOverview } from "./similarOverviewState";
import type { DuplicateAssetGroup, PageKind, SimilarBlockMatch, SimilarPageRef, SimilarPages } from "./types";

const foldPageName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");
const foldAssetName = (name: string) => name.trim().replace(/^assets\//, "").toLowerCase();
const pageRef = (name: string, kind: PageKind): SimilarPageRef => ({ name, kind });

export interface ImportedDuplicatePage {
  page: string;
  matches: SimilarPageRef[];
}

/** Raw text fields of an outline node (either a pasted OutlineNode or a
 *  clipboard payload block); children are flattened in document order. */
export interface OutlineTextNode {
  raw: string;
  children?: readonly OutlineTextNode[];
}

/** Flatten outline nodes into the block sequence sent to the duplicate lookup. */
export function outlineBlockTexts(nodes: readonly OutlineTextNode[]): string[] {
  const out: string[] = [];
  const visit = (list: readonly OutlineTextNode[]) => {
    for (const node of list) {
      out.push(node.raw ?? "");
      if (node.children?.length) visit(node.children);
    }
  };
  visit(nodes);
  return out;
}

/** Split plain clipboard text into non-empty block lines (fallback when a
 *  structured paste has no outline nodes to flatten). */
export function plainBlockTexts(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export interface MarkdownImportDuplicates {
  pages: ImportedDuplicatePage[];
  assetGroups: number;
}

function duplicateAssetGroupsFor(
  groups: readonly DuplicateAssetGroup[],
  matchesTarget: (group: DuplicateAssetGroup) => boolean,
): DuplicateAssetGroup[] {
  const ignored = new Set(ignoredDuplicateGroups().map((group) => group.key));
  return groups.filter((group) => {
    if (ignored.has(duplicateGroupKeyForCopies(group.copies))) return false;
    return matchesTarget(group);
  });
}

/** After a Markdown import: check the imported pages for exact/near duplicate
 *  documents (including duplicates inside the same import batch) and count
 *  duplicate resource groups touched by imported pages. Optional reads never
 *  throw into the import flow; a stale binding yields null so no notice from an
 *  old graph is shown in the new one. */
export async function checkImportedDuplicates(
  owner: Owner,
  importedPages: readonly string[],
  touchedAssets?: readonly string[],
): Promise<MarkdownImportDuplicates | null> {
  if (!owner()) return null;
  const pages: ImportedDuplicatePage[] = [];
  const cleanNames: string[] = [];
  const seen = new Set<string>();
  for (const raw of importedPages) {
    const name = raw.trim();
    const key = foldPageName(name);
    if (!name || seen.has(key)) continue;
    seen.add(key);
    cleanNames.push(name);
  }
  const collectMatches = (name: string, listed: SimilarPages) => {
    const matches = (listed.items ?? [])
      .filter((item) => item.relation === "exact" || item.relation === "near")
      .filter((item) => !isSimilarPairIgnored(pageRef(name, "page"), pageRef(item.name, item.kind)))
      .map((item) => pageRef(item.name, item.kind));
    if (matches.length > 0) pages.push({ page: name, matches });
  };
  const ignoreBlank = ignoreBlankDuplicates();
  const batchLookup = backend().similarPagesBatch;
  const singleLookup = backend().similarPages;
  let batchDone = false;
  if (cleanNames.length > 0 && typeof batchLookup === "function") {
    try {
      const listed = await readOwned(owner, batchLookup.call(backend(), cleanNames, ignoreBlank));
      if (listed.kind === "stale") return null;
      // Results are aligned with `cleanNames`; fall back to the entry name if a
      // host returns fewer entries than requested.
      listed.value.forEach((entry, index) => collectMatches(cleanNames[index] ?? entry.name, entry));
      batchDone = true;
    } catch {
      // Older hosts may expose the method but reject the command; fall back to
      // one lookup per page below.
    }
  }
  if (!batchDone && typeof singleLookup === "function") {
    for (const name of cleanNames) {
      if (!owner()) return null;
      try {
        const listed = await readOwned(owner, singleLookup.call(backend(), name, ignoreBlank));
        if (listed.kind === "stale") return null;
        collectMatches(name, listed.value);
      } catch {
        // Duplicate detection is a best-effort check after a successful import.
      }
    }
  }
  let assetGroups = 0;
  const listDuplicateAssets = backend().listDuplicateAssets;
  if (importedPages.length > 0 && typeof listDuplicateAssets === "function") {
    const importedKeys = new Set(importedPages.map(foldPageName).filter(Boolean));
    // A host that reports the assets touched by this import can restrict the
    // scan to those names; an older host reports no list and gets the full scan.
    const assetsArg = touchedAssets === undefined
      ? undefined
      : [...new Set(touchedAssets.map((name) => name.trim().replace(/^assets\//, "")).filter(Boolean))];
    if (assetsArg === undefined || assetsArg.length > 0) {
      try {
        const listed = assetsArg === undefined
          ? await readOwned(owner, listDuplicateAssets.call(backend()))
          : await readOwned(owner, listDuplicateAssets.call(backend(), assetsArg));
        if (listed.kind === "stale") return null;
        assetGroups = duplicateAssetGroupsFor(listed.value, (group) =>
          group.copies.some((copy) =>
            copy.referenced_by.some((ref) => ref.kind === "page" && importedKeys.has(foldPageName(ref.name))),
          ),
        ).length;
      } catch {
        // Best-effort: import already succeeded.
      }
    }
  }
  if (!owner()) return null;
  return { pages, assetGroups };
}

/** Count duplicate groups whose copies contain one of the just-saved assets.
 *  Passes the names to the backend so only same-size candidates are hashed. */
export async function checkPastedAssetDuplicates(
  owner: Owner,
  names: readonly string[],
): Promise<number | null> {
  const clean = [...new Set(names.map((name) => name.trim().replace(/^assets\//, "")).filter(Boolean))];
  const listDuplicateAssets = backend().listDuplicateAssets;
  if (clean.length === 0 || typeof listDuplicateAssets !== "function") return 0;
  if (!owner()) return null;
  let groups: DuplicateAssetGroup[];
  try {
    const listed = await readOwned(owner, listDuplicateAssets.call(backend(), clean));
    if (listed.kind === "stale") return null;
    groups = listed.value ?? [];
  } catch {
    return 0;
  }
  if (!owner()) return null;
  const targets = new Set(clean.map(foldAssetName));
  return duplicateAssetGroupsFor(groups, (group) =>
    group.copies.some((copy) => targets.has(foldAssetName(copy.name))),
  ).length;
}

/** After pasting resources, show a sticky warning with a direct link to
 *  Settings › Files when any newly saved asset matches existing content. */
export async function notifyPastedAssetDuplicates(
  owner: Owner,
  names: readonly string[],
): Promise<void> {
  const count = await checkPastedAssetDuplicates(owner, names);
  if (!count || !owner()) return;
  pushToastUnique(msg("duplicate-check-added-assets", { count }), "warn", {
    sticky: true,
    action: { label: msg("duplicate-check-manage-assets"), run: () => openDuplicateAssetSettings() },
  });
}

/** Check a pasted block sequence against other pages' contiguous block runs.
 *  Returns matching pages with ignored pairs removed; failures are silent. */
export async function checkPastedBlockDuplicates(
  owner: Owner,
  blocks: readonly string[],
  excludePage?: string | null,
): Promise<SimilarBlockMatch[] | null> {
  if (!owner()) return null;
  const check = backend().similarBlockSequence;
  if (blocks.length < 2 || typeof check !== "function") return [];
  try {
    const listed = await readOwned(owner, check.call(backend(), [...blocks], excludePage ?? null));
    if (listed.kind === "stale") return null;
    const current = excludePage?.trim();
    return (listed.value ?? []).filter((match) => {
      if (!current) return true;
      return !isSimilarPairIgnored(pageRef(current, "page"), pageRef(match.name, match.kind));
    });
  } catch {
    return [];
  }
}

/** After pasting block text, warn when the pasted consecutive blocks match a
 *  page in the graph. The warning never blocks or reverts the paste. */
export async function notifyPastedBlockDuplicates(
  owner: Owner,
  blocks: readonly string[],
  excludePage?: string | null,
): Promise<void> {
  const matches = await checkPastedBlockDuplicates(owner, blocks, excludePage);
  if (!matches || matches.length === 0 || !owner()) return;
  const first = matches[0];
  if (matches.length === 1) {
    pushToastUnique(msg("duplicate-check-pasted-blocks", { name: first.name }), "warn", {
      sticky: true,
      action: { label: msg("duplicate-check-review-pages"), run: () => openSimilarOverview() },
    });
  } else {
    pushToastUnique(msg("duplicate-check-pasted-blocks-many", { name: first.name, count: matches.length }), "warn", {
      sticky: true,
      action: { label: msg("duplicate-check-review-pages"), run: () => openSimilarOverview() },
    });
  }
}

/** Surface an import's duplicate findings (if any) as sticky notices right
 *  after the import finishes, with links to the existing duplicate tools. */
export function notifyImportDuplicates(duplicates: MarkdownImportDuplicates): void {
  if (duplicates.pages.length > 0) {
    pushToastUnique(msg("import-duplicate-pages-toast", { count: duplicates.pages.length }), "warn", {
      sticky: true,
      action: { label: msg("duplicate-check-review-pages"), run: () => openSimilarOverview() },
    });
  }
  if (duplicates.assetGroups > 0) {
    pushToastUnique(msg("import-duplicate-assets-toast", { count: duplicates.assetGroups }), "warn", {
      sticky: true,
      action: { label: msg("duplicate-check-manage-assets"), run: () => openDuplicateAssetSettings() },
    });
  }
}