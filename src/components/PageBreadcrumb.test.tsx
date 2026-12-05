import { expect, it, vi } from "vitest";
import { PaneContext } from "../panes";
import { clearSelection, selectBlock } from "../document";
import { loadSingle } from "../document/workingSet";
import { backend } from "../backend";
import { blk, installBlockEditorLifecycle, mount, page } from "../tests/blockEditorTestkit";
import type { PaneRouter } from "../router";
import { PageBreadcrumb } from "./PageBreadcrumb";

installBlockEditorLifecycle();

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
    root.querySelector<HTMLButtonElement>(".page-breadcrumb-next")!.click();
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
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
    expect(target.classList.contains("block-flash")).toBe(true);
    expect(openPageAtBlock).not.toHaveBeenCalled();
  } finally { dispose(); }
});

it("offers a next-level icon per menu row and drills into it", async () => {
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
    const rows = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row")];
    const rowTitle = (row: HTMLElement) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title");
    expect(rows.map(rowTitle)).toEqual(["Root", "Other root"]);
    // Only rows that own children carry the ▸ affordance.
    expect(rows.filter((row) => row.querySelector(".page-breadcrumb-menu-next")).map(rowTitle))
      .toEqual(["Root"]);

    rows[0].querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!.click();

    // The trail now ends at the drilled row and its next level is open.
    await vi.waitFor(() => {
      const crumbs = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")];
      expect(crumbs.map((crumb) => crumb.textContent?.trim())).toEqual(["Root"]);
      expect(crumbs[0].classList.contains("current")).toBe(true);
    });
    const drilled = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    expect([...drilled.querySelectorAll(".page-breadcrumb-menu-item")]
      .map((item) => item.getAttribute("title"))).toEqual(["Child", "Sibling"]);
  } finally { dispose(); }
});

it("expands a row's children on hover into a popup beside its parent", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const child = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Child")!;
    child.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const row = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row")]
      .find((candidate) => candidate.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Child")!;
    row.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const second = await vi.waitFor(() => {
      const menus = [...document.querySelectorAll<HTMLElement>(".page-breadcrumb-menu")];
      expect(menus.length).toBe(2);
      return menus[1];
    }, { timeout: 1500 });
    expect([...second.querySelectorAll(".page-breadcrumb-menu-item")]
      .map((item) => item.getAttribute("title"))).toEqual(["Leaf"]);
    expect(parseFloat(second.style.left)).toBeGreaterThan(parseFloat(menu.style.left));
  } finally { dispose(); }
});

it("shifts the whole popup stack instead of flipping a deeper level onto the first", async () => {
  fixture();
  clearSelection();
  const width = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
  const { root, dispose } = renderBreadcrumb(vi.fn(), undefined, ["root"]);
  try {
    const next = root.querySelector<HTMLButtonElement>(".page-breadcrumb-next")!;
    next.getBoundingClientRect = () => ({
      x: 300, y: 0, left: 300, top: 0, width: 18, height: 18,
      right: 318, bottom: 18, toJSON: () => ({}),
    } as DOMRect);
    next.click();
    const first = await vi.waitFor(() => {
      const menus = [...document.querySelectorAll<HTMLElement>(".page-breadcrumb-menu")];
      expect(menus.length).toBe(1);
      return menus[0];
    });
    // Root → Child → Leaf: three levels, all to the right of one another.
    first.querySelector<HTMLElement>(".page-breadcrumb-menu-row")!
      .dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const second = await vi.waitFor(() => {
      const menus = [...document.querySelectorAll<HTMLElement>(".page-breadcrumb-menu")];
      expect(menus.length).toBe(2);
      return menus[1];
    }, { timeout: 1500 });
    second.querySelector<HTMLElement>(".page-breadcrumb-menu-row")!
      .dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const third = await vi.waitFor(() => {
      const menus = [...document.querySelectorAll<HTMLElement>(".page-breadcrumb-menu")];
      expect(menus.length).toBe(3);
      expect(parseFloat(menus[2].style.left)).toBe(752);
      return menus[2];
    }, { timeout: 1500 });
    const left = (menu: HTMLElement) => parseFloat(menu.style.left);
    expect(left(first)).toBe(264);
    expect(left(second)).toBe(508);
    expect(left(third)).toBe(752);
    expect(left(first) + 240).toBeLessThanOrEqual(left(second));
    expect(left(second) + 240).toBeLessThanOrEqual(left(third));
    expect(left(third) + 240).toBe(992);
  } finally {
    dispose();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  }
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

