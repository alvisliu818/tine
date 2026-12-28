import { createSignal } from "solid-js";
import { clearOnBindingInvalidated } from "./binding";
import type { SimilarPageRef } from "./types";

/** Whether the whole-graph similar-pages overview dialog is open. One modal
 *  per window; a graph-binding change closes it so its data can never be read
 *  as belonging to the newly opened graph. */
const [open, setOpen] = createSignal(false);
export const similarOverviewOpen = open;

export interface SimilarOverviewPair {
  a: SimilarPageRef;
  b: SimilarPageRef;
}

// The page header's compare action opens the overview directly on one pair.
// One-shot handoff, cleared on close and on a graph switch so a pair from an
// old graph can never open in the new one.
let pendingPair: SimilarOverviewPair | null = null;

export function openSimilarOverview(): void {
  setOpen(true);
}

export function openSimilarOverviewPair(a: SimilarPageRef, b: SimilarPageRef): void {
  pendingPair = { a, b };
  setOpen(true);
}

export function takeSimilarOverviewPair(): SimilarOverviewPair | null {
  const request = pendingPair;
  pendingPair = null;
  return request;
}

export function closeSimilarOverview(): void {
  setOpen(false);
  pendingPair = null;
}

clearOnBindingInvalidated(() => {
  pendingPair = null;
  setOpen(false);
});