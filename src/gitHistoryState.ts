import { createSignal } from "solid-js";
import { clearOnBindingInvalidated } from "./binding";

export interface GitHistoryTarget {
  name: string;
  path: string;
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