import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { backend } from "../backend";
import { initParser } from "../render/parse";
import { resetStore } from "../document";
import { bindTestHost } from "../document/host/wiring.test.support";
import { loadSingle } from "../document/workingSet";
import type { PageDto } from "../types";
import { applySidebarSession, openBlockInRightSidebar, openBlockInRightSidebarNewTab, rightSidebar, rightSidebarOpen, setRightSidebar, type SidebarItem } from "../ui";
import { RightSidebar } from "./RightSidebar";
import { resetRightSidebarTabsForTests, rightSidebarTabsMode, rightSidebarTabsState, setRightSidebarSplitRatio } from "../rightSidebarTabs";

const page: PageDto = {
  name: "Tabs test",
  kind: "page",
  title: "Tabs test",
  pre_block: null,
  blocks: [
    { id: "tabs-root", raw: "First page body", collapsed: false, children: [] },
    { id: "tabs-second", raw: "Second block body", collapsed: false, children: [] },
  ],
};

beforeAll(async () => {
  await initParser();
});

afterEach(() => {
  resetRightSidebarTabsForTests();
  setRightSidebar([]);
  applySidebarSession({ right: false, items: [] });
  resetStore();
  document.body.innerHTML = "";
  localStorage.clear();
  vi.restoreAllMocks();
});

function mount(items: SidebarItem[]) {
  loadSingle(page);
  applySidebarSession({ right: true, items });
  vi.spyOn(backend(), "getBacklinks").mockResolvedValue([]);
  vi.spyOn(backend(), "getUnlinkedRefs").mockResolvedValue([]);
  vi.spyOn(backend(), "getBlockRefCounts").mockResolvedValue({});
  const root = document.createElement("div");
  document.body.appendChild(root);
  const dispose = render(() => <RightSidebar />, root);
  return { root, dispose };
}

const twoItems: SidebarItem[] = [
  { kind: "page", name: page.name, pageKind: "page" },
  { kind: "block", uuid: "tabs-second", page: page.name, pageKind: "page" },
];

const threeItems: SidebarItem[] = [
  twoItems[0]!,
  twoItems[1]!,
  { kind: "block", uuid: "tabs-root", page: page.name, pageKind: "page" },
];

const openTabMenu = (tab: HTMLElement) => {
  tab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 300, clientY: 120 }));
};

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const topBarTarget = (root: HTMLElement) =>
  root.querySelector<HTMLElement>(".rs-pane-topbar") ?? root.querySelector<HTMLElement>(".right-sidebar-header")!;

const openSidebarTopMenu = (root: HTMLElement) => {
  topBarTarget(root).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 300, clientY: 24 }));
};

const chooseSidebarTopAction = async (root: HTMLElement, selector: string) => {
  openSidebarTopMenu(root);
  await tick();
  const action = document.querySelector<HTMLButtonElement>(`.rs-sidebar-top-menu ${selector}`);
  expect(action).not.toBeNull();
  action!.click();
  await tick();
};

const toggleToTabs = (root: HTMLElement) => chooseSidebarTopAction(root, "[data-right-sidebar-tabs-toggle]");

it("switches the right sidebar to tabbed panes, activates tabs, and toggles back to the list", async () => {
  await bindTestHost();
  const { root, dispose } = mount(twoItems);
  try {
    expect(root.querySelector(".right-sidebar-body")?.getAttribute("data-right-sidebar-mode")).toBe("list");
    expect(root.querySelector(".right-sidebar-header")?.textContent).not.toContain("侧边栏");
    expect(root.querySelector("[data-right-sidebar-tabs-toggle]")).toBeNull();
    expect(root.querySelector("[data-right-sidebar-actions]")).toBeNull();

    openSidebarTopMenu(root);
    await tick();
    const topMenu = document.querySelector<HTMLElement>(".rs-sidebar-top-menu")!;
    expect(topMenu).not.toBeNull();
    expect(topMenu.querySelector("[data-rs-sidebar-action='split-right']")).toBeNull();
    for (const action of ["collapse-all", "expand-all", "close-all"]) {
      expect(topMenu.querySelector(`[data-right-sidebar-action='${action}']`)).not.toBeNull();
    }
    expect(topMenu.querySelector("[data-right-sidebar-tabs-toggle]")).not.toBeNull();
    expect(topMenu.querySelector("[data-rs-sidebar-action='close-sidebar']")).not.toBeNull();
    topMenu.querySelector<HTMLButtonElement>("[data-right-sidebar-tabs-toggle]")!.click();
    await tick();
    expect(rightSidebarTabsMode()).toBe(true);
    expect(root.querySelector(".right-sidebar-body")?.getAttribute("data-right-sidebar-mode")).toBe("tabs");
    expect(root.querySelector(".right-sidebar-header")).toBeNull();
    const topbar = root.querySelector<HTMLElement>(".rs-pane-topbar")!;
    expect(topbar).not.toBeNull();
    expect(topbar.textContent).not.toContain("侧边栏");
    expect(topbar.querySelector(".rs-tabs")).not.toBeNull();
    expect(topbar.querySelector(".rs-pane-actions")).toBeNull();
    expect(topbar.querySelector("[data-right-sidebar-tabs-toggle]")).toBeNull();
    expect(topbar.querySelector("[data-right-sidebar-actions]")).toBeNull();
    expect(topbar.querySelector(".rs-tab-split")).toBeNull();
    expect(root.querySelectorAll(".rs-tab")).toHaveLength(2);
    expect(root.querySelector(".rs-tab.active")?.textContent).toContain(page.name);
    expect(root.querySelector(".rs-pane-body")?.textContent).toContain("First page body");

    const blockTab = [...root.querySelectorAll<HTMLElement>(".rs-tab")].find((el) => el.dataset.rsTabKey === "block:tabs-second")!;
    blockTab.querySelector<HTMLButtonElement>(".rs-tab-main")!.click();
    await tick();
    expect(root.querySelector<HTMLElement>(".rs-tab.active")?.dataset.rsTabKey).toBe("block:tabs-second");
    expect(root.querySelector(".rs-pane-body")?.textContent).toContain("Second block body");

    openSidebarTopMenu(root);
    await tick();
    expect(document.querySelector(".rs-sidebar-top-menu [data-rs-sidebar-action='split-right']")).not.toBeNull();
    document.querySelector<HTMLButtonElement>(".rs-sidebar-top-menu [data-right-sidebar-tabs-toggle]")!.click();
    await tick();
    expect(rightSidebarTabsMode()).toBe(false);
    expect(root.querySelector(".right-sidebar-body")?.getAttribute("data-right-sidebar-mode")).toBe("list");
    expect(root.querySelector(".rs-pane-topbar")).toBeNull();
    expect(root.querySelectorAll(".rs-tab")).toHaveLength(0);
    expect(root.querySelectorAll(".rs-item")).toHaveLength(2);
  } finally {
    dispose();
  }
});

it("moves between tabs with arrow/home/end keys and keeps only the active close button in the tab order", async () => {
  await bindTestHost();
  const { root, dispose } = mount(twoItems);
  try {
    await toggleToTabs(root);
    const tabs = () => [...root.querySelectorAll<HTMLElement>(".rs-tab")];
    const main = (key: string) => tabs().find((el) => el.dataset.rsTabKey === key)!
      .querySelector<HTMLButtonElement>(".rs-tab-main")!;
    const close = (key: string) => tabs().find((el) => el.dataset.rsTabKey === key)!
      .querySelector<HTMLButtonElement>(".rs-tab-close")!;
    const pageKey = "page:page:Tabs test";
    const blockKey = "block:tabs-second";

    expect(close(pageKey).tabIndex).toBe(0);
    expect(close(blockKey).tabIndex).toBe(-1);
    main(pageKey).focus();
    main(pageKey).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    await tick();
    expect(root.querySelector<HTMLElement>(".rs-tab.active")?.dataset.rsTabKey).toBe(blockKey);
    expect(document.activeElement).toBe(main(blockKey));
    expect(close(blockKey).tabIndex).toBe(0);
    expect(close(pageKey).tabIndex).toBe(-1);

    main(blockKey).dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    await tick();
    expect(root.querySelector<HTMLElement>(".rs-tab.active")?.dataset.rsTabKey).toBe(pageKey);
    expect(document.activeElement).toBe(main(pageKey));

    main(pageKey).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    await tick();
    expect(root.querySelector<HTMLElement>(".rs-tab.active")?.dataset.rsTabKey).toBe(blockKey);
  } finally {
    dispose();
  }
});

it("splits panes from the tab menu, moves and closes tabs without losing the underlying item", async () => {
  await bindTestHost();
  const { root, dispose } = mount(twoItems);
  const openMenu = (tab: HTMLElement) => {
    tab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 300, clientY: 120 }));
  };
  try {
    await toggleToTabs(root);
    const blockTab = () => [...root.querySelectorAll<HTMLElement>(".rs-tab")].find((el) => el.dataset.rsTabKey === "block:tabs-second")!;

    // Splitting a multi-tab pane moves the active tab into a new pane on the right.
    root.querySelectorAll(".rs-tab")[0]!.querySelector<HTMLButtonElement>(".rs-tab-main")!.click();
    await tick();
    blockTab().querySelector<HTMLButtonElement>(".rs-tab-main")!.click();
    await tick();
    await chooseSidebarTopAction(root, "[data-rs-sidebar-action='split-right']");
    expect(root.querySelectorAll(".rs-pane")).toHaveLength(2);
    expect(root.querySelector(".rs-split")?.getAttribute("data-rs-split-dir")).toBe("row");
    expect(rightSidebar()).toHaveLength(2);
    const splitColumns = [...root.querySelectorAll<HTMLElement>(".rs-split > .rs-split-child")];
    expect(splitColumns[0]?.querySelector(".rs-pane-topbar")).not.toBeNull();
    expect(splitColumns[1]?.querySelector(".rs-pane-topbar")).not.toBeNull();
    expect(root.querySelector(".rs-pane-actions")).toBeNull();
    expect(root.querySelector(".rs-tab-split")).toBeNull();
    openSidebarTopMenu(root);
    await tick();
    expect(document.querySelector(".rs-sidebar-top-menu [data-rs-sidebar-action='split-right']")).not.toBeNull();
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await tick();

    // Right-clicking the tab opens the pane menu; splitting down nests a column split.
    openMenu(blockTab());
    await tick();
    const menu = document.querySelector<HTMLElement>(".rs-tabs-menu")!;
    expect(menu).not.toBeNull();
    expect(menu.querySelectorAll("[role='menuitem']").length).toBeGreaterThanOrEqual(3);
    menu.querySelector<HTMLButtonElement>("[data-rs-tab-action='split-down']")!.click();
    await tick();
    expect(root.querySelectorAll(".rs-pane")).toHaveLength(3);
    const nested = root.querySelector(".rs-split .rs-split");
    expect(nested?.getAttribute("data-rs-split-dir")).toBe("col");

    // The original tab is still the sole tab in the first pane; right-click it to move it into the right pane.
    const firstPaneTab = [...root.querySelectorAll<HTMLElement>(".rs-tab")].find((el) => el.dataset.rsTabKey === "page:page:Tabs test")!;
    openMenu(firstPaneTab);
    await tick();
    const moveButton = document.querySelector<HTMLButtonElement>(".rs-tabs-menu [data-rs-tab-action='move']")!;
    expect(moveButton).not.toBeNull();
    moveButton.click();
    await tick();
    // Moving the lone tab out of the first pane collapses that pane; the item is still open.
    expect(rightSidebar()).toHaveLength(2);
    expect(root.querySelectorAll(".rs-pane").length).toBeLessThan(3);
    expect(root.querySelectorAll(".rs-tab").length).toBeGreaterThanOrEqual(2);

    // Closing a duplicated block tab keeps the item while another pane still shows it.
    const tabsBeforeClose = root.querySelectorAll(".rs-tab").length;
    const duplicateBlockTab = [...root.querySelectorAll<HTMLElement>(".rs-tab")].find((el) => el.dataset.rsTabKey === "block:tabs-second")!;
    duplicateBlockTab.querySelector<HTMLButtonElement>(".rs-tab-close")!.click();
    await tick();
    expect(rightSidebar()).toHaveLength(2);
    expect(root.querySelectorAll(".rs-tab")).toHaveLength(tabsBeforeClose - 1);
    expect(root.querySelectorAll("[data-rs-tab-key='block:tabs-second']")).toHaveLength(1);

    // Closing the only tab for the page item removes just that item.
    const pageTab = [...root.querySelectorAll<HTMLElement>(".rs-tab")].find((el) => el.dataset.rsTabKey === "page:page:Tabs test")!;
    pageTab.querySelector<HTMLButtonElement>(".rs-tab-close")!.click();
    await tick();
    expect(rightSidebar()).toHaveLength(1);
    expect(rightSidebar()[0]).toMatchObject({ kind: "block", uuid: "tabs-second" });
  } finally {
    dispose();
  }
});

it("closes a tab on middle click and scrolls an overflowing tab strip with the wheel", async () => {
  await bindTestHost();
  const { root, dispose } = mount(twoItems);
  try {
    await toggleToTabs(root);
    const strip = root.querySelector<HTMLElement>(".rs-tabs")!;
    Object.defineProperty(strip, "scrollWidth", { configurable: true, value: 420 });
    Object.defineProperty(strip, "clientWidth", { configurable: true, value: 160 });
    strip.scrollLeft = 0;
    strip.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 72, deltaX: 0 }));
    expect(strip.scrollLeft).toBe(72);

    const blockTab = [...root.querySelectorAll<HTMLElement>(".rs-tab")]
      .find((el) => el.dataset.rsTabKey === "block:tabs-second")!;
    blockTab.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    await tick();
    expect(rightSidebar()).toHaveLength(1);
    expect(root.querySelectorAll(".rs-tab")).toHaveLength(1);
  } finally {
    dispose();
  }
});

it("closes other tabs in the current pane from the tab context menu", async () => {
  await bindTestHost();
  const { root, dispose } = mount(threeItems);
  try {
    await toggleToTabs(root);
    expect(root.querySelectorAll(".rs-tab")).toHaveLength(3);
    openTabMenu(root.querySelector<HTMLElement>(".rs-tab")!);
    await tick();
    const closeOthers = document.querySelector<HTMLButtonElement>(".rs-tabs-menu [data-rs-tab-action='close-others']")!;
    expect(closeOthers).not.toBeNull();
    closeOthers.click();
    await tick();
    expect(rightSidebar()).toHaveLength(1);
    expect(rightSidebar()[0]).toMatchObject({ kind: "page" });
    expect(root.querySelectorAll(".rs-tab")).toHaveLength(1);
    expect(root.querySelector<HTMLElement>(".rs-tab.active")?.dataset.rsTabKey).toBe("page:page:Tabs test");
  } finally {
    dispose();
  }
});

it("closes tabs to the right in the current pane from the tab context menu", async () => {
  await bindTestHost();
  const { root, dispose } = mount(threeItems);
  try {
    await toggleToTabs(root);
    openTabMenu(root.querySelector<HTMLElement>(".rs-tab")!);
    await tick();
    const closeRight = document.querySelector<HTMLButtonElement>(".rs-tabs-menu [data-rs-tab-action='close-right']")!;
    expect(closeRight).not.toBeNull();
    closeRight.click();
    await tick();
    expect(rightSidebar()).toHaveLength(1);
    expect(rightSidebar()[0]).toMatchObject({ kind: "page" });
    expect(root.querySelectorAll(".rs-tab")).toHaveLength(1);
  } finally {
    dispose();
  }
});

it("closes tabs to the left in the current pane from the tab context menu", async () => {
  await bindTestHost();
  const { root, dispose } = mount(threeItems);
  try {
    await toggleToTabs(root);
    const tabs = () => [...root.querySelectorAll<HTMLElement>(".rs-tab")];
    openTabMenu(tabs()[2]!);
    await tick();
    expect(document.querySelector(".rs-tabs-menu [data-rs-tab-action='close-left']")).not.toBeNull();
    document.querySelector<HTMLButtonElement>(".rs-tabs-menu [data-rs-tab-action='close-left']")!.click();
    await tick();
    expect(rightSidebar()).toHaveLength(1);
    expect(rightSidebar()[0]).toMatchObject({ kind: "block", uuid: "tabs-root" });
    expect(root.querySelector<HTMLElement>(".rs-tab.active")?.dataset.rsTabKey).toBe("block:tabs-root");
    expect(root.querySelectorAll(".rs-tab")).toHaveLength(1);
  } finally {
    dispose();
  }
});

it("closes all tabs in the current pane from the tab context menu", async () => {
  await bindTestHost();
  const { root, dispose } = mount(threeItems);
  try {
    await toggleToTabs(root);
    openTabMenu(root.querySelector<HTMLElement>(".rs-tab")!);
    await tick();
    expect(document.querySelector(".rs-tabs-menu [data-rs-tab-action='close-pane']")).not.toBeNull();
    document.querySelector<HTMLButtonElement>(".rs-tabs-menu [data-rs-tab-action='close-pane']")!.click();
    await tick();
    expect(rightSidebar()).toHaveLength(0);
    expect(root.querySelectorAll(".rs-tab")).toHaveLength(0);
    expect(root.querySelector(".rs-empty")).not.toBeNull();
  } finally {
    dispose();
  }
});

it("hides bulk close actions for a single-tab pane", async () => {
  await bindTestHost();
  const { root, dispose } = mount([twoItems[0]!]);
  try {
    await toggleToTabs(root);
    openTabMenu(root.querySelector<HTMLElement>(".rs-tab")!);
    await tick();
    const menu = document.querySelector<HTMLElement>(".rs-tabs-menu")!;
    for (const action of ["close-others", "close-left", "close-right", "close-pane"]) {
      expect(menu.querySelector(`[data-rs-tab-action='${action}']`)).toBeNull();
    }
    expect(menu.querySelector("[data-rs-tab-action='close']")).not.toBeNull();
  } finally {
    dispose();
  }
});

it("resets a split pane divider to even halves on double click", async () => {
  await bindTestHost();
  const { root, dispose } = mount(twoItems);
  try {
    await toggleToTabs(root);
    await chooseSidebarTopAction(root, "[data-rs-sidebar-action='split-right']");
    setRightSidebarSplitRatio([], 0.3);
    await tick();
    const layout = () => {
      const node = rightSidebarTabsState().layout;
      return node.kind === "split" ? node : null;
    };
    expect(layout()?.ratio).toBe(0.3);
    const seam = root.querySelector<HTMLElement>(".rs-split-seam")!;
    expect(seam.getAttribute("title")).toBeTruthy();
    seam.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    await tick();
    expect(layout()?.ratio).toBe(0.5);
  } finally {
    dispose();
  }
});

it("closing the last tab of an item removes it from the right sidebar", async () => {
  await bindTestHost();
  const { root, dispose } = mount([twoItems[0]!]);
  try {
    await toggleToTabs(root);
    expect(root.querySelectorAll(".rs-tab")).toHaveLength(1);
    root.querySelector<HTMLButtonElement>(".rs-tab-close")!.click();
    await tick();
    expect(rightSidebar()).toHaveLength(0);
    expect(root.querySelector(".rs-empty")).not.toBeNull();
  } finally {
    dispose();
  }
});

it("appends blocks into the active tab as a multi-item group and closes items individually", async () => {
  await bindTestHost();
  const { root, dispose } = mount([twoItems[0]!]);
  try {
    await toggleToTabs(root);
    expect(root.querySelectorAll(".rs-tab")).toHaveLength(1);
    expect(root.querySelectorAll(".rs-pane-body .rs-item")).toHaveLength(1);

    openBlockInRightSidebar({ uuid: "tabs-second", page: page.name, pageKind: "page" });
    await tick();
    expect(rightSidebar()).toHaveLength(2);
    expect(root.querySelectorAll(".rs-tab")).toHaveLength(1);
    expect(root.querySelector(".rs-tab-count")?.textContent).toBe("2");
    const group = root.querySelector<HTMLElement>(".rs-tab-group")!;
    expect(group.classList.contains("multi")).toBe(true);
    expect(group.querySelectorAll(".rs-item")).toHaveLength(2);
    expect(group.querySelectorAll(".rs-item-head")).toHaveLength(2);
    expect(group.textContent).toContain("Second block body");

    // The appended block can be closed from its own item head; the page stays.
    const secondClose = group.querySelectorAll<HTMLElement>(".rs-item")[1]!.querySelector<HTMLButtonElement>(".rs-item-head .rs-close")!;
    secondClose.click();
    await tick();
    expect(rightSidebar()).toHaveLength(1);
    expect(root.querySelectorAll(".rs-tab")).toHaveLength(1);
    expect(root.querySelector(".rs-tab-count")).toBeNull();
    expect(root.querySelectorAll(".rs-pane-body .rs-item")).toHaveLength(1);

    // Opening a block as a new tab is the opt-out from appending to the active tab.
    openBlockInRightSidebarNewTab({ uuid: "tabs-root", page: page.name, pageKind: "page" });
    await tick();
    expect(rightSidebar()).toHaveLength(2);
    expect(root.querySelectorAll(".rs-tab")).toHaveLength(2);
    expect(root.querySelector<HTMLElement>(".rs-tab.active")?.dataset.rsTabKey).toBe("block:tabs-root");
    expect(root.querySelector(".rs-tab-group")?.classList.contains("multi")).toBe(false);
    expect(root.querySelector(".rs-pane-body")?.textContent).toContain("First page body");
  } finally {
    dispose();
  }
});

it("closes the right sidebar from the top context menu", async () => {
  await bindTestHost();
  const { root, dispose } = mount(twoItems);
  try {
    expect(rightSidebarOpen()).toBe(true);
    await toggleToTabs(root);
    await chooseSidebarTopAction(root, "[data-rs-sidebar-action='close-sidebar']");
    expect(rightSidebarOpen()).toBe(false);
  } finally {
    dispose();
  }
});