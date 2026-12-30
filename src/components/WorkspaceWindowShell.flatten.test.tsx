import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { createWindowLayout } from "../panes";

vi.mock("../workspaceWindows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../workspaceWindows")>()),
  isFloatingWorkspaceWindow: () => true,
  workspaceWindowPinned: () => false,
  toggleWorkspaceWindowPinned: vi.fn(),
  workspaceWindowMaximized: () => false,
  minimizeWorkspaceWindow: vi.fn(),
  toggleWorkspaceWindowMaximize: vi.fn(),
  requestCloseWorkspaceWindow: vi.fn(),
  startWorkspaceWindowDrag: vi.fn(),
}));
vi.mock("../App", () => ({
  PaneEdgeHighlights: () => null,
  PaneSelectHint: () => null,
  PaneTree: () => <div class="pane-stub" />,
}));
vi.mock("./WindowOverlays", () => ({ WindowOverlays: () => null }));
vi.mock("./TabBar", () => ({ TabBar: () => null }));

import { WorkspaceWindowShell } from "./WorkspaceWindowShell";
import { flattenOutline, resetFlattenOutlineForTests } from "../flattenOutlineSetting";
import { resetCollapseToggleSettingForTests, setCollapseToggleHoverLeft } from "../collapseToggleSetting";
import { resetToolbarButtonsInMenuForTests } from "../toolbarMenuSetting";
import { minimizeWorkspaceWindow, requestCloseWorkspaceWindow, startWorkspaceWindowDrag, toggleWorkspaceWindowMaximize, toggleWorkspaceWindowPinned } from "../workspaceWindows";

afterEach(() => {
  resetFlattenOutlineForTests(false);
  resetCollapseToggleSettingForTests(false);
  resetToolbarButtonsInMenuForTests(false);
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

describe("floating window outline flatten", () => {
  it("publishes the flatten attributes and toggles the shared setting from its title bar", () => {
    createWindowLayout("ws-flat", {
      tabs: [{ history: [{ kind: "journals" }], pos: 0, pinned: false }],
      activeIndex: 0,
    });
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <WorkspaceWindowShell windowId="ws-flat" />, root);
    try {
      const shell = root.querySelector(".app-container")!;
      expect(shell.getAttribute("data-flatten-outline")).toBe("false");
      expect(shell.getAttribute("data-flatten-level-numbers")).toBe("true");
      expect(shell.getAttribute("data-flatten-arrows")).toBe("true");
      expect(shell.getAttribute("data-flatten-bullets")).toBe("true");
      expect(shell.getAttribute("data-collapse-toggle-hover-left")).toBe("false");
      setCollapseToggleHoverLeft(true);
      expect(shell.getAttribute("data-collapse-toggle-hover-left")).toBe("true");
      const toggle = root.querySelector<HTMLButtonElement>('[data-toolbar-action="flatten"]')!;
      expect(toggle).toBeTruthy();
      toggle.click();
      expect(flattenOutline()).toBe(true);
      expect(shell.getAttribute("data-flatten-outline")).toBe("true");
      expect(toggle.getAttribute("aria-pressed")).toBe("true");
      expect(root.querySelector("[data-floating-pin]")).toBeTruthy();
      // Frameless floating windows carry the same custom window controls and
      // resize grips as the main window in their compact bar.
      expect(root.querySelectorAll(".floating-window-actions .win-btn")).toHaveLength(3);
      expect(root.querySelector(".floating-window-separator")).toBeTruthy();
      expect(root.querySelectorAll(".resize-grip")).toHaveLength(8);
    } finally {
      dispose();
    }
  });

  it("drags the floating window from its title bar and toggles maximize on double click", () => {
    createWindowLayout("ws-flat", {
      tabs: [{ history: [{ kind: "journals" }], pos: 0, pinned: false }],
      activeIndex: 0,
    });
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <WorkspaceWindowShell windowId="ws-flat" />, root);
    try {
      const title = root.querySelector<HTMLElement>(".floating-window-title")!;
      const pin = root.querySelector<HTMLButtonElement>("[data-floating-pin]")!;
      expect(title.hasAttribute("data-tauri-drag-region")).toBe(false);
      expect(root.querySelector("header.topbar")!.hasAttribute("data-tauri-drag-region")).toBe(false);
      title.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail: 1 }));
      expect(startWorkspaceWindowDrag).toHaveBeenCalledWith("ws-flat");
      pin.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail: 1 }));
      expect(startWorkspaceWindowDrag).toHaveBeenCalledTimes(1);
      title.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail: 2 }));
      expect(toggleWorkspaceWindowMaximize).toHaveBeenCalledWith("ws-flat");
      expect(startWorkspaceWindowDrag).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  });

  it("moves the floating title-bar buttons into the topbar right-click menu when enabled", async () => {
    resetToolbarButtonsInMenuForTests(true);
    createWindowLayout("ws-flat", {
      tabs: [{ history: [{ kind: "journals" }], pos: 0, pinned: false }],
      activeIndex: 0,
    });
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <WorkspaceWindowShell windowId="ws-flat" />, root);
    try {
      expect(root.querySelector('[data-toolbar-action="flatten"]')).toBeNull();
      expect(root.querySelector("[data-floating-pin]")).toBeNull();
      expect(root.querySelector(".floating-window-actions")).toBeNull();
      expect(root.querySelector(".floating-window-separator")).toBeNull();
      expect(root.querySelectorAll(".win-btn")).toHaveLength(0);
      expect(root.querySelector(".floating-window-title")?.textContent).toBe("Journals");
      const header = root.querySelector<HTMLElement>("header.topbar")!;
      const openMenu = async () => {
        header.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 12 }));
        await Promise.resolve();
        return root.querySelector<HTMLElement>(".topbar-overflow-menu");
      };
      expect(await openMenu()).not.toBeNull();
      const ids = [...root.querySelectorAll<HTMLButtonElement>("[data-topbar-overflow-action]")].map(row => row.dataset.topbarOverflowAction);
      expect(ids).toEqual(["flatten", "pin", "minimize", "maximize", "close"]);
      root.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="flatten"]')!.click();
      expect(flattenOutline()).toBe(true);
      await openMenu();
      const pin = root.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="pin"]')!;
      expect(pin.textContent).toBe("Pin on top (always on top)");
      pin.click();
      expect(toggleWorkspaceWindowPinned).toHaveBeenCalledWith("ws-flat");
      await openMenu();
      expect(root.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="minimize"]')!.textContent).toBe("Minimize");
      expect(root.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="maximize"]')!.textContent).toBe("Maximize");
      expect(root.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="close"]')!.textContent).toBe("Close");
      root.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="minimize"]')!.click();
      expect(minimizeWorkspaceWindow).toHaveBeenCalledWith("ws-flat");
      await openMenu();
      root.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="maximize"]')!.click();
      expect(toggleWorkspaceWindowMaximize).toHaveBeenCalledWith("ws-flat");
      await openMenu();
      root.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="close"]')!.click();
      expect(requestCloseWorkspaceWindow).toHaveBeenCalledWith("ws-flat");
    } finally {
      dispose();
    }
  });
});
