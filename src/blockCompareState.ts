import { graphScopedSignal } from "./binding";

/** The block chosen from a block context menu as the left side of a comparison. */
export interface BlockCompareSelection {
  id: string;
}

/** Two blocks opened in the comparison editor; the left block is the one the
 *  user selected first, the right block is the one they chose to compare it to. */
export interface BlockComparePair {
  left: string;
  right: string;
}

// Both values name graph content and outlive the context menu, so they use the
// binding-scoped signal: a graph switch clears the selection and closes the dialog.
export const [blockCompareSelection, setBlockCompareSelection] = graphScopedSignal<BlockCompareSelection>();
export const [blockCompareTarget, setBlockCompareTarget] = graphScopedSignal<BlockComparePair>();

export function selectBlockForCompare(id: string): void {
  setBlockCompareSelection({ id });
}

export function clearBlockCompareSelection(): void {
  setBlockCompareSelection(null);
}

export function openBlockCompare(left: string, right: string): void {
  setBlockCompareTarget({ left, right });
}

export function closeBlockCompare(): void {
  setBlockCompareTarget(null);
}