import { afterEach, beforeAll, expect, it } from "vitest";
import { render } from "solid-js/web";
import { BlockCompareDialog } from "./BlockCompareDialog";
import { initParser } from "../render/parse";
import { doc, setDoc } from "../document/model";
import { resetStore, setRaw, undo } from "../document";
import { blockCompareTarget, closeBlockCompare, openBlockCompare } from "../blockCompareState";
import { clearTransientLayersForTest } from "../transientLayers";

beforeAll(async () => {
  await initParser();
});

afterEach(() => {
  closeBlockCompare();
  clearTransientLayersForTest();
  resetStore();
  document.body.innerHTML = "";
});

const page = (name: string, roots: string[], readOnly = false) => ({
  name,
  kind: "page" as const,
  title: name,
  preBlock: null,
  roots,
  format: "md" as const,
  readOnly,
  guide: false,
});

function load() {
  setDoc({
    byId: {
      a: { id: "a", raw: "Alpha\nsame line\nid:: keep-a", collapsed: false, parent: null, page: "P", children: [] },
      b: { id: "b", raw: "Alpha\nsame line\nid:: keep-b", collapsed: false, parent: null, page: "P", children: [] },
      p1: { id: "p1", raw: "Parent\nid:: keep-p1", collapsed: false, parent: null, page: "P", children: ["c1", "c2"] },
      c1: { id: "c1", raw: "Child one", collapsed: false, parent: "p1", page: "P", children: [] },
      c2: { id: "c2", raw: "Child two\nid:: keep-c2", collapsed: false, parent: "p1", page: "P", children: ["g1"] },
      g1: { id: "g1", raw: "Grandchild", collapsed: false, parent: "c2", page: "P", children: [] },
      p2: { id: "p2", raw: "Parent", collapsed: false, parent: null, page: "P", children: ["d1", "d2"] },
      d1: { id: "d1", raw: "Child changed", collapsed: false, parent: "p2", page: "P", children: [] },
      d2: { id: "d2", raw: "Child two", collapsed: false, parent: "p2", page: "P", children: ["g2"] },
      g2: { id: "g2", raw: "Grandchild", collapsed: false, parent: "d2", page: "P", children: [] },
      ro: { id: "ro", raw: "Read only body", collapsed: false, parent: null, page: "R", children: [] },
    },
    pages: [page("P", ["a", "b", "p1", "p2"]), page("R", ["ro"], true)],
    feed: ["P", "R"],
    loaded: true,
  });
}

function blockEditor(host: ParentNode, id: string): HTMLTextAreaElement {
  return host.querySelector<HTMLTextAreaElement>(`[data-block-compare-block-editor="${id}"]`)!;
}

function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <BlockCompareDialog />, host);
  return { host, dispose };
}

function edit(textarea: HTMLTextAreaElement, value: string) {
  textarea.value = value;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function button(host: ParentNode, label: string): HTMLButtonElement {
  return [...host.querySelectorAll<HTMLButtonElement>("button")]
    .find((candidate) => candidate.textContent?.trim() === label)!;
}

it("shows the visible block text, updates the line diff while editing, and saves both blocks with properties preserved", () => {
  load();
  openBlockCompare("a", "b");
  const { host, dispose } = mount();
  try {
    const left = blockEditor(host, "a");
    const right = blockEditor(host, "b");
    expect(host.querySelector("[data-block-compare-editor='left']")).not.toBeNull();
    expect(host.querySelector("[data-block-compare-editor='right']")).not.toBeNull();
    expect(left.value).toBe("Alpha\nsame line");
    expect(right.value).toBe("Alpha\nsame line");
    expect(host.querySelector("[data-diff-kind]")).toBeNull();
    expect(host.textContent).toContain("No differences between these two blocks.");
    expect(button(host, "Save changes").disabled).toBe(true);

    edit(right, "Alpha\nchanged line");
    expect(host.querySelectorAll("[data-diff-kind='removed']")).toHaveLength(1);
    expect(host.querySelector("[data-diff-kind='removed']")?.textContent).toContain("same line");
    expect(host.querySelectorAll("[data-diff-kind='added']")).toHaveLength(1);
    expect(host.querySelector("[data-diff-kind='added']")?.textContent).toContain("changed line");
    expect(host.textContent).toContain("+1");
    expect(host.textContent).toContain("-1");
    expect(button(host, "Save changes").disabled).toBe(false);

    edit(left, "Alpha\nupdated left");
    button(host, "Save changes").click();
    expect(doc.byId.a.raw).toBe("Alpha\nupdated left\nid:: keep-a");
    expect(doc.byId.b.raw).toBe("Alpha\nchanged line\nid:: keep-b");
    expect(blockCompareTarget()).toBeNull();
    undo();
    expect(doc.byId.a.raw).toBe("Alpha\nsame line\nid:: keep-a");
    expect(doc.byId.b.raw).toBe("Alpha\nsame line\nid:: keep-b");
  } finally {
    dispose();
  }
});

it("filters the diff to changed lines and resets drafts", () => {
  load();
  openBlockCompare("a", "b");
  const { host, dispose } = mount();
  try {
    const right = blockEditor(host, "b");
    edit(right, "Alpha\nsame line\nnew tail");
    expect(host.querySelectorAll("[data-diff-kind='same']")).toHaveLength(2);
    const only = button(host, "Only differences");
    only.click();
    expect(host.querySelectorAll("[data-diff-kind='same']")).toHaveLength(0);
    expect(host.querySelectorAll("[data-diff-kind='added']")).toHaveLength(1);

    button(host, "Reset").click();
    expect(right.value).toBe("Alpha\nsame line");
    expect(host.querySelector("[data-diff-kind]")).toBeNull();
  } finally {
    dispose();
  }
});

it("keeps a read-only block uneditable while allowing the other side to be saved", () => {
  load();
  openBlockCompare("a", "ro");
  const { host, dispose } = mount();
  try {
    const left = blockEditor(host, "a");
    const right = blockEditor(host, "ro");
    expect(left.readOnly).toBe(false);
    expect(right.readOnly).toBe(true);
    expect(host.textContent).toContain("This block's page is read-only");
    edit(left, "Changed left");
    expect(button(host, "Save changes").disabled).toBe(false);
    button(host, "Save changes").click();
    expect(doc.byId.a.raw).toBe("Changed left\nid:: keep-a");
    expect(doc.byId.ro.raw).toBe("Read only body");
  } finally {
    dispose();
  }
});

it("reports a block that disappeared while the dialog was open", () => {
  load();
  openBlockCompare("a", "gone");
  const { host, dispose } = mount();
  try {
    expect(host.textContent).toContain("This block no longer exists.");
    expect(host.querySelector('[data-block-compare-editor="right"]')).toBeNull();
    expect(button(host, "Save changes").disabled).toBe(true);
  } finally {
    dispose();
  }
});

it("includes every descendant block in the comparison, diff, and save", () => {
  load();
  openBlockCompare("p1", "p2");
  const { host, dispose } = mount();
  try {
    for (const id of ["p1", "c1", "c2", "g1", "p2", "d1", "d2", "g2"]) {
      expect(blockEditor(host, id)).toBeTruthy();
    }
    expect(blockEditor(host, "c1").value).toBe("Child one");
    expect(blockEditor(host, "c2").value).toBe("Child two");
    expect(blockEditor(host, "g1").value).toBe("Grandchild");
    expect(host.querySelectorAll('[data-block-compare-side="left"] [data-block-compare-block]')).toHaveLength(4);
    expect(host.querySelectorAll('[data-block-compare-side="right"] [data-block-compare-block]')).toHaveLength(4);
    expect(host.querySelector('[data-block-compare-block="g1"]')?.getAttribute("data-block-compare-depth")).toBe("2");
    expect(host.querySelectorAll('[data-block-compare-side="left"] .block-compare-count')[0]?.textContent).toContain("3");

    expect(host.querySelector("[data-diff-kind='removed']")?.textContent).toContain("Child one");
    expect(host.querySelector("[data-diff-kind='added']")?.textContent).toContain("Child changed");
    expect(button(host, "Save changes").disabled).toBe(true);

    edit(blockEditor(host, "c2"), "Child two updated");
    edit(blockEditor(host, "d2"), "Child two\nnew descendant note");
    button(host, "Save changes").click();

    expect(doc.byId.c2.raw).toBe("Child two updated\nid:: keep-c2");
    expect(doc.byId.d2.raw).toBe("Child two\nnew descendant note");
    expect(doc.byId.p1.raw).toBe("Parent\nid:: keep-p1");
    expect(doc.byId.p2.raw).toBe("Parent");
    expect(doc.byId.c1.raw).toBe("Child one");
    expect(doc.byId.g1.raw).toBe("Grandchild");
    expect(blockCompareTarget()).toBeNull();
    undo();
    expect(doc.byId.c2.raw).toBe("Child two\nid:: keep-c2");
    expect(doc.byId.d2.raw).toBe("Child two");
  } finally {
    dispose();
  }
});

it("refuses to save when a descendant changed elsewhere while the dialog was open", () => {
  load();
  openBlockCompare("p1", "p2");
  const { host, dispose } = mount();
  try {
    edit(blockEditor(host, "c2"), "Child two updated");
    setRaw("g1", "Changed elsewhere");
    button(host, "Save changes").click();
    expect(doc.byId.c2.raw).toBe("Child two\nid:: keep-c2");
    expect(doc.byId.g1.raw).toBe("Changed elsewhere");
    expect(blockCompareTarget()).not.toBeNull();
  } finally {
    dispose();
  }
});

it("skips blank descendant rows but still compares their children", () => {
  const blank = { id: "bl", raw: "   ", collapsed: false, parent: "p1", page: "P", children: ["deep"] };
  const deep = { id: "deep", raw: "Deep content", collapsed: false, parent: "bl", page: "P", children: [] };
  setDoc({
    byId: {
      p1: { id: "p1", raw: "Parent", collapsed: false, parent: null, page: "P", children: ["bl"] },
      bl: blank,
      deep,
      p2: { id: "p2", raw: "Parent", collapsed: false, parent: null, page: "P", children: ["other"] },
      other: { id: "other", raw: "Deep content", collapsed: false, parent: "p2", page: "P", children: [] },
    },
    pages: [page("P", ["p1", "p2"])],
    feed: ["P"],
    loaded: true,
  });
  openBlockCompare("p1", "p2");
  const { host, dispose } = mount();
  try {
    expect(host.querySelector('[data-block-compare-block="bl"]')).toBeNull();
    expect(blockEditor(host, "deep").value).toBe("Deep content");
    expect(host.querySelector('[data-block-compare-block="deep"]')?.getAttribute("data-block-compare-depth")).toBe("1");
    expect(host.querySelector("[data-diff-kind]")).toBeNull();
  } finally {
    dispose();
  }
});