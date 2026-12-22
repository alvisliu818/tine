import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createSignal, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { initParser } from "../render/parse";
import { blockProperty, flushViewStateWrites, isDirty, pageByName, readPageProperty, resetStore } from "../document";
import { bindTestHost, submittedPages } from "../document/host/wiring.test.support";
import { resetManualSaveForTests } from "../manualSave";
import { backend } from "../backend";
import { loadSingle } from "../document/workingSet";
import { doc, setDoc } from "../document/model";
import type { BlockDto, PageDto, PageRead } from "../types";
import { LiveRefGroup } from "./LiveRefGroup";
import { applySidebarSession, rightSidebar, setRightSidebar } from "../ui";
import { route } from "../router";
import { UnlinkedReferences } from "./UnlinkedReferences";
import { adoptResults, captureResultsTicket } from "../queryResultsEpoch";
import { expectOrderedIn } from "../testOrder.test.support";
import { resetContextCycleForTests } from "../contextCycleSetting";

beforeAll(async () => {
  await initParser();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetManualSaveForTests(false);
  resetContextCycleForTests();
  resetStore();
  setRightSidebar([]);
  applySidebarSession({ right: false, items: [] });
  document.body.innerHTML = "";
});

function mount(node: () => JSX.Element) {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const dispose = render(node, root);
  return { root, dispose };
}

function hierarchy(): { page: PageDto; result: BlockDto; sourceHit: BlockDto } {
  const grandchild: BlockDto = {
    id: "ref-grandchild",
    raw: "Grandchild body",
    collapsed: false,
    children: [],
  };
  const child: BlockDto = {
    id: "ref-child",
    raw: "Child body",
    collapsed: false,
    children: [grandchild],
  };
  const root: BlockDto = {
    id: "ref-root",
    raw: "Root [[Target]]",
    collapsed: false,
    children: [child],
    breadcrumb: ["One", "Two", "Three", "Four", "Five"],
  };
  const labels = ["One", "Two", "Three", "Four", "Five"];
  let sourceRoot = root;
  for (const [index, label] of [...labels].reverse().entries()) {
    sourceRoot = {
      id: `ancestor-${labels.length - index}`,
      raw: label,
      collapsed: false,
      children: [sourceRoot],
    };
  }
  return {
    page: {
      name: "Source",
      title: "Source",
      kind: "page",
      pre_block: null,
      blocks: [sourceRoot],
    },
    // Reference/query membership may be refreshed as a new object and may carry
    // only the hit root. The live hierarchy comes from the loaded source page.
    result: { ...root, children: [], breadcrumb: undefined },
    sourceHit: root,
  };
}

describe("LiveRefGroup reference context", () => {
  it("expands an Unlinked References breadcrumb while retaining excerpts before expansion (GH #526)", async () => {
    const { page, result } = hierarchy();
    loadSingle(page);
    vi.spyOn(backend(), "getUnlinkedRefs").mockResolvedValue([{ page: page.name, kind: page.kind, blocks: [result] }]);
    const { root, dispose } = mount(() => <UnlinkedReferences name="Unlinked context target" />);
    try {
      root.querySelector<HTMLElement>(".references-header")!.click();
      await expect.poll(() => root.textContent).toContain("Root");
      expect(root.querySelector(".reference-show-full")?.textContent).toBe("Show full block");
      const crumb = [...root.querySelectorAll<HTMLElement>(".ref-crumb")].find((c) => c.textContent === "Five");
      expect(crumb).toBeDefined();
      crumb!.click();
      await expect.poll(() => root.querySelector(".ls-block")?.getAttribute("data-block-id")).toBe("ancestor-5");
      expect(root.textContent).toContain("Root");
    } finally {
      dispose();
    }
  });

  it.each(["ref", "query"] as const)("expands ancestors per parent group on %s surfaces, resets on unmount, and Shift-click parks context (GH #526)", async (surface) => {
    const leaf = (id: string, raw: string): BlockDto => ({ id, raw, collapsed: false, children: [] });
    const first = leaf("hit-a", "First hit [[Target]]");
    const second = leaf("hit-b", "Second hit [[Target]]");
    const page: PageDto = {
      name: "Context", title: "Context", kind: "page", pre_block: null,
      blocks: [{ id: "outer", raw: "Outer context", collapsed: true, children: [
        { id: "parent-a", raw: "Parent A", collapsed: true, children: [first, leaf("sibling", "Nonmatching sibling")] },
        { id: "parent-b", raw: "Parent B", collapsed: false, children: [second] },
      ] }],
    };
    loadSingle(page);
    await bindTestHost();
    adoptResults([first, second], captureResultsTicket());
    const save = vi.spyOn(backend(), "pageSubmit");
    const move = vi.spyOn(backend(), "pageMove");
    const renderGroup = () => <LiveRefGroup page={page.name} kind="page" blocks={[first, second]} surface={surface} showBreadcrumb eager />;
    let view = mount(renderGroup);
    const clickCrumb = (text: string, shiftKey = false) => {
      const crumb = [...view.root.querySelectorAll<HTMLElement>(".ref-crumb")].find((c) => c.textContent === text);
      expect(crumb).toBeDefined();
      crumb!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey }));
    };
    try {
      await expect.poll(() => view.root.textContent).toContain("First hit");
      const currentRoute = route();
      clickCrumb("Parent A", true);
      expect(rightSidebar()[0]).toMatchObject({ kind: "block", uuid: "parent-a", page: page.name });
      expect(view.root.textContent).not.toContain("Nonmatching sibling");
      clickCrumb("Parent A");
      await expect.poll(() => view.root.textContent).toContain("Nonmatching sibling");
      expect([...view.root.querySelectorAll(".ls-block")].map((b) => b.getAttribute("data-block-id")))
        .toEqual(["parent-a", "hit-a", "sibling", "hit-b"]);
      expect(doc.byId["parent-a"].collapsed).toBe(true);
      clickCrumb("Outer context");
      await expect.poll(() => view.root.querySelector('[data-block-id="outer"]')).not.toBeNull();
      // The expanded root is open; its collapsed descendant stays folded.
      expect(view.root.textContent).not.toContain("Nonmatching sibling");
      expect(view.root.querySelector('[data-block-id="parent-a"]')).not.toBeNull();
      expect(doc.byId["outer"].collapsed).toBe(true);
      expect(route()).toEqual(currentRoute);
      // Context expansion is view state: no page write and no pending input.
      expect(save).not.toHaveBeenCalled();
      expect(move).not.toHaveBeenCalled();
      expect(isDirty(page.name)).toBe(false);
      view.dispose();
      view = mount(renderGroup);
      await expect.poll(() => view.root.textContent).toContain("First hit");
      expect(view.root.querySelector('[data-block-id="parent-a"]')).toBeNull();
      expect(view.root.querySelector('[data-block-id="outer"]')).toBeNull();
    } finally {
      view.dispose();
    }
  });

  it("plain-clicks a hydrated ancestor without navigating or opening a sidebar (GH #526)", async () => {
    const { page, result } = hierarchy();
    loadSingle(page);
    const { root, dispose } = mount(() => (
      <LiveRefGroup page={page.name} kind={page.kind} blocks={[result]} surface="ref" showBreadcrumb eager />
    ));
    try {
      await expect.poll(() => root.textContent).toContain("Root");
      const before = route();
      [...root.querySelectorAll<HTMLElement>(".ref-crumb")].find((c) => c.textContent === "Five")!.click();
      await expect.poll(() => root.querySelector(".ls-block")?.getAttribute("data-block-id")).toBe("ancestor-5");
      expect(root.textContent).toContain("Root");
      expect(route()).toEqual(before);
      expect(rightSidebar()).toEqual([]);
    } finally {
      dispose();
    }
  });

  it("drops a source page read after its group unmounts", async () => {
    const { page, result } = hierarchy();
    let finish!: (value: PageRead) => void;
    const read = vi.spyOn(backend(), "getPage").mockImplementation(() =>
      new Promise((resolve) => { finish = resolve; }));
    const { dispose } = mount(() => (
      <LiveRefGroup page={page.name} kind={page.kind} blocks={[result]} surface="ref" />
    ));
    await expect.poll(() => read.mock.calls.length).toBe(1);
    dispose();
    finish({ ...page, id: "pages/source.md" });
    await Promise.resolve();
    await Promise.resolve();
    expect(pageByName(page.name), "I-20: a retired LiveRefGroup cannot populate the shared page store").toBeUndefined();
  });

  it("bounds a hit breadcrumb to the final three ancestors and marks omitted context", async () => {
    const { page, result } = hierarchy();
    const topLevel: BlockDto = {
      id: "top-level-hit",
      raw: "Top-level [[Target]]",
      collapsed: false,
      children: [],
      breadcrumb: [],
    };
    page.blocks.push(topLevel);
    loadSingle(page);
    const { root, dispose } = mount(() => (
      <LiveRefGroup page={page.name} kind={page.kind} blocks={[result, topLevel]} surface="ref" showBreadcrumb />
    ));

    try {
      await expect.poll(() => root.querySelector(".ref-breadcrumb")?.textContent?.replace(/\s+/g, "").trim())
        .toBe("…›Three›Four›Five");
      expect(root.querySelectorAll(".ref-breadcrumb")).toHaveLength(1);
      expect(root.textContent).toContain("Top-level");
    } finally {
      dispose();
    }
  });

  it("renders one breadcrumb per shared parent and gathers siblings under it (OG group-by :block/parent)", async () => {
    const leaf = (id: string, raw: string): BlockDto => ({ id, raw, collapsed: false, children: [] });
    const s1 = leaf("sib-1", "Sibling one [[Target]]");
    const s2 = leaf("sib-2", "Sibling two [[Target]]");
    const t1 = leaf("other-1", "Other [[Target]]");
    const page: PageDto = {
      name: "Grouped",
      title: "Grouped",
      kind: "page",
      pre_block: null,
      blocks: [
        { id: "parent-a", raw: "Parent A", collapsed: false, children: [s1, s2] },
        { id: "parent-b", raw: "Parent B", collapsed: false, children: [t1] },
      ],
    };
    loadSingle(page);
    const hit = (b: BlockDto, crumb: string) => ({ ...b, breadcrumb: [crumb] });
    // Interleaved on purpose: OG groups by parent, so the siblings join up.
    const blocks = [hit(s1, "Parent A"), hit(t1, "Parent B"), hit(s2, "Parent A")];
    const { root, dispose } = mount(() => (
      <LiveRefGroup page={page.name} kind={page.kind} blocks={blocks} surface="query" showBreadcrumb />
    ));
    try {
      await expect.poll(() => root.querySelectorAll(".ref-breadcrumb").length).toBe(2);
      const crumbs = [...root.querySelectorAll(".ref-breadcrumb")].map((c) => c.textContent?.replace(/\s+/g, "").trim());
      expect(crumbs).toEqual(["ParentA", "ParentB"]);
      const text = root.textContent ?? "";
      expectOrderedIn(text, "Sibling one", "Sibling two", "Other");
    } finally {
      dispose();
    }
  });

  it("defaults the first descendant branch closed, keeps toggles view-local, and survives result-object refresh", async () => {
    const { page, result } = hierarchy();
    loadSingle(page);
    const [membership, setMembership] = createSignal([result]);
    const { root, dispose } = mount(() => (
      <LiveRefGroup page={page.name} kind={page.kind} blocks={membership()} surface="ref" />
    ));

    try {
      await expect.poll(() => root.textContent).toContain("Child body");
      expect(root.textContent).not.toContain("Grandchild body");

      const childToggle = root.querySelector<HTMLElement>(
        '[data-block-id="ref-child"] > .block-main .collapse-toggle.has-children',
      );
      expect(childToggle).not.toBeNull();
      childToggle!.click();
      await expect.poll(() => root.textContent).toContain("Grandchild body");

      setMembership([{ ...result, breadcrumb: ["Changed object identity"] }]);
      await expect.poll(() => root.textContent).toContain("Grandchild body");

      setDoc("byId", "new-child", {
        id: "new-child",
        raw: "New child from a reactive source edit",
        collapsed: false,
        parent: "ref-child",
        page: page.name,
        children: [],
      });
      setDoc("byId", "ref-child", "children", ["ref-grandchild", "new-child"]);
      await expect.poll(() => root.textContent).toContain("New child from a reactive source edit");
      expect(doc.byId["ref-child"].collapsed).toBe(false);
      expect(doc.byId["ref-child"].raw).not.toContain("collapsed::");
    } finally {
      dispose();
    }
  });

  it("retains source collapse for the displayed hit root", async () => {
    const { page, result, sourceHit } = hierarchy();
    sourceHit.collapsed = true;
    result.collapsed = true;
    loadSingle(page);
    const { root, dispose } = mount(() => (
      <LiveRefGroup page={page.name} kind={page.kind} blocks={[result]} surface="ref" />
    ));

    try {
      await expect.poll(() => root.textContent).toContain("Root");
      expect(root.textContent).not.toContain("Child body");
      expect(doc.byId["ref-root"].collapsed).toBe(true);
    } finally {
      dispose();
    }
  });
});

describe("LiveRefGroup sibling context (Show context)", () => {
  const leaf = (id: string, raw: string): BlockDto => ({ id, raw, collapsed: false, children: [] });
  const blockIds = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>(".ls-block")].map((element) => element.getAttribute("data-block-id"));
  const rowButton = (root: HTMLElement, id: string) =>
    root.querySelector<HTMLButtonElement>(`[data-ref-context-row="${id}"] [data-context-cycle-button]`);
  const cancelButton = (root: HTMLElement, id: string) =>
    root.querySelector<HTMLButtonElement>(`[data-ref-context-row="${id}"] [data-context-cancel-button]`);

  it("gives each link row its own Show context button, stores the counts on the block, and cancels layer by layer", async () => {
    const hit = leaf("hit", "Hit [[Target]]");
    const page: PageDto = {
      name: "Context", title: "Context", kind: "page", pre_block: null,
      blocks: [{ id: "parent", raw: "Parent", collapsed: false, children: [
        leaf("above-1", "Above one"), leaf("above-2", "Above two"), hit,
        leaf("below-1", "Below one"), leaf("below-2", "Below two"), leaf("below-3", "Below three"),
      ] }],
    };
    loadSingle(page);
    const save = vi.spyOn(backend(), "pageSubmit");
    const { root, dispose } = mount(() => (
      <LiveRefGroup page="Context" kind="page" blocks={[hit]} surface="ref" showBreadcrumb eager />
    ));
    try {
      await expect.poll(() => root.textContent).toContain("Hit [[Target]]");
      expect(root.textContent).not.toContain("Above one");
      expect(root.textContent).not.toContain("Below one");
      const button = rowButton(root, "hit")!;
      const cancel = cancelButton(root, "hit")!;
      expect(button).not.toBeNull();
      expect(cancel.disabled).toBe(true);
      expect(button.title).toContain("10 below");
      expect(button.getAttribute("aria-label")).toContain("10 below");
      expect(button.textContent).toBe("");
      expect(cancel.textContent).toBe("");
      expect(cancel.getAttribute("aria-label")).toContain("Hide context");
      button.click();
      await expect.poll(() => root.textContent).toContain("Below three");
      expect(root.textContent).not.toContain("Above one");
      expect(blockIds(root)).toEqual(["hit", "below-1", "below-2", "below-3"]);
      expect(blockProperty("hit", "tine.context")).toBe("above=0 below=10");
      expect(cancel.disabled).toBe(false);
      expect(button.title).toContain("5 above");
      button.click();
      await expect.poll(() => root.textContent).toContain("Above two");
      expect(blockIds(root)).toEqual(["above-1", "above-2", "hit", "below-1", "below-2", "below-3"]);
      expect(blockProperty("hit", "tine.context")).toBe("above=5 below=10");
      cancel.click();
      await expect.poll(() => blockIds(root)).toEqual(["hit", "below-1", "below-2", "below-3"]);
      expect(blockProperty("hit", "tine.context")).toBe("above=0 below=10");
      cancel.click();
      await expect.poll(() => blockIds(root)).toEqual(["hit"]);
      expect(blockProperty("hit", "tine.context")).toBeNull();
      expect(cancel.disabled).toBe(true);
      expect(isDirty("Context")).toBe(false);
      expect(save).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it("writes the context property as view state at the scroll property's timing", async () => {
    resetManualSaveForTests(true);
    const hit = leaf("hit", "Hit [[Target]]");
    const page: PageDto = {
      name: "Timing", title: "Timing", kind: "page", pre_block: null,
      blocks: [leaf("before", "Before"), hit, leaf("after", "After")],
    };
    loadSingle(page);
    await bindTestHost();
    const submit = vi.spyOn(backend(), "pageSubmit");
    const { root, dispose } = mount(() => (
      <LiveRefGroup page="Timing" kind="page" blocks={[hit]} surface="ref" showBreadcrumb eager />
    ));
    try {
      await expect.poll(() => root.textContent).toContain("Hit [[Target]]");
      rowButton(root, "hit")!.click();
      expect(blockProperty("hit", "tine.context")).toBe("above=0 below=10");
      expect(isDirty("Timing")).toBe(false);
      expect(submit).not.toHaveBeenCalled();
      flushViewStateWrites();
      await vi.waitFor(() => expect(
        submittedPages(submit, "Timing").some((dto) => JSON.stringify(dto).includes("tine.context:: above=0 below=10")),
      ).toBe(true));
      expect(isDirty("Timing")).toBe(false);
    } finally {
      dispose();
    }
  });

  it("keeps each link's cycle state independent and merges overlapping sibling context", async () => {
    resetContextCycleForTests([{ direction: "both", count: 1 }]);
    const hit1 = leaf("hit-1", "First hit [[Target]]");
    const hit2 = leaf("hit-2", "Second hit [[Target]]");
    const page: PageDto = {
      name: "Merged", title: "Merged", kind: "page", pre_block: null,
      blocks: [
        { id: "parent", raw: "Parent", collapsed: false, children: [
          leaf("a", "Before"), hit1, leaf("b", "Between"), hit2, leaf("c", "After"),
        ] },
        { id: "other-parent", raw: "Other parent", collapsed: false, children: [
          leaf("other-hit", "Other hit [[Target]]"), leaf("other-between", "Other between"), leaf("other-after", "Other after"),
        ] },
      ],
    };
    loadSingle(page);
    const otherHit = leaf("other-hit", "Other hit [[Target]]");
    const { root, dispose } = mount(() => (
      <LiveRefGroup page="Merged" kind="page" blocks={[hit1, hit2, otherHit]} surface="ref" showBreadcrumb eager />
    ));
    try {
      await expect.poll(() => root.textContent).toContain("First hit");
      expect(root.textContent).not.toContain("Between");
      expect(root.textContent).not.toContain("Other between");

      rowButton(root, "hit-1")!.click();
      await expect.poll(() => blockIds(root)).toEqual(["a", "hit-1", "b", "hit-2", "other-hit"]);
      expect(blockIds(root)).not.toContain("c");
      expect(root.textContent).not.toContain("Other between");

      rowButton(root, "hit-2")!.click();
      await expect.poll(() => root.textContent).toContain("After");
      expect(blockIds(root)).toEqual(["a", "hit-1", "b", "hit-2", "c", "other-hit"]);
      expect(root.textContent).not.toContain("Other between");

      rowButton(root, "other-hit")!.click();
      await expect.poll(() => root.textContent).toContain("Other between");
      expect(root.textContent).not.toContain("Other after");
    } finally {
      dispose();
    }
  });

  it("uses the page's top-level blocks as siblings for a root hit", async () => {
    const hit = leaf("root-hit", "Root hit [[Target]]");
    const page: PageDto = {
      name: "Roots", title: "Roots", kind: "page", pre_block: null,
      blocks: [leaf("root-before", "Root before"), hit, leaf("root-after", "Root after")],
    };
    loadSingle(page);
    const { root, dispose } = mount(() => (
      <LiveRefGroup page="Roots" kind="page" blocks={[hit]} surface="ref" showBreadcrumb eager />
    ));
    try {
      await expect.poll(() => root.textContent).toContain("Root hit");
      rowButton(root, "root-hit")!.click();
      await expect.poll(() => root.textContent).toContain("Root after");
      expect(blockIds(root)).toEqual(["root-hit", "root-after"]);
      rowButton(root, "root-hit")!.click();
      await expect.poll(() => root.textContent).toContain("Root before");
      expect(blockIds(root)).toEqual(["root-before", "root-hit", "root-after"]);
    } finally {
      dispose();
    }
  });

  it("gives a page-property reference its own Show context button that reveals the page's blocks", async () => {
    const page: PageDto = {
      name: "Source", title: "Source", kind: "page", pre_block: "tags:: Target\n",
      blocks: [leaf("root-a", "Root A"), leaf("root-b", "Root B"), leaf("root-c", "Root C")],
    };
    loadSingle(page);
    const hit: BlockDto = { id: "page-property:Page:source", raw: "tags:: Target", collapsed: false, children: [], page_property: true };
    const { root, dispose } = mount(() => (
      <LiveRefGroup page="Source" kind="page" blocks={[hit]} surface="ref" showBreadcrumb eager />
    ));
    try {
      await expect.poll(() => root.textContent).toContain("Target");
      const button = rowButton(root, hit.id);
      expect(button).not.toBeNull();
      expect(root.textContent).not.toContain("Root C");
      button!.click();
      await expect.poll(() => root.textContent).toContain("Root C");
      expect(blockIds(root)).toEqual([hit.id, "root-a", "root-b", "root-c"]);
      expect(readPageProperty("Source", "tine.context")).toBe("above=0 below=10");
      cancelButton(root, hit.id)!.click();
      await expect.poll(() => blockIds(root)).toEqual([hit.id]);
      expect(readPageProperty("Source", "tine.context")).toBeNull();
    } finally {
      dispose();
    }
  });

  it("offers the show-context button inside a block-link popup, not a page-link popup", async () => {
    const hit = leaf("hit", "Hit [[Target]]");
    const page: PageDto = {
      name: "Popup", title: "Popup", kind: "page", pre_block: null,
      blocks: [{ id: "parent", raw: "Parent", collapsed: false, children: [
        leaf("prev", "Previous sibling"), hit, leaf("next", "Next sibling"),
      ] }],
    };
    loadSingle(page);
    const blockPreview = mount(() => (
      <LiveRefGroup page="Popup" kind="page" blocks={[hit]} surface="preview" rowContext eager />
    ));
    const pagePreview = mount(() => (
      <LiveRefGroup page="Popup" kind="page" blocks={[hit]} surface="preview" eager />
    ));
    try {
      await expect.poll(() => blockPreview.root.textContent).toContain("Hit [[Target]]");
      expect(pagePreview.root.querySelector("[data-context-cycle-button]")).toBeNull();
      rowButton(blockPreview.root, "hit")!.click();
      await expect.poll(() => blockPreview.root.textContent).toContain("Next sibling");
      expect(blockPreview.root.textContent).not.toContain("Previous sibling");
      rowButton(blockPreview.root, "hit")!.click();
      await expect.poll(() => blockPreview.root.textContent).toContain("Previous sibling");
    } finally {
      blockPreview.dispose();
      pagePreview.dispose();
    }
  });
});
