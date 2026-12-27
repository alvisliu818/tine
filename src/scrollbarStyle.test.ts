import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const theme = fs.readFileSync(path.join(root, "src/styles/theme.css"), "utf8");
const app = fs.readFileSync(path.join(root, "src/styles/app.css"), "utf8");

describe("cross-pane scrollbar contract (GH #103)", () => {
  it("defines semantic thumb tokens from theme colors", () => {
    expect(theme).toContain("--scrollbar-thumb:");
    expect(theme).toContain("--scrollbar-thumb-hover:");
    expect(theme).toMatch(/--scrollbar-thumb:[^;]*var\(--text-secondary\)/);
  });

  it("draws the primary panes' slim scrollbar only on fine pointers, matching the horizontal strip thickness", () => {
    for (const selector of [".left-sidebar-scroll", ".main-content", ".right-sidebar"]) {
      expect(app).toContain(selector);
    }
    expect(app).toContain("scrollbar-color: var(--scrollbar-thumb) transparent");
    expect(app).toContain("scrollbar-width: thin");
    expect(app).toContain("::-webkit-scrollbar-thumb");
    expect(app).toContain("::-webkit-scrollbar-track");
    expect(app).toContain("::-webkit-scrollbar-corner");
    const fine = app.slice(app.indexOf("@media (forced-colors: none) and (pointer: fine)"));
    expect(fine).toMatch(/\.left-sidebar-scroll::-webkit-scrollbar,\s*\.main-content::-webkit-scrollbar,\s*\.right-sidebar::-webkit-scrollbar\s*\{[^}]*width:\s*12px;[^}]*height:\s*12px;/);
    const thumb = fine.match(/\.left-sidebar-scroll::-webkit-scrollbar-thumb,\s*\.main-content::-webkit-scrollbar-thumb,\s*\.right-sidebar::-webkit-scrollbar-thumb\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(thumb).toContain("border-inline-start: 6px solid transparent");
  });

  it("always reserves the primary panes' scrollbar gutter so appearing bars do not shift content", () => {
    const gutter = app.match(/\.left-sidebar-scroll,\s*\.main-content,\s*\.right-sidebar\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(gutter).toContain("scrollbar-gutter: stable");
  });

  it("restores native behavior for forced colors and coarse pointers", () => {
    expect(app).toContain("@media (forced-colors: active)");
    expect(app).toContain("@media (pointer: coarse)");
    expect(app).toContain("scrollbar-color: auto");
    expect(app).toContain("scrollbar-width: auto");
  });

  it("keeps scrollbars resting-hidden until the hovered container is revealed, with independent axes", () => {
    expect(app).toContain('html[data-auto-hide-scrollbars="true"]');
    expect(app).toContain('html[data-auto-hide-horizontal-scrollbars="true"]');
    expect(app).toContain("[data-scrollbar-reveal~=\"vertical\"]");
    expect(app).toContain("[data-scrollbar-reveal~=\"horizontal\"]");
    expect(app).toContain("scrollbar-color: transparent transparent");
    expect(app).toContain("@media (forced-colors: none)");
    const favorites = fs.readFileSync(path.join(root, "src/styles/favorites.css"), "utf8");
    expect(favorites).toContain('html[data-auto-hide-horizontal-scrollbars="true"] #sidebar-favorites-list');
    expect(favorites).toContain("[data-scrollbar-reveal~=\"horizontal\"]");
    expect(favorites).toContain("scrollbar-color: transparent transparent");
    for (const file of ["src/render/codeBlock.css", "src/components/tableWrap.css"]) {
      const css = fs.readFileSync(path.join(root, file), "utf8");
      expect(css).toContain('html[data-auto-hide-scrollbars="true"]');
      expect(css).toContain('html[data-auto-hide-horizontal-scrollbars="true"]');
      expect(css).toContain("[data-scrollbar-reveal~=\"vertical\"]");
      expect(css).toContain("[data-scrollbar-reveal~=\"horizontal\"]");
      expect(css).toContain("::-webkit-scrollbar-thumb:vertical");
      expect(css).toContain("::-webkit-scrollbar-thumb:horizontal");
      expect(css).toContain("background-color: transparent");
    }
  });
});
