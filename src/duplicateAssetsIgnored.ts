/** Device-local ignore list for duplicate-asset groups.
 *
 *  A group is identified by its exact sorted member names, so adding or
 *  removing a copy makes the group visible again for triage while an unchanged
 *  group stays hidden. Entries live per graph root in localStorage; restoring
 *  needs no backend write and the Rust scan still reports every group. */
import { createSignal } from "solid-js";
import { graphMeta } from "./graphSession";

export interface IgnoredDuplicateGroup {
  key: string;
  names: string[];
  at: number;
}

const STORAGE_KEY = "tine.duplicateAssetsIgnored";
const MAX_GROUPS_PER_GRAPH = 500;

/** Canonical key for an unordered set of asset names. */
export function duplicateGroupKey(names: readonly string[]): string {
  return [...names].sort().join("\u0001");
}

export function duplicateGroupKeyForCopies(copies: readonly { name: string }[]): string {
  return duplicateGroupKey(copies.map((copy) => copy.name));
}

const cleanNames = (names: readonly unknown[]): string[] => {
  const out = new Set<string>();
  for (const name of names) {
    if (typeof name !== "string") continue;
    const trimmed = name.trim();
    if (trimmed) out.add(trimmed);
  }
  return [...out].sort();
};

const readAll = (): Record<string, IgnoredDuplicateGroup[]> => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const all: Record<string, IgnoredDuplicateGroup[]> = {};
    for (const [root, list] of Object.entries(parsed)) {
      if (!Array.isArray(list)) continue;
      const groups: IgnoredDuplicateGroup[] = [];
      for (const item of list) {
        if (!Array.isArray(item?.names)) continue;
        const names = cleanNames(item.names);
        if (names.length < 2) continue;
        const key = duplicateGroupKey(names);
        if (groups.some((group) => group.key === key)) continue;
        groups.push({ key, names, at: Number(item.at) || 0 });
      }
      if (groups.length) all[root] = groups.slice(-MAX_GROUPS_PER_GRAPH);
    }
    return all;
  } catch {
    return {};
  }
};

const [store, setStore] = createSignal<Record<string, IgnoredDuplicateGroup[]>>(readAll());
const currentRoot = () => graphMeta()?.root ?? "";

function updateRoot(root: string, groups: IgnoredDuplicateGroup[]): void {
  const next = { ...store() };
  if (groups.length) next[root] = groups;
  else delete next[root];
  setStore(next);
  try {
    if (Object.keys(next).length) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage full or unavailable: the in-memory list still hides the groups
    // for this session. The ignore list is a convenience, never graph data.
  }
}

/** The ignored duplicate groups for the currently open graph (reactive on graph switch). */
export function ignoredDuplicateGroups(): IgnoredDuplicateGroup[] {
  return store()[currentRoot()] ?? [];
}

/** The ignored duplicate-group keys for the current graph, cached until the
 *  list or graph changes. */
let cachedKeyRoot = "";
let cachedKeyList: IgnoredDuplicateGroup[] | null = null;
let cachedKeySet: ReadonlySet<string> = new Set();
export function ignoredDuplicateGroupKeySet(): ReadonlySet<string> {
  const root = currentRoot();
  const list = store()[root] ?? [];
  if (root !== cachedKeyRoot || list !== cachedKeyList) {
    cachedKeyRoot = root;
    cachedKeyList = list;
    cachedKeySet = new Set(list.map((group) => group.key));
  }
  return cachedKeySet;
}

/** Hide one duplicate group. Returns false when it is already ignored or has fewer than two names. */
export function ignoreDuplicateGroup(names: readonly string[]): boolean {
  const clean = cleanNames(names);
  if (clean.length < 2) return false;
  const key = duplicateGroupKey(clean);
  const root = currentRoot();
  const list = store()[root] ?? [];
  if (list.some((group) => group.key === key)) return false;
  updateRoot(root, [...list, { key, names: clean, at: Date.now() }].slice(-MAX_GROUPS_PER_GRAPH));
  return true;
}

export function unignoreDuplicateGroup(key: string): void {
  const root = currentRoot();
  const list = store()[root] ?? [];
  const kept = list.filter((group) => group.key !== key);
  if (kept.length !== list.length) updateRoot(root, kept);
}

/** Restore several ignored groups in one update (used by bulk-ignore undo). */
export function unignoreDuplicateGroups(keys: readonly string[]): void {
  if (!keys.length) return;
  const drop = new Set(keys);
  const root = currentRoot();
  const list = store()[root] ?? [];
  const kept = list.filter((group) => !drop.has(group.key));
  if (kept.length !== list.length) updateRoot(root, kept);
}

export function unignoreAllDuplicateGroups(): void {
  const root = currentRoot();
  if ((store()[root] ?? []).length) updateRoot(root, []);
}

/** Copy the current graph's ignored groups so a destructive restore-all can be undone. */
export function snapshotIgnoredDuplicateGroups(): IgnoredDuplicateGroup[] {
  return ignoredDuplicateGroups().map((group) => ({
    key: group.key,
    names: [...group.names],
    at: group.at,
  }));
}

/** Put back previously ignored groups without duplicating any still-ignored group. */
export function restoreIgnoredDuplicateGroups(groups: readonly IgnoredDuplicateGroup[]): void {
  if (!groups.length) return;
  const root = currentRoot();
  const current = store()[root] ?? [];
  const seen = new Set(current.map((group) => group.key));
  const merged = [...current];
  for (const group of groups) {
    if (seen.has(group.key)) continue;
    seen.add(group.key);
    merged.push({ key: group.key, names: cleanNames(group.names), at: group.at });
  }
  merged.sort((left, right) => left.at - right.at);
  updateRoot(root, merged.slice(-MAX_GROUPS_PER_GRAPH));
}