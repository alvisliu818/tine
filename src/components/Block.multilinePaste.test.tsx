import { maybeEditorIn, type EditorDriver } from "../tests/editorDriver";
import { afterEach, beforeAll, describe, expect, it, vi, type Mock } from "vitest";
import { resetPasteSettingsForTests } from "../pasteSettings";
import { backend } from "../backend";
import { closeSimilarOverview, similarOverviewOpen } from "../similarOverviewState";
import { For, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { initParser } from "../render/parse";
import { pageByName, resetStore, undo } from "../document";
import { loadSingle } from "../document/workingSet";
import { doc } from "../document/model";
import { editingId, startEditing } from "../editorController";
import type { BlockDto, PageDto } from "../types";
import { Block } from "./Block";
import { toasts, setToasts } from "../toasts";

beforeAll(() => initParser());
afterEach(() => { resetPasteSettingsForTests({ autoEmbedVideoLinks: true, pasteEntersEdit: false }); resetStore(); setToasts([]); document.body.innerHTML = ""; });

function mount(node: () => JSX.Element) {
  const root = document.createElement("div");
  document.body.appendChild(root);
  return { root, dispose: render(node, root) };
}

function paste(textarea: EditorDriver, text: string, html = ""): Event {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      files: [],
      items: [],
      types: html ? ["text/plain", "text/html"] : ["text/plain"],
      getData: (type: string) => type === "text/html" ? html : text,
    },
  });
  textarea.paste(event);
  return event;
}

function keydown(textarea: EditorDriver, init: KeyboardEventInit) {
  textarea.keydown(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
}

describe("multiline paste into editor-visible empty blocks", () => {
  it.each(["md", "org"] as const)("GH #759: inserts a copied HTML link at the caret in %s", async (format) => {
    const block: BlockDto = { id: "75900000-1111-4111-8111-111111111111", raw: "before after", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", format, pre_block: null, blocks: [block] });
    startEditing(block.id, 7);
    const { root, dispose } = mount(() => <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>);
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      textarea.select(7, 7);
      const event = paste(textarea, "Example page", '<html><head></head><body><a href="https://example.com/page">Example page</a></body></html>');
      await Promise.resolve();
      const link = format === "org" ? "[[https://example.com/page][Example page]]" : "[Example page](https://example.com/page)";
      expect(event.defaultPrevented).toBe(true);
      expect(pageByName("Paste")!.roots).toEqual([block.id]);
      expect(doc.byId[block.id].raw).toBe(`before ${link}after`);
      expect(textarea.value()).toBe(`before ${link}after`);
      expect(textarea.selection()[0]).toBe(7 + link.length);
    } finally { dispose(); }
  });

  it.each(["md", "org"] as const)("review pastes siblings beside a clock-only block (%s)", format => {
    const raw = ":LOGBOOK:\nCLOCK: [2026-10-21 Wed 08:54:45]\n:END:";
    const block: BlockDto = { id: "clock-only", raw, collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block], format });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => <For each={pageByName("Paste")?.roots ?? []}>{id => <Block id={id} />}</For>);
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      expect(textarea.value()).toBe("");
      paste(textarea, format === "org" ? "* first\n* second" : "- first\n- second");
      expect(pageByName("Paste")!.roots.map(id => doc.byId[id].raw)).toEqual([raw, "first", "second"]);
    } finally { dispose(); }
  });
  it("checks a pasted consecutive block sequence for duplicate documents", async () => {
    const block: BlockDto = { id: "44444444-4444-4444-8444-444444444444", raw: "", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const check = vi.spyOn(backend(), "similarBlockSequence" as never) as unknown as Mock;
    check.mockResolvedValue([{
      name: "Existing",
      kind: "page",
      matched_blocks: 2,
      matched_chars: 30,
      score: 1,
    }]);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      paste(
        maybeEditorIn(root) as EditorDriver,
        "- Release checklist first step verifies workspace sync\n- Release checklist second step validates file hashes",
      );
      await vi.waitFor(() => expect(toasts().some((toast) =>
        toast.message.includes("Duplicate document found")
      )).toBe(true));
      expect(check).toHaveBeenCalledWith([
        "Release checklist first step verifies workspace sync",
        "Release checklist second step validates file hashes",
      ], "Paste");
      const warning = toasts().find((toast) => toast.message.includes("Duplicate document found"))!;
      expect(warning.kind).toBe("warn");
      expect(warning.sticky).toBe(true);
      expect(warning.action).toBeDefined();
      warning.action!.run();
      expect(similarOverviewOpen()).toBe(true);
      closeSimilarOverview();
    } finally {
      dispose();
    }
  });

  it("I-22: refuses pasted outlines deeper than the UI render limit", () => {
    const block: BlockDto = { id: "aaaa1111-1111-4111-8111-111111111111", raw: "", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const outline = Array.from({ length: 513 }, (_, depth) => `${"\t".repeat(depth)}- item ${depth}`).join("\n");
      const event = paste(maybeEditorIn(root) as EditorDriver, outline);
      expect(event.defaultPrevented).toBe(true);
      expect(toasts().some((toast) => toast.message.includes("too deep")),
        "I-22: deep paste must report refusal; exemplar 513-level outline").toBe(true);
      expect(pageByName("Paste")!.roots, "I-22: deep paste must refuse before insertion; exemplar 513-level outline")
        .toEqual([block.id]);
    } finally {
      dispose();
    }
  });
  it("retains a 128-level pasted outline", () => {
    const block: BlockDto = { id: "aaaa2222-2222-4222-8222-222222222222", raw: "", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      paste(maybeEditorIn(root) as EditorDriver,
        Array.from({ length: 128 }, (_, depth) => `${"\t".repeat(depth)}- item ${depth}`).join("\n"));
      let current = pageByName("Paste")!.roots[0];
      for (let depth = 0; depth < 128; depth++) {
        expect(doc.byId[current].raw).toContain(`item ${depth}`);
        if (depth < 127) current = doc.byId[current].children[0];
      }
      expect(toasts().some((toast) => toast.message.includes("too deep"))).toBe(false);
    } finally {
      dispose();
    }
  });
  it("replaces an id-only host instead of leaving a ghost blank bullet", () => {
    const block: BlockDto = {
      id: "11111111-1111-4111-8111-111111111111",
      raw: "id:: 11111111-1111-4111-8111-111111111111",
      collapsed: false,
      children: [],
    };
    const page: PageDto = { name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] };
    loadSingle(page);
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      expect(textarea.value()).toBe("");
      paste(textarea, "- first\n- second");
      expect(pageByName("Paste")!.roots).toHaveLength(2);
      expect(pageByName("Paste")!.roots[0]).toBe(block.id);
      expect(doc.byId[block.id].raw).toBe("first\nid:: 11111111-1111-4111-8111-111111111111");
      expect(doc.byId[pageByName("Paste")!.roots[1]].raw).toBe("second");
    } finally {
      dispose();
    }
  });

  it("keeps Ctrl+Shift+V multiline plain text inside the current block", () => {
    const block: BlockDto = {
      id: "22222222-2222-4222-8222-222222222222",
      raw: "before after",
      collapsed: false,
      children: [],
    };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 7);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      textarea.select(7, 7);
      keydown(textarea, { key: "v", code: "KeyV", ctrlKey: true, shiftKey: true });
      const event = paste(textarea, "first\nsecond");

      expect(event.defaultPrevented).toBe(true);
      expect(pageByName("Paste")!.roots).toEqual([block.id]);
      expect(doc.byId[block.id].raw).toBe("before first\nsecondafter");
    } finally {
      dispose();
    }
  });

  it("does not leak an aborted Ctrl+Shift+V gesture into a later paste", () => {
    const block: BlockDto = { id: "33333333-3333-4333-8333-333333333333", raw: "", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      keydown(textarea, { key: "v", code: "KeyV", ctrlKey: true, shiftKey: true });
      textarea.keyup(new KeyboardEvent("keyup", { key: "v", code: "KeyV", bubbles: true }));
      paste(textarea, "first\nsecond");
      expect(pageByName("Paste")!.roots).toEqual([block.id]);
      expect(doc.byId[block.id].raw).toBe("first\nsecond");
    } finally {
      dispose();
    }
  });

  it("keeps plain prose with single newlines inside the current selection", async () => {
    const block: BlockDto = {
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      raw: "πrefix SELECT suffix🧪",
      collapsed: false,
      children: [],
    };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      const start = textarea.value().indexOf("SELECT");
      textarea.select(start, start + "SELECT".length);
      const plain = "line1\nline2\nline3";
      const event = paste(textarea, plain);
      await Promise.resolve();

      expect(event.defaultPrevented).toBe(true);
      expect(pageByName("Paste")!.roots).toEqual([block.id]);
      expect(doc.byId[block.id].raw).toBe(`πrefix ${plain} suffix🧪`);
      expect([textarea.selection()[0], textarea.selection()[1]]).toEqual([
        start + plain.length,
        start + plain.length,
      ]);
    } finally {
      dispose();
    }
  });

  it("turns blank-line-separated plain paragraphs into trimmed blocks", () => {
    const block: BlockDto = { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", raw: "", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      paste(maybeEditorIn(root) as EditorDriver, "  a\n\nb\n\n\n c  ");
      expect(pageByName("Paste")!.roots.map((id) => doc.byId[id].raw)).toEqual(["a", "b", "c"]);
    } finally {
      dispose();
    }
  });

  it("pastes blank-line-separated Chinese paragraphs with wrapped lines", () => {
    const block: BlockDto = { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", raw: "", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const text = "职责通道\n\n4个字段3个阶段给\n\n业务高频的\n不是业务高频的\n\n她的责任\n\n4个点\n\n最痛的时候跑";
      paste(maybeEditorIn(root) as EditorDriver, text);
      expect(pageByName("Paste")!.roots.map((id) => doc.byId[id].raw)).toEqual([
        "职责通道",
        "4个字段3个阶段给",
        "业务高频的\n不是业务高频的",
        "她的责任",
        "4个点",
        "最痛的时候跑",
      ]);
    } finally {
      dispose();
    }
  });

  it("opens a wrapped block whose raw text uses CRLF without recursing", () => {
    const block: BlockDto = { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", raw: "业务高频的\r\n不是业务高频的", collapsed: false, children: [] };
    loadSingle({ name: "CRLF", kind: "page", title: "CRLF", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => <For each={pageByName("CRLF")?.roots ?? []}>{(id) => <Block id={id} />}</For>);
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      expect(textarea.value()).toBe("业务高频的\n不是业务高频的");
    } finally { dispose(); }
  });

  it("pastes CRLF blank-line-separated Chinese paragraphs without crashing", () => {
    const block: BlockDto = { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", raw: "", collapsed: false, children: [] };
    loadSingle({ name: "CRLF Paste", kind: "page", title: "CRLF Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("CRLF Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const text = "职责通道\r\n\r\n4个字段3个阶段给\r\n\r\n业务高频的\r\n不是业务高频的\r\n\r\n她的责任\r\n\r\n4个点\r\n\r\n最痛的时候跑";
      paste(maybeEditorIn(root) as EditorDriver, text);
      expect(pageByName("CRLF Paste")!.roots.map((id) => doc.byId[id].raw)).toEqual([
        "职责通道",
        "4个字段3个阶段给",
        "业务高频的\n不是业务高频的",
        "她的责任",
        "4个点",
        "最痛的时候跑",
      ]);
    } finally {
      dispose();
    }
  });

  it("keeps blank-line-separated LaTeX literal inside a display-math block", async () => {
    const block: BlockDto = {
      id: "abababab-abab-4bab-8bab-abababababab",
      raw: "$$\n\n$$",
      collapsed: false,
      children: [],
    };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 3);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      textarea.select(3, 3);
      const latex = "\\begin{align}\n\n\\end{align}";
      const event = paste(textarea, latex);
      await Promise.resolve();

      expect(event.defaultPrevented).toBe(true);
      expect(pageByName("Paste")!.roots).toEqual([block.id]);
      expect(doc.byId[block.id].raw).toBe(`$$\n${latex}\n$$`);
      expect([textarea.selection()[0], textarea.selection()[1]]).toEqual([
        3 + latex.length,
        3 + latex.length,
      ]);
    } finally {
      dispose();
    }
  });

  it("replaces a selection with multiline LaTeX without splitting display math", () => {
    const block: BlockDto = {
      id: "bcbcbcbc-bcbc-4cbc-8cbc-bcbcbcbcbcbc",
      raw: "$$\nREPLACE\n$$",
      collapsed: false,
      children: [],
    };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 3);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      textarea.select(3, 10);
      const latex = "\\begin{align}\n\n\\end{align}";
      paste(textarea, latex);

      expect(pageByName("Paste")!.roots).toEqual([block.id]);
      expect(doc.byId[block.id].raw).toBe(`$$\n${latex}\n$$`);
    } finally {
      dispose();
    }
  });

  it("keeps indented unbulleted lines literal inside the current block", () => {
    const block: BlockDto = { id: "ffffffff-ffff-4fff-8fff-ffffffffffff", raw: "before after", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 7);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      textarea.select(7, 7);
      paste(textarea, "  indented\n    deeper");
      expect(pageByName("Paste")!.roots).toEqual([block.id]);
      expect(doc.byId[block.id].raw).toBe("before   indented\n    deeperafter");
    } finally {
      dispose();
    }
  });

  it("parses Markdown ATX headings as nested outline blocks", () => {
    resetPasteSettingsForTests({ pasteEntersEdit: true });
    const block: BlockDto = { id: "12121212-1212-4212-8212-121212121212", raw: "", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      paste(maybeEditorIn(root) as EditorDriver, "# heading\nbody");
      const roots = pageByName("Paste")!.roots;
      expect(roots.map((id) => doc.byId[id].raw)).toEqual(["# heading"]);
      expect(doc.byId[roots[0]].children.map((id) => doc.byId[id].raw)).toEqual(["body"]);
      expect(editingId(), "caret follows the last pasted block, not the heading that owns it").toBe(doc.byId[roots[0]].children[0]);
    } finally {
      dispose();
    }
  });

  it("focuses the last pasted block when the final heading parents nested content", () => {
    resetPasteSettingsForTests({ pasteEntersEdit: true });
    const block: BlockDto = { id: "16161616-1616-4616-8616-161616161616", raw: "", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      paste(maybeEditorIn(root) as EditorDriver, [
        "## 以后如何避免再次下载",
        "- 保持配置不变。",
        "- 如果必须保留 cu128：",
        "  ```toml",
        "  [project]",
        "  ```",
      ].join("\n"));
      const rootId = pageByName("Paste")!.roots[0];
      const bullets = doc.byId[rootId].children;
      const code = doc.byId[bullets.at(-1)!].children[0];
      expect(doc.byId[rootId].raw).toBe("## 以后如何避免再次下载");
      expect(doc.byId[code].raw).toContain("[project]");
      expect(editingId()).toBe(code);
    } finally {
      dispose();
    }
  });

  it("leaves a pasted outline in reading mode by default instead of focusing its last leaf", () => {
    const block: BlockDto = { id: "17171717-1717-4717-8717-171717171717", raw: "", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      paste(maybeEditorIn(root) as EditorDriver, [
        "## 以后如何避免再次下载",
        "- 保持配置不变。",
        "- 如果必须保留 cu128：",
        "  ```toml",
        "  [project]",
        "  ```",
      ].join("\n"));
      const rootId = pageByName("Paste")!.roots[0];
      const bullets = doc.byId[rootId].children;
      const code = doc.byId[bullets.at(-1)!].children[0];
      expect(doc.byId[rootId].raw).toBe("## 以后如何避免再次下载");
      expect(doc.byId[code].raw).toContain("[project]");
      expect(editingId()).toBeNull();
      expect(root.querySelector("[data-block-editor], textarea.block-editor")).toBeNull();
    } finally {
      dispose();
    }
  });

  it("turns numbered Markdown lines into ordered outline blocks", () => {
    const block: BlockDto = { id: "13131313-1313-4313-8313-131313131313", raw: "", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      paste(maybeEditorIn(root) as EditorDriver, "1. first\n2. second");
      const roots = pageByName("Paste")!.roots;
      expect(roots.map((id) => doc.byId[id].raw)).toEqual([
        "first\nlogseq.order-list-type:: number",
        "second\nlogseq.order-list-type:: number",
      ]);
      expect(doc.byId[roots[0]].children).toEqual([]);
    } finally {
      dispose();
    }
  });

  it("uses Org star detection while keeping Org prose literal", () => {
    const headingBlock: BlockDto = { id: "14141414-1414-4414-8414-141414141414", raw: "", collapsed: false, children: [] };
    loadSingle({
      name: "Org Paste",
      kind: "page",
      title: "Org Paste",
      pre_block: null,
      format: "org",
      blocks: [headingBlock],
    });
    startEditing(headingBlock.id, 0);
    const first = mount(() => (
      <For each={pageByName("Org Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      paste(maybeEditorIn(first.root) as EditorDriver, "* first\n* second");
      expect(pageByName("Org Paste")!.roots.map((id) => doc.byId[id].raw)).toEqual(["first", "second"]);
    } finally {
      first.dispose();
    }

    resetStore();
    document.body.innerHTML = "";
    const proseBlock: BlockDto = { id: "15151515-1515-4515-8515-151515151515", raw: "", collapsed: false, children: [] };
    loadSingle({
      name: "Org Prose",
      kind: "page",
      title: "Org Prose",
      pre_block: null,
      format: "org",
      blocks: [proseBlock],
    });
    startEditing(proseBlock.id, 0);
    const second = mount(() => (
      <For each={pageByName("Org Prose")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const prose = "line one\nline two";
      paste(maybeEditorIn(second.root) as EditorDriver, prose);
      expect(pageByName("Org Prose")!.roots).toEqual([proseBlock.id]);
      expect(doc.byId[proseBlock.id].raw).toBe(prose);
    } finally {
      second.dispose();
    }
  });

  it("atomically replaces an empty block with a structured HTML outline", () => {
    const block: BlockDto = { id: "44444444-4444-4444-8444-444444444444", raw: "", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      paste(textarea, "Parent\nChild\nSibling", "<ul><li>Parent<ul><li>Child</li></ul></li><li>Sibling</li></ul>");
      const roots = pageByName("Paste")!.roots;
      expect(roots).toHaveLength(2);
      expect(doc.byId[roots[0]].raw).toBe("Parent");
      expect(doc.byId[doc.byId[roots[0]].children[0]].raw).toBe("Child");
      expect(doc.byId[roots[1]].raw).toBe("Sibling");

      undo();
      expect(pageByName("Paste")!.roots).toEqual([block.id]);
      expect(doc.byId[block.id].raw).toBe("");
    } finally {
      dispose();
    }
  });

  it("keeps a Markdown table source in one block", () => {
    const block: BlockDto = { id: "55555555-5555-4555-8555-555555555555", raw: "", collapsed: false, children: [] };
    const table = "| Name | Value |\n| --- | ---: |\n| Alpha | 1 |";
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      paste(maybeEditorIn(root) as EditorDriver, table);
      const roots = pageByName("Paste")!.roots;
      expect(roots).toHaveLength(1);
      expect(doc.byId[roots[0]].raw).toBe(table);
    } finally {
      dispose();
    }
  });

  it("uses plain text when Ctrl+Shift+V accompanies structured HTML", () => {
    const block: BlockDto = { id: "66666666-6666-4666-8666-666666666666", raw: "before", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 6);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      textarea.select(6, 6);
      keydown(textarea, { key: "v", code: "KeyV", ctrlKey: true, shiftKey: true });
      paste(textarea, "\nParent\nChild", "<ul><li>Parent<ul><li>Child</li></ul></li></ul>");
      expect(pageByName("Paste")!.roots).toEqual([block.id]);
      expect(doc.byId[block.id].raw).toBe("before\nParent\nChild");
    } finally {
      dispose();
    }
  });

  it("raw-pastes single-line rich clipboard text byte-for-byte over a selection", async () => {
    const block: BlockDto = {
      id: "77777777-7777-4777-8777-777777777777",
      raw: "πrefix SELECT suffix🧪",
      collapsed: false,
      children: [],
    };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      const start = textarea.value().indexOf("SELECT");
      textarea.select(start, start + "SELECT".length);
      keydown(textarea, { key: "v", code: "KeyV", ctrlKey: true, shiftKey: true });
      const plain = "literal [plain](https://plain.test)";
      const event = paste(textarea, plain, "<ul><li>HTML</li><li>Outline</li></ul>");
      await Promise.resolve();

      expect(event.defaultPrevented).toBe(true);
      expect(pageByName("Paste")!.roots).toEqual([block.id]);
      expect(doc.byId[block.id].raw).toBe(`πrefix ${plain} suffix🧪`);
      expect([textarea.selection()[0], textarea.selection()[1]]).toEqual([
        start + plain.length,
        start + plain.length,
      ]);
    } finally {
      dispose();
    }
  });

  it("raw-pastes a selected bare URL literally instead of wrapping a link", async () => {
    const block: BlockDto = {
      id: "88888888-8888-4888-8888-888888888888",
      raw: "before selected after",
      collapsed: false,
      children: [],
    };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      const start = textarea.value().indexOf("selected");
      textarea.select(start, start + "selected".length);
      keydown(textarea, { key: "v", code: "KeyV", metaKey: true, shiftKey: true });
      const url = "https://youtu.be/dQw4w9WgXcQ";
      const event = paste(textarea, url);
      await Promise.resolve();

      expect(event.defaultPrevented).toBe(true);
      expect(pageByName("Paste")!.roots).toEqual([block.id]);
      expect(doc.byId[block.id].raw).toBe(`before ${url} after`);
      expect([textarea.selection()[0], textarea.selection()[1]]).toEqual([
        start + url.length,
        start + url.length,
      ]);
    } finally {
      dispose();
    }
  });

  it("claims an empty raw clipboard flavor without deleting the selection", () => {
    const block: BlockDto = {
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      raw: "before selected after",
      collapsed: false,
      children: [],
    };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      const start = textarea.value().indexOf("selected");
      textarea.select(start, start + "selected".length);
      keydown(textarea, { key: "v", code: "KeyV", ctrlKey: true, shiftKey: true });
      const event = paste(textarea, "", "<p>HTML fallback must not run</p>");

      expect(event.defaultPrevented).toBe(true);
      expect(pageByName("Paste")!.roots).toEqual([block.id]);
      expect(doc.byId[block.id].raw).toBe("before selected after");
    } finally {
      dispose();
    }
  });

  it.each([
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://y2u.be/dQw4w9WgXcQ",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    "https://www.loom.com/share/1234-abcd",
    "https://player.vimeo.com/video/123456789",
    "https://www.bilibili.com/video/BV1xx411c7mD",
  ])("normalizes a bare OG video-host URL as {{video URL}}: %s", (url) => {
    const block: BlockDto = {
      id: "99999999-9999-4999-8999-999999999999",
      raw: "before ",
      collapsed: false,
      children: [],
    };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, block.raw.length);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      textarea.select(textarea.value().length, textarea.value().length);
      const event = paste(textarea, url);

      expect(event.defaultPrevented).toBe(true);
      expect(doc.byId[block.id].raw).toBe(`before {{video ${url}}}`);
    } finally {
      dispose();
    }
  });

  it("keeps selected-URL wrapping ahead of video normalization", () => {
    const block: BlockDto = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      raw: "before selected after",
      collapsed: false,
      children: [],
    };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      const start = textarea.value().indexOf("selected");
      textarea.select(start, start + "selected".length);
      const url = "https://youtu.be/dQw4w9WgXcQ";
      const event = paste(textarea, url);

      expect(event.defaultPrevented).toBe(true);
      expect(doc.byId[block.id].raw).toBe(`before [selected](${url}) after`);
    } finally {
      dispose();
    }
  });

  it("leaves a non-video bare URL to the existing native paste path", () => {
    const block: BlockDto = {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      raw: "before ",
      collapsed: false,
      children: [],
    };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, blocks: [block] });
    startEditing(block.id, block.raw.length);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const textarea = maybeEditorIn(root) as EditorDriver;
      textarea.select(textarea.value().length, textarea.value().length);
      const event = paste(textarea, "https://example.com/watch?v=dQw4w9WgXcQ");

      if (textarea.kind === "textarea") {
        // The textarea leaves literal insertion to the browser default action;
        // a synthetic paste has no browser default action in this fixture.
        expect(event.defaultPrevented).toBe(false);
        expect(doc.byId[block.id].raw).toBe("before ");
      } else {
        // CM owns literal insertion too. Preserve the same plain URL, with no
        // video macro or HTML conversion, through its actual paste pipeline.
        expect(event.defaultPrevented).toBe(true);
        expect(doc.byId[block.id].raw).toBe("before https://example.com/watch?v=dQw4w9WgXcQ");
        expect(textarea.value()).toBe(doc.byId[block.id].raw);
      }
    } finally {
      dispose();
    }
  });
});

describe("plain-text paste classification leaves literal source whole (C5 B Block.tsx:1150,2937)", () => {
  function pasteInto(text: string, format: "md" | "org" = "md") {
    const block: BlockDto = { id: "aaaa3333-3333-4333-8333-333333333333", raw: "", collapsed: false, children: [] };
    loadSingle({ name: "Paste", kind: "page", title: "Paste", pre_block: null, format, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("Paste")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      paste(maybeEditorIn(root) as EditorDriver, text);
      return pageByName("Paste")!.roots.map((id) => doc.byId[id].raw);
    } finally { dispose(); }
  }
  it("a bullet-looking line inside a fenced payload does not make the paste an outline", () => {
    const text = "```text\n- not a bullet\n```";
    expect(pasteInto(text)).toEqual([text]);
  });
  it("a blank line inside a fenced payload does not split it into paragraphs", () => {
    const text = "```text\na\n\nb\n```";
    expect(pasteInto(text)).toEqual([text]);
  });
  it("blank lines outside the fence still separate paragraphs", () => {
    expect(pasteInto("one\n\n```text\na\n\nb\n```\n\nthree")).toEqual(["one", "```text\na\n\nb\n```", "three"]);
  });
  it("a real bullet still makes an outline", () => {
    expect(pasteInto("- a\n- b")).toEqual(["a", "b"]);
  });
  it("Org stars outside a source block still make an outline", () => {
    expect(pasteInto("* a\n* b", "org")).toEqual(["a", "b"]);
  });
  it("Org stars inside a source block do not", () => {
    const src = "#+BEGIN_SRC text\n* not a headline\n#+END_SRC";
    expect(pasteInto(src, "org")).toEqual([src]);
  });
  it("keeps a pasted Markdown blockquote in one block", () => {
    const quote = [
      "> **S：**用户问“ORDER_001 的快递到哪了”。",
      ">",
      "> **T：**我需要保证回复里的业务事实都来自工具结果。",
    ].join("\n");
    expect(pasteInto(quote)).toEqual([quote]);
  });
  it("keeps a pasted Logseq outline quote block in one block", () => {
    const raw = "- > **S：**用户问“ORDER_001 的快递到哪了”。\n  >\n  > **T：**我需要保证回复里的业务事实都来自工具结果。";
    expect(pasteInto(raw)).toEqual(["> **S：**用户问“ORDER_001 的快递到哪了”。\n>\n> **T：**我需要保证回复里的业务事实都来自工具结果。"]);
  });
  it("keeps an HTML outline quote block in one block", () => {
    const block: BlockDto = { id: "aaaa4444-3333-4333-8333-333333333333", raw: "", collapsed: false, children: [] };
    loadSingle({ name: "PasteHtml", kind: "page", title: "PasteHtml", pre_block: null, blocks: [block] });
    startEditing(block.id, 0);
    const { root, dispose } = mount(() => (
      <For each={pageByName("PasteHtml")?.roots ?? []}>{(id) => <Block id={id} />}</For>
    ));
    try {
      const html = "<ul><li><blockquote><p><strong>S：</strong>用户问“ORDER_001 的快递到哪了”。</p><p><strong>T：</strong>我需要保证回复里的业务事实都来自工具结果。</p></blockquote></li></ul>";
      paste(maybeEditorIn(root) as EditorDriver, "S：用户问。\nT：我需要。", html);
      expect(pageByName("PasteHtml")!.roots.map((id) => doc.byId[id].raw)).toEqual([
        "> **S：**用户问“ORDER_001 的快递到哪了”。\n>\n> **T：**我需要保证回复里的业务事实都来自工具结果。",
      ]);
    } finally { dispose(); }
  });
});
