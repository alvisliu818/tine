import { msg, type Msg } from "./i18n";
import { splitOpenEnabled } from "./splitOpenSetting";

/** Where "open in sidebar" destinations go:
 *  - "split": the sidebar is closed, so split-open replaces the sidebar behavior;
 *  - "sidebar": the original right reference sidebar. */
export type SidebarOpenMode = "split" | "sidebar";

export function sidebarOpenMode(): SidebarOpenMode {
  return splitOpenEnabled() ? "split" : "sidebar";
}

/** Label for context-menu items that open a page/block via the sidebar gesture.
 *  Closing the sidebar hides "open in sidebar" wording and shows "open in split"
 *  instead; there is no mode in which the gesture is absent. */
export function openInSidebarMenuLabel(): Msg {
  return msg(sidebarOpenMode() === "split" ? "context-menu-ui-open-in-split" : "context-menu-ui-open-in-sidebar");
}