import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const rawCss = readFileSync("src/styles/app.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const shell = /\.page-title-input\s*\{([^}]*)\}/.exec(rawCss)?.[1] ?? "";

describe("page-title rename field styling", () => {
  it("reuses the normal title heading layout and adds no input-box chrome", () => {
    expect(shell).toMatch(/cursor:\s*text/);
    expect(shell).toMatch(/outline:\s*none/);
    expect(shell).not.toMatch(/border/);
    expect(shell).not.toMatch(/background/);
    expect(shell).not.toMatch(/white-space/);
    expect(shell).not.toMatch(/overflow/);
    expect(shell).not.toMatch(/height|width/);
    expect(shell).not.toMatch(/font-size|font-weight|font-family|line-height|margin|padding/);
  });
});
