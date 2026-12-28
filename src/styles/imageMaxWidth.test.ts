// Settings → Appearance → Image max width. When enabled, Markdown images and
// raw-HTML <img> tags inside note blocks are capped at the editor column width;
// raw-HTML images use height:auto so width/height attributes scale proportionally.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = fs.readFileSync(path.join(process.cwd(), "src/styles/app.css"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");

describe("image max-width setting", () => {
  it("caps inline images and raw HTML images inside note blocks when enabled", () => {
    const rule = /\.app-container\[data-image-max-width-editor="true"\]\s+\.block-content\s+:is\(([^)]*)\)\s*\{([^}]*)\}/.exec(css);
    expect(rule?.[1]).toContain(".inline-image-wrap");
    expect(rule?.[1]).toContain(".inline-image");
    expect(rule?.[1]).toContain(".raw-html img");
    expect(rule?.[2]).toMatch(/max-width:\s*100%\s*;/);
  });

  it("lets raw HTML images scale proportionally when max-width clamps them", () => {
    const rule = /\.app-container\[data-image-max-width-editor="true"\]\s+\.block-content\s+\.raw-html img\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/height:\s*auto\s*;/);
  });

  it("releases the cap when the setting is turned off", () => {
    const rule = /\.app-container\[data-image-max-width-editor="false"\]\s+\.block-content\s+:is\(([^)]*)\)\s*\{([^}]*)\}/.exec(css);
    expect(rule?.[1]).toContain(".inline-image");
    expect(rule?.[1]).toContain(".raw-html img");
    expect(rule?.[2]).toMatch(/max-width:\s*none\s*;/);
  });
});