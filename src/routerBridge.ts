import type { PageTarget, Route } from "./routeTypes";
import type { SidebarItem } from "./ui";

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