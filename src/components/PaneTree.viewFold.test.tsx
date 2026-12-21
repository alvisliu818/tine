import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { PaneTree } from "../App";
import { layoutRoot, resetPaneLayoutToSingle, restorePaneLayout } from "../panes";
import type { PaneSnapshot } from "../router";
import { backend } from "../backend";
import { initParser } from "../render/parse";
import { resetStore } from "../document";
import { loadSingle } from "../document/workingSet";
import { doc } from "../document/model";
import type { PageDto } from "../types";

const page: PageDto = {
  name: "Shared pane page",
  kind: "page",
  title: "Shared pane page",
  pre_block: null,
  blocks: [{
    id: "pane-parent",
    raw: "Parent\ncollapsed:: true",
    collapsed: true,
    children: [{ id: "pane-child", raw: "Hidden child", collapsed: false, children: [] }],
  }],
};

const snapshot = (): PaneSnapshot => ({
  tabs: [{ history: [{ kind: "page", name: page.name, pageKind: "page" }], pos: 0, pinned: false }],
  activeIndex: 0,
});

beforeAll(async () => {
  await initParser();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  resetStore();
  resetPaneLayoutToSingle({
    tabs: [{ history: [{ kind: "journals" }], pos: 0, pinned: false }],
    activeIndex: 0,
  });
});

it("a main-window split pane folds a shared block locally without folding the primary pane or document", async () => {
  loadSingle(page);
  vi.spyOn(backend(), "getBacklinks").mockResolvedValue([]);
  vi.spyOn(backend(), "getUnlinkedRefs").mockResolvedValue([]);
  vi.spyOn(backend(), "getBlockRefCounts").mockResolvedValue({});
  restorePaneLayout(
    {
      kind: "split",
      dir: "row",
      ratio: 0.5,
      children: [
        { kind: "pane", paneId: "main" },
        { kind: "pane", paneId: "pane-2" },
      ],
    },
    new Map([["main", snapshot()], ["pane-2", snapshot()]]),
    "main"
  );
  const root = document.createElement("div");
  document.body.appendChild(root);
  const dispose = render(() => <PaneTree node={layoutRoot()} path={[]} />, root);
  try {
    const rows = () => {
      const main = root.querySelector<HTMLElement>('[data-pane-id="main"]')!;
      const second = root.querySelector<HTMLElement>('[data-pane-id="pane-2"]')!;
      expect(main?.textContent).not.toBeNull();
      expect(second?.textContent).not.toBeNull();
      return { main, second };
    };
    const toggle = await vi.waitFor(() => {
      const { main, second } = rows();
      expect(main.textContent).not.toContain("Hidden child");
      expect(second.textContent).not.toContain("Hidden child");
      const found = second.querySelector<HTMLElement>('.ls-block[data-block-id="pane-parent"] > .block-main .collapse-toggle');
      expect(found).not.toBeNull();
      return found!;
    });
    const rawBefore = doc.byId["pane-parent"].raw;
    toggle.click();
    await vi.waitFor(() => expect(rows().second.textContent).toContain("Hidden child"));
    expect(rows().main.textContent).not.toContain("Hidden child");
    expect(doc.byId["pane-parent"].collapsed).toBe(true);
    expect(doc.byId["pane-parent"].raw).toBe(rawBefore);
  } finally {
    dispose();
  }
});
