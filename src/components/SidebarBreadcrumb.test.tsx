import { afterEach, expect, it } from "vitest";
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
      "Bread", "Root heading", "Child heading", "Leaf heading", "Second root heading",
    ]);
    // Page → H1 → H2 → H3: one list per level gives the rails their structure.
    expect(host.querySelectorAll(".sidebar-breadcrumb-list").length).toBe(4);
    expect(host.querySelector(".nav-section-count")?.textContent).toBe("5");
    const current = [...host.querySelectorAll<HTMLElement>(".sidebar-breadcrumb-row.current")];
    expect(current.map((row) => row.textContent?.trim())).toEqual(["Leaf heading"]);
  } finally { dispose(); }
});

it("keeps document nesting when nested headings share a level", () => {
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
    expect(labels(host)).toEqual(["Bread", "Root heading", "Child heading"]);
    expect(host.querySelectorAll(".sidebar-breadcrumb-list").length).toBe(3);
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
    expect(labels(host)).toEqual(["Bread", "Root heading", "Second heading"]);
    expect(host.querySelector(".sidebar-breadcrumb-row")?.classList.contains("current")).toBe(true);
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
    expect(labels(host)).toEqual(["Bread", "Root", "Child", "Leaf"]);
    expect(host.querySelectorAll(".sidebar-breadcrumb-list").length).toBe(4);
    const rows = [...host.querySelectorAll<HTMLElement>(".sidebar-breadcrumb-row")];
    expect(rows.at(-1)?.classList.contains("current")).toBe(true);
    expect(rows[0].classList.contains("current")).toBe(false);
  } finally { dispose(); }
});

it("selects a clicked heading and keeps it current after an edit ends", () => {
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
    const rootRow = [...host.querySelectorAll<HTMLButtonElement>(".sidebar-breadcrumb-row")]
      .find((row) => row.textContent?.trim() === "Root")!;
    rootRow.click();
    expect(singleSelectedId()).toBe("root");
    // A real click blurs an editor and can drop the selection a tick later; the
    // outline must still mark the level the person clicked.
    clearSelection();
    expect([...host.querySelectorAll(".sidebar-breadcrumb-row.current")]
      .map((row) => row.textContent?.trim())).toEqual(["Root"]);
  } finally { dispose(); }
});
