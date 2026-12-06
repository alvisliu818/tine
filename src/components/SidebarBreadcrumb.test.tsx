import { afterEach, expect, it } from "vitest";
import { render } from "solid-js/web";
import { clearSelection, selectBlock, singleSelectedId } from "../document";
import { loadSingle } from "../document/workingSet";
import { mainPaneRouter } from "../router";
import { blk, installBlockEditorLifecycle, page } from "../tests/blockEditorTestkit";
import { SidebarBreadcrumb } from "./SidebarBreadcrumb";

installBlockEditorLifecycle();
afterEach(() => clearSelection());

it("shows the active page and selected block path as a nested tree", () => {
  const leaf = blk("leaf", "Leaf");
  const child = { ...blk("child", "Child"), children: [leaf] };
  const root = { ...blk("root", "Root"), children: [child] };
  loadSingle(page("Bread", [root]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  selectBlock("leaf");
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    expect(host.querySelector('[data-sidebar-section="breadcrumb"]')).not.toBeNull();
    expect([...host.querySelectorAll(".sidebar-breadcrumb-label")].map((row) => row.textContent))
      .toEqual(["Bread", "Root", "Child", "Leaf"]);
    // One nested list per level gives the rail and elbow their structure.
    expect(host.querySelectorAll(".sidebar-breadcrumb-list").length).toBe(4);
    const rows = [...host.querySelectorAll<HTMLElement>(".sidebar-breadcrumb-row")];
    expect(rows.at(-1)?.classList.contains("current")).toBe(true);
    expect(rows[0].classList.contains("current")).toBe(false);
  } finally { dispose(); }
});

it("keeps the page row when nothing is selected", () => {
  loadSingle(page("Bread", [blk("root", "Root")]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  clearSelection();
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    expect([...host.querySelectorAll(".sidebar-breadcrumb-label")].map((row) => row.textContent))
      .toEqual(["Bread"]);
    expect(host.querySelector(".sidebar-breadcrumb-row")?.classList.contains("current")).toBe(true);
  } finally { dispose(); }
});

it("selects a clicked level so the tree keeps that path after an edit ends", () => {
  const child = { ...blk("child", "Child"), children: [blk("leaf", "Leaf")] };
  loadSingle(page("Bread", [{ ...blk("root", "Root"), children: [child] }]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  selectBlock("leaf");
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    const rootRow = [...host.querySelectorAll<HTMLButtonElement>(".sidebar-breadcrumb-row")]
      .find((row) => row.textContent?.trim() === "Root")!;
    rootRow.click();
    expect(singleSelectedId()).toBe("root");
    // A real click blurs an editor and can drop the selection a tick later; the
    // tree must still stay on the level the person clicked.
    clearSelection();
    expect([...host.querySelectorAll(".sidebar-breadcrumb-label")].map((row) => row.textContent))
      .toEqual(["Bread", "Root"]);
    expect([...host.querySelectorAll(".sidebar-breadcrumb-row.current")].map((row) => row.textContent?.trim()))
      .toEqual(["Root"]);
  } finally { dispose(); }
});
