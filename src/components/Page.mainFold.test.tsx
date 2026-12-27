import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { backend } from "../backend";
import { initParser } from "../render/parse";
import { resetStore } from "../document";
import { doc } from "../document/model";
import { loadSingle } from "../document/workingSet";
import type { PageDto } from "../types";
import { resetRightSidebarSettingForTests } from "../rightSidebarSetting";
import { resetFlattenOutlineForTests } from "../flattenOutlineSetting";
import { mainPaneRouter } from "../router";
import { resetPaneLayoutToSingle } from "../panes";
import { journalTitle } from "../journal";
import { PageView } from "./Page";
import { TabBar } from "./TabBar";
import { TabExtras } from "./TabExtras";

const pageA: PageDto & { id: string; rev: string } = {
  name: "Main page",
  kind: "page",
  title: "Main page",
  id: "main.md",
  rev: "r1",
  pre_block: null,
  blocks: [{ id: "main-root", raw: "Main body", collapsed: false, children: [] }],
};
const pageB: PageDto & { id: string; rev: string } = {
  name: "Reference page",
  kind: "page",
  title: "Reference page",
  id: "ref.md",
  rev: "r1",
  pre_block: null,
  blocks: [{ id: "ref-root", raw: "Reference body", collapsed: false, children: [] }],
};
const zoomPage: PageDto & { id: string; rev: string } = {
  name: "Zoom page",
  kind: "page",
  title: "Zoom page",
  id: "zoom.md",
  rev: "r1",
  pre_block: null,
  blocks: [{
    id: "zoom-root", raw: "Zoom root", collapsed: false,
    children: [{ id: "zoom-child", raw: "Zoom child body", collapsed: false, children: [] }],
  }],
};

function feedResponse(pages: PageDto[]) {
  const now = new Date();
  return {
    pages,
    next_before_day: null,
    done: true,
    as_of_day: now.getFullYear() * 10_000 + (now.getMonth() + 1) * 100 + now.getDate(),
  };
}

beforeAll(async () => {
  await initParser();
});

afterEach(() => {
  resetRightSidebarSettingForTests(true);
  resetFlattenOutlineForTests(false);
  resetPaneLayoutToSingle();
  mainPaneRouter.resetTabsToJournals();
  resetStore();
  document.body.innerHTML = "";
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("routed first page fold", () => {
  it("folds only the content below the first page title and breadcrumb", async () => {
    loadSingle(pageA);
    loadSingle(pageB);
    vi.spyOn(backend(), "getPage").mockResolvedValue(pageA as never);
    vi.spyOn(backend(), "getBacklinks").mockResolvedValue([]);
    vi.spyOn(backend(), "getUnlinkedRefs").mockResolvedValue([]);
    vi.spyOn(backend(), "getBlockRefCounts").mockResolvedValue({});
    resetRightSidebarSettingForTests(false);
    mainPaneRouter.openPage(pageA.name, "page");
    mainPaneRouter.setActiveTabExtras(() => [{ kind: "page", name: pageB.name, pageKind: "page" }]);

    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <><PageView /><TabExtras router={mainPaneRouter} /></>, root);
    try {
      const mainSection = () => root.querySelector(".page > .page-section")!;
      await expect.poll(() => root.querySelector(".page-title-row h1")?.textContent).toContain(pageA.name);
      const titleToggle = root.querySelector<HTMLButtonElement>(".page-title-row [data-main-page-toggle]");
      expect(titleToggle).not.toBeNull();
      const title = root.querySelector(".page-title-row h1")!;
      expect(titleToggle!.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(titleToggle!.getAttribute("aria-expanded")).toBe("true");
      const breadcrumbToggle = root.querySelector<HTMLButtonElement>(".page-breadcrumb-row [data-main-page-toggle]");
      expect(breadcrumbToggle).not.toBeNull();
      const breadcrumb = mainSection().querySelector(":scope > .page-breadcrumb-row > .page-breadcrumb")!;
      expect(breadcrumb.textContent).toContain(pageA.name);
      expect(breadcrumbToggle!.compareDocumentPosition(breadcrumb) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(breadcrumbToggle!.getAttribute("aria-expanded")).toBe("true");
      expect(mainSection().querySelector(":scope > .page-blocks .ls-block")).not.toBeNull();

      titleToggle!.click();
      await expect.poll(() => root.querySelector<HTMLButtonElement>(".page-title-row [data-main-page-toggle]")?.getAttribute("aria-expanded")).toBe("false");
      expect(breadcrumbToggle!.getAttribute("aria-expanded")).toBe("false");
      expect(root.querySelector("[data-main-page-collapsed]")).toBeNull();
      expect(root.querySelector(".tab-extra-collapsed")).toBeNull();
      expect(root.querySelector(".page-title-row h1")?.textContent).toContain(pageA.name);
      expect(mainSection().querySelector(":scope > .page-breadcrumb-row > .page-breadcrumb")?.textContent).toContain(pageA.name);
      expect(mainSection().querySelector(":scope > .page-blocks")).toBeNull();
      expect(mainSection().textContent).not.toContain("Main body");

      // The pinned breadcrumb's fold handle toggles the same page state.
      breadcrumbToggle!.click();
      await expect.poll(() => root.querySelector<HTMLButtonElement>(".page-breadcrumb-row [data-main-page-toggle]")?.getAttribute("aria-expanded")).toBe("true");
      expect(titleToggle!.getAttribute("aria-expanded")).toBe("true");
      expect(mainSection().querySelector(":scope > .page-blocks .ls-block")).not.toBeNull();
    } finally {
      dispose();
    }
  });

  it("folds a block opened in a tab below its breadcrumb", async () => {
    loadSingle(zoomPage);
    vi.spyOn(backend(), "getPage").mockResolvedValue(zoomPage as never);
    vi.spyOn(backend(), "getPageByPath").mockResolvedValue(zoomPage as never);
    vi.spyOn(backend(), "getBacklinks").mockResolvedValue([]);
    vi.spyOn(backend(), "getUnlinkedRefs").mockResolvedValue([]);
    vi.spyOn(backend(), "getBlockRefCounts").mockResolvedValue({});
    resetRightSidebarSettingForTests(false);
    mainPaneRouter.openInNewTab({ kind: "page", name: zoomPage.name, pageKind: "page", path: zoomPage.id, block: "zoom-root" }, true);

    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <PageView />, root);
    try {
      await expect.poll(() => root.querySelector(".zoomed-page .zoom-breadcrumb")).not.toBeNull();
      const toggle = root.querySelector<HTMLButtonElement>(".zoom-breadcrumb [data-main-page-toggle]")!;
      expect(toggle).not.toBeNull();
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      const breadcrumb = root.querySelector(".zoom-breadcrumb .page-breadcrumb")!;
      expect(toggle.compareDocumentPosition(breadcrumb) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(breadcrumb.textContent).toContain(zoomPage.name);
      expect(root.querySelector(".zoomed-block")?.textContent).toContain("Zoom child body");

      // The first block's own fold arrow folds only its subtree in this view,
      // without touching the stored document state or the whole-block fold.
      const rootBlock = root.querySelector<HTMLElement>('.zoomed-block [data-block-id="zoom-root"]')!;
      const rootFold = rootBlock.querySelector<HTMLElement>(":scope > .block-main > .block-controls > .collapse-toggle")!;
      expect(rootFold).not.toBeNull();
      rootFold.click();
      await expect.poll(() => root.querySelector(".zoomed-block")?.textContent).not.toContain("Zoom child body");
      expect(rootBlock.textContent).toContain("Zoom root");
      expect(doc.byId["zoom-root"].raw).not.toContain("collapsed::");
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      rootFold.click();
      await expect.poll(() => root.querySelector(".zoomed-block")?.textContent).toContain("Zoom child body");
      expect(doc.byId["zoom-root"].raw).not.toContain("collapsed::");

      toggle.click();
      await expect.poll(() => root.querySelector<HTMLButtonElement>(".zoom-breadcrumb [data-main-page-toggle]")?.getAttribute("aria-expanded")).toBe("false");
      expect(root.querySelector(".zoom-breadcrumb .page-breadcrumb")?.textContent).toContain(zoomPage.name);
      expect(root.querySelector(".zoomed-block")).toBeNull();
      expect(root.querySelector(".page-trailing-block-target")).toBeNull();
      expect(root.querySelector(".zoomed-page")?.textContent).not.toContain("Zoom child body");

      root.querySelector<HTMLButtonElement>(".zoom-breadcrumb [data-main-page-toggle]")!.click();
      await expect.poll(() => root.querySelector<HTMLButtonElement>(".zoom-breadcrumb [data-main-page-toggle]")?.getAttribute("aria-expanded")).toBe("true");
      expect(root.querySelector(".zoomed-block")?.textContent).toContain("Zoom child body");

      // Right-clicking the fold icon works even before the tab has extras.
      root.querySelector<HTMLButtonElement>(".zoom-breadcrumb [data-main-page-toggle]")!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 90 }));
      await expect.poll(() => document.querySelector(".rs-item-menu")).not.toBeNull();
      expect(document.querySelector('[data-right-sidebar-item-action="close"]')).not.toBeNull();
      expect(document.querySelector('[data-right-sidebar-item-action="close-others"]')).toBeNull();

      // Its fold icon right-click menu carries the same more/close actions as extras.
      mainPaneRouter.setActiveTabExtras(() => [{ kind: "page", name: pageA.name, pageKind: "page" }]);
      root.querySelector<HTMLButtonElement>(".zoom-breadcrumb [data-main-page-toggle]")!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 90 }));
      await expect.poll(() => document.querySelector('[data-right-sidebar-item-action="close-others"]')).not.toBeNull();
      expect(document.querySelector('[data-right-sidebar-item-action="collapse-others"]')).not.toBeNull();
      expect(document.querySelector('[data-right-sidebar-item-action="close"]')).not.toBeNull();
      document.querySelector<HTMLButtonElement>('[data-right-sidebar-item-action="collapse-others"]')!.click();
      await expect.poll(() => mainPaneRouter.activeTab().extras?.[0]?.collapsed).toBe(true);
      root.querySelector<HTMLButtonElement>(".zoom-breadcrumb [data-main-page-toggle]")!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 90 }));
      await expect.poll(() => document.querySelector('[data-right-sidebar-item-action="close-others"]')).not.toBeNull();
      document.querySelector<HTMLButtonElement>('[data-right-sidebar-item-action="close-others"]')!.click();
      await expect.poll(() => mainPaneRouter.activeTab().extras ?? []).toHaveLength(0);
      root.querySelector<HTMLButtonElement>(".zoom-breadcrumb [data-main-page-toggle]")!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 90 }));
      await expect.poll(() => document.querySelector('[data-right-sidebar-item-action="close"]')).not.toBeNull();
      document.querySelector<HTMLButtonElement>('[data-right-sidebar-item-action="close"]')!.click();
      await expect.poll(() => mainPaneRouter.tabs()).toHaveLength(1);
    } finally {
      dispose();
    }
  });

  it("opens a collapsed zoom root in a flattened outline and folds it locally from its own arrow", async () => {
    const flatZoomPage: PageDto & { id: string; rev: string } = {
      name: "Flat zoom page",
      kind: "page",
      title: "Flat zoom page",
      id: "flat-zoom.md",
      rev: "r1",
      pre_block: null,
      blocks: [{
        id: "flat-root", raw: "Flat root\ncollapsed:: true", collapsed: true,
        children: [{ id: "flat-child", raw: "Flat child body", collapsed: false, children: [] }],
      }],
    };
    loadSingle(flatZoomPage);
    vi.spyOn(backend(), "getPage").mockResolvedValue(flatZoomPage as never);
    vi.spyOn(backend(), "getPageByPath").mockResolvedValue(flatZoomPage as never);
    vi.spyOn(backend(), "getBacklinks").mockResolvedValue([]);
    vi.spyOn(backend(), "getUnlinkedRefs").mockResolvedValue([]);
    vi.spyOn(backend(), "getBlockRefCounts").mockResolvedValue({});
    resetRightSidebarSettingForTests(false);
    resetFlattenOutlineForTests(true);
    mainPaneRouter.openInNewTab({ kind: "page", name: flatZoomPage.name, pageKind: "page", path: flatZoomPage.id, block: "flat-root" }, true);

    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => (
      <div class="app-container" data-flatten-outline="true" data-flatten-arrows="true"><PageView /></div>
    ), root);
    try {
      await expect.poll(() => root.querySelector(".zoomed-block")?.textContent).toContain("Flat child body");
      const rootBlock = root.querySelector<HTMLElement>('.zoomed-block [data-block-id="flat-root"]')!;
      const arrow = rootBlock.querySelector<HTMLElement>(":scope > .block-main > .block-controls > .collapse-toggle")!;
      const before = JSON.stringify(doc.byId["flat-root"]);
      expect(arrow.querySelector(".triangle")).not.toBeNull();

      arrow.click();
      await expect.poll(() => root.querySelector(".zoomed-block")?.textContent).not.toContain("Flat child body");
      expect(root.querySelector(".zoomed-block")?.textContent).toContain("Flat root");
      expect(JSON.stringify(doc.byId["flat-root"])).toBe(before);

      arrow.click();
      await expect.poll(() => root.querySelector(".zoomed-block")?.textContent).toContain("Flat child body");
      expect(JSON.stringify(doc.byId["flat-root"])).toBe(before);
    } finally {
      dispose();
    }
  });

  it("shows a fold handle left of each journal day title and folds that day independently", async () => {
    const now = new Date();
    const today = journalTitle(now);
    const yesterday = journalTitle(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
    const journalDto = (name: string, raw: string): PageDto => ({
      name,
      kind: "journal",
      title: name,
      pre_block: null,
      blocks: [{ id: `${name}-root`, raw, collapsed: false, children: [] }],
    });
    vi.spyOn(backend(), "journalFeedPage").mockResolvedValue(feedResponse([
      journalDto(today, "Today body"),
      journalDto(yesterday, "Yesterday body"),
    ]) as never);
    mainPaneRouter.resetTabsToJournals();

    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <PageView />, root);
    try {
      await expect.poll(() => root.querySelectorAll(".journal-feed-day .page-title-row [data-journal-day-toggle]").length).toBe(2);
      const daySection = (name: string) => [...root.querySelectorAll<HTMLElement>(".page-section")]
        .find((section) => section.dataset.pageName === name)!;
      const todaySection = () => daySection(today);
      const yesterdaySection = () => daySection(yesterday);
      const toggleFor = (section: HTMLElement) => section.querySelector<HTMLButtonElement>(
        ".page-title-row [data-journal-day-toggle]",
      )!;

      const todayToggle = toggleFor(todaySection());
      expect(todayToggle).not.toBeNull();
      expect(todayToggle.closest(".page-title-main")).not.toBeNull();
      expect(todayToggle.compareDocumentPosition(todaySection().querySelector(".page-title")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(todayToggle.getAttribute("aria-expanded")).toBe("true");
      expect(todaySection().querySelector(".page-blocks")?.textContent).toContain("Today body");
      expect(toggleFor(yesterdaySection()).getAttribute("aria-expanded")).toBe("true");
      expect(yesterdaySection().querySelector(".page-blocks")?.textContent).toContain("Yesterday body");

      todayToggle.click();
      await expect.poll(() => toggleFor(todaySection()).getAttribute("aria-expanded")).toBe("false");
      expect(todaySection().querySelector(".page-blocks")).toBeNull();
      expect(todaySection().textContent).not.toContain("Today body");
      expect(todaySection().querySelector(".page-title")?.textContent).toContain(today);
      expect(todaySection().querySelector(".page-breadcrumb")?.textContent).toContain(today);
      expect(toggleFor(yesterdaySection()).getAttribute("aria-expanded")).toBe("true");
      expect(yesterdaySection().querySelector(".page-blocks")?.textContent).toContain("Yesterday body");

      toggleFor(yesterdaySection()).click();
      await expect.poll(() => toggleFor(yesterdaySection()).getAttribute("aria-expanded")).toBe("false");
      expect(yesterdaySection().querySelector(".page-blocks")).toBeNull();
      expect(yesterdaySection().textContent).not.toContain("Yesterday body");

      toggleFor(todaySection()).click();
      await expect.poll(() => toggleFor(todaySection()).getAttribute("aria-expanded")).toBe("true");
      expect(todaySection().querySelector(".page-blocks")?.textContent).toContain("Today body");
      expect(toggleFor(yesterdaySection()).getAttribute("aria-expanded")).toBe("false");
    } finally {
      dispose();
    }
  });

  async function collapseAllFromTabMenu(root: ParentNode, index = 0) {
    const tabEl = root.querySelectorAll<HTMLElement>(".tab")[index]!;
    tabEl.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 20 }));
    await vi.waitFor(() => expect(document.querySelector(".tab-context-menu")).toBeTruthy());
    const action = document.querySelector<HTMLButtonElement>('[data-tab-menu-action="collapse-all"]');
    expect(action?.textContent).toBe("Collapse all");
    action!.click();
  }

  it("folds the routed page and every appended page and block from the tab context menu", async () => {
    loadSingle(pageA);
    loadSingle(pageB);
    loadSingle(zoomPage);
    vi.spyOn(backend(), "getPage").mockResolvedValue(pageA as never);
    vi.spyOn(backend(), "getBacklinks").mockResolvedValue([]);
    vi.spyOn(backend(), "getUnlinkedRefs").mockResolvedValue([]);
    vi.spyOn(backend(), "getBlockRefCounts").mockResolvedValue({});
    resetRightSidebarSettingForTests(false);
    mainPaneRouter.openPage(pageA.name, "page");
    mainPaneRouter.setActiveTabExtras(() => [
      { kind: "page", name: pageB.name, pageKind: "page" },
      { kind: "block", uuid: "zoom-root", page: zoomPage.name, pageKind: "page" },
    ]);

    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <><PageView /><TabExtras router={mainPaneRouter} /><TabBar router={mainPaneRouter} /></>, root);
    try {
      await expect.poll(() => root.querySelectorAll(".tab-extra-item").length).toBe(2);
      await expect.poll(() => root.textContent).toContain("Reference body");
      await expect.poll(() => root.textContent).toContain("Zoom child body");
      expect(root.querySelector<HTMLButtonElement>(".page-title-row [data-main-page-toggle]")?.getAttribute("aria-expanded")).toBe("true");

      await collapseAllFromTabMenu(root);

      await expect.poll(() => root.querySelector<HTMLButtonElement>(".page-title-row [data-main-page-toggle]")?.getAttribute("aria-expanded")).toBe("false");
      expect(root.textContent).not.toContain("Main body");
      expect(root.textContent).not.toContain("Reference body");
      expect(root.textContent).not.toContain("Zoom child body");
      const extras = [...root.querySelectorAll<HTMLElement>(".tab-extra-item")];
      expect(extras).toHaveLength(2);
      for (const extra of extras) {
        expect(extra.classList.contains("collapsed")).toBe(true);
        expect(extra.querySelector(".tab-extra-toggle")?.getAttribute("aria-expanded")).toBe("false");
      }
      expect(root.querySelector(".tab-extra-block-breadcrumb")?.textContent).toContain(zoomPage.name);
      expect(mainPaneRouter.activeTab().extras?.every((item) => item.collapsed)).toBe(true);
    } finally {
      dispose();
    }
  });

  it("folds every journal day page from the journals tab context menu", async () => {
    const now = new Date();
    const today = journalTitle(now);
    const yesterday = journalTitle(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
    const journalDto = (name: string, raw: string): PageDto => ({
      name,
      kind: "journal",
      title: name,
      pre_block: null,
      blocks: [{ id: `${name}-root`, raw, collapsed: false, children: [] }],
    });
    vi.spyOn(backend(), "journalFeedPage").mockResolvedValue(feedResponse([
      journalDto(today, "Today body"),
      journalDto(yesterday, "Yesterday body"),
    ]) as never);
    mainPaneRouter.resetTabsToJournals();

    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <><PageView /><TabBar router={mainPaneRouter} /></>, root);
    try {
      await expect.poll(() => root.querySelectorAll(".journal-feed-day .page-title-row [data-journal-day-toggle]").length).toBe(2);
      await collapseAllFromTabMenu(root);
      await expect.poll(() => [...root.querySelectorAll<HTMLButtonElement>(".journal-feed-day [data-journal-day-toggle]")]
        .every((toggle) => toggle.getAttribute("aria-expanded") === "false")).toBe(true);
      expect(root.textContent).not.toContain("Today body");
      expect(root.textContent).not.toContain("Yesterday body");
    } finally {
      dispose();
    }
  });

  it("folds a background tab from its context menu and applies the folded state when it opens", async () => {
    loadSingle(pageA);
    loadSingle(pageB);
    vi.spyOn(backend(), "getPage").mockImplementation(async (name: string) => (name === pageB.name ? pageB : pageA) as never);
    vi.spyOn(backend(), "getBacklinks").mockResolvedValue([]);
    vi.spyOn(backend(), "getUnlinkedRefs").mockResolvedValue([]);
    vi.spyOn(backend(), "getBlockRefCounts").mockResolvedValue({});
    resetRightSidebarSettingForTests(false);
    mainPaneRouter.openPage(pageA.name, "page");
    mainPaneRouter.openInNewTab({ kind: "page", name: pageB.name, pageKind: "page" }, false);
    const background = mainPaneRouter.tabs()[1];
    mainPaneRouter.setTabExtras(background.id, () => [{ kind: "page", name: pageA.name, pageKind: "page", collapsed: false }]);

    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <><PageView /><TabExtras router={mainPaneRouter} /><TabBar router={mainPaneRouter} /></>, root);
    try {
      await expect.poll(() => root.querySelector(".page-title-row h1")?.textContent).toContain(pageA.name);
      expect(mainPaneRouter.activeId()).toBe(mainPaneRouter.tabs()[0].id);

      await collapseAllFromTabMenu(root, 1);

      expect(mainPaneRouter.tabs()[1].extras?.[0]?.collapsed).toBe(true);
      mainPaneRouter.setActiveTab(background.id);
      await expect.poll(() => root.querySelector(".page-title-row h1")?.textContent).toContain(pageB.name);
      await expect.poll(() => root.querySelector<HTMLButtonElement>(".page-title-row [data-main-page-toggle]")?.getAttribute("aria-expanded")).toBe("false");
      expect(root.textContent).not.toContain("Reference body");
      expect(root.querySelectorAll<HTMLElement>(".tab-extra-item.collapsed")).toHaveLength(1);
    } finally {
      dispose();
    }
  });
});