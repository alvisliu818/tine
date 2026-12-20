// The CodeMirror editor is the default engine, so Tab's code-indent ownership
// has to live in the command table it dispatches through (`editor/indent`), not
// only in the textarea's handler table. A selection that meets a fenced code
// body indents that code and leaves the fence lines alone; the outline does not
// move.
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { Cm6BlockEditor } from "./Cm6BlockEditor";
import { endEdit, startEditing } from "../editorController";
import { node, resetStore } from "../document";
import { loadSingle } from "../document/workingSet";
import { editorIn } from "../tests/editorDriver";
import { initParser } from "../render/parse";
import { installKeybindings } from "../keybindings";

let dispose: (() => void) | undefined;
let disposeKeys: (() => void) | undefined;

beforeAll(async () => {
  await initParser();
  if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = () => new DOMRect();
});

afterEach(() => {
  disposeKeys?.(); disposeKeys = undefined;
  dispose?.(); dispose = undefined;
  endEdit("page-navigation"); resetStore(); document.body.innerHTML = "";
});

function mount(raw: string) {
  loadSingle({ name: "Code", title: "Code", kind: "page", pre_block: null,
    blocks: [{ id: "code", raw, collapsed: false, children: [] }] });
  startEditing("code", 0, "code-test", "main");
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <Cm6BlockEditor id="code" surface="main" scope={null} />, root);
  disposeKeys = installKeybindings();
  return editorIn(root);
}

it("indents the selected code lines, fence lines included in the selection", async () => {
  const raw = "```js\nconst a = 1;\nconst b = 2;\n```";
  const editor = mount(raw);
  expect(editor.value()).toBe(raw);
  editor.select(0, raw.length);
  const key = editor.keydown({ key: "Tab", code: "Tab" }, { keyCode: 9 });
  expect(key.defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(node("code").raw).toBe("```js\n  const a = 1;\n  const b = 2;\n```"));
  expect(node("code").parent).toBe(null);

  // Shift+Tab removes the same indent, still without nesting the block.
  editor.select(0, editor.value().length);
  editor.keydown({ key: "Tab", code: "Tab", shiftKey: true }, { keyCode: 9 });
  await vi.waitFor(() => expect(node("code").raw).toBe(raw));
  expect(node("code").parent).toBe(null);
});

it("indents only the code lines a selection inside the body touches", async () => {
  const editor = mount("```js\nconst a = 1;\nconst b = 2;\n```");
  const firstLine = editor.value().indexOf("const a");
  editor.select(firstLine, firstLine + 5);
  editor.keydown({ key: "Tab", code: "Tab" }, { keyCode: 9 });
  await vi.waitFor(() => expect(node("code").raw).toBe("```js\n  const a = 1;\nconst b = 2;\n```"));
});
