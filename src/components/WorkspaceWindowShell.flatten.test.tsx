import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { createWindowLayout } from "../panes";

vi.mock("../workspaceWindows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../workspaceWindows")>()),
  isFloatingWorkspaceWindow: () => true,
  workspaceWindowPinned: () => false,
  toggleWorkspaceWindowPinned: vi.fn(),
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

afterEach(() => {
  resetFlattenOutlineForTests(false);
  resetCollapseToggleSettingForTests(false);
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
});
