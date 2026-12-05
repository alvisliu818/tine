import { expect, it, vi } from "vitest";
import { PaneContext } from "../panes";
import { clearSelection, selectBlock } from "../document";
import { loadSingle } from "../document/workingSet";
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

function renderBreadcrumb(openPageAtBlock = vi.fn(), within?: () => Element | null) {
  const router = { openPageAtBlock } as unknown as PaneRouter;
  const mounted = mount(() => (
    <PaneContext.Provider value={{ paneId: "main", router } as never}>
      <PageBreadcrumb
        pageName="Bread"
        pageLabel="Bread"
        pageTarget={{ name: "Bread", pageKind: "page" }}
        roots={["root", "other"]}
        surface="main"
        within={within}
      />
    </PaneContext.Provider>
  ));
  return { ...mounted, openPageAtBlock };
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

it("opens siblings and the next level together from a crumb", async () => {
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
    expect([...menu.querySelectorAll(".page-breadcrumb-menu-title")]
      .map((title) => title.textContent)).toEqual(["Siblings", "Next level"]);
    expect(menu.querySelector(".page-breadcrumb-menu-sep")).not.toBeNull();
    expect([...menu.querySelectorAll(".page-breadcrumb-menu-item")]
      .map((item) => item.textContent?.replace("•", "").trim()))
      .toEqual(["Child", "Sibling", "Leaf"]);
    menu.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-item[title='Sibling']")!.click();
    expect(openPageAtBlock).toHaveBeenCalledWith({ name: "Bread", pageKind: "page", block: "sibling" });
  } finally { dispose(); }
});

it("lists the page's root blocks when the page crumb is hovered", async () => {
  fixture();
  clearSelection();
  const { root, dispose, openPageAtBlock } = renderBreadcrumb();
  try {
    root.querySelector<HTMLElement>(".page-breadcrumb-page")!
      .dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(menu.querySelector(".page-breadcrumb-menu-title")?.textContent).toBe("Next level");
    expect([...menu.querySelectorAll(".page-breadcrumb-menu-item")]
      .map((item) => item.textContent?.replace("•", "").trim())).toEqual(["Root", "Other root"]);
    menu.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-item[title='Root']")!.click();
    expect(openPageAtBlock).toHaveBeenCalledWith({ name: "Bread", pageKind: "page", block: "root" });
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
    expect(menu.querySelector(".page-breadcrumb-menu-title")?.textContent).toBe("Next level");
    menu.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-item[title='Leaf']")?.click();
    expect(openPageAtBlock).toHaveBeenCalledWith({ name: "Bread", pageKind: "page", block: "leaf" });
  } finally { dispose(); }
});

