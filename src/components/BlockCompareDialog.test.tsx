import { afterEach, beforeAll, expect, it } from "vitest";
import { render } from "solid-js/web";
import { BlockCompareDialog } from "./BlockCompareDialog";
import { initParser } from "../render/parse";
import { doc, setDoc } from "../document/model";
import { resetStore, undo } from "../document";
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
      ro: { id: "ro", raw: "Read only body", collapsed: false, parent: null, page: "R", children: [] },
    },
    pages: [page("P", ["a", "b"]), page("R", ["ro"], true)],
    feed: ["P", "R"],
    loaded: true,
  });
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
    const left = host.querySelector<HTMLTextAreaElement>('[data-block-compare-editor="left"]')!;
    const right = host.querySelector<HTMLTextAreaElement>('[data-block-compare-editor="right"]')!;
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
    const right = host.querySelector<HTMLTextAreaElement>('[data-block-compare-editor="right"]')!;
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
    const left = host.querySelector<HTMLTextAreaElement>('[data-block-compare-editor="left"]')!;
    const right = host.querySelector<HTMLTextAreaElement>('[data-block-compare-editor="right"]')!;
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