import { afterEach, beforeAll, expect, it } from "vitest";
import { For } from "solid-js";
import { render } from "solid-js/web";
import { endEdit, editingId } from "../editorController";
import { initParser } from "../render/parse";
import { pageByName, resetStore } from "../document";
import { loadSingle } from "../document/workingSet";
import type { BlockDto, PageDto } from "../types";
import { Block } from "./Block";

let seq = 0;
beforeAll(async () => { await initParser(); });
afterEach(() => {
  endEdit("page-navigation");
  resetStore();
  document.body.replaceChildren();
});

function mount(raw: string) {
  const block: BlockDto = { id: `details-${++seq}`, raw, collapsed: false, children: [] };
  const page: PageDto = { name: `Details ${seq}`, kind: "page", title: `Details ${seq}`, pre_block: null, blocks: [block] };
  loadSingle(page);
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => (
    <For each={pageByName(page.name)?.roots ?? []}>{(id) => <Block id={id} />}</For>
  ), root);
  return { root, dispose, id: block.id, raw };
}

function press(target: Element): void {
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
}

it("edits a raw-HTML details block from its body while summary clicks keep toggling", () => {
  const { root, dispose, id } = mount("<details>\n<summary>点击展开</summary>\n正文\n</details>");
  try {
    const summary = root.querySelector<HTMLElement>(".raw-html summary")!;
    const details = root.querySelector<HTMLElement>(".raw-html details")!;
    press(summary);
    expect(editingId()).toBeNull();
    press(details);
    expect(editingId()).toBe(id);
  } finally {
    dispose();
  }
});

it("double-clicking a raw-HTML summary opens its editor even when no body is visible", () => {
  const { root, dispose, id } = mount("<details><summary>Only title</summary></details>");
  try {
    const summary = root.querySelector<HTMLElement>(".raw-html summary")!;
    summary.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, button: 0 }));
    expect(editingId()).toBe(id);
  } finally {
    dispose();
  }
});
