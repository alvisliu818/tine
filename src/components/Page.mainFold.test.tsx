import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { backend } from "../backend";
import { initParser } from "../render/parse";
import { resetStore } from "../document";
import { loadSingle } from "../document/workingSet";
import type { PageDto } from "../types";
import { resetRightSidebarSettingForTests } from "../rightSidebarSetting";
import { mainPaneRouter } from "../router";
import { resetPaneLayoutToSingle } from "../panes";
import { PageView } from "./Page";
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

beforeAll(async () => {
  await initParser();
});

afterEach(() => {
  resetRightSidebarSettingForTests(true);
  resetPaneLayoutToSingle();
  mainPaneRouter.resetTabsToJournals();
  resetStore();
  document.body.innerHTML = "";
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("routed first page fold", () => {
  it("shows a fold toggle beside the first page title when the tab has appended items", async () => {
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
      await expect.poll(() => root.querySelector(".page-title-row h1")?.textContent).toContain(pageA.name);
      const titleToggle = root.querySelector<HTMLButtonElement>(".page-title-row [data-main-page-toggle]");
      expect(titleToggle).not.toBeNull();
      const title = root.querySelector(".page-title-row h1")!;
      expect(titleToggle!.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(titleToggle!.getAttribute("aria-expanded")).toBe("true");
      expect(root.querySelector("[data-main-page-collapsed]")).toBeNull();

      titleToggle!.click();
      await expect.poll(() => root.querySelector(".page > [data-main-page-collapsed]")).not.toBeNull();
      const mainPage = root.querySelector(".page")!;
      expect(mainPage.querySelector(".page-blocks")).toBeNull();
      expect(mainPage.textContent).not.toContain("Main body");
      const collapsedToggle = root.querySelector<HTMLButtonElement>("[data-main-page-collapsed] [data-main-page-toggle]")!;
      expect(collapsedToggle.getAttribute("aria-expanded")).toBe("false");
      const collapsedLabel = root.querySelector("[data-main-page-collapsed] .tab-extra-collapsed-label")!;
      expect(collapsedLabel.textContent).toContain(pageA.name);
      expect(collapsedToggle.compareDocumentPosition(collapsedLabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      collapsedToggle.click();
      await expect.poll(() => root.querySelector(".page-title-row [data-main-page-toggle]")?.getAttribute("aria-expanded")).toBe("true");
      expect(mainPage.querySelector("[data-main-page-collapsed]")).toBeNull();
      expect(mainPage.querySelector(".page-blocks .ls-block")).not.toBeNull();
    } finally {
      dispose();
    }
  });
});