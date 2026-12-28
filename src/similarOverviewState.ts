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

export type SimilarOverviewMode = "compare" | "merge";

export interface SimilarOverviewRequest {
  pair: SimilarOverviewPair;
  mode: SimilarOverviewMode;
}

// The page header's compare/merge actions open the overview directly on one
// pair. One-shot handoff, cleared on close and on a graph switch so a pair from
// an old graph can never open in the new one.
let pendingPair: SimilarOverviewPair | null = null;
let pendingMode: SimilarOverviewMode = "compare";

// Optional one-shot page-name search handed in when the overview is opened
// from a page header's "all similar documents" button. Cleared on close and
// graph switch like the pair handoff above.
let pendingQuery: string | null = null;

export function openSimilarOverview(initialQuery?: string): void {
  pendingQuery = initialQuery?.trim() || null;
  setOpen(true);
}

export function takeSimilarOverviewInitialQuery(): string | null {
  const query = pendingQuery;
  pendingQuery = null;
  return query;
}

export function openSimilarOverviewPair(a: SimilarPageRef, b: SimilarPageRef): void {
  pendingQuery = null;
  pendingPair = { a, b };
  pendingMode = "compare";
  setOpen(true);
}

export function openSimilarOverviewMerge(a: SimilarPageRef, b: SimilarPageRef): void {
  pendingQuery = null;
  pendingPair = { a, b };
  pendingMode = "merge";
  setOpen(true);
}

export function takeSimilarOverviewRequest(): SimilarOverviewRequest | null {
  const pair = pendingPair;
  const mode = pendingMode;
  pendingPair = null;
  pendingMode = "compare";
  return pair ? { pair, mode } : null;
}

export function takeSimilarOverviewPair(): SimilarOverviewPair | null {
  return takeSimilarOverviewRequest()?.pair ?? null;
}

export function closeSimilarOverview(): void {
  setOpen(false);
  pendingPair = null;
  pendingMode = "compare";
  pendingQuery = null;
}

clearOnBindingInvalidated(() => {
  pendingPair = null;
  pendingMode = "compare";
  pendingQuery = null;
  setOpen(false);
});