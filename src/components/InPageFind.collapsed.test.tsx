import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { PaneTree } from "../App";
import { backend } from "../backend";
import { doc } from "../document/model";
import { resetStore } from "../document";
import { loadSingle } from "../document/workingSet";
import { closeInPageFind, inPageFindMatches, openInPageFind, setInPageFindQuery } from "../inpageFind";
import { focusPane, layoutRoot, resetPaneLayoutToSingle, restorePaneLayout } from "../panes";
import { initParser } from "../render/parse";
import type { PageDto } from "../types";
import { rightSidebar, openPageInSidebar, closeAllRightSidebarItems, sidebarItemKey } from "../ui";
import { Block, CollapseSurfaceContext } from "./Block";
import { viewFoldSurface } from "./block/viewFold";
import { InPageFind } from "./InPageFind";

const snapshot = (name?: string) => ({
  tabs: [{ history: [{ kind: "page" as const, name: name ?? "Home", pageKind: "page" as const }], pos: 0, pinned: false }],
  activeIndex: 0,
});

const homePage: PageDto = {
  name: "Home",
  kind: "page",
  title: "Home",
  pre_block: null,
  blocks: [{ id: "home-block", raw: "Nothing to find here", collapsed: false, children: [] }],
};

const splitPage: PageDto = {
  name: "Split",
  kind: "page",
  title: "Split",
  pre_block: null,
  blocks: [{
    id: "split-parent",
    raw: "Parent\ncollapsed:: true",
    collapsed: true,
    children: [{ id: "split-child", raw: "Hidden needle", collapsed: false, children: [] }],
  }],
};

const collapsedPage = (name: string, read_only = false): PageDto => ({
  name,
  kind: "page",
  title: name,
  pre_block: null,
  read_only,
  blocks: [{
    id: `${name}-parent`,
    raw: "Parent\ncollapsed:: true",
    collapsed: true,
    children: [{ id: `${name}-child`, raw: "Hidden needle", collapsed: false, children: [] }],
  }],
});

function mockPageBackend() {
  vi.spyOn(backend(), "getBacklinks").mockResolvedValue([]);
  vi.spyOn(backend(), "getUnlinkedRefs").mockResolvedValue([]);
  vi.spyOn(backend(), "getBlockRefCounts").mockResolvedValue({});
}

beforeAll(async () => {
  await initParser();
});

afterEach(() => {
  closeInPageFind({ restoreFocus: false });
  setInPageFindQuery("");
  document.body.innerHTML = "";
  closeAllRightSidebarItems();
  vi.restoreAllMocks();
  resetStore();
  resetPaneLayoutToSingle(snapshot());
});

it("expands a locally folded ancestor in the searched split pane without changing the document", async () => {
  mockPageBackend();
  loadSingle(homePage);
  loadSingle(splitPage);
  restorePaneLayout(
    {
      kind: "split",
      dir: "row",
      ratio: 0.5,
      children: [{ kind: "pane", paneId: "main" }, { kind: "pane", paneId: "pane-2" }],
    },
    new Map([["main", snapshot("Home")], ["pane-2", snapshot("Split")]]),
    "main"
  );
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <><PaneTree node={layoutRoot()} path={[]} /><InPageFind /></>, host);
  try {
    const second = await vi.waitFor(() => {
      const el = host.querySelector<HTMLElement>('[data-pane-id="pane-2"]');
      expect(el?.querySelector('.ls-block[data-block-id="split-parent"]')).not.toBeNull();
      expect(el!.textContent).not.toContain("Hidden needle");
      return el!;
    });
    const main = host.querySelector<HTMLElement>('[data-pane-id="main"]')!;
    focusPane("pane-2");
    openInPageFind();
    setInPageFindQuery("Hidden needle");
    expect(inPageFindMatches().map(match => match.scopeId)).toEqual(["pane-2"]);
    await vi.waitFor(() => expect(second.textContent).toContain("Hidden needle"));
    expect(main.textContent).not.toContain("Hidden needle");
    expect(doc.byId["split-parent"].collapsed).toBe(true);
    expect(doc.byId["split-parent"].raw).toBe("Parent\ncollapsed:: true");
  } finally {
    dispose();
  }
});

it("expands a session-folded ancestor on a read-only page in the main pane", async () => {
  mockPageBackend();
  loadSingle(collapsedPage("ReadOnly", true));
  resetPaneLayoutToSingle(snapshot("ReadOnly"));
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => (
    <>
      <div data-pane-id="main"><Block id="ReadOnly-parent" /></div>
      <InPageFind />
    </>
  ), host);
  try {
    const pane = () => host.querySelector<HTMLElement>('[data-pane-id="main"]')!;
    const toggle = await vi.waitFor(() => {
      const el = pane().querySelector<HTMLElement>('.ls-block[data-block-id="ReadOnly-parent"] .collapse-toggle');
      expect(el).not.toBeNull();
      return el!;
    });
    // Read-only rows only have presentation folds: open, then fold it in this session.
    toggle.click();
    await vi.waitFor(() => expect(pane().textContent).toContain("Hidden needle"));
    pane().querySelector<HTMLElement>('.ls-block[data-block-id="ReadOnly-parent"] .collapse-toggle')!.click();
    await vi.waitFor(() => expect(pane().textContent).not.toContain("Hidden needle"));
    openInPageFind();
    setInPageFindQuery("Hidden needle");
    expect(inPageFindMatches()).toHaveLength(1);
    await vi.waitFor(() => expect(pane().textContent).toContain("Hidden needle"));
  } finally {
    dispose();
  }
});

it("expands a locally folded ancestor in a right-sidebar page item", async () => {
  mockPageBackend();
  loadSingle(homePage);
  loadSingle(collapsedPage("Side"));
  resetPaneLayoutToSingle(snapshot("Home"));
  openPageInSidebar("Side", "page");
  const scope = `sidebar:${sidebarItemKey(rightSidebar()[0])}`;
  const surface = viewFoldSurface(scope);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => (
    <>
      <div data-sidebar-surface={scope}>
        <CollapseSurfaceContext.Provider value={surface}>
          <Block id="Side-parent" />
        </CollapseSurfaceContext.Provider>
      </div>
      <InPageFind />
    </>
  ), host);
  try {
    const surfaceEl = host.querySelector<HTMLElement>(`[data-sidebar-surface="${scope}"]`)!;
    expect(surfaceEl.textContent).not.toContain("Hidden needle");
    openInPageFind();
    setInPageFindQuery("Hidden needle");
    expect(inPageFindMatches().map(match => match.scopeId)).toEqual([scope]);
    await vi.waitFor(() => expect(surfaceEl.textContent).toContain("Hidden needle"));
    expect(doc.byId["Side-parent"].collapsed).toBe(true);
  } finally {
    dispose();
  }
});

it("keeps expanding a document-backed collapsed ancestor in the main pane", async () => {
  mockPageBackend();
  loadSingle(collapsedPage("Main"));
  resetPaneLayoutToSingle(snapshot("Main"));
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => (
    <>
      <div data-pane-id="main"><Block id="Main-parent" /></div>
      <InPageFind />
    </>
  ), host);
  try {
    const pane = host.querySelector<HTMLElement>('[data-pane-id="main"]')!;
    expect(pane.textContent).not.toContain("Hidden needle");
    openInPageFind();
    setInPageFindQuery("Hidden needle");
    await vi.waitFor(() => expect(pane.textContent).toContain("Hidden needle"));
    expect(doc.byId["Main-parent"].collapsed).toBe(false);
  } finally {
    dispose();
  }
});