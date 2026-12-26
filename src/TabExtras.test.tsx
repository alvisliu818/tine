import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { backend } from "./backend";
import { editingId, endEdit } from "./editorController";
import { initParser } from "./render/parse";
import { resetStore } from "./document";
import { loadSingle } from "./document/workingSet";
import type { PageDto } from "./types";
import { applySidebarSession, openBlockInSidebar, openPageInSidebar, rightSidebar } from "./ui";
import { resetRightSidebarSettingForTests, setRightSidebarEnabled } from "./rightSidebarSetting";
import { mainPaneRouter } from "./router";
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
  applySidebarSession({ right: false, items: [] });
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

describe("ordinary tab extras (sidebar disabled)", () => {
  it("appends opened pages and blocks to the current tab instead of the right sidebar", async () => {
    loadSingle(pageA);
    loadSingle(pageB);
    mockRefs();
    resetRightSidebarSettingForTests(false);
    mainPaneRouter.openPage(pageA.name, "page");
    openPageInSidebar(pageB.name);
    openBlockInSidebar({ uuid: "ref-root", page: pageB.name, pageKind: "page" });

    expect(rightSidebar()).toHaveLength(0);
    const extras = mainPaneRouter.activeTab().extras ?? [];
    expect(extras.map((item) => item.kind)).toEqual(["block", "page"]);
    expect(extras[1]).toMatchObject({ kind: "page", name: pageB.name, pageKind: "page" });

    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <TabExtras router={mainPaneRouter} />, root);
    try {
      await expect.poll(() => root.querySelectorAll(".tab-extra-item").length).toBe(2);
      expect(root.querySelectorAll(".tab-extras .rs-item")).toHaveLength(0);
      const blockItem = root.querySelector(".tab-extra-item-block")!;
      const pageItem = root.querySelector(".tab-extra-item-page")!;
      expect(pageItem.querySelector(".page-section .page-title")?.textContent).toContain(pageB.name);
      expect(blockItem.querySelector(".page-blocks .ls-block")).not.toBeNull();
      expect(blockItem.querySelector(".tab-extra-block-breadcrumb .page-breadcrumb")?.textContent).toContain(pageB.name);
      expect(blockItem.querySelector(".tab-extra-block-breadcrumb .page-breadcrumb")?.textContent).toContain("Reference body");
      expect(pageItem.querySelector(".page-section > .page-breadcrumb")?.textContent).toContain(pageB.name);
      // The fold toggle sits beside the block breadcrumb and the page title,
      // not in the floating action margin.
      expect(blockItem.querySelector(".tab-extra-block-breadcrumb > .tab-extra-toggle")).not.toBeNull();
      expect(pageItem.querySelector(".page-title-row .tab-extra-toggle")).not.toBeNull();
      expect(root.querySelector(".tab-extra-tools [data-right-sidebar-item-toggle]")).toBeNull();
      expect(root.querySelector(".tab-extras")?.textContent).toContain(pageB.name);
      expect(root.textContent).toContain("Reference body");

      // Collapse hides the body and keeps the toggle beside the summary; close removes just that item.
      const firstToggle = root.querySelector<HTMLButtonElement>('[data-right-sidebar-item-toggle]')!;
      firstToggle.click();
      await expect.poll(() => mainPaneRouter.activeTab().extras?.[0]?.collapsed).toBe(true);
      expect(root.querySelectorAll(".tab-extra-item")[0].classList.contains("collapsed")).toBe(true);
      expect(root.querySelectorAll(".tab-extra-body")).toHaveLength(1);
      expect(root.querySelector(".tab-extra-item.collapsed .tab-extra-collapsed > .tab-extra-toggle")).not.toBeNull();
      root.querySelectorAll<HTMLButtonElement>('[data-right-sidebar-item-toggle]')[0].click();
      await expect.poll(() => mainPaneRouter.activeTab().extras?.[0]?.collapsed).toBe(false);

      root.querySelector<HTMLButtonElement>(".tab-extra-item .rs-close")!.click();
      await expect.poll(() => root.querySelectorAll(".tab-extra-item").length).toBe(1);
      expect(mainPaneRouter.activeTab().extras).toHaveLength(1);
      expect(mainPaneRouter.activeTab().extras?.[0]).toMatchObject({ kind: "page", name: pageB.name });
    } finally {
      dispose();
    }
  });

  it("keeps separate extra lists per tab and restores them through a snapshot", async () => {
    loadSingle(pageA);
    loadSingle(pageB);
    loadSingle(pageC);
    mockRefs();
    resetRightSidebarSettingForTests(false);
    mainPaneRouter.openPage(pageA.name, "page");
    openPageInSidebar(pageB.name);
    mainPaneRouter.openPageInNewTab(pageC.name, "page", undefined, true);
    openPageInSidebar(pageA.name);

    const tabs = mainPaneRouter.tabs();
    expect(tabs).toHaveLength(2);
    expect(tabs[0].extras?.map((item) => item.kind === "page" ? item.name : item.kind)).toEqual([pageB.name]);
    expect(tabs[1].extras?.map((item) => item.kind === "page" ? item.name : item.kind)).toEqual([pageA.name]);

    const snapshot = mainPaneRouter.snapshot();
    expect(snapshot.tabs[0].extras?.[0]).toMatchObject({ kind: "page", name: pageB.name });
    expect(snapshot.tabs[1].extras?.[0]).toMatchObject({ kind: "page", name: pageA.name });
    expect(mainPaneRouter.restoreSnapshot(snapshot)).toBe(true);
    const restored = mainPaneRouter.tabs();
    expect(restored[0].extras?.[0]).toMatchObject({ kind: "page", name: pageB.name });
    expect(restored[1].extras?.[0]).toMatchObject({ kind: "page", name: pageA.name });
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
});