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
      expect(mainSection().querySelector(":scope > .page-blocks .ls-block")).not.toBeNull();
      expect(mainSection().querySelector(":scope > .page-breadcrumb")?.textContent).toContain(pageA.name);

      titleToggle!.click();
      await expect.poll(() => root.querySelector<HTMLButtonElement>(".page-title-row [data-main-page-toggle]")?.getAttribute("aria-expanded")).toBe("false");
      expect(root.querySelector("[data-main-page-collapsed]")).toBeNull();
      expect(root.querySelector(".tab-extra-collapsed")).toBeNull();
      expect(root.querySelector(".page-title-row h1")?.textContent).toContain(pageA.name);
      expect(mainSection().querySelector(":scope > .page-breadcrumb")?.textContent).toContain(pageA.name);
      expect(mainSection().querySelector(":scope > .page-blocks")).toBeNull();
      expect(mainSection().textContent).not.toContain("Main body");

      root.querySelector<HTMLButtonElement>(".page-title-row [data-main-page-toggle]")!.click();
      await expect.poll(() => root.querySelector<HTMLButtonElement>(".page-title-row [data-main-page-toggle]")?.getAttribute("aria-expanded")).toBe("true");
      expect(mainSection().querySelector(":scope > .page-blocks .ls-block")).not.toBeNull();
    } finally {
      dispose();
    }
  });
});