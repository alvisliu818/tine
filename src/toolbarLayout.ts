import { createEffect, createMemo, createSignal, onCleanup, onMount, untrack, type JSX } from "solid-js";
import { placeToolbarActions, placeToolbarActionsInMenu, toolbarActions, toolbarChoice, type ToolbarActionId, type ToolbarPlacement } from "./toolbarChoice";
import { toolbarButtonsInMenu } from "./toolbarMenuSetting";
import { documentOf, windowOf, newResizeObserver } from "./windowRealm";

/** One owner of topbar action placement. One ResizeObserver measurement per
 * resize, O(buttons) layout reads, no files/IPC or navigation/edit subscription.
 * A preference or chrome-availability change recomputes from the last width.
 * The observer and mount-scoped state are released with the toolbar. */
export function createToolbarLayout(availability: () => { available: ToolbarActionId[]; workspace: boolean; tabs: boolean; windowControls: boolean; navigationAtBottom: boolean }) {
  let root: HTMLElement;
  let width = 0;
  const [placement, setPlacement] = createSignal<ToolbarPlacement>({ bar: toolbarActions.map(action => action.id), menu: [], overflow: false });
  const visible = createMemo(() => new Set(placement().bar));
  const measure = () => {
    if (!root) return;
    const options = availability();
    const controls = root.querySelector<HTMLElement>(".win-controls");
    const choice = toolbarChoice();
    if (toolbarButtonsInMenu()) {
      setPlacement(placeToolbarActionsInMenu(choice, options.available));
      return;
    }
    const win = windowOf(root);
    let budget = 0;
    const costs: Partial<Record<ToolbarActionId, number>> = {};
    if (choice) {
      const left = options.navigationAtBottom ? null : root.querySelector<HTMLElement>(".topbar-left");
      const right = root.querySelector<HTMLElement>(".topbar-right");
      if (!right) { setPlacement(placeToolbarActions(choice, width, { ...options, budget, costs })); return; }
      const menu = right.querySelector<HTMLElement>(".topbar-overflow");
      const elements = [...root.querySelectorAll<HTMLElement>("[data-toolbar-action]")];
      const displays = elements.map(element => element.style.display);
      const leftDisplay = left?.style.display ?? "";
      const seps = [...right.querySelectorAll<HTMLElement>(":scope > .topbar-sep")];
      const sepDisplays = seps.map(element => element.style.display);
      const gap = parseFloat(win.getComputedStyle(right).columnGap) || 0;
      const leftGap = left ? parseFloat(win.getComputedStyle(left).columnGap) || 0 : gap;
      const outerGap = parseFloat(win.getComputedStyle(root).columnGap) || 0;
      // A legacy fixed nav cluster (no action-identified buttons) is still a
      // fixed cost; customizable buttons are measured individually below.
      const fixedLeft = left && !left.querySelector("[data-toolbar-action]") ? left.offsetWidth : 0;
      const fixedControls = controls && !controls.querySelector("[data-toolbar-action]") ? controls.offsetWidth : 0;
      // Every strip in the bar (one a pane, when panes sit side by side) keeps at least its minimum width.
      const strips = [...root.querySelectorAll<HTMLElement>(".tab-bar")]
        .reduce((room, strip) => room + (parseFloat(win.getComputedStyle(strip).minWidth) || 0), 0);
      // Measure intrinsic control widths in one synchronous batch, then restore
      // their visibility before painting. This also measures custom.css widths
      // for buttons which are in the menu at the previous size.
      elements.forEach(element => { element.style.display = ""; });
      if (left) left.style.display = "";
      if (menu) menu.style.display = "";
      seps.forEach(element => { element.style.display = ""; });
      for (const element of elements) {
        const id = element.dataset.toolbarAction as ToolbarActionId;
        const inLeft = !!left && left.contains(element);
        costs[id] = element.offsetWidth + (inLeft ? leftGap : gap);
      }
      const divider = seps.reduce((total, element) => {
        const size = element.offsetWidth;
        if (!size) return total;
        const style = win.getComputedStyle(element);
        return total + size + (parseFloat(style.marginInlineStart) || 0) + (parseFloat(style.marginInlineEnd) || 0) + gap;
      }, 0);
      const outerGaps = Math.max(0, [...root.children].filter(element => win.getComputedStyle(element).display !== "none").length - 1);
      budget = Math.max(0, width - fixedLeft - fixedControls - strips - gap - divider - outerGap * outerGaps);
      elements.forEach((element, index) => { element.style.display = displays[index]; });
      if (left) left.style.display = leftDisplay;
      if (menu) menu.style.display = "";
      seps.forEach((element, index) => { element.style.display = sepDisplays[index]; });
    }
    setPlacement(placeToolbarActions(choice, width / (parseFloat(win.getComputedStyle(documentOf(root).documentElement).fontSize) / 16), {
      ...options, budget, costs,
    }));
  };
  onMount(() => {
    const style = windowOf(root).getComputedStyle(root);
    width = root.clientWidth - parseFloat(style.paddingLeft || "0") - parseFloat(style.paddingRight || "0");
    untrack(measure);
    const observer = newResizeObserver(root, entries => {
      width = entries[0].contentRect.width;
      untrack(measure);
    });
    observer?.observe(root);
    onCleanup(() => observer?.disconnect());
  });
  createEffect(() => { toolbarChoice(); toolbarButtonsInMenu(); availability(); untrack(measure); });
  const style = (id: ToolbarActionId): JSX.CSSProperties => ({
    display: visible().has(id) ? undefined : "none",
  });
  return { ref: (element: HTMLElement) => { root = element; }, placement, style };
}