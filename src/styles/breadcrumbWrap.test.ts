// Long breadcrumb popup titles wrap inside the panel width instead of widening
// every row and forcing a horizontal scrollbar.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = fs.readFileSync(path.join(process.cwd(), "src/styles/breadcrumb.css"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");
const rule = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
};

describe("breadcrumb popup wrapping", () => {
  it("scrolls vertically without exposing a horizontal scrollbar", () => {
    const menu = rule(".page-breadcrumb-menu");
    expect(menu).toContain("overflow-x: hidden");
    expect(menu).toContain("overflow-y: auto");
  });

  it("lets rows and labels shrink and wrap long titles inside the panel", () => {
    const row = rule(".page-breadcrumb-menu-row");
    expect(row).not.toContain("max-content");
    expect(row).toContain("min-width: 0");
    const item = rule(".page-breadcrumb-menu-item");
    expect(item).toContain("min-width: 0");
    expect(item).toContain("white-space: normal");
    expect(item).toContain("overflow-wrap: anywhere");
    const label = rule(".page-breadcrumb-menu-label");
    expect(label).toContain("white-space: normal");
    expect(label).toContain("overflow-wrap: anywhere");
    const child = rule(".page-breadcrumb-menu-item > *");
    expect(child).toContain("min-width: 0");
    expect(child).toContain("overflow-wrap: anywhere");
  });
});