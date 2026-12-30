import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const app = readFileSync("src/styles/app.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("wrapped code gutter alignment", () => {
  it("disables fullwidth punctuation trimming so the gutter mirror wraps exactly like the code text", () => {
    const blocks = [...app.matchAll(/\.code-block\s*\{([^}]*)\}/g)].map(match => match[1] ?? "");
    const card = blocks.find(block => block.includes("padding-block: 30px 10px")) ?? "";
    expect(card).toMatch(/text-spacing-trim:\s*space-all/);
  });
});
