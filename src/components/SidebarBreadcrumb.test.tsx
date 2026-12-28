import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { clearSelection, selectBlock, singleSelectedId } from "../document";
import { loadSingle } from "../document/workingSet";
import { mainPaneRouter } from "../router";
import { resetBreadcrumbSettingsForTests } from "../breadcrumbSettings";
import { blk, installBlockEditorLifecycle, page } from "../tests/blockEditorTestkit";
import { SidebarBreadcrumb } from "./SidebarBreadcrumb";

installBlockEditorLifecycle();
afterEach(() => {
  resetBreadcrumbSettingsForTests();
  clearSelection();
});

const labels = (host: HTMLElement) =>
  [...host.querySelectorAll(".sidebar-breadcrumb-label")].map((row) => row.textContent);

it("lists every heading on the page as a nested outline", () => {
  const leaf = { ...blk("leaf", "Leaf heading"), heading_level: 3 };
  const child = { ...blk("child", "Child heading"), heading_level: 2, children: [leaf] };
  const root = {
    ...blk("root", "Root heading"),
    heading_level: 1,
    children: [child, blk("note", "plain note")],
  };
  loadSingle(page("Bread", [root, { ...blk("second", "Second root heading"), heading_level: 1 }]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  selectBlock("leaf");
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    expect(labels(host)).toEqual([
      "Root heading", "Child heading", "Leaf heading", "Second root heading",
    ]);
    expect(host.querySelector(".sidebar-breadcrumb-title")?.textContent).toBe("Bread");
    expect(host.querySelector(".sidebar-breadcrumb-dot")).toBeNull();
    // H1 → H2 → H3: one list per level gives the rails their structure.
    expect(host.querySelectorAll(".sidebar-breadcrumb-list").length).toBe(3);
    expect(host.querySelector(".nav-section-count")?.textContent).toBe("4");
    const current = [...host.querySelectorAll<HTMLElement>(".sidebar-breadcrumb-row.current")];
    expect(current.map((row) => row.querySelector(".sidebar-breadcrumb-label")?.textContent))
      .toEqual(["Leaf heading"]);
    expect([...host.querySelectorAll(".sidebar-breadcrumb-level")].map((row) => row.textContent))
      .toEqual(["H1", "H2", "H3", "H1"]);
  } finally { dispose(); }
});

it("indents by heading level, not by document nesting", () => {
  const child = { ...blk("child", "Child heading"), heading_level: 2 };
  loadSingle(page("Bread", [{
    ...blk("root", "Root heading"),
    heading_level: 2,
    children: [child],
  }]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    expect(labels(host)).toEqual(["Root heading", "Child heading"]);
    // The two H2 rows are siblings, so there is one heading list, not two.
    expect(host.querySelectorAll(".sidebar-breadcrumb-list").length).toBe(1);
    expect([...host.querySelectorAll(".sidebar-breadcrumb-level")].map((row) => row.textContent))
      .toEqual(["H2", "H2"]);
  } finally { dispose(); }
});

it("collapses and expands a heading branch", () => {
  const child = { ...blk("child", "Child heading"), heading_level: 2 };
  const root = {
    ...blk("root", "Root heading"),
    heading_level: 1,
    children: [child],
  };
  loadSingle(page("Bread", [root]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    expect(labels(host)).toEqual(["Root heading", "Child heading"]);
    const rootRow = [...host.querySelectorAll<HTMLElement>(".sidebar-breadcrumb-row")]
      .find((row) => row.querySelector(".sidebar-breadcrumb-label")?.textContent === "Root heading")!;
    const caret = rootRow.querySelector<HTMLButtonElement>(".sidebar-breadcrumb-caret")!;
    expect(caret.getAttribute("aria-expanded")).toBe("true");
    caret.click();
    expect(labels(host)).toEqual(["Root heading"]);
    expect(caret.getAttribute("aria-expanded")).toBe("false");
    caret.click();
    expect(labels(host)).toEqual(["Root heading", "Child heading"]);
  } finally { dispose(); }
});

it("reopens the branch that owns a newly selected heading", async () => {
  const child = { ...blk("child", "Child heading"), heading_level: 2 };
  const root = {
    ...blk("root", "Root heading"),
    heading_level: 1,
    children: [child],
  };
  loadSingle(page("Bread", [root]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    const rootRow = [...host.querySelectorAll<HTMLElement>(".sidebar-breadcrumb-row")]
      .find((row) => row.querySelector(".sidebar-breadcrumb-label")?.textContent === "Root heading")!;
    rootRow.querySelector<HTMLButtonElement>(".sidebar-breadcrumb-caret")!.click();
    expect(labels(host)).toEqual(["Root heading"]);
    selectBlock("child");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(labels(host)).toEqual(["Root heading", "Child heading"]);
  } finally { dispose(); }
});

it("keeps showing all headings when nothing is selected", () => {
  loadSingle(page("Bread", [
    { ...blk("root", "Root heading"), heading_level: 1 },
    { ...blk("second", "Second heading"), heading_level: 2 },
  ]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  clearSelection();
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    expect(labels(host)).toEqual(["Root heading", "Second heading"]);
    expect(host.querySelector(".sidebar-breadcrumb-row.current")).toBeNull();
  } finally { dispose(); }
});

it("falls back to the selected path when sidebar headings are off", () => {
  resetBreadcrumbSettingsForTests(true, false, 560, 480, true, false);
  const leaf = blk("leaf", "Leaf");
  const child = { ...blk("child", "Child"), children: [leaf] };
  const root = { ...blk("root", "Root"), heading_level: 1, children: [child] };
  loadSingle(page("Bread", [root]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  selectBlock("leaf");
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    expect(labels(host)).toEqual(["Root", "Child", "Leaf"]);
    expect(host.querySelector(".sidebar-breadcrumb-title")?.textContent).toBe("Bread");
    expect(host.querySelectorAll(".sidebar-breadcrumb-list").length).toBe(3);
    const rows = [...host.querySelectorAll<HTMLElement>(".sidebar-breadcrumb-row")];
    expect(rows.at(-1)?.classList.contains("current")).toBe(true);
    expect(rows[0].classList.contains("current")).toBe(false);
  } finally { dispose(); }
});

it("scrolls a clicked heading's own row rather than its whole child subtree", () => {
  const root = {
    ...blk("root", "Root"),
    heading_level: 1,
    children: [{ ...blk("child", "Child"), heading_level: 2 }],
  };
  loadSingle(page("Bread", [root]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  selectBlock("child");
  const scope = document.body.appendChild(document.createElement("div"));
  scope.className = "main-content";
  const block = document.createElement("div");
  block.className = "ls-block";
  block.dataset.blockId = "root";
  block.scrollIntoView = vi.fn();
  const row = document.createElement("div");
  row.className = "block-main";
  row.scrollIntoView = vi.fn();
  const children = document.createElement("div");
  children.className = "block-children";
  block.append(row, children);
  scope.append(block);
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    const rootRow = [...host.querySelectorAll<HTMLButtonElement>(".sidebar-breadcrumb-main")]
      .find((row) => row.querySelector(".sidebar-breadcrumb-label")?.textContent?.trim() === "Root")!;
    rootRow.click();
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
    expect(block.scrollIntoView).not.toHaveBeenCalled();
    expect(block.classList.contains("block-flash")).toBe(true);
    expect(singleSelectedId()).toBeNull();
  } finally {
    dispose();
    host.remove();
    scope.remove();
  }
});

it("starts the heading flash only after the smooth scroll settles", () => {
  const root = {
    ...blk("root", "Root"),
    heading_level: 1,
    children: [{ ...blk("child", "Child"), heading_level: 2 }],
  };
  loadSingle(page("Bread", [root]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  const scope = document.body.appendChild(document.createElement("div"));
  scope.className = "main-content";
  scope.style.overflowY = "auto";
  Object.defineProperties(scope, {
    scrollHeight: { value: 2000, configurable: true },
    clientHeight: { value: 500, configurable: true },
  });
  const block = document.createElement("div");
  block.className = "ls-block";
  block.dataset.blockId = "root";
  const row = document.createElement("div");
  row.className = "block-main";
  row.scrollIntoView = vi.fn();
  block.append(row);
  scope.append(block);
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    const rootRow = [...host.querySelectorAll<HTMLButtonElement>(".sidebar-breadcrumb-main")]
      .find((row) => row.querySelector(".sidebar-breadcrumb-label")?.textContent?.trim() === "Root")!;
    rootRow.click();
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
    expect(block.classList.contains("block-flash")).toBe(false);
    scope.dispatchEvent(new Event("scroll"));
    expect(block.classList.contains("block-flash")).toBe(false);
    scope.dispatchEvent(new Event("scrollend"));
    expect(block.classList.contains("block-flash")).toBe(true);
    expect(singleSelectedId()).toBeNull();
  } finally {
    dispose();
    host.remove();
    scope.remove();
  }
});

it("scrolls the target row below the sticky ancestor pins", () => {
  const root = { ...blk("root", "Root"), heading_level: 1 };
  loadSingle(page("Bread", [root]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  const scope = document.body.appendChild(document.createElement("div"));
  scope.className = "main-content";
  scope.style.overflowY = "auto";
  scope.style.setProperty("--breadcrumb-sticky-height", "30px");
  Object.defineProperties(scope, {
    scrollHeight: { value: 4000, configurable: true },
    clientHeight: { value: 500, configurable: true },
    scrollTop: { value: 100, writable: true, configurable: true },
  });
  scope.getBoundingClientRect = () => ({ top: 0, left: 0, width: 800, height: 500 } as DOMRect);
  scope.scrollTo = vi.fn();
  const outer = document.createElement("div");
  outer.className = "ls-block";
  outer.setAttribute("data-sticky-parent", "");
  const inner = document.createElement("div");
  inner.className = "ls-block";
  inner.setAttribute("data-sticky-parent", "");
  const block = document.createElement("div");
  block.className = "ls-block";
  block.dataset.blockId = "root";
  const row = document.createElement("div");
  row.className = "block-main";
  row.getBoundingClientRect = () => ({ top: 500, left: 0, width: 800, height: 30 } as DOMRect);
  block.append(row);
  inner.append(block);
  outer.append(inner);
  scope.append(outer);
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    const rootRow = [...host.querySelectorAll<HTMLButtonElement>(".sidebar-breadcrumb-main")]
      .find((row) => row.querySelector(".sidebar-breadcrumb-label")?.textContent?.trim() === "Root")!;
    rootRow.click();
    // 30px breadcrumb + 2 sticky ancestors * 30px + 2px clearance; row moves from 500 to 92.
    expect(scope.scrollTo).toHaveBeenCalledWith({ top: 508, behavior: "smooth" });
  } finally {
    dispose();
    host.remove();
    scope.remove();
  }
});

it("corrects the landing after windowed layout drift before flashing", async () => {
  const root = { ...blk("root", "Root heading"), heading_level: 1 };
  loadSingle(page("Bread", [root]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  const scope = document.body.appendChild(document.createElement("div"));
  scope.className = "main-content";
  scope.style.overflowY = "auto";
  scope.style.setProperty("--breadcrumb-sticky-height", "30px");
  let scrollTop = 0;
  let drift = 0;
  Object.defineProperties(scope, {
    scrollHeight: { value: 4000, configurable: true },
    clientHeight: { value: 500, configurable: true },
    scrollTop: { get: () => scrollTop, set: (value: number) => { scrollTop = value; }, configurable: true },
  });
  scope.getBoundingClientRect = () => ({ top: 0, left: 0, width: 800, height: 500 } as DOMRect);
  const block = document.createElement("div");
  block.className = "ls-block";
  block.dataset.blockId = "root";
  const row = document.createElement("div");
  row.className = "block-main";
  row.getBoundingClientRect = () => ({ top: 500 + drift - scrollTop, left: 0, width: 800, height: 30 } as DOMRect);
  const scrollTo = vi.fn((optionsOrX?: ScrollToOptions | number, y?: number) => {
    const top = typeof optionsOrX === "number" ? (y ?? 0) : (optionsOrX?.top ?? 0);
    // The smooth scroll aimed with estimated heights: it stops short and the
    // lazy windows that mounted on the way push the heading further down.
    scrollTop = Math.min(top, 300);
    drift = 150;
    scope.dispatchEvent(new Event("scrollend"));
  });
  scope.scrollTo = scrollTo as unknown as typeof scope.scrollTo;
  block.append(row);
  scope.append(block);
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    const rootRow = [...host.querySelectorAll<HTMLButtonElement>(".sidebar-breadcrumb-main")]
      .find((r) => r.querySelector(".sidebar-breadcrumb-label")?.textContent?.trim() === "Root heading")!;
    rootRow.click();
    expect(scrollTo).toHaveBeenCalledWith({ top: 468, behavior: "smooth" });
    expect(block.classList.contains("block-flash")).toBe(false);
    // The heading starts at 500 and should rest at 30 + 2; after the drift it
    // sits at 350 until the corrected scrollTop (618) brings it back to 32.
    await vi.waitFor(() => {
      expect(scope.scrollTop).toBe(618);
      expect(block.classList.contains("block-flash")).toBe(true);
    });
  } finally {
    dispose();
    host.remove();
    scope.remove();
  }
});

it("clicking a heading clears selection but keeps that heading current in the outline", () => {
  const root = {
    ...blk("root", "Root"),
    heading_level: 1,
    children: [{ ...blk("child", "Child"), heading_level: 2 }],
  };
  loadSingle(page("Bread", [root]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  selectBlock("child");
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    const rootRow = [...host.querySelectorAll<HTMLButtonElement>(".sidebar-breadcrumb-main")]
      .find((row) => row.querySelector(".sidebar-breadcrumb-label")?.textContent?.trim() === "Root")!;
    rootRow.click();
    expect(singleSelectedId()).toBeNull();
    expect([...host.querySelectorAll(".sidebar-breadcrumb-row.current")]
      .map((row) => row.querySelector(".sidebar-breadcrumb-label")?.textContent?.trim())).toEqual(["Root"]);
  } finally { dispose(); }
});
