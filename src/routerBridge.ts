import type { PageTarget, Route } from "./routeTypes";
import type { SidebarItem } from "./ui";

export type SidebarSplitOutcome = "created" | "appended" | "unavailable";

type RouterBridge = {
  route(): Route;
  focusBlock(id: string | null): void;
  scheduleSessionSave(): void;
  openPageTarget(target: PageTarget): void;
  setActiveTabExtras?(updater: (items: SidebarItem[]) => SidebarItem[]): void;
  followTabExtras?(follow: (page: PageTarget) => PageTarget | null): void;
};

let bridge: RouterBridge | null = null;
export function installRouterBridge(next: RouterBridge): void { bridge = next; }
let sidebarSplitOpener: ((route: Route, item: SidebarItem, sourcePaneId?: string) => SidebarSplitOutcome) | null = null;
export function installSidebarSplitOpener(
  opener: (route: Route, item: SidebarItem, sourcePaneId?: string) => SidebarSplitOutcome,
): void {
  sidebarSplitOpener = opener;
}
/** Open an "in sidebar" target in the dedicated split tab, or append it there. */
export function openSidebarItemInSplit(route: Route, item: SidebarItem): SidebarSplitOutcome {
  return sidebarSplitOpener?.(route, item) ?? "unavailable";
}
export function route(): Route { return bridge?.route() ?? { kind: "journals" }; }
export function focusBlock(id: string | null): void { bridge?.focusBlock(id); }
export function scheduleSessionSave(): void { bridge?.scheduleSessionSave(); }
export function openPageTarget(target: PageTarget): void { bridge?.openPageTarget(target); }
export function updateActiveTabExtras(updater: (items: SidebarItem[]) => SidebarItem[]): void {
  bridge?.setActiveTabExtras?.(updater);
}
export function followTabExtras(follow: (page: PageTarget) => PageTarget | null): void {
  bridge?.followTabExtras?.(follow);
}