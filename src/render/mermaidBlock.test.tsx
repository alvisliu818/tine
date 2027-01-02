import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { AstBody } from "./body";
import { initParser } from "./parse";

beforeAll(async () => {
  await initParser();
});

afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
  document.body.innerHTML = "";
});

function mount(raw: string, blockId = "mermaid-ui") {
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => AstBody({ raw, blockId }), host);
  return { host, dispose };
}

describe("mermaid fence UI", () => {
  it("draws a ```mermaid fence as a diagram card and keeps the code controls", async () => {
    const raw = "```mermaid\nflowchart LR\n  Start --> End\n```";
    const { host, dispose } = mount(raw);
    try {
      // The source code card is the immediate fallback while the library loads.
      expect(host.querySelector("pre.code-block")).toBeTruthy();
      await vi.waitFor(() => expect(host.querySelector(".mermaid-block svg")).toBeTruthy());
      const card = host.querySelector(".mermaid-block-wrap")!;
      expect(card.querySelector("pre.code-block")).toBeNull();
      expect(card.querySelector(".mermaid-block svg")!.textContent).toContain("Start");
      expect(card.querySelector(".code-language")?.textContent).toBe("mermaid");
      expect(card.querySelector(".code-copy")).toBeTruthy();
      expect(card.querySelector(".mermaid-error")).toBeNull();
    } finally {
      dispose();
    }
  });

  it("keeps the readable code and explains an invalid diagram", async () => {
    const raw = "```mermaid\nflowchart LR\n  A -->\n```";
    const { host, dispose } = mount(raw);
    try {
      await vi.waitFor(() => expect(host.querySelector(".mermaid-error")).toBeTruthy());
      const error = host.querySelector(".mermaid-error")!;
      expect(error.getAttribute("role")).toBe("alert");
      expect(error.textContent).toContain("Couldn't render Mermaid diagram");
      expect(error.textContent).toMatch(/line 2/i);
      expect(host.querySelector(".mermaid-block")).toBeNull();
      const pre = host.querySelector("pre.code-block");
      expect(pre).toBeTruthy();
      expect(pre!.textContent).toContain("A -->");
    } finally {
      dispose();
    }
  });

  it("leaves an empty mermaid fence as an ordinary code card", async () => {
    const { host, dispose } = mount("```mermaid\n\n```");
    try {
      await Promise.resolve();
      expect(host.querySelector("pre.code-block")).toBeTruthy();
      expect(host.querySelector(".mermaid-error")).toBeNull();
      expect(host.querySelector(".mermaid-block")).toBeNull();
    } finally {
      dispose();
    }
  });

  it("leaves other fence languages untouched", async () => {
    const { host, dispose } = mount("```js\nconst a = 'mermaid';\n```");
    try {
      await Promise.resolve();
      expect(host.querySelector("pre.code-block")).toBeTruthy();
      expect(host.querySelector(".mermaid-block-wrap")).toBeNull();
      expect(host.querySelector(".mermaid-error")).toBeNull();
    } finally {
      dispose();
    }
  });

  it("redraws with the dark palette when the document theme flips", async () => {
    document.documentElement.setAttribute("data-theme", "light");
    const { host, dispose } = mount("```mermaid\nflowchart LR\n  A --> B\n```");
    try {
      await vi.waitFor(() => expect(host.querySelector(".mermaid-block svg")).toBeTruthy());
      const svg = () => host.querySelector(".mermaid-block svg")!.outerHTML;
      expect(svg()).toContain("--mermaid-mainBkg,#f0f1fe");

      document.documentElement.setAttribute("data-theme", "dark");
      await vi.waitFor(() => expect(svg()).toContain("--mermaid-mainBkg,#23254a"));
    } finally {
      dispose();
    }
  });
});
