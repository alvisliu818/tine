import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const app = readFileSync("src/styles/app.css", "utf8");

describe("resize handles", () => {
  it("leaves sidebar resize strips visually transparent and changes only their cursor", () => {
    for (const selector of [".sidebar-resizer", ".rs-resizer", ".pane-resizer"]) {
      expect(app).toContain(selector);
    }
    expect(app).toContain("cursor: col-resize");
    expect(app).not.toMatch(/\.sidebar-resizer:hover\s*\{/);
    expect(app).not.toMatch(/\.rs-resizer:hover\s*\{/);
    expect(app).not.toMatch(/\.pane-resizer:hover\s*\{/);
  });

  it("draws a visible rule at each pane split seam", () => {
    expect(app).toMatch(/\.pane-resizer::after\s*\{[^}]*background:\s*var\(--border-color\)/);
    expect(app).toMatch(/\.pane-resizer-row::after\s*\{[^}]*width:\s*1px/);
    expect(app).toMatch(/\.pane-resizer-col::after\s*\{[^}]*height:\s*1px/);
  });

  it("highlights a pressed or held divider as a thin 1px blue rule", () => {
    expect(app).toMatch(/\.pane-resizer\.pane-resizer-active\s*\{[^}]*background:\s*transparent/);
    expect(app).toMatch(/\.pane-resizer\.pane-resizer-active::after\s*\{[^}]*opacity:\s*1[^}]*background:\s*var\(--link-color\)/);
    expect(app).toMatch(/\.pane-resizer-row\.pane-resizer-active::after\s*\{[^}]*width:\s*1px/);
    expect(app).toMatch(/\.pane-resizer-col\.pane-resizer-active::after\s*\{[^}]*height:\s*1px/);
  });

  it("does not draw a permanent rule between the sidebars and the main area", () => {
    const leftSidebar = app.match(/^\.left-sidebar\s*\{([^}]*)\}/m)?.[1] ?? "";
    const rightSidebar = app.match(/^\.right-sidebar\s*\{([^}]*)\}/m)?.[1] ?? "";
    expect(leftSidebar).not.toContain("border-inline-end");
    expect(rightSidebar).not.toContain("border-inline-start");
  });

  it("keeps the sidebar scrollbar flush with its boundary and moves the resize strip outside it", () => {
    const scroll = app.match(/^\.left-sidebar-scroll\s*\{([^}]*)\}/m)?.[1] ?? "";
    expect(scroll).not.toContain("border-inline-end");
    const resizer = app.match(/^\.sidebar-resizer\s*\{([^}]*)\}/m)?.[1] ?? "";
    expect(resizer).toMatch(/inset-inline-end:\s*calc\(-1 \* var\(--sidebar-resizer-width\)\)/);
    const thumb = app.match(/\.left-sidebar-scroll::-webkit-scrollbar-thumb,\s*\.main-content::-webkit-scrollbar-thumb,\s*\.right-sidebar::-webkit-scrollbar-thumb\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(thumb).toContain("border: 0");
    expect(thumb).toContain("border-radius: 999px");
    expect(thumb).not.toContain("border-inline-start");
  });
});