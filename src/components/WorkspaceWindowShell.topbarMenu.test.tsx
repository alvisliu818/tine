import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { createWindowLayout } from "../panes";

const mocks = vi.hoisted(() => ({ openSwitcher: vi.fn() }));

vi.mock("../workspaceWindows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../workspaceWindows")>()),
  isFloatingWorkspaceWindow: () => false,
}));
vi.mock("../ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ui")>()),
  openSwitcher: mocks.openSwitcher,
}));
vi.mock("../App", () => ({
  PaneEdgeHighlights: () => null,
  PaneSelectHint: () => null,
  PaneTree: () => <div class="pane-stub" />,
}));
vi.mock("./WindowOverlays", () => ({ WindowOverlays: () => null }));
vi.mock("./TabBar", () => ({ TabBar: () => null }));

import { WorkspaceWindowShell } from "./WorkspaceWindowShell";
import { resetFlattenOutlineForTests } from "../flattenOutlineSetting";
import { resetCollapseToggleSettingForTests } from "../collapseToggleSetting";
import { resetToolbarButtonsInMenuForTests } from "../toolbarMenuSetting";

afterEach(() => {
  resetFlattenOutlineForTests(false);
  resetCollapseToggleSettingForTests(false);
  resetToolbarButtonsInMenuForTests(false);
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

describe("workspace window topbar right-click menu", () => {
  it("moves search/back/forward into the menu when the setting is on and leaves the bar alone when off", async () => {
    createWindowLayout("ws-plain", {
      tabs: [{ history: [{ kind: "journals" }], pos: 0, pinned: false }],
      activeIndex: 0,
    });
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <WorkspaceWindowShell windowId="ws-plain" />, root);
    try {
      const header = root.querySelector<HTMLElement>("header.topbar")!;
      expect(root.querySelector(".topbar-left")).not.toBeNull();
      header.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 10 }));
      await Promise.resolve();
      expect(root.querySelector(".topbar-overflow-menu")).toBeNull();

      resetToolbarButtonsInMenuForTests(true);
      expect(root.querySelector(".topbar-left")).toBeNull();
      header.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 10 }));
      await Promise.resolve();
      const menu = root.querySelector<HTMLElement>(".topbar-overflow-menu");
      expect(menu).not.toBeNull();
      const ids = [...menu!.querySelectorAll<HTMLButtonElement>("[data-topbar-overflow-action]")].map(row => row.dataset.topbarOverflowAction);
      expect(ids).toEqual(["search", "back", "forward"]);
      menu!.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="search"]')!.click();
      expect(mocks.openSwitcher).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  });
});