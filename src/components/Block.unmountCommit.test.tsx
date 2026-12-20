// Closing a panel (a sidebar item, the left rail) unmounts the editors it
// holds. A real exit commits what the editor shows, so the commit must not
// change bytes when nothing was typed — otherwise merely toggling the layout
// marks the page dirty.
import { afterEach, beforeAll, expect, it } from "vitest";
import { render } from "solid-js/web";
import { endEdit, startEditing } from "../editorController";
import { initParser } from "../render/parse";
import { resetStore } from "../document";
import { doc } from "../document/model";
import { loadSingle } from "../document/workingSet";
import { Block } from "./Block";

beforeAll(async () => {
  await initParser();
});

afterEach(() => {
  endEdit("page-navigation");
  resetStore();
  document.body.innerHTML = "";
});

function mount(raw: string): () => void {
  loadSingle({ name: "Doc", title: "Doc", kind: "page", pre_block: null,
    blocks: [{ id: "b", raw, collapsed: false, children: [] }] });
  startEditing("b", 0);
  const root = document.createElement("div");
  document.body.append(root);
  return render(() => <Block id="b" />, root);
}

it.each([
  ["a plain block", "hello world"],
  ["a code block", "```js\nconst a = 1;\n```"],
  ["a block with a hidden property", "hello\ncollapsed:: true"],
  ["an empty block", ""],
])("unmounting an untouched editor keeps %s byte for byte", (_name, raw) => {
  const dispose = mount(raw);
  dispose();
  expect(doc.byId.b.raw).toBe(raw);
});
