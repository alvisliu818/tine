import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { backend } from "./backend";
import { editingId, endEdit } from "./editorController";
import { initParser } from "./render/parse";
import { resetStore } from "./document";
import { loadSingle } from "./document/workingSet";
import type { PageDto } from "./types";
import { applySidebarSession, openBlockInSidebar, openPageInRightSidebar, openPageInSidebar, openPageInSplit, rightSidebar } from "./ui";
import { resetRightSidebarSettingForTests, setRightSidebarEnabled } from "./rightSidebarSetting";
import { resetSplitOpenSettingForTests, setSplitOpenDefaultTab, type SplitOpenRegion } from "./splitOpenSetting";
import { resetShiftOpenModeForTests } from "./sidebarOpenMode";
import { mainPaneRouter } from "./router";
import { layoutPaneIds, paneRouter, resetPaneLayoutToSingle, splitPane } from "./panes";
import { TabExtras } from "./components/TabExtras";
import { openCommentReviewInSidebar } from "./commentReviewQuery";

const pageA: PageDto = {
  name: "Main page",
  kind: "page",
  title: "Main page",
  pre_block: null,
  blocks: [{ id: "main-root", raw: "Main body", collapsed: false, children: [] }],
};
const pageB: PageDto = {
  name: "Reference page",
  kind: "page",
  title: "Reference page",
  pre_block: null,
  blocks: [{ id: "ref-root", raw: "Reference body", collapsed: false, children: [] }],
};
const pageC: PageDto = {
  name: "Other tab page",
  kind: "page",
  title: "Other tab page",
  pre_block: null,
  blocks: [{ id: "other-root", raw: "Other tab body", collapsed: false, children: [] }],
};

beforeAll(async () => {
  await initParser();
});

afterEach(() => {
  endEdit("page-navigation");
  resetRightSidebarSettingForTests(true);
  resetSplitOpenSettingForTests();
  resetShiftOpenModeForTests();
  applySidebarSession({ right: false, items: [] });
  resetPaneLayoutToSingle();
  mainPaneRouter.resetTabsToJournals();
  resetStore();
  document.body.innerHTML = "";
  localStorage.clear();
  vi.restoreAllMocks();
});

function mockRefs() {
  vi.spyOn(backend(), "getBacklinks").mockResolvedValue([]);
  vi.spyOn(backend(), "getUnlinkedRefs").mockResolvedValue([]);
  vi.spyOn(backend(), "getBlockRefCounts").mockResolvedValue({});
}

function enableSplitOnly(region: SplitOpenRegion = "top-right") {
  resetRightSidebarSettingForTests(false);
  resetSplitOpenSettingForTests(region, null, true);
}

describe("split-open mode (sidebar disabled)", () => {
  it("opens the first target as a normal split tab and appends later targets after it", async () => {
    loadSingle(pageA);
    loadSingle(pageB);
    mockRefs();
    enableSplitOnly();
    mainPaneRouter.openPage(pageA.name, "page");
    openPageInSidebar(pageB.name);

    expect(rightSidebar()).toHaveLength(0);
    const ids = layoutPaneIds();
    expect(ids).toHaveLength(2);
    const sidebarPane = ids.find((id) => id !== "main")!;
    expect(sidebarPane.startsWith("pane-")).toBe(true);
    const sidebarRouter = paneRouter(sidebarPane);
    expect(sidebarRouter.route()).toMatchObject({ kind: "page", name: pageB.name, pageKind: "page" });
    expect(sidebarRouter.activeTab().extras).toBeUndefined();
    expect(mainPaneRouter.activeTab().extras).toBeUndefined();

    openBlockInSidebar({ uuid: "ref-root", page: pageB.name, pageKind: "page" });
    openPageInSidebar(pageA.name);
    expect(layoutPaneIds()).toEqual(ids);
    const extras = sidebarRouter.activeTab().extras ?? [];
    expect(extras.map((item) => item.kind)).toEqual(["block", "page"]);
    expect(extras[0]).toMatchObject({ kind: "block", uuid: "ref-root", page: pageB.name });
    expect(extras[1]).toMatchObject({ kind: "page", name: pageA.name, pageKind: "page" });

    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <TabExtras router={sidebarRouter} />, root);
    try {
      await expect.poll(() => root.querySelectorAll(".tab-extra-item").length).toBe(2);
      expect(root.querySelectorAll(".tab-extras .rs-item")).toHaveLength(0);
      const blockItem = root.querySelector(".tab-extra-item-block")!;
      const pageItem = root.querySelector(".tab-extra-item-page")!;
      expect(pageItem.querySelector(".page-section .page-title")?.textContent).toContain(pageA.name);
      expect(blockItem.querySelector(".page-blocks .ls-block")).not.toBeNull();
      const blockCrumb = blockItem.querySelector(".tab-extra-block-breadcrumb .page-breadcrumb")!;
      expect(blockCrumb.textContent).toContain(pageB.name);
      expect(blockCrumb.textContent).toContain("Reference body");
      expect(pageItem.querySelector(".page-section > .page-breadcrumb-row > .page-breadcrumb")?.textContent).toContain(pageA.name);
      // Fold toggles sit to the left of the breadcrumb/title.
      const blockToggle = blockItem.querySelector<HTMLButtonElement>(".tab-extra-block-breadcrumb > .tab-extra-toggle")!;
      expect(blockToggle).not.toBeNull();
      expect(blockToggle.compareDocumentPosition(blockCrumb) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const pageTitle = pageItem.querySelector(".page-title-row .page-title")!;
      const pageTitleToggle = pageItem.querySelector<HTMLButtonElement>(".page-title-row .tab-extra-toggle")!;
      expect(pageTitleToggle).not.toBeNull();
      expect(pageTitleToggle.compareDocumentPosition(pageTitle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(root.querySelector(".tab-extra-tools")).toBeNull();
      expect(root.querySelector(".tab-extra-item .rs-close")).toBeNull();
      expect(root.textContent).toContain("Reference body");

      // Collapsing only hides the content below the breadcrumb/title header.
      blockToggle.click();
      await expect.poll(() => sidebarRouter.activeTab().extras?.[0]?.collapsed).toBe(true);
      await expect.poll(() => root.querySelector(".tab-extra-item-block")?.classList.contains("collapsed")).toBe(true);
      expect(root.querySelector(".tab-extra-collapsed")).toBeNull();
      const collapsedBlockCrumb = root.querySelector(".tab-extra-item-block .tab-extra-block-breadcrumb .page-breadcrumb")!;
      expect(collapsedBlockCrumb.textContent).toContain(pageB.name);
      const collapsedBlockToggle = root.querySelector<HTMLButtonElement>(".tab-extra-item-block .tab-extra-block-breadcrumb > .tab-extra-toggle")!;
      expect(collapsedBlockToggle.getAttribute("aria-expanded")).toBe("false");
      expect(root.querySelector(".tab-extra-item-block .tab-extra-block-page > .page-blocks")).toBeNull();
      collapsedBlockToggle.click();
      await expect.poll(() => sidebarRouter.activeTab().extras?.[0]?.collapsed).toBe(false);
      expect(root.querySelector(".tab-extra-item-block .tab-extra-block-page > .page-blocks .ls-block")).not.toBeNull();

      const pageToggle = root.querySelector<HTMLButtonElement>(".tab-extra-item-page .page-title-row .tab-extra-toggle")!;
      pageToggle.click();
      await expect.poll(() => sidebarRouter.activeTab().extras?.[1]?.collapsed).toBe(true);
      await expect.poll(() => root.querySelector(".tab-extra-item-page")?.classList.contains("collapsed")).toBe(true);
      expect(root.querySelector(".tab-extra-collapsed")).toBeNull();
      const collapsedPageItem = root.querySelector(".tab-extra-item-page")!;
      expect(collapsedPageItem.querySelector(".page-title-row .page-title")?.textContent).toContain(pageA.name);
      const collapsedPageToggle = collapsedPageItem.querySelector<HTMLButtonElement>(".page-title-row .tab-extra-toggle")!;
      expect(collapsedPageToggle.getAttribute("aria-expanded")).toBe("false");
      expect(collapsedPageItem.querySelector(".page-section > .page-breadcrumb-row > .page-breadcrumb")?.textContent).toContain(pageA.name);
      expect(root.querySelector(".tab-extra-item-page .tab-extra-page-content > .page-section > .page-blocks")).toBeNull();
      collapsedPageToggle.click();
      await expect.poll(() => sidebarRouter.activeTab().extras?.[1]?.collapsed).toBe(false);
      expect(root.querySelector(".tab-extra-item-page .tab-extra-page-content > .page-section > .page-blocks .ls-block")).not.toBeNull();

      // The fold icon's context menu carries the more actions and close.
      await expect.poll(() => root.querySelector(".tab-extra-item-block .tab-extra-block-breadcrumb > .tab-extra-toggle")).not.toBeNull();
      const liveBlockToggle = root.querySelector<HTMLButtonElement>(".tab-extra-item-block .tab-extra-block-breadcrumb > .tab-extra-toggle")!;
      liveBlockToggle.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 140, clientY: 160 }));
      await expect.poll(() => document.querySelector(".rs-item-menu")).not.toBeNull();
      expect(document.querySelector('[data-right-sidebar-item-action="close-others"]')).not.toBeNull();
      expect(document.querySelector('[data-right-sidebar-item-action="collapse-others"]')).not.toBeNull();
      document.querySelector<HTMLButtonElement>('[data-right-sidebar-item-action="close"]')!.click();
      await expect.poll(() => root.querySelectorAll(".tab-extra-item").length).toBe(1);
      expect(sidebarRouter.activeTab().extras).toHaveLength(1);
      expect(sidebarRouter.activeTab().extras?.[0]).toMatchObject({ kind: "page", name: pageA.name });
    } finally {
      dispose();
    }
  });

  it("appends to the first tab of the dynamically computed corner pane even when another tab is active", () => {
    loadSingle(pageA);
    loadSingle(pageB);
    loadSingle(pageC);
    mockRefs();
    enableSplitOnly("top-right");
    mainPaneRouter.openPage(pageA.name, "page");
    openPageInSidebar(pageB.name);
    const right = layoutPaneIds().find((id) => id !== "main")!;
    const rightRouter = paneRouter(right);
    rightRouter.openInNewTab({ kind: "page", name: pageC.name, pageKind: "page" }, true);
    expect(rightRouter.activeTab().history[rightRouter.activeTab().pos]).toMatchObject({ name: pageC.name });

    openPageInSidebar(pageA.name);
    expect(rightRouter.tabs()[0].extras?.map((item) => item.kind === "page" ? item.name : item.kind)).toEqual([pageA.name]);
    expect(rightRouter.tabs()[1].extras).toBeUndefined();

    // Adding a lower pane makes bottom-right resolve to that new pane; top-right stays unchanged.
    const bottom = splitPane(right, "col", { focusNew: false, automatic: true })!;
    resetSplitOpenSettingForTests("bottom-right", null, true);
    openPageInSidebar(pageB.name);
    expect(paneRouter(bottom).tabs()[0].extras?.map((item) => item.kind === "page" ? item.name : item.kind)).toEqual([pageB.name]);
    expect(rightRouter.tabs()[0].extras).toHaveLength(1);
  });

  it("follows the tab marked as default split-open tab and honours an explicit region/tab target", () => {
    loadSingle(pageA);
    loadSingle(pageB);
    loadSingle(pageC);
    mockRefs();
    enableSplitOnly();
    mainPaneRouter.openPage(pageA.name, "page");
    openPageInSidebar(pageB.name);
    const right = layoutPaneIds().find((id) => id !== "main")!;
    const rightRouter = paneRouter(right);
    rightRouter.openInNewTab({ kind: "page", name: pageC.name, pageKind: "page" }, true);
    const targetTab = rightRouter.tabs()[1];

    setSplitOpenDefaultTab({ paneId: right, index: 1, tabId: targetTab.id });
    openPageInSidebar(pageA.name);
    expect(rightRouter.tabs()[0].extras).toBeUndefined();
    expect(rightRouter.tabs()[1].extras?.map((item) => item.kind === "page" ? item.name : item.kind)).toEqual([pageA.name]);

    openBlockInSidebar(
      { uuid: "ref-root", page: pageB.name, pageKind: "page" },
      undefined,
      { region: "top-right", tabId: rightRouter.tabs()[0].id },
    );
    expect(rightRouter.tabs()[0].extras?.map((item) => item.kind)).toEqual(["block"]);
    expect(rightRouter.tabs()[1].extras).toHaveLength(1);
  });

  it("reuses the sidebar split tab and restores its appended extras through a snapshot", async () => {
    loadSingle(pageA);
    loadSingle(pageB);
    loadSingle(pageC);
    mockRefs();
    enableSplitOnly();
    mainPaneRouter.openPage(pageA.name, "page");
    openPageInSidebar(pageB.name);
    const ids = layoutPaneIds();
    const sidebarRouter = paneRouter(ids.find((id) => id !== "main")!);
    openPageInSidebar(pageC.name);
    openPageInSidebar(pageA.name);

    expect(layoutPaneIds()).toEqual(ids);
    const extras = sidebarRouter.activeTab().extras ?? [];
    expect(extras.map((item) => item.kind === "page" ? item.name : item.kind)).toEqual([pageC.name, pageA.name]);
    expect(mainPaneRouter.activeTab().extras).toBeUndefined();

    const snapshot = sidebarRouter.snapshot();
    expect(snapshot.tabs[0].extras?.map((item) => item.kind === "page" ? item.name : item.kind)).toEqual([pageC.name, pageA.name]);
    expect(sidebarRouter.restoreSnapshot(snapshot)).toBe(true);
    const restored = sidebarRouter.tabs();
    expect(restored[0].extras?.map((item) => item.kind === "page" ? item.name : item.kind)).toEqual([pageC.name, pageA.name]);
  });

  it("keeps the right sidebar behavior when the feature is enabled, and routes comment review to the tab when disabled", () => {
    loadSingle(pageA);
    mainPaneRouter.openPage(pageA.name, "page");
    openPageInSidebar("Sidebar target");
    expect(rightSidebar().length).toBe(1);
    expect(mainPaneRouter.activeTab().extras).toBeUndefined();

    applySidebarSession({ right: false, items: [] });
    setRightSidebarEnabled(false);
    openCommentReviewInSidebar("graph");
    expect(rightSidebar()).toHaveLength(0);
    expect(mainPaneRouter.activeTab().extras?.[0]).toMatchObject({ kind: "query", scope: "graph" });
    expect(editingId()).toBeNull();
  });

  it("uses the configured two-way Shift destination when sidebar and split-open are both enabled", () => {
    loadSingle(pageA);
    loadSingle(pageB);
    mockRefs();
    resetRightSidebarSettingForTests(true);
    resetSplitOpenSettingForTests("top-right", null, true);
    resetShiftOpenModeForTests("split");
    mainPaneRouter.openPage(pageA.name, "page");

    openPageInSidebar(pageB.name);
    expect(layoutPaneIds()).toHaveLength(2);
    expect(rightSidebar()).toHaveLength(0);

    resetShiftOpenModeForTests("sidebar");
    openPageInSidebar("Sidebar target");
    expect(layoutPaneIds()).toHaveLength(2);
    expect(rightSidebar()).toMatchObject([{ kind: "page", name: "Sidebar target" }]);

    // Comment review follows the sidebar feature itself, not the Shift choice.
    openCommentReviewInSidebar("graph");
    expect(rightSidebar().some((item) => item.kind === "query" && item.scope === "graph")).toBe(true);
  });

  it("keeps explicit sidebar and split destinations independent of the Shift choice", () => {
    loadSingle(pageA);
    loadSingle(pageB);
    mockRefs();
    resetRightSidebarSettingForTests(true);
    resetSplitOpenSettingForTests("top-right", null, true);
    resetShiftOpenModeForTests("split");
    mainPaneRouter.openPage(pageA.name, "page");

    openPageInRightSidebar(pageB.name);
    expect(layoutPaneIds()).toEqual(["main"]);
    expect(rightSidebar()).toMatchObject([{ kind: "page", name: pageB.name }]);

    openPageInSplit(pageA.name);
    expect(layoutPaneIds()).toHaveLength(2);
    expect(rightSidebar()).toMatchObject([{ kind: "page", name: pageB.name }]);
  });

  it("falls back to active-tab extras when both sidebar and split-open are disabled", () => {
    loadSingle(pageA);
    loadSingle(pageB);
    mockRefs();
    resetRightSidebarSettingForTests(false);
    resetSplitOpenSettingForTests();
    mainPaneRouter.openPage(pageA.name, "page");

    openPageInSidebar(pageB.name);
    expect(layoutPaneIds()).toEqual(["main"]);
    expect(rightSidebar()).toHaveLength(0);
    expect(mainPaneRouter.activeTab().extras?.[0]).toMatchObject({ kind: "page", name: pageB.name });
  });
});