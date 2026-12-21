import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { initParser } from "../render/parse";
import { setDoc } from "../document/model";
import type { Node as StoreNode } from "../document/model";
import { resetStore } from "../document";
import { closeContextMenu, openContextMenu } from "../ui";
import { clearTransientLayersForTest } from "../transientLayers";

const floating = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("../workspaceWindows", () => ({
  workspaceWindowsSupported: () => true,
  openRouteInFloatingWindow: floating.open,
  openRouteInNewWindow: vi.fn(),
}));

import { ContextMenu } from "./ContextMenu";

beforeAll(async () => {
  await initParser();
});

afterEach(() => {
  closeContextMenu();
  clearTransientLayersForTest();
  resetStore();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

const node = (id: string, raw: string, parent: string | null, children: string[]): StoreNode => ({
  id, raw, collapsed: false, parent, page: "P", children,
});

function load(readOnly = false) {
  setDoc({
    byId: {
      parent: node("parent", "Parent", null, ["child"]),
      child: node("child", "Child", "parent", []),
      leaf: node("leaf", "Leaf", null, []),
    },
    pages: [{ name: "P", kind: "page", title: "P", preBlock: null, roots: ["parent", "leaf"], format: "md", readOnly, guide: false }],
    feed: ["P"],
    loaded: true,
  });
}

describe("BlockMenu floating window action", () => {
  it.each([false, true])("opens a block in the shared floating window (read-only %s)", (readOnly) => {
    load(readOnly);
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <ContextMenu />, root);
    try {
      openContextMenu(10, 10, "leaf");
      const item = [...document.querySelectorAll<HTMLElement>(".ctx-item")]
        .find((el) => el.textContent?.trim() === "Open in floating window");
      expect(item).toBeTruthy();
      item!.click();
      expect(floating.open).toHaveBeenCalledWith({ kind: "page", name: "P", pageKind: "page", block: "leaf" });
    } finally {
      dispose();
    }
  });
});
