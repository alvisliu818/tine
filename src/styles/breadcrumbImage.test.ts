// A block whose first line is an image renders that image inside the breadcrumb
// crumb and its popup rows through InlineText. The crumb is an unconstrained
// nowrap flex item, so without a thumbnail cap the image's natural width / its
// persisted `{:width ...}` grows the sticky bar to cover the page whenever the
// caret enters the block.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = fs.readFileSync(path.join(process.cwd(), "src/styles/breadcrumb.css"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");

describe("breadcrumb media thumbnails", () => {
  it("caps inline images in the breadcrumb bar and popup menu to a small thumbnail", () => {
    const wrap = /\.page-breadcrumb \.inline-image-wrap,\s*\.page-breadcrumb-menu \.inline-image-wrap\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(wrap).toContain("width: auto !important");
    expect(wrap).toContain("height: 18px");
    const img = /\.page-breadcrumb \.inline-image,\s*\.page-breadcrumb-menu \.inline-image\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(img).toContain("width: auto !important");
    expect(img).toContain("height: 18px !important");
    expect(img).toContain("object-fit: contain");
  });

  it("hides media controls and resize/action chrome inside the trail", () => {
    expect(css).toMatch(/\.page-breadcrumb :is\([^)]*img-resize-grip[^)]*\)[\s\S]*display:\s*none/);
    expect(css).toMatch(/\.page-breadcrumb :is\([^)]*media-embed-wrap[^)]*\)[\s\S]*display:\s*none/);
    expect(css).toMatch(/\.page-breadcrumb-menu :is\([^)]*media-embed-wrap[^)]*\)[\s\S]*display:\s*none/);
  });
});
