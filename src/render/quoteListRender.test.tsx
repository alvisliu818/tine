import { beforeAll, expect, it } from "vitest";
import { render } from "solid-js/web";
import { initParser, parseBlock } from "./parse";
import { renderBlocks } from "./body";

beforeAll(async () => {
  await initParser();
});

it("renders list blocks inside a markdown quote", () => {
  const blocks = parseBlock("> 引\n> - 想\n> - 二", false);
  const quote = blocks.find((b) => b.kind === "quote");
  expect(quote).toBeDefined();
  const host = document.createElement("div");
  document.body.appendChild(host);
  // lsdoc splits the `> - 想` lazy lines out of the quote into a following
  // paragraph; the renderer promotes that paragraph into a quote-wrapped list.
  const dispose = render(() => renderBlocks(blocks), host);
  const items = host.querySelectorAll("blockquote.md-quote ul.md-list > li");
  expect(items.length).toBe(2);
  expect(items[0].textContent).toBe("想");
  expect(items[1].textContent).toBe("二");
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
