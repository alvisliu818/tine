import { describe, it, expect } from "vitest";
import { parseOutline, pastedPlainBlocks } from "./outline";

describe("parseOutline", () => {
  it("flat multiline text -> sibling blocks", () => {
    expect(parseOutline("one\ntwo\nthree")).toEqual([
      { raw: "one", children: [] },
      { raw: "two", children: [] },
      { raw: "three", children: [] },
    ]);
  });

  it("skips blank lines in flat text", () => {
    expect(parseOutline("a\n\nb")).toEqual([
      { raw: "a", children: [] },
      { raw: "b", children: [] },
    ]);
  });

  it("bulleted outline with nesting", () => {
    const text = "- parent\n\t- child a\n\t- child b\n- sibling";
    expect(parseOutline(text)).toEqual([
      {
        raw: "parent",
        children: [
          { raw: "child a", children: [] },
          { raw: "child b", children: [] },
        ],
      },
      { raw: "sibling", children: [] },
    ]);
  });

  it("space-indented bullets nest too", () => {
    const text = "- a\n  - b\n    - c";
    expect(parseOutline(text)).toEqual([
      { raw: "a", children: [{ raw: "b", children: [{ raw: "c", children: [] }] }] },
    ]);
  });

  it("recognizes common unordered and ordered Markdown list markers", () => {
    const text = "+ plus\n  * star child\n1. first\n2) second";
    expect(parseOutline(text)).toEqual([
      { raw: "plus", children: [{ raw: "star child", children: [] }] },
      { raw: "first\nlogseq.order-list-type:: number", children: [] },
      { raw: "second\nlogseq.order-list-type:: number", children: [] },
    ]);
  });

  it("makes ordered list items numbered outline parents and their middle content child blocks", () => {
    const text = [
      "1. **领域码识别**：",
      "   Agent 调用 LLM 时把领域编码放入系统提示词。",
      "   - 补充说明",
      "2. **领域码交接**：",
      "   LLM 推理出领域后通过工具交回 Agent。",
    ].join("\n");
    expect(parseOutline(text)).toEqual([
      {
        raw: "**领域码识别**：\nlogseq.order-list-type:: number",
        children: [
          { raw: "Agent 调用 LLM 时把领域编码放入系统提示词。", children: [] },
          { raw: "补充说明", children: [] },
        ],
      },
      {
        raw: "**领域码交接**：\nlogseq.order-list-type:: number",
        children: [{ raw: "LLM 推理出领域后通过工具交回 Agent。", children: [] }],
      },
    ]);
  });

  it("nests ordered sublists with the same numbered property", () => {
    const text = "1. Parent\n   1. Child\n      Child detail\n2. Sibling";
    expect(parseOutline(text)).toEqual([
      {
        raw: "Parent\nlogseq.order-list-type:: number",
        children: [
          {
            raw: "Child\nlogseq.order-list-type:: number",
            children: [{ raw: "Child detail", children: [] }],
          },
        ],
      },
      { raw: "Sibling\nlogseq.order-list-type:: number", children: [] },
    ]);
  });

  it("uses an Org property drawer when pasting ordered lists into an Org block", () => {
    expect(parseOutline("1. first\n   detail", "org")).toEqual([
      {
        raw: "first\n:PROPERTIES:\n:logseq.order-list-type: number\n:END:",
        children: [{ raw: "detail", children: [] }],
      },
    ]);
  });

  it("keeps a contiguous GFM table as one block", () => {
    const table = "| Name | Value |\n| --- | ---: |\n| Alpha | 1 |\n| Beta | 2 |";
    expect(parseOutline(table)).toEqual([{ raw: table, children: [] }]);
  });

  it("keeps a fenced code block as one block", () => {
    const code = "```ts\nconst x = 1;\n```";
    expect(parseOutline(code)).toEqual([{ raw: code, children: [] }]);
  });

  it("keeps a bullet's indented continuation lines in the same block", () => {
    const text = "- first line\n  second line\n- next";
    expect(parseOutline(text)).toEqual([
      { raw: "first line\nsecond line", children: [] },
      { raw: "next", children: [] },
    ]);
  });

  it("turns GFM task list items into task blocks when parsing/pasting", () => {
    const text = [
      "- [ ] **服务边界：**AI 服务为什么只读不写；写操作由谁执行。",
      "- [x] done item",
      "- [X] also done",
      "1. [ ] ordered task",
    ].join("\n");
    expect(parseOutline(text, "md", { splitItemContent: true })).toEqual([
      { raw: "TODO **服务边界：**AI 服务为什么只读不写；写操作由谁执行。", children: [] },
      { raw: "DONE done item", children: [] },
      { raw: "DONE also done", children: [] },
      { raw: "TODO ordered task\nlogseq.order-list-type:: number", children: [] },
    ]);
    expect(pastedPlainBlocks("- [ ] 待办", "md")).toEqual([{ raw: "TODO 待办", children: [] }]);
  });

  it("keeps a multi-paragraph Markdown blockquote in one block", () => {
    const quote = [
      "> **S：**用户问“ORDER_001 的快递到哪了”。",
      ">",
      "> **T：**我需要保证回复里的业务事实都来自工具结果。",
    ].join("\n");
    const text = [
      "- [ ] **服务边界：**AI 服务为什么只读不写；写操作由谁执行。",
      "",
      quote,
    ].join("\n");
    expect(pastedPlainBlocks(text, "md")).toEqual([
      { raw: "TODO **服务边界：**AI 服务为什么只读不写；写操作由谁执行。", children: [] },
      { raw: quote, children: [] },
    ]);
  });

  it("keeps a Logseq outline quote block whole instead of splitting its continuation lines", () => {
    const quote = [
      "> **S：**用户问“ORDER_001 的快递到哪了”。",
      ">",
      "> **T：**我需要保证回复里的业务事实都来自工具结果。",
      ">",
      "> **A：**我让模型返回结构化结果。",
      ">",
      "> **R：**重试时模型改成如实描述物流状态。",
    ].join("\n");
    expect(parseOutline(`- ${quote.replaceAll("\n", "\n  ")}`, "md", { splitItemContent: true })).toEqual([
      { raw: quote, children: [] },
    ]);
    // HTML copied from an outline app renders every block as `<li>`.
    expect(parseOutline(`-   ${quote.replaceAll("\n", "\n    ")}`, "md", { splitItemContent: true })).toEqual([
      { raw: quote, children: [] },
    ]);
    expect(parseOutline(quote, "md", { splitItemContent: true })).toEqual([{ raw: quote, children: [] }]);
  });

  it("makes unordered item content child blocks when pasting", () => {
    const text = [
      "- **领域码识别**：",
      "  Agent 调用 LLM 时把领域编码放入系统提示词。",
      "  第二行说明。",
      "  - 补充说明",
      "- **领域码交接**：",
      "  LLM 推理出领域后通过工具交回 Agent。",
    ].join("\n");
    expect(parseOutline(text, "md", { splitItemContent: true })).toEqual([
      {
        raw: "**领域码识别**：",
        children: [
          { raw: "Agent 调用 LLM 时把领域编码放入系统提示词。", children: [] },
          { raw: "第二行说明。", children: [] },
          { raw: "补充说明", children: [] },
        ],
      },
      {
        raw: "**领域码交接**：",
        children: [{ raw: "LLM 推理出领域后通过工具交回 Agent。", children: [] }],
      },
    ]);
  });

  it("keeps a details HTML container starting on a list item line in one block", () => {
    const text = [
      "- <details>",
      "  <summary>点击展开：领域技能包结构</summary>",
      '  <img src="../assets/day08_领域技能结构.jpg" alt="领域技能包结构" />',
      "  </details>",
      "- after",
    ].join("\n");
    expect(parseOutline(text, "md", { splitItemContent: true })).toEqual([
      {
        raw: '<details>\n<summary>点击展开：领域技能包结构</summary>\n<img src="../assets/day08_领域技能结构.jpg" alt="领域技能包结构" />\n</details>',
        children: [],
      },
      { raw: "after", children: [] },
    ]);
  });

  it("keeps fenced code blocks that start on list item lines in one block", () => {
    const text = [
      "- ```python",
      "  stmt = select(AgentToolCall)",
      "  tool_calls = list((await self._session.scalars(stmt)).all())",
      "  ```",
      "- ### 2.4 校验结果",
      "- 不论哪种回复类型，校验器都通过 `build_result()` 返回同样的五个字段。",
      "- ```python",
      "  {",
      '      "reply_type": reply_type,',
      "  }",
      "  ```",
    ].join("\n");
    expect(parseOutline(text, "md", { splitItemContent: true })).toEqual([
      {
        raw: "```python\nstmt = select(AgentToolCall)\ntool_calls = list((await self._session.scalars(stmt)).all())\n```",
        children: [],
      },
      { raw: "### 2.4 校验结果", children: [] },
      { raw: "不论哪种回复类型，校验器都通过 `build_result()` 返回同样的五个字段。", children: [] },
      { raw: '```python\n{\n    "reply_type": reply_type,\n}\n```', children: [] },
    ]);
  });

  it("keeps a table that starts on a list item line in one block", () => {
    const text = [
      "- | 层次 | 负责什么 | 例如 |",
      "  |---|---|---|",
      "  | `AgentOutput` | 字段齐不齐 | `reply_type` |",
      "  | `Validator` | 有没有依据 | 工具结果 |",
    ].join("\n");
    expect(parseOutline(text, "md", { splitItemContent: true })).toEqual([
      {
        raw: "| 层次 | 负责什么 | 例如 |\n|---|---|---|\n| `AgentOutput` | 字段齐不齐 | `reply_type` |\n| `Validator` | 有没有依据 | 工具结果 |",
        children: [],
      },
    ]);
  });

  it("keeps a table and a fenced code block inside a list item as one child block each", () => {
    const text = [
      "- item",
      "  | A | B |",
      "  | --- | --- |",
      "  | 1 | 2 |",
      "  after table",
      "  ```sh",
      "  echo hi",
      "  ```",
      "  after code",
    ].join("\n");
    expect(parseOutline(text, "md", { splitItemContent: true })).toEqual([
      {
        raw: "item",
        children: [
          { raw: "| A | B |\n| --- | --- |\n| 1 | 2 |", children: [] },
          { raw: "after table", children: [] },
          { raw: "```sh\necho hi\n```", children: [] },
          { raw: "after code", children: [] },
        ],
      },
    ]);
  });

  it("keeps a fenced code block under an ordered list item as one child block", () => {
    const text = [
      "",
      "2. 写入待推送实时事件：末尾执行唯一一次 commit：",
      "   ```python",
      "   self._realtime_service.add_events(",
      "       message,",
      "       conversation,",
      "   )",
      "   ```",
      "3. 下一步",
    ].join("\n");
    expect(parseOutline(text, "md", { splitItemContent: true })).toEqual([
      {
        raw: "写入待推送实时事件：末尾执行唯一一次 commit：\nlogseq.order-list-type:: number",
        children: [{
          raw: "```python\nself._realtime_service.add_events(\n    message,\n    conversation,\n)\n```",
          children: [],
        }],
      },
      { raw: "下一步\nlogseq.order-list-type:: number", children: [] },
    ]);
  });

  it("keeps ordered numbering when a top-level block sits between two numbered items", () => {
    const text = [
      "1. 在 `app/dependencies.py` 中补充两个角色依赖：",
      "",
      "```python",
      "StaffDep = Annotated[CurrentUser, Depends(require_staff)]",
      "AdminDep = Annotated[CurrentUser, Depends(require_admin)]",
      "```",
      "",
      "2. 在 `app/routers/admin.py` 中注册 6 个接口：",
      "",
      "| 接口 | 角色 |",
      "|---|---|",
      "| GET /handoffs | 客服 |",
    ].join("\n");
    expect(parseOutline(text, "md", { splitItemContent: true })).toEqual([
      {
        raw: "在 `app/dependencies.py` 中补充两个角色依赖：\nlogseq.order-list-type:: number",
        children: [{
          raw: "```python\nStaffDep = Annotated[CurrentUser, Depends(require_staff)]\nAdminDep = Annotated[CurrentUser, Depends(require_admin)]\n```\n",
          children: [],
        }],
      },
      {
        raw: "在 `app/routers/admin.py` 中注册 6 个接口：\nlogseq.order-list-type:: number",
        children: [],
      },
      { raw: "| 接口 | 角色 |\n|---|---|\n| GET /handoffs | 客服 |", children: [] },
    ]);
  });

  it("nests bullet-wrapped compact numbered items under the preceding numbered item", () => {
    const text = [
      "1.数据模型的设计（五张表的字段一定都要记住，轮次表顺便就把防抖设计）",
      "",
      "2.转态协同",
      "",
      "3.架构设计",
      "",
      "- 1.同步(用户发消息接口)+异步（AI Worker）",
      "- 2.实时推送链路三级架构演变。",
      "- 3.事务的拆分。",
      "- 4.并发冲突以及如何解决（加锁）",
      "",
      "提升自己的能力。难、价值。",
    ].join("\n");
    expect(parseOutline(text, "md", { splitItemContent: true })).toEqual([
      { raw: "数据模型的设计（五张表的字段一定都要记住，轮次表顺便就把防抖设计）\nlogseq.order-list-type:: number", children: [] },
      { raw: "转态协同\nlogseq.order-list-type:: number", children: [] },
      {
        raw: "架构设计\nlogseq.order-list-type:: number",
        children: [
          { raw: "同步(用户发消息接口)+异步（AI Worker）\nlogseq.order-list-type:: number", children: [] },
          { raw: "实时推送链路三级架构演变。\nlogseq.order-list-type:: number", children: [] },
          { raw: "事务的拆分。\nlogseq.order-list-type:: number", children: [] },
          { raw: "并发冲突以及如何解决（加锁）\nlogseq.order-list-type:: number", children: [] },
        ],
      },
      { raw: "提升自己的能力。难、价值。", children: [] },
    ]);
  });

  it("keeps headings and top-level fences after indented ordered-list fences", () => {
    const text = [
      "## 2. 装配",
      "",
      "1. 第一项：",
      "   ```python",
      "   a = 1",
      "   ```",
      "2. 第二项：",
      "   ```python",
      "   b = 2",
      "   ```",
      "",
      "### 2.4 轨迹模型",
      "",
      "正文。",
      "",
      "```python",
      "c = 3",
      "```",
      "",
      "## 3. 构造消息",
      "",
      "### 3.1 消息组装",
      "",
      "说明。",
      "",
      "### 3.2 后台参数",
      "",
      "```python",
      "d = 4",
      "```",
    ].join("\n");
    expect(parseOutline(text, "md", { splitItemContent: true })).toEqual([
      {
        raw: "## 2. 装配",
        children: [
          {
            raw: "第一项：\nlogseq.order-list-type:: number",
            children: [{ raw: "```python\na = 1\n```", children: [] }],
          },
          {
            raw: "第二项：\nlogseq.order-list-type:: number",
            children: [{ raw: "```python\nb = 2\n```\n", children: [] }],
          },
          {
            raw: "### 2.4 轨迹模型",
            children: [
              { raw: "正文。", children: [] },
              { raw: "```python\nc = 3\n```\n", children: [] },
            ],
          },
        ],
      },
      {
        raw: "## 3. 构造消息",
        children: [
          { raw: "### 3.1 消息组装", children: [{ raw: "说明。", children: [] }] },
          {
            raw: "### 3.2 后台参数",
            children: [{ raw: "```python\nd = 4\n```", children: [] }],
          },
        ],
      },
    ]);
  });

  it("keeps block metadata in the list item raw when splitting indented content", () => {
    expect(parseOutline("- item\n  detail\n  id:: keep-me\n- next", "md", { splitItemContent: true })).toEqual([
      { raw: "item\nid:: keep-me", children: [{ raw: "detail", children: [] }] },
      { raw: "next", children: [] },
    ]);
  });

  it("pasted plain paragraphs normalize CRLF line breaks to LF", () => {
    expect(pastedPlainBlocks("first\r\nsecond\r\n\r\nthird", "md")).toEqual([
      { raw: "first\nsecond", children: [] },
      { raw: "third", children: [] },
    ]);
  });

  it("pasted unordered lists turn each indented content line into a child block", () => {
    expect(pastedPlainBlocks("- parent\n  detail one\n  detail two\n  - child", "md")).toEqual([
      {
        raw: "parent",
        children: [
          { raw: "detail one", children: [] },
          { raw: "detail two", children: [] },
          { raw: "child", children: [] },
        ],
      },
    ]);
  });

  it("turns indented pasted plain text into an outline hierarchy", () => {
    const text = ["Root", "  Child A", "    Grandchild", "  Child B", "Root 2"].join("\n");
    expect(pastedPlainBlocks(text, "md")).toEqual([
      {
        raw: "Root",
        children: [
          { raw: "Child A", children: [{ raw: "Grandchild", children: [] }] },
          { raw: "Child B", children: [] },
        ],
      },
      { raw: "Root 2", children: [] },
    ]);
    expect(pastedPlainBlocks("Root\n\tChild\n\t\tGrand\nSibling", "md")).toEqual([
      { raw: "Root", children: [{ raw: "Child", children: [{ raw: "Grand", children: [] }] }] },
      { raw: "Sibling", children: [] },
    ]);
  });

  it("ignores zero-width prefix characters before indentation", () => {
    const text = ["Root", "\u200b\t\tChild A", "\u200b\t\tChild B", "\u200b    Grand", "\u200b\t\t", "Next"].join("\n");
    expect(pastedPlainBlocks(text, "md")).toEqual([
      {
        raw: "Root",
        children: [
          { raw: "Child A", children: [] },
          { raw: "Child B", children: [{ raw: "Grand", children: [] }] },
        ],
      },
      { raw: "Next", children: [] },
    ]);
  });

  it("keeps fenced code indentation literal while its outer indentation nests the block", () => {
    const text = [
      "Root",
      "  ```python",
      "  a = 1",
      "      b = 2",
      "  ```",
      "  After code",
    ].join("\n");
    expect(pastedPlainBlocks(text, "md")).toEqual([
      {
        raw: "Root",
        children: [
          { raw: "```python\na = 1\n    b = 2\n```", children: [] },
          { raw: "After code", children: [] },
        ],
      },
    ]);
    expect(pastedPlainBlocks("```python\n    a = 1\n        b = 2\n```", "md")).toBeNull();
    expect(pastedPlainBlocks("Root\n  ```md\n  - inside\n    - deeper\n  ```", "md")).toEqual([
      {
        raw: "Root",
        children: [{ raw: "```md\n- inside\n  - deeper\n```", children: [] }],
      },
    ]);
  });

  it("keeps indentation hierarchy across blank lines in pasted plain text", () => {
    expect(pastedPlainBlocks("Root\n\n  Child\n\nSibling", "md")).toEqual([
      { raw: "Root", children: [{ raw: "Child", children: [] }] },
      { raw: "Sibling", children: [] },
    ]);
  });

  it("nests headings and following content into an outline parent-child tree", () => {
    // Markdown with headings + paragraphs + a `- ` list, intermixed. Each
    // heading owns the content until the next heading of the same or higher
    // level; content before the first heading stays at the root.
    const text = [
      "preface",
      "",
      "# Summary",
      "",
      "The paper studies shortest-path network design.",
      "",
      "## Strengths",
      "",
      "- the paper is well written",
      "- it studies a relevant problem",
      "",
      "## Weaknesses",
      "",
      "I would be in favor of accepting.",
      "",
      "The ILP is solved by branch-and-price.",
    ].join("\n");
    expect(parseOutline(text)).toEqual([
      { raw: "preface", children: [] },
      {
        raw: "# Summary",
        children: [
          { raw: "The paper studies shortest-path network design.", children: [] },
          {
            raw: "## Strengths",
            children: [
              { raw: "the paper is well written", children: [] },
              { raw: "it studies a relevant problem", children: [] },
            ],
          },
          {
            raw: "## Weaknesses",
            children: [
              { raw: "I would be in favor of accepting.", children: [] },
              { raw: "The ILP is solved by branch-and-price.", children: [] },
            ],
          },
        ],
      },
    ]);
  });

  it("skips heading levels without inventing empty parents, and replaces the heading stack on a higher heading", () => {
    const text = "## A\n\npara a\n\n#### D\n\npara d\n\n### C\n\npara c\n\n# B\n\npara b";
    expect(parseOutline(text)).toEqual([
      {
        raw: "## A",
        children: [
          { raw: "para a", children: [] },
          {
            raw: "#### D",
            children: [{ raw: "para d", children: [] }],
          },
          {
            raw: "### C",
            children: [{ raw: "para c", children: [] }],
          },
        ],
      },
      {
        raw: "# B",
        children: [{ raw: "para b", children: [] }],
      },
    ]);
  });

  it("keeps headings inside fenced code literal instead of making them outline parents", () => {
    const code = "```md\n# not a heading\n## still code\n```";
    expect(parseOutline(`${code}\n\n# Real heading\n\nunder it`)).toEqual([
      { raw: `${code}\n`, children: [] },
      {
        raw: "# Real heading",
        children: [{ raw: "under it", children: [] }],
      },
    ]);
  });

  it("is lossless: every non-blank source line survives somewhere", () => {
    const text =
      "# Summary\n\npara one\n\n- bullet a\n- bullet b\n\n## Weaknesses\n\npara two\n";
    const flatten = (ns: ReturnType<typeof parseOutline>): string[] =>
      ns.flatMap((n) => [...n.raw.split("\n"), ...flatten(n.children)]);
    const got = flatten(parseOutline(text))
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const want = text
      .split("\n")
      .map((l) => l.replace(/^- /, "").trim())
      .filter((l) => l.length > 0);
    expect(got.sort()).toEqual(want.sort());
  });
});

it("keeps list segmentation outside inline parser literals", () => {
  expect(parseOutline("- `inline`\n2) second")).toEqual([
    { raw: "`inline`", children: [] },
    { raw: "second\nlogseq.order-list-type:: number", children: [] },
  ]);
});

it("uses parser byte ranges after Unicode text and normalizes CRLF once", () => {
  const literal = "  ```text\n  - 値\n\n  ```";
  expect(parseOutline(`- ž😀\r\n${literal.replaceAll("\n", "\r\n")}\r\n2) second`)).toEqual([
    { raw: `ž😀\n${literal}`, children: [] },
    { raw: "second\nlogseq.order-list-type:: number", children: [] },
  ]);
});

// L3-08: OG nests an Org outline paste by its star levels.
describe("Org outline paste", () => {
  it("nests headlines by level", () => {
    expect(pastedPlainBlocks("* Parent\n** Child\n*** Grand\n** Second\n* Next", "org")).toEqual([
      { raw: "Parent", children: [
        { raw: "Child", children: [{ raw: "Grand", children: [] }] },
        { raw: "Second", children: [] },
      ] },
      { raw: "Next", children: [] },
    ]);
  });
  it("leaves emphasis and Markdown alone", () => {
    expect(parseOutline("* Parent\n**bold** text", "org").map((n) => n.raw)).toEqual(["Parent", "**bold** text"]);
    expect(parseOutline("** Child", "md")).toEqual([{ raw: "** Child", children: [] }]);
  });
});
