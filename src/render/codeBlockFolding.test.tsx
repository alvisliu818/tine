import { describe, it, expect, beforeAll } from "vitest";
import { render } from "solid-js/web";
import { AstBody } from "./body";
import { initParser } from "./parse";
import { splitHighlightedCodeLines } from "./codeFolding";

beforeAll(async () => {
  await initParser();
});

describe("code block folding UI", () => {
  it("keeps multi-line highlight spans balanced when split per line", () => {
    const html = '<span class="hljs-comment">/* a\nb */</span>\nconst x = 1;';
    expect(splitHighlightedCodeLines(html, 3)).toEqual([
      '<span class="hljs-comment">/* a</span>',
      '<span class="hljs-comment">b */</span>',
      "const x = 1;",
    ]);
  });

  it("folds and unfolds a bracketed range from the reading gutter while keeping the full code text", async () => {
    const raw = "```js\nfunction f() {\n  return 1;\n}\n\nf();\n```";
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = render(() => AstBody({ raw, blockId: "code-fold-ui" }), host);
    try {
      await Promise.resolve();
      const pre = host.querySelector("pre.code-block");
      expect(pre).toBeTruthy();
      const text = () => pre!.querySelector(".code-text")?.textContent;
      const numbers = () => [...pre!.querySelectorAll(".code-gutter .calc-lineno")].map(el => el.textContent);

      const toggle = pre!.querySelector<HTMLButtonElement>(".code-fold-toggle");
      expect(toggle).toBeTruthy();
      expect(toggle!.getAttribute("aria-expanded")).toBe("true");
      expect(toggle!.getAttribute("aria-label")).toBeTruthy();
      expect(pre!.querySelector(".code-line")).toBeNull();
      expect(numbers()).toEqual(["1", "2", "3", "4", "5"]);
      expect(text()).toBe("function f() {\n  return 1;\n}\n\nf();\n");

      toggle!.click();
      await Promise.resolve();
      expect(pre!.querySelectorAll(".code-line-folded")).toHaveLength(2);
      expect(pre!.querySelector(".code-fold-badge")).toBeTruthy();
      expect(pre!.querySelector(".code-fold-toggle")!.getAttribute("aria-expanded")).toBe("false");
      expect(numbers()).toEqual(["1", "4", "5"]);
      expect(text()).toBe("function f() {\n  return 1;\n}\n\nf();\n");

      pre!.querySelector<HTMLButtonElement>(".code-fold-badge")!.click();
      await Promise.resolve();
      expect(pre!.querySelectorAll(".code-line-folded")).toHaveLength(0);
      expect(pre!.querySelector(".code-line")).toBeNull();
      expect(pre!.querySelector(".code-fold-badge")).toBeNull();
      expect(numbers()).toEqual(["1", "2", "3", "4", "5"]);
    } finally {
      dispose();
      host.remove();
    }
  });

  it("remembers a folded range across a reading-card remount for the same unchanged block", async () => {
    const raw = "```js\nfunction f() {\n  return 1;\n}\n\nf();\n```";
    const blockId = "code-fold-persist";
    const first = document.createElement("div");
    document.body.append(first);
    const disposeFirst = render(() => AstBody({ raw, blockId }), first);
    await Promise.resolve();
    first.querySelector<HTMLButtonElement>(".code-fold-toggle")!.click();
    await Promise.resolve();
    expect(first.querySelectorAll(".code-line-folded")).toHaveLength(2);
    disposeFirst();
    first.remove();

    const second = document.createElement("div");
    document.body.append(second);
    const disposeSecond = render(() => AstBody({ raw, blockId }), second);
    try {
      await Promise.resolve();
      expect(second.querySelectorAll(".code-line-folded")).toHaveLength(2);
      expect([...second.querySelectorAll(".code-gutter .calc-lineno")].map(el => el.textContent)).toEqual(["1", "4", "5"]);
    } finally {
      disposeSecond();
      second.remove();
    }
  });

  it("offers no fold control for a single-line code card", async () => {
    const raw = "```js\nconst a = 1;\n```";
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = render(() => AstBody({ raw, blockId: "code-fold-single" }), host);
    try {
      await Promise.resolve();
      expect(host.querySelector(".code-fold-toggle")).toBeNull();
      expect(host.querySelector(".code-gutter")?.getAttribute("aria-hidden")).toBe("true");
    } finally {
      dispose();
      host.remove();
    }
  });
});
