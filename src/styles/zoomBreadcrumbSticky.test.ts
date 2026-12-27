// A block opened in a tab or appended to one wraps its breadcrumb in a short
// row box (the zoom row or the tab-extra row). A sticky bar inside such a box
// can only stick within that one-row containing block, so it scrolls away with
// the row immediately. Pin the wrapper itself instead and leave the inner bar
// in normal flow so the breadcrumb stays fixed while the block scrolls.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = fs.readFileSync(path.join(process.cwd(), "src/styles/app.css"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
}

describe("breadcrumb rows stay pinned while their content scrolls", () => {
  for (const wrapper of [".zoom-breadcrumb", ".tab-extra-block-breadcrumb", ".page-breadcrumb-row"]) {
    it(`pins ${wrapper} and neutralises its sticky child`, () => {
      const outer = rule(`${wrapper}:has(> .page-breadcrumb-sticky)`);
      expect(outer).toMatch(/position:\s*sticky/);
      expect(outer).toMatch(/top:\s*0/);
      expect(outer).toMatch(/z-index:\s*20/);
      expect(outer).toMatch(/padding-top:\s*6px/);
      expect(outer).toMatch(/background:\s*var\(--bg-primary\)/);
      expect(outer).toMatch(/box-shadow:/);

      const inner = rule(`${wrapper}:has(> .page-breadcrumb-sticky) > .page-breadcrumb-sticky`);
      expect(inner).toMatch(/position:\s*static/);
      expect(inner).toMatch(/margin-top:\s*0/);
      expect(inner).toMatch(/padding-top:\s*0/);
      expect(inner).toMatch(/background:\s*transparent/);
      expect(inner).toMatch(/box-shadow:\s*none/);
    });
  }

  it("keeps the page breadcrumb fold handle hidden until the row is stuck or folded", () => {
    expect(rule(".page-breadcrumb-row > .tab-extra-inline-toggle")).toMatch(/visibility:\s*hidden/);
    expect(rule(".page-breadcrumb-row > .tab-extra-inline-toggle")).toMatch(/pointer-events:\s*none/);
    expect(rule('.page-breadcrumb-row[data-breadcrumb-fold-visible="true"] > .tab-extra-inline-toggle'))
      .toMatch(/visibility:\s*visible/);
    expect(rule('.page-breadcrumb-row[data-breadcrumb-fold-visible="true"] > .tab-extra-inline-toggle'))
      .toMatch(/pointer-events:\s*auto/);
    expect(rule(".page-breadcrumb-row:has(> .page-breadcrumb-sticky) > .tab-extra-inline-toggle"))
      .toMatch(/top:\s*6px/);
  });
});