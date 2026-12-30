import { afterEach, expect, it, vi } from "vitest";
import { PaneContext } from "../panes";
import { clearSelection, selectBlock } from "../document";
import { loadSingle } from "../document/workingSet";
import { backend } from "../backend";
import { blk, installBlockEditorLifecycle, mount, page } from "../tests/blockEditorTestkit";
import { resetBreadcrumbSettingsForTests } from "../breadcrumbSettings";
import { abbreviateBreadcrumbLabel } from "../breadcrumbPath";
import type { PaneRouter } from "../router";
import { PageBreadcrumb } from "./PageBreadcrumb";

installBlockEditorLifecycle();
afterEach(() => resetBreadcrumbSettingsForTests());

function fixture(selected = "leaf") {
  const leaf = blk("leaf", "Leaf");
  const child = { ...blk("child", "Child"), children: [leaf] };
  const root = { ...blk("root", "Root"), children: [child, blk("sibling", "Sibling")] };
  const other = blk("other", "Other root");
  loadSingle(page("Bread", [root, other]));
  selectBlock(selected);
}

function renderBreadcrumb(
  openPageAtBlock = vi.fn(),
  within?: () => Element | null,
  roots: string[] = ["root", "other"],
  pageProperties: { key: string; value: string }[] = [],
) {
  const openPageTarget = vi.fn();
  const router = { openPageAtBlock, openPageTarget } as unknown as PaneRouter;
  const mounted = mount(() => (
    <PaneContext.Provider value={{ paneId: "main", router } as never}>
      <PageBreadcrumb
        pageName="Bread"
        pageLabel="Bread"
        pageTarget={{ name: "Bread", pageKind: "page" }}
        roots={roots}
        surface="main"
        within={within}
        pageProperties={pageProperties}
      />
    </PaneContext.Provider>
  ));
  return { ...mounted, openPageAtBlock, openPageTarget };
}

it("shows page → root → … → selected block", () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    expect(root.querySelector(".page-breadcrumb-page-label")?.textContent).toBe("Bread");
    const crumbs = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")];
    expect(crumbs.map((crumb) => crumb.textContent?.trim())).toEqual(["Root", "Child", "Leaf"]);
    expect(crumbs.at(-1)?.classList.contains("current")).toBe(true);
  } finally { dispose(); }
});

it("starts from page roots when no block is focused", async () => {
  fixture();
  clearSelection();
  const { root, dispose, openPageAtBlock } = renderBreadcrumb();
  try {
    const next = root.querySelector<HTMLButtonElement>(".page-breadcrumb-next")!;
    expect(next.previousElementSibling?.classList.contains("crumb-sep")).toBe(false);
    next.click();
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    expect([...menu.querySelectorAll(".page-breadcrumb-menu-item")]
      .map((item) => item.textContent?.replace("•", "").trim()))
      .toEqual(["Root", "Other root"]);
    menu.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-item[title='Root']")!.click();
    expect(openPageAtBlock).toHaveBeenCalledWith({ name: "Bread", pageKind: "page", block: "root" });
  } finally { dispose(); }
});

it("opens one level of siblings from a crumb, with a drill icon only on rows that have children", async () => {
  fixture();
  const { root, dispose, openPageAtBlock } = renderBreadcrumb();
  try {
    const child = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Child")!;
    child.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(menu.querySelector(".page-breadcrumb-menu-title")).toBeNull();
    expect([...menu.querySelectorAll(".page-breadcrumb-menu-item")]
      .map((item) => item.getAttribute("title"))).toEqual(["Child", "Sibling"]);
    const rows = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row")];
    const rowTitle = (row: HTMLElement) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title");
    expect(rows.filter((row) => row.querySelector(".page-breadcrumb-menu-next")).map(rowTitle))
      .toEqual(["Child"]);
    menu.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-item[title='Sibling']")!.click();
    expect(openPageAtBlock).toHaveBeenCalledWith({ name: "Bread", pageKind: "page", block: "sibling" });
  } finally { dispose(); }
});

it("scrolls to the page top when the page crumb is clicked", () => {
  fixture();
  const scroller = document.createElement("div");
  const scope = document.createElement("div");
  scroller.append(scope);
  scroller.style.overflowY = "auto";
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1200 });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 300 });
  const scrollTo = vi.fn();
  Object.defineProperty(scroller, "scrollTo", { configurable: true, value: scrollTo });
  document.body.append(scroller);
  const { root, dispose, openPageTarget } = renderBreadcrumb(vi.fn(), () => scope);
  try {
    root.querySelector<HTMLElement>(".page-breadcrumb-page")!.click();
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
    expect(openPageTarget).not.toHaveBeenCalled();
  } finally { dispose(); scroller.remove(); }
});

it("lists pages sharing this page's tags when the page crumb is hovered", async () => {
  const root = { ...blk("root", "Root"), children: [blk("child", "Child")] };
  loadSingle(page("Bread", [root]));
  clearSelection();
  vi.spyOn(backend(), "taggedPages").mockResolvedValue({
    anchor: "page",
    total: 2,
    pages: [
      { path: "pages/Bread.md", name: "Bread", kind: "page", properties: [["tags", "[[测试]]"]] },
      { path: "pages/Sibling page.md", name: "Sibling page", kind: "page", properties: [["tags", "[[测试]]"]] },
    ],
    exceeded: false,
    diagnostics: [],
    report: { supported: true, ran: [], ignored: [] },
  } as never);
  const { root: host, dispose, openPageTarget } = renderBreadcrumb(vi.fn(), undefined, ["root"],
    [{ key: "tags", value: "[[测试]]" }]);
  try {
    host.querySelector<HTMLElement>(".page-breadcrumb-page")!
      .dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    expect([...menu.querySelectorAll(".page-breadcrumb-menu-item")]
      .map((item) => item.getAttribute("title"))).toEqual(["Sibling page"]);
    expect(menu.querySelector(".page-breadcrumb-menu-tags")?.textContent).toBe("#测试");
    // Related-page rows are pages, not blocks: no drill affordance.
    expect(menu.querySelector(".page-breadcrumb-menu-next")).toBeNull();
    menu.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-item[title='Sibling page']")!.click();
    expect(openPageTarget).toHaveBeenCalledWith({ name: "Sibling page", pageKind: "page" });
  } finally { dispose(); }
});

it("scrolls to a sibling within the current outline instead of navigating", async () => {
  fixture();
  const scope = document.createElement("div");
  const target = document.createElement("div");
  target.className = "ls-block";
  target.dataset.blockId = "sibling";
  target.scrollIntoView = vi.fn();
  scope.append(target);
  const { root, dispose, openPageAtBlock } = renderBreadcrumb(vi.fn(), () => scope);
  try {
    const child = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Child")!;
    child.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    menu.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-item[title='Sibling']")!.click();
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
    expect(target.classList.contains("block-flash")).toBe(true);
    expect(openPageAtBlock).not.toHaveBeenCalled();
  } finally { dispose(); }
});

it("scrolls a tall block's own row rather than its whole child subtree", () => {
  fixture();
  const scope = document.createElement("div");
  const target = document.createElement("div");
  target.className = "ls-block";
  target.dataset.blockId = "root";
  target.scrollIntoView = vi.fn();
  const row = document.createElement("div");
  row.className = "block-main";
  row.scrollIntoView = vi.fn();
  const children = document.createElement("div");
  children.className = "block-children";
  target.append(row, children);
  scope.append(target);
  const { root, dispose } = renderBreadcrumb(vi.fn(), () => scope);
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.click();
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
    expect(target.scrollIntoView).not.toHaveBeenCalled();
    expect(target.classList.contains("block-flash")).toBe(true);
  } finally { dispose(); }
});

it("expands a row's children inside the same vertical tree", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const rootRow = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")]
      .find((row) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Root")!;
    rootRow.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!.click();
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1));
    expect(document.querySelectorAll(".page-breadcrumb-menu").length).toBe(1);
    const group = menu.querySelector<HTMLElement>(".page-breadcrumb-tree-group")!;
    expect([...group.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='1'] .page-breadcrumb-menu-item")]
      .map((item) => item.getAttribute("title"))).toEqual(["Child", "Sibling"]);
    expect(group.closest(".page-breadcrumb-menu")).toBe(menu);
  } finally { dispose(); }
});

it("keeps the panel on crumb hover but leaves row expansion to the arrow when the preference is off", async () => {
  fixture();
  resetBreadcrumbSettingsForTests(false);
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const row = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")]
      .find((candidate) => candidate.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Root")!;
    row.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(0);
    row.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!.click();
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1));
  } finally { dispose(); }
});

it("lists only heading blocks when the titles-only preference is on", async () => {
  const section = { ...blk("section", "Section\nheading:: true"), properties: [["heading", "true"]] as [string, string][], children: [
    { ...blk("sub", "Subsection\nheading:: 2"), properties: [["heading", "2"]] as [string, string][] }, blk("plain-child", "Plain child"),
  ] };
  const root = { ...blk("root", "Root\nheading:: true"), properties: [["heading", "true"]] as [string, string][], children: [section, blk("plain", "Plain body")] };
  loadSingle(page("Bread", [root]));
  selectBlock("section");
  resetBreadcrumbSettingsForTests(true, true);
  const { root: host, dispose } = renderBreadcrumb(vi.fn(), undefined, ["root"]);
  try {
    const sectionCrumb = [...host.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Section")!;
    sectionCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    expect([...menu.querySelectorAll(".page-breadcrumb-menu-item")].map((item) => item.getAttribute("title")))
      .toEqual(["Section"]);
    const row = menu.querySelector<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")!;
    row.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!.click();
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1));
    expect([...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-tree-group .page-breadcrumb-menu-item")]
      .map((item) => item.getAttribute("title"))).toEqual(["Subsection"]);
  } finally { dispose(); }
});

it("applies the configured panel width and height", async () => {
  fixture();
  resetBreadcrumbSettingsForTests(true, false, 720, 640);
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(menu.dataset.panelWidth).toBe("720");
    expect(menu.dataset.panelHeight).toBe("640");
  } finally { dispose(); }
});

it("pins the bar to the top while scrolling unless the preference is off", () => {
  resetBreadcrumbSettingsForTests(true, false, 560, 480, false);
  const { root, dispose } = renderBreadcrumb();
  try {
    const bar = root.querySelector<HTMLElement>(".page-breadcrumb")!;
    expect(bar.classList.contains("page-breadcrumb-sticky")).toBe(false);
    resetBreadcrumbSettingsForTests(true, false, 560, 480, true);
    expect(bar.classList.contains("page-breadcrumb-sticky")).toBe(true);
  } finally { dispose(); }
});

it("updates an open panel when the size preference changes", async () => {
  fixture("child");
  const { root, dispose } = renderBreadcrumb();
  try {
    root.querySelector<HTMLButtonElement>(".page-breadcrumb-next")!.click();
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    resetBreadcrumbSettingsForTests(true, false, 680, 520);
    await vi.waitFor(() => expect(menu.dataset.panelWidth).toBe("680"));
    expect(menu.dataset.panelHeight).toBe("520");
  } finally { dispose(); }
});

it("nests deeper levels under their row without opening another panel", async () => {  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const row = (depth: number, title: string) =>
      [...menu.querySelectorAll<HTMLElement>(`.page-breadcrumb-menu-row[data-depth='${depth}']`)]
        .find((candidate) => candidate.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === title)!;
    row(0, "Root").dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1), { timeout: 1500 });
    row(1, "Child").dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(2), { timeout: 1500 });
    expect(document.querySelectorAll(".page-breadcrumb-menu").length).toBe(1);
    const groups = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-tree-group")];
    expect(groups[0].contains(groups[1])).toBe(true);
    expect([...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='2'] .page-breadcrumb-menu-item")]
      .map((item) => item.getAttribute("title"))).toEqual(["Leaf"]);
  } finally { dispose(); }
});

it("keeps a branch open when a sibling is hovered", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const row = (depth: number, title: string) =>
      [...menu.querySelectorAll<HTMLElement>(`.page-breadcrumb-menu-row[data-depth='${depth}']`)]
        .find((candidate) => candidate.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === title)!;
    row(0, "Root").dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1), { timeout: 1500 });
    row(0, "Other root").dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1);
  } finally { dispose(); }
});

it("closes the panel when the pointer leaves it", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    menu.dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
    await vi.waitFor(() => expect(document.querySelector(".page-breadcrumb-menu")).toBeNull());
  } finally { dispose(); }
});

it("stays open while the pointer moves from the crumb into the panel", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    root.querySelector<HTMLElement>(".page-breadcrumb")!
      .dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
    menu.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(document.querySelector(".page-breadcrumb-menu")).toBe(menu);
  } finally { dispose(); }
});

it("closes the panel when the pointer leaves the bar away from it", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    await vi.waitFor(() => expect(document.querySelector(".page-breadcrumb-menu")).not.toBeNull());
    root.querySelector<HTMLElement>(".page-breadcrumb")!
      .dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
    await vi.waitFor(() => expect(document.querySelector(".page-breadcrumb-menu")).toBeNull());
  } finally { dispose(); }
});

it("does not open a pending panel after the pointer leaves the bar", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    root.querySelector<HTMLElement>(".page-breadcrumb")!
      .dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(document.querySelector(".page-breadcrumb-menu")).toBeNull();
  } finally { dispose(); }
});

it("expands and collapses a branch without changing the breadcrumb trail", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const rootRow = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")]
      .find((row) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Root")!;
    const arrow = rootRow.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!;
    arrow.click();
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1));
    expect([...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")].map((crumb) => crumb.textContent?.trim()))
      .toEqual(["Root", "Child", "Leaf"]);
    const expanded = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")]
      .find((row) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Root")!
      .querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!;
    expect(expanded.getAttribute("aria-expanded")).toBe("true");
    expanded.click();
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(0));
    const collapsed = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")]
      .find((row) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Root")!
      .querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!;
    expect(collapsed.getAttribute("aria-expanded")).toBe("false");
  } finally { dispose(); }
});

it("abbreviates breadcrumb labels after the configured word count", () => {
  resetBreadcrumbSettingsForTests(true, false, 560, 480, true, true, true, 3, true);
  const id = "long-crumb";
  loadSingle(page("Bread", [blk(id, "alpha beta gamma delta")]));
  selectBlock(id);
  const { root, dispose } = renderBreadcrumb();
  try {
    const crumb = root.querySelector<HTMLElement>(".page-breadcrumb-block")!;
    expect(crumb.querySelector(".page-breadcrumb-block-label")?.textContent).toBe("alpha beta gamma…");
    expect(crumb.getAttribute("title")).toBe("alpha beta gamma delta");
  } finally { dispose(); }
});

it("counts CJK characters as words and leaves full labels intact under the limit", () => {
  expect(abbreviateBreadcrumbLabel("决策模型与推理", 3)).toEqual({ text: "决策模…", abbreviated: true });
  expect(abbreviateBreadcrumbLabel("alpha beta", 3)).toEqual({ text: "alpha beta", abbreviated: false });
  expect(abbreviateBreadcrumbLabel("alpha beta gamma", 0)).toEqual({ text: "alpha beta gamma", abbreviated: false });
  expect(abbreviateBreadcrumbLabel("**bold** text here", 2)).toEqual({ text: "bold text…", abbreviated: true });
});

it("scrolls the breadcrumb bar to its right end when the trail updates unless disabled", async () => {
  fixture("leaf");
  const { root, dispose } = renderBreadcrumb();
  try {
    const bar = root.querySelector<HTMLElement>(".page-breadcrumb")!;
    const scrollTo = vi.fn();
    Object.defineProperty(bar, "scrollWidth", { configurable: true, value: 600 });
    Object.defineProperty(bar, "clientWidth", { configurable: true, value: 200 });
    Object.defineProperty(bar, "scrollTo", { configurable: true, value: scrollTo });
    selectBlock("child");
    await vi.waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ left: 400, behavior: "smooth" }));
    scrollTo.mockClear();
    resetBreadcrumbSettingsForTests(true, false, 560, 480, true, true, true, 12, false);
    selectBlock("leaf");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(scrollTo).not.toHaveBeenCalled();
  } finally { dispose(); }
});

it("slides a freshly expanded branch to the panel's left edge by default", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const scrollTo = vi.fn();
    Object.defineProperty(menu, "scrollTo", { configurable: true, value: scrollTo });
    const rootRow = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")]
      .find((row) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Root")!;
    rootRow.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!.click();
    await vi.waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ left: 0, behavior: "smooth" }));
  } finally { dispose(); }
});

it("keeps the panel's horizontal position when the expansion-scroll preference is off", async () => {
  resetBreadcrumbSettingsForTests(true, false, 560, 480, true, true, false);
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const scrollTo = vi.fn();
    Object.defineProperty(menu, "scrollTo", { configurable: true, value: scrollTo });
    const rootRow = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")]
      .find((row) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Root")!;
    rootRow.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!.click();
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(scrollTo).not.toHaveBeenCalled();
  } finally { dispose(); }
});

it("opens the next level from the current block", async () => {
  fixture("child");
  const { root, dispose, openPageAtBlock } = renderBreadcrumb();
  try {
    root.querySelector<HTMLButtonElement>(".page-breadcrumb-next")!.click();
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    menu.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-item[title='Leaf']")?.click();
    expect(openPageAtBlock).toHaveBeenCalledWith({ name: "Bread", pageKind: "page", block: "leaf" });
  } finally { dispose(); }
});

it("follows scrolling: the trail tracks the outline block at the reading line and clears at page top", async () => {
  fixture();
  clearSelection();
  const rect = (top: number, height: number): DOMRect => ({
    x: 0, y: top, left: 0, top, width: 500, height, right: 500, bottom: top + height, toJSON: () => ({}),
  } as DOMRect);
  const scroller = document.createElement("div");
  scroller.style.overflowY = "auto";
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1400 });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 300 });
  Object.defineProperty(scroller, "getBoundingClientRect", { configurable: true, value: () => rect(0, 300) });
  const scope = document.createElement("div");
  scroller.append(scope);
  document.body.append(scroller);
  const tops = new Map<string, number>();
  for (const id of ["root", "child", "leaf", "sibling", "other"]) {
    const block = document.createElement("div");
    block.className = "ls-block";
    block.dataset.blockId = id;
    const row = document.createElement("div");
    row.className = "block-main";
    Object.defineProperty(row, "getBoundingClientRect", {
      configurable: true,
      value: () => rect(tops.get(id) ?? 9999, 30),
    });
    block.append(row);
    scope.append(block);
  }
  const place = (next: Record<string, number>) => {
    for (const [id, top] of Object.entries(next)) tops.set(id, top);
    scroller.dispatchEvent(new Event("scroll"));
  };
  const { root, dispose } = renderBreadcrumb(vi.fn(), () => scope);
  const crumbs = () =>
    [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")].map((crumb) => crumb.textContent?.trim());
  try {
    expect(crumbs()).toEqual([]);
    // At the page top every row sits below the reading line: page crumb only.
    place({ root: 180, child: 260, leaf: 330, sibling: 430, other: 520 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(crumbs()).toEqual([]);
    // The root row has scrolled past the line.
    place({ root: -20, child: 40, leaf: 110, sibling: 210, other: 300 });
    await vi.waitFor(() => expect(crumbs()).toEqual(["Root"]));
    // Nested rows take over as they cross the line; the trail includes them.
    place({ root: -140, child: -30, leaf: 50, sibling: 160, other: 250 });
    await vi.waitFor(() => expect(crumbs()).toEqual(["Root", "Child"]));
    place({ root: -250, child: -140, leaf: -20, sibling: 80, other: 180 });
    await vi.waitFor(() => expect(crumbs()).toEqual(["Root", "Child", "Leaf"]));
    // Moving to a later sibling updates the trail to that branch.
    place({ root: -340, child: -230, leaf: -120, sibling: -10, other: 90 });
    await vi.waitFor(() => expect(crumbs()).toEqual(["Root", "Sibling"]));
    // Scrolling back to the top returns to the page-only trail.
    place({ root: 180, child: 260, leaf: 330, sibling: 430, other: 520 });
    await vi.waitFor(() => expect(crumbs()).toEqual([]));
  } finally {
    dispose();
    scroller.remove();
  }
});

/** A scrollable outline whose row tops can be moved for scroll-follow tests. */
function scrollableOutline(initialTops: Record<string, number>) {
  const rect = (top: number, height: number): DOMRect => ({
    x: 0, y: top, left: 0, top, width: 500, height, right: 500, bottom: top + height, toJSON: () => ({}),
  } as DOMRect);
  const scroller = document.createElement("div");
  scroller.style.overflowY = "auto";
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1400 });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 300 });
  Object.defineProperty(scroller, "getBoundingClientRect", { configurable: true, value: () => rect(0, 300) });
  const scope = document.createElement("div");
  scroller.append(scope);
  document.body.append(scroller);
  const tops = new Map<string, number>();
  const blocks = new Map<string, HTMLElement>();
  for (const id of ["root", "child", "leaf", "sibling", "other"]) {
    const block = document.createElement("div");
    block.className = "ls-block";
    block.dataset.blockId = id;
    const row = document.createElement("div");
    row.className = "block-main";
    row.scrollIntoView = vi.fn();
    Object.defineProperty(row, "getBoundingClientRect", {
      configurable: true,
      value: () => rect(tops.get(id) ?? 9999, 30),
    });
    block.append(row);
    scope.append(block);
    blocks.set(id, block);
    tops.set(id, initialTops[id] ?? 9999);
  }
  const place = (next: Record<string, number>) => {
    for (const [id, top] of Object.entries(next)) tops.set(id, top);
    scroller.dispatchEvent(new Event("scroll"));
  };
  return { scroller, scope, blocks, place, dispose: () => scroller.remove() };
}

it("keeps following the reading line after a crumb click while a block is still selected", async () => {
  fixture(); // leaf stays selected (a common reading state; clicking a crumb leaves it alone)
  const outline = scrollableOutline({ root: -250, child: -140, leaf: -20, sibling: 80, other: 180 });
  const { root, dispose } = renderBreadcrumb(vi.fn(), () => outline.scope);
  const crumbs = () =>
    [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")].map((crumb) => crumb.textContent?.trim());
  try {
    await vi.waitFor(() => expect(crumbs()).toEqual(["Root", "Child", "Leaf"]));
    root.querySelector<HTMLElement>(".page-breadcrumb-block[title='Root']")!.click();
    expect(crumbs()).toEqual(["Root"]);
    // The wheel releases the click pin; the stale leaf selection must not keep
    // the trail pinned while the page scrolls on to a sibling.
    window.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    outline.place({ root: -340, child: -230, leaf: -120, sibling: -10, other: 90 });
    await vi.waitFor(() => expect(crumbs()).toEqual(["Root", "Sibling"]));
    // Touching a block hands the trail back to the caret/selection.
    outline.blocks.get("sibling")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await vi.waitFor(() => expect(crumbs()).toEqual(["Root", "Child", "Leaf"]));
  } finally {
    dispose();
    outline.dispose();
  }
});

it("follows scrolling after a breadcrumb menu jump even with an active selection", async () => {
  fixture();
  const outline = scrollableOutline({ root: -250, child: -140, leaf: -20, sibling: 80, other: 180 });
  const { root, dispose } = renderBreadcrumb(vi.fn(), () => outline.scope);
  const crumbs = () =>
    [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")].map((crumb) => crumb.textContent?.trim());
  try {
    root.querySelector<HTMLElement>(".page-breadcrumb-block[title='Child']")!
      .dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    menu.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-item[title='Sibling']")!.click();
    outline.place({ root: -340, child: -230, leaf: -120, sibling: -10, other: 90 });
    await vi.waitFor(() => expect(crumbs()).toEqual(["Root", "Sibling"]));
  } finally {
    dispose();
    outline.dispose();
  }
});

/** The trail's crumbs in order, the page first, each with the highlight colour it carries. */
function trailTones(root: HTMLElement): (string | undefined)[] {
  return [...root.querySelectorAll<HTMLElement>(".page-breadcrumb .crumb")].map((crumb) =>
    crumb.classList.contains("highlight") ? crumb.style.color : undefined);
}

it("highlights the last crumb in the first highlight colour by default", () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    expect(trailTones(root)).toEqual([undefined, undefined, undefined, "var(--crumb-hue-1)"]);
  } finally { dispose(); }
});

it("highlights the last crumbs of the trail, or all of them, each in the next colour", () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    resetBreadcrumbSettingsForTests(true, false, 560, 480, true, true, true, 12, true, 2);
    expect(trailTones(root)).toEqual([undefined, undefined, "var(--crumb-hue-1)", "var(--crumb-hue-2)"]);
    // 0 is the whole trail, the page included.
    resetBreadcrumbSettingsForTests(true, false, 560, 480, true, true, true, 12, true, 0);
    expect(trailTones(root)).toEqual(["var(--crumb-hue-1)", "var(--crumb-hue-2)", "var(--crumb-hue-3)", "var(--crumb-hue-4)"]);
    // Colours of the person's own choosing replace the rainbow and repeat along the trail.
    resetBreadcrumbSettingsForTests(true, false, 560, 480, true, true, true, 12, true, 0, "tomato, teal");
    expect(trailTones(root)).toEqual(["tomato", "teal", "tomato", "teal"]);
  } finally { dispose(); }
});

it("highlights nothing while the page has no current block", () => {
  fixture();
  clearSelection();
  const { root, dispose } = renderBreadcrumb();
  try {
    expect(trailTones(root)).toEqual([undefined]);
  } finally { dispose(); }
});
