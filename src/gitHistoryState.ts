import { createSignal } from "solid-js";
import { clearOnBindingInvalidated } from "./binding";

export interface GitHistoryTarget {
  name: string;
  path: string;
  /** `"block"` queries the persisted block subtree history inside `path`. */
  kind?: "page" | "block";
  /** Persisted `id::` of the block when `kind === "block"`.
   *  Blocks without one fall back to their sibling-index path. */
  blockId?: string;
  /** Sibling-index path from the page roots, used when the block has no `id::`. */
  blockPath?: readonly number[];
}

// One page Git-history dialog per window; a graph-binding change closes it so
// a version list from the previous graph can never be shown in the new one.
const [target, setTarget] = createSignal<GitHistoryTarget | null>(null);
export const gitHistoryTarget = target;

export function openGitHistory(next: GitHistoryTarget): void {
  setTarget(next);
}

export function closeGitHistory(): void {
  setTarget(null);
}

clearOnBindingInvalidated(() => setTarget(null));