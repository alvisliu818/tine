import { createSignal } from "solid-js";
import { clearOnBindingInvalidated } from "./binding";

/** Whether the whole-graph similar-pages overview dialog is open. One modal
 *  per window; a graph-binding change closes it so its data can never be read
 *  as belonging to the newly opened graph. */
const [open, setOpen] = createSignal(false);
export const similarOverviewOpen = open;

export function openSimilarOverview(): void {
  setOpen(true);
}

export function closeSimilarOverview(): void {
  setOpen(false);
}

clearOnBindingInvalidated(() => setOpen(false));