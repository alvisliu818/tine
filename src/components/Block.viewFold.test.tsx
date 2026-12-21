import { afterEach, beforeAll, expect, it } from "vitest";
import { render } from "solid-js/web";
import { initParser } from "../render/parse";
import { resetStore } from "../document";
import { loadSingle } from "../document/workingSet";
import { doc } from "../document/model";
import { bumpGraphEpoch } from "../graphSession";
import { Block, CollapseSurfaceContext } from "./Block";
import { readOnlyFold } from "./block/readOnlyFold";
import { viewFoldSurface } from "./block/viewFold";

beforeAll(() => initParser());
afterEach(() => {
  resetStore();
  bumpGraphEpoch();
  document.body.innerHTML = "";
});

it("a writable view surface folds locally without touching the document or the main row", async () => {
  loadSingle({
    name: "View", title: "View", kind: "page", format: "md", pre_block: null,
    blocks: [{ id: "parent", raw: "Parent\ncollapsed:: true", collapsed: true,
      children: [{ id: "child", raw: "Hidden child", collapsed: false, children: [] }] }],
  });
  const before = JSON.stringify(doc);
  const host = document.createElement("div"); document.body.append(host);
  const dispose = render(() => (
    <div>
      <div class="main-copy"><Block id="parent" /></div>
      <CollapseSurfaceContext.Provider value={viewFoldSurface("sidebar:test")}>
        <div class="view-copy"><Block id="parent" /></div>
      </CollapseSurfaceContext.Provider>
    </div>
  ), host);
  try {
    const main = () => host.querySelector<HTMLElement>(".main-copy")!;
    const view = () => host.querySelector<HTMLElement>(".view-copy")!;
    const toggle = (root: HTMLElement) => root.querySelector<HTMLElement>(".collapse-toggle")!.click();

    expect(main().textContent).not.toContain("Hidden child");
    expect(view().textContent).not.toContain("Hidden child");

    toggle(view());
    expect(view().textContent).toContain("Hidden child");
    expect(main().textContent).not.toContain("Hidden child");
    expect(JSON.stringify(doc)).toBe(before);

    // The document-backed main row still folds on its own, without dragging
    // the already-open view either way.
    toggle(main());
    expect(main().textContent).toContain("Hidden child");
    expect(doc.byId.parent.raw).not.toContain("collapsed::");
    expect(view().textContent).toContain("Hidden child");

    // Folding the document-backed row again does not sweep the open view along.
    toggle(main());
    expect(main().textContent).not.toContain("Hidden child");
    expect(view().textContent).toContain("Hidden child");
  } finally {
    dispose();
  }
});

it("a view surface owns read-only folds instead of the shared read-only map", async () => {
  loadSingle({
    name: "Read only view", title: "Read only view", kind: "page", format: "md", pre_block: null, read_only: true,
    blocks: [{ id: "ro-parent", raw: "Parent\ncollapsed:: true", collapsed: true,
      children: [{ id: "ro-child", raw: "Hidden child", collapsed: false, children: [] }] }],
  });
  const before = JSON.stringify(doc);
  const host = document.createElement("div"); document.body.append(host);
  const dispose = render(() => (
    <div>
      <CollapseSurfaceContext.Provider value={viewFoldSurface("pane:readonly")}>
        <div class="view-copy"><Block id="ro-parent" /></div>
      </CollapseSurfaceContext.Provider>
      <div class="main-copy"><Block id="ro-parent" /></div>
    </div>
  ), host);
  try {
    const main = () => host.querySelector<HTMLElement>(".main-copy")!;
    const view = () => host.querySelector<HTMLElement>(".view-copy")!;
    expect(main().textContent).not.toContain("Hidden child");
    expect(view().textContent).not.toContain("Hidden child");
    view().querySelector<HTMLElement>(".collapse-toggle")!.click();
    expect(view().textContent).toContain("Hidden child");
    expect(main().textContent).not.toContain("Hidden child");
    expect(readOnlyFold.collapsed("ro-parent", true)).toBe(true);
    expect(JSON.stringify(doc)).toBe(before);
  } finally {
    dispose();
  }
});
