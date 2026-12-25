import { beforeAll, describe, expect, it } from "vitest";
import { render } from "solid-js/web";
import { initParser, parseBlock } from "./parse";
import { renderBlocks } from "./body";

beforeAll(async () => {
  await initParser();
});

it("renders list blocks inside one continuous markdown quote", () => {
  const blocks = parseBlock("> 引\n> - 想\n> - 二", false);
  const quote = blocks.find((b) => b.kind === "quote");
  expect(quote).toBeDefined();
  const host = document.createElement("div");
  document.body.appendChild(host);
  // lsdoc splits the `> - 想` lazy lines out of the quote into a following
  // paragraph; the renderer promotes that paragraph into a quote-wrapped list
  // joined to the quote, keeping one blockquote box and one continuous border.
  const dispose = render(() => renderBlocks(blocks), host);
  expect(host.querySelectorAll("blockquote.md-quote").length).toBe(1);
  const quoteEl = host.querySelector("blockquote.md-quote")!;
  expect(quoteEl.textContent).toContain("引");
  const items = quoteEl.querySelectorAll("ul.md-list > li");
  expect(items.length).toBe(2);
  expect(items[0].textContent).toBe("想");
  expect(items[1].textContent).toBe("二");
  dispose();
  host.remove();
});

it("keeps a quote paragraph and its following lazy list in one blockquote", () => {
  const blocks = parseBlock(
    "> **json_object vs json_schema**：\n> - 只保证合法 JSON\n> - 约束字段名和类型",
    false
  );
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => renderBlocks(blocks), host);
  expect(host.querySelectorAll("blockquote.md-quote").length).toBe(1);
  const quoteEl = host.querySelector("blockquote.md-quote")!;
  expect(quoteEl.textContent).toContain("json_object vs json_schema");
  const items = quoteEl.querySelectorAll("ul.md-list > li");
  expect(items.length).toBe(2);
  expect(items[0].textContent).toBe("只保证合法 JSON");
  expect(items[1].textContent).toBe("约束字段名和类型");
  dispose();
  host.remove();
});

it("renders ordered list blocks inside a quote", () => {
  const blocks = parseBlock("> 1. 第一\n> 2. 第二", false);
  const quote = blocks.find((b) => b.kind === "quote");
  expect(quote).toBeDefined();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => renderBlocks([quote!]), host);
  const list = host.querySelector("blockquote.md-quote ol.md-list");
  expect(list).not.toBeNull();
  expect(host.querySelectorAll("blockquote.md-quote ol.md-list > li").length).toBe(2);
  dispose();
  host.remove();
});

it("renders a multi-paragraph quote with a bullet list across blank quote lines as one blockquote", () => {
  const raw = [
    "> 1 分钟版从「收消息」开始念，但代码要先把两个服务立起来：本节点是六段之前的**准备态**。",
    ">",
    "> - **customer-service（0A–0C）**：`main.py` 启动 uvicorn（:8000）。",
    "> - **ai-service（0D–0E）**：`main.py` 起 uvicorn（:8002）。",
    "> - **Agent 零件（0F）**：`create_agent` 总装。",
    ">",
    "> 读完本节点要记住：**8000 / 8002 端口**。",
  ].join("\n");
  const blocks = parseBlock(raw, false);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => renderBlocks(blocks), host);
  expect(host.querySelectorAll("blockquote.md-quote").length).toBe(1);
  const quoteEl = host.querySelector("blockquote.md-quote")!;
  expect(quoteEl.textContent).toContain("1 分钟版从「收消息」开始念");
  const items = quoteEl.querySelectorAll("ul.md-list > li");
  expect(items.length).toBe(3);
  expect(items[0]!.textContent).toContain("customer-service（0A–0C）");
  expect(items[0]!.querySelector("strong")?.textContent).toBe("customer-service（0A–0C）");
  expect(items[0]!.querySelector("code")?.textContent).toBe("main.py");
  expect(items[1]!.textContent).toContain("ai-service（0D–0E）");
  expect(items[2]!.textContent).toContain("Agent 零件（0F）");
  expect(quoteEl.textContent).toContain("读完本节点要记住");
  expect(quoteEl.textContent).not.toContain("> -");
  dispose();
  host.remove();
});

it("keeps two separate blockquotes as two blockquotes", () => {
  const blocks = parseBlock("> 一\n\n> 二", false);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => renderBlocks(blocks), host);
  expect(host.querySelectorAll("blockquote.md-quote").length).toBe(2);
  dispose();
  host.remove();
});

it("renders a quote-list bullet block as a list", () => {
  // A top-level `> - 想` block: lsdoc yields a bullet whose inline keeps the
  // full `> - 想` text; the renderer promotes it to a real list.
  const blocks = parseBlock("> - 想", false);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => renderBlocks(blocks), host);
  const quoteEl = host.querySelector("blockquote.md-quote");
  expect(quoteEl).not.toBeNull();
  const items = quoteEl!.querySelectorAll("ul.md-list > li");
  expect(items.length).toBe(1);
  expect(items[0].textContent).toBe("想");
  dispose();
  host.remove();
});

describe("in-block markdown dash lists", () => {
  function renderRaw(raw: string) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const dispose = render(() => renderBlocks(parseBlock(raw, false)), host);
    return { host, dispose };
  }

  it("renders a dash list after a paragraph as ul.md-list", () => {
    const { host, dispose } = renderRaw("说明：\n- 第一项\n- 第二项");
    expect(host.querySelector(".md-list")).not.toBeNull();
    const items = host.querySelectorAll("ul.md-list > li");
    expect(items.length).toBe(2);
    expect(items[0].textContent).toBe("第一项");
    expect(items[1].textContent).toBe("第二项");
    dispose();
    host.remove();
  });

  it("renders a dash list at the start of a block and keeps nested levels", () => {
    const { host, dispose } = renderRaw("- 一\n  - 子项\n    - 孙项\n- 二");
    const root = host.querySelector("ul.md-list")!;
    expect(root).not.toBeNull();
    const top = root.querySelectorAll(":scope > li");
    expect(top.length).toBe(2);
    expect(top[0].textContent).toContain("一");
    expect(top[0].textContent).toContain("子项");
    expect(top[0].textContent).toContain("孙项");
    expect(top[1].textContent).toBe("二");
    dispose();
    host.remove();
  });

  it("keeps inline markup and turns [ ]/[x] into task checkboxes", () => {
    const { host, dispose } = renderRaw("说明：\n- **粗体** 与 `代码`\n- [ ] 待办\n- [x] 完成");
    const items = host.querySelectorAll("ul.md-list > li");
    expect(items.length).toBe(3);
    expect(items[0].querySelector("strong")?.textContent).toBe("粗体");
    expect(items[0].querySelector("code")?.textContent).toBe("代码");
    expect(items[1].querySelector('[role="checkbox"]')?.getAttribute("aria-checked")).toBe("false");
    expect(items[2].querySelector('[role="checkbox"]')?.getAttribute("aria-checked")).toBe("true");
    expect(items[2].textContent?.trim()).toBe("完成");
    dispose();
    host.remove();
  });

  it.each(["*", "+"])("renders a %s list at the start of a block as one ul.md-list", (marker) => {
    const { host, dispose } = renderRaw(`${marker} 一\n${marker} 二`);
    expect(host.querySelectorAll(".md-list").length).toBe(1);
    const items = host.querySelectorAll("ul.md-list > li");
    expect(items.length).toBe(2);
    expect(items[0].textContent).toBe("一");
    expect(items[1].textContent).toBe("二");
    dispose();
    host.remove();
  });

  it.each(["*", "+"])("keeps nesting and task checkboxes for a %s list at the start", (marker) => {
    const { host, dispose } = renderRaw(`${marker} 一\n  ${marker} 子项\n${marker} [x] 完成`);
    const root = host.querySelector("ul.md-list")!;
    expect(root).not.toBeNull();
    const top = root.querySelectorAll(":scope > li");
    expect(top.length).toBe(2);
    expect(top[0].querySelector(":scope > ul.md-list > li")?.textContent).toBe("子项");
    expect(top[1].querySelector('[role="checkbox"]')?.getAttribute("aria-checked")).toBe("true");
    dispose();
    host.remove();
  });

  it("keeps an ordered list following a star-first item as its own list", () => {
    const { host, dispose } = renderRaw("* 一\n1. 二");
    expect(host.querySelectorAll("ul.md-list > li").length).toBe(1);
    expect(host.querySelector("ul.md-list > li")?.textContent).toBe("一");
    expect(host.querySelectorAll("ol.md-list > li").length).toBe(1);
    expect(host.querySelector("ol.md-list > li")?.textContent).toBe("二");
    dispose();
    host.remove();
  });
});

describe("in-block markdown ordered lists", () => {
  function renderRaw(raw: string) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const dispose = render(() => renderBlocks(parseBlock(raw, false)), host);
    return { host, dispose };
  }

  it("renders an ordered list at the start of a block as one ol, keeping item 1 and its continuation aligned", () => {
    const raw = "1. **领域码识别**：\n   Agent 调用 LLM 时把领域编码放入系统提示词。\n2. **领域码交接**：\n   LLM 推理出领域后通过工具把领域码交回 Agent。";
    const { host, dispose } = renderRaw(raw);
    expect(host.querySelectorAll(".md-list").length).toBe(1);
    expect(host.querySelector("ol.md-list")).not.toBeNull();
    const items = host.querySelectorAll("ol.md-list > li");
    expect(items.length).toBe(2);
    expect(items[0].getAttribute("value")).toBe("1");
    expect(items[1].getAttribute("value")).toBe("2");
    expect(items[0].textContent).toContain("领域码识别");
    expect(items[0].textContent).toContain("Agent 调用");
    expect(items[0].textContent!.startsWith("1. ")).toBe(false);
    expect(items[1].textContent).toContain("领域码交接");
    expect(items[1].textContent).toContain("LLM 推理出");
    // Continuation paragraphs are dedented to the item's content column, and
    // no trailing break leaves a stray blank line inside the item.
    expect(items[0].textContent).not.toContain("   Agent");
    expect(items[0].lastElementChild?.tagName).not.toBe("BR");
    dispose();
    host.remove();
  });

  it("starts from the explicit first number when an ordered list starts with 3.", () => {
    const { host, dispose } = renderRaw("3. third\n4. fourth");
    const items = host.querySelectorAll("ol.md-list > li");
    expect(items.length).toBe(2);
    expect(items[0].getAttribute("value")).toBe("3");
    expect(items[1].getAttribute("value")).toBe("4");
    expect(items[0].textContent).toBe("third");
    expect(items[1].textContent).toBe("fourth");
    dispose();
    host.remove();
  });

  it("keeps a numbered markdown heading as a heading instead of an ordered list", () => {
    const raw = "## 5. 纠错重试";
    const host = document.createElement("div");
    document.body.appendChild(host);
    const dispose = render(() => renderBlocks(parseBlock(raw, false), undefined, 2), host);
    expect(host.querySelector("ol.md-list")).toBeNull();
    const heading = host.querySelector(".heading-text.h2");
    expect(heading).not.toBeNull();
    expect(heading!.textContent).toBe("5. 纠错重试");
    dispose();
    host.remove();
  });
});
