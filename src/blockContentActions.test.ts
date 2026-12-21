import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  blockPageParts,
  convertBlockToPage,
  splitBlockContent,
  splitBlocks,
  splitPageBlockContents,
} from "./blockContentActions";
import { node as docNode, undo } from "./document";
import { loadSingle, resetStore } from "./document/workingSet";
import { bindTestHost } from "./document/host/wiring.test.support";
import { doc, setDoc } from "./document/model";
import { setToasts, toasts } from "./toasts";

describe("splitBlockContent (pure)", () => {
  it("splits one line per block, trims lines, and drops edge blank lines", () => {
    expect(splitBlockContent("\n  第一行  \n\n  第二行\t\n\n")).toEqual(["第一行", "第二行"]);
  });

  it("keeps a multiline blockquote in one block", () => {
    expect(splitBlockContent("  > 第一行  \n  > 第二行\n>\n> 第三行\ntext")).toEqual([
      "> 第一行\n> 第二行\n>\n> 第三行",
      "text",
    ]);
  });

  it("keeps a fenced code block in one block and preserves its indentation", () => {
    const raw = "```python\n  def f():\n\n    return 1\n```\n\nnext  ";
    expect(splitBlockContent(raw)).toEqual([
      "```python\n  def f():\n\n    return 1\n```",
      "next",
    ]);
  });

  it("keeps tilde fences and unclosed fences as one block", () => {
    expect(splitBlockContent("~~~\na\n\nb\n~~~\nz")).toEqual(["~~~\na\n\nb\n~~~", "z"]);
    expect(splitBlockContent("```\na\nb")).toEqual(["```\na\nb"]);
  });

  it("keeps a complete Markdown table as one block", () => {
    const raw = "  intro  \n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n\n  outro  ";
    expect(splitBlockContent(raw)).toEqual([
      "intro",
      "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |",
      "outro",
    ]);
  });

  it("keeps an Org table with its directives and TBLFM formulas as one block", () => {
    const raw = [
      "before",
      "#+NAME: prices",
      "| Item | Qty |",
      "|------+-----|",
      "| Apple | 2 |",
      "| Banana | 3 |",
      "#+TBLFM: $2=$1",
      "#+TBLFM: $1=3",
      "after",
    ].join("\n");
    expect(splitBlockContent(raw)).toEqual([
      "before",
      "#+NAME: prices\n| Item | Qty |\n|------+-----|\n| Apple | 2 |\n| Banana | 3 |\n#+TBLFM: $2=$1\n#+TBLFM: $1=3",
      "after",
    ]);
  });

  it("keeps tables separated by a blank line as separate blocks", () => {
    expect(splitBlockContent("| A |\n| --- |\n\n| B |\n| --- |")).toEqual([
      "| A |\n| --- |",
      "| B |\n| --- |",
    ]);
  });

  it("keeps an HTML details container as one block and preserves its markup", () => {
    const raw = [
      "  <details>",
      "  <summary>点击展开：工具按业务领域分组</summary>",
      '  <img src="../assets/day08_工具领域分组.jpg" alt="工具按业务领域分组" />',
      "  </details>",
      "",
      "  after  ",
    ].join("\n");
    expect(splitBlockContent(raw)).toEqual([
      "  <details>\n  <summary>点击展开：工具按业务领域分组</summary>\n  <img src=\"../assets/day08_工具领域分组.jpg\" alt=\"工具按业务领域分组\" />\n  </details>",
      "after",
    ]);
  });

  it("keeps nested and unclosed details containers whole", () => {
    expect(
      splitBlockContent("<details>\n<details open>\ninner\n</details>\nouter\n</details>\nnext")
    ).toEqual([
      "<details>\n<details open>\ninner\n</details>\nouter\n</details>",
      "next",
    ]);
    expect(splitBlockContent("<details>\nline\nstill")).toEqual(["<details>\nline\nstill"]);
    expect(splitBlockContent("<details>one line</details>\nnext")).toEqual([
      "<details>one line</details>",
      "next",
    ]);
  });
});

describe("splitBlocks", () => {
  afterEach(() => resetStore());

  it("splits a block into siblings, keeps children on the first chunk, and is one undo", () => {
    loadSingle({
      name: "P", title: "P", kind: "page", format: "md", pre_block: null,
      blocks: [
        { id: "b", raw: "  a  \n\n> q1\n> q2\n\n```\n  x\n```\n  b2  \n", collapsed: false,
          children: [{ id: "c", raw: "child", collapsed: false, children: [] }] },
      ],
    });
    expect(splitBlocks(["b"])).toBe(true);
    const roots = doc.pages[0].roots;
    expect(roots.map((id) => doc.byId[id].raw)).toEqual([
      "a", "> q1\n> q2", "```\n  x\n```", "b2",
    ]);
    expect(doc.byId.b.children).toEqual(["c"]);
    expect(undo()).toBe(true);
    expect(doc.pages[0].roots).toEqual(["b"]);
    expect(doc.byId.b.raw).toBe("  a  \n\n> q1\n> q2\n\n```\n  x\n```\n  b2  \n");
    expect(doc.byId.b.children).toEqual(["c"]);
  });

  it("keeps hidden block properties on the original block", () => {
    const id = "11111111-1111-1111-1111-111111111111";
    loadSingle({
      name: "P", title: "P", kind: "page", format: "md", pre_block: null,
      blocks: [{ id: "b", raw: `a\nb\nid:: ${id}`, collapsed: false, children: [] }],
    });
    expect(splitBlocks(["b"])).toBe(true);
    const roots = doc.pages[0].roots;
    expect(roots).toHaveLength(2);
    expect(doc.byId[roots[1]!]!.raw).toBe("b");
    expect(doc.byId.b.raw).toContain(`id:: ${id}`);
    expect(doc.byId.b.raw.startsWith("a")).toBe(true);
  });
});

describe("splitPageBlockContents", () => {
  afterEach(() => resetStore());

  it("splits every block on the page recursively and skips the page header", () => {
    loadSingle({
      name: "P", title: "P", kind: "page", format: "md", pre_block: null,
      blocks: [
        { id: "h", raw: "page:: value", collapsed: false, children: [] },
        { id: "b1", raw: "a1\na2", collapsed: false, children: [
          { id: "c1", raw: "c1\nc2", collapsed: false, children: [] },
        ] },
        { id: "b2", raw: "> q1\n> q2", collapsed: false, children: [] },
        { id: "b3", raw: "```js\nconst x = 1;\n```", collapsed: false, children: [
          { id: "c2", raw: "deep", collapsed: false, children: [
            { id: "c3", raw: "d1\nd2", collapsed: false, children: [] },
          ] },
        ] },
      ],
    });
    setDoc("byId", "h", "originatedFromPageHeader", true);
    expect(splitPageBlockContents("P")).toBe(true);
    expect(doc.byId.h!.raw).toBe("page:: value");
    expect(doc.pages[0]!.roots.map((id) => doc.byId[id]!.raw)).toEqual([
      "page:: value", "a1", "a2", "> q1\n> q2", "```js\nconst x = 1;\n```",
    ]);
    expect(doc.byId.b1!.children.map((id) => doc.byId[id]!.raw)).toEqual(["c1", "c2"]);
    expect(doc.byId.b3!.children.map((id) => doc.byId[id]!.raw)).toEqual(["deep"]);
    const c2 = doc.byId.b3!.children[0]!;
    expect(doc.byId[c2]!.children.map((id) => doc.byId[id]!.raw)).toEqual(["d1", "d2"]);
  });
});

describe("blockPageParts (pure)", () => {
  it("uses the first visible line as the title and keeps the rest as body", () => {
    expect(blockPageParts("Title\n\n  body  \nsecond", "md")).toEqual({ title: "Title", body: "  body  \nsecond", hidden: "", trailing: "" });
  });

  it("strips a Markdown heading marker from the title", () => {
    expect(blockPageParts("### 工具模板\n内容", "md")).toEqual({ title: "工具模板", body: "内容", hidden: "", trailing: "" });
  });

  it("keeps properties and planning lines out of the body", () => {
    const raw = "Title\nbody line\nfoo:: bar\nSCHEDULED: <2026-07-06 Mon>";
    expect(blockPageParts(raw, "md")).toEqual({
      title: "Title",
      body: "body line",
      hidden: "foo:: bar",
      trailing: "SCHEDULED: <2026-07-06 Mon>",
    });
  });

  it("returns null for an empty or properties-only block", () => {
    expect(blockPageParts("   \n\n", "md")).toBeNull();
    expect(blockPageParts("id:: 11111111-1111-1111-1111-111111111111", "md")).toBeNull();
  });
});

describe("convertBlockToPage", () => {
  let host: Awaited<ReturnType<typeof bindTestHost>>;
  beforeEach(async () => {
    resetStore();
    setToasts([]);
    host = await bindTestHost();
  });
  afterEach(() => {
    resetStore();
    vi.restoreAllMocks();
  });

  const source = () => {
    loadSingle({
      name: "P", title: "P", kind: "page", format: "md", pre_block: null,
      blocks: [{
        id: "b", raw: "### 新页面\n\n正文第一行\n正文第二行", collapsed: false,
        children: [{ id: "child", raw: "子块", collapsed: false, children: [] }],
      }],
    });
  };

  it("creates a page from the block content and leaves a page reference in place", async () => {
    source();
    vi.spyOn(backend(), "resolvePage").mockResolvedValue({ kind: "absent", id: "pages/新页面.md" });
    const save = vi.spyOn(backend(), "pageSubmit");
    const ok = await convertBlockToPage("b");
    expect(ok).toBe(true);
    expect(save).toHaveBeenCalled();
    const created = save.mock.calls.map((call) => call[3]).find((dto) => dto.name === "新页面");
    expect(created?.blocks.map((block) => block.raw)).toEqual(["正文第一行\n正文第二行", "子块"]);
    expect(docNode("b")!.raw).toContain("[[新页面]]");
    expect(doc.byId.b.children).toEqual([]);
    expect(docNode("b")!.raw).not.toContain("正文第一行");
    expect(docNode("child")).toBeUndefined();
    expect(toasts().some((toast) => toast.message.includes("Converted the block to page"))).toBe(true);
    void host;
  });

  it("refuses a duplicate page name with a prompt and changes nothing", async () => {
    source();
    vi.spyOn(backend(), "resolvePage").mockResolvedValue({ kind: "existing", id: "pages/新页面.md", others: [] });
    const save = vi.spyOn(backend(), "pageSubmit");
    const ok = await convertBlockToPage("b");
    expect(ok).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(doc.byId.b.raw).toContain("### 新页面");
    expect(doc.byId.b.children).toEqual(["child"]);
    expect(toasts().some((toast) => toast.message.includes("already exists"))).toBe(true);
  });

  it("refuses an empty block with a message", async () => {
    loadSingle({
      name: "P", title: "P", kind: "page", format: "md", pre_block: null,
      blocks: [{ id: "empty", raw: "   ", collapsed: false, children: [] }],
    });
    const ok = await convertBlockToPage("empty");
    expect(ok).toBe(false);
    expect(toasts().some((toast) => toast.message.includes("empty"))).toBe(true);
  });
});
