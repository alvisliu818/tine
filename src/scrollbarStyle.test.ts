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
    for (const selector of [".left-sidebar-scroll", ".main-content", ".right-sidebar", ".rs-pane-body"]) {
      expect(app).toContain(selector);
    }
    expect(app).toContain("scrollbar-color: var(--scrollbar-thumb) transparent");
    expect(app).toContain("scrollbar-width: thin");
    expect(app).toContain("::-webkit-scrollbar-thumb");
    expect(app).toContain("::-webkit-scrollbar-track");
    expect(app).toContain("::-webkit-scrollbar-corner");
    const fine = app.slice(app.indexOf("@media (forced-colors: none) and (pointer: fine)"));
    expect(fine).toMatch(/\.left-sidebar-scroll::-webkit-scrollbar,\s*\.main-content::-webkit-scrollbar,\s*\.right-sidebar::-webkit-scrollbar,\s*\.rs-pane-body::-webkit-scrollbar\s*\{[^}]*width:\s*6px;[^}]*height:\s*6px;/);
    const thumb = fine.match(/\.left-sidebar-scroll::-webkit-scrollbar-thumb,\s*\.main-content::-webkit-scrollbar-thumb,\s*\.right-sidebar::-webkit-scrollbar-thumb,\s*\.rs-pane-body::-webkit-scrollbar-thumb\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(thumb).toContain("border: 0");
    expect(thumb).toContain("border-radius: 999px");
    expect(thumb).not.toContain("border-inline-start");
  });

  it("always reserves the primary panes' scrollbar gutter so appearing bars do not shift content", () => {
    const gutter = app.match(/\.left-sidebar-scroll,\s*\.main-content,\s*\.right-sidebar,\s*\.rs-pane-body\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(gutter).toContain("scrollbar-gutter: stable");
  });

  it("keeps primary panes on the WebKit strip when auto-hide reveals their thumb", () => {
    // A generic `[data-scrollbar-reveal]` rule with higher specificity than the
    // pane-level `scrollbar-color: auto` override would switch Chromium back to
    // the native scrollbar on hover (15px wide with arrow buttons), undoing the
    // 12px/6px strip and shifting content by 3px.
    expect(app).not.toMatch(/\[data-scrollbar-reveal~="vertical"\]:not\(\.code-block\):not\(\.md-table-wrap\)\s*\{/);
    const generic = app.match(/\[data-scrollbar-reveal~="vertical"\]:not\(\.code-block\):not\(\.md-table-wrap\)([^{]*)\{/)?.[1] ?? "";
    expect(generic).toContain(":not(.left-sidebar-scroll)");
    expect(generic).toContain(":not(.main-content)");
    expect(generic).toContain(":not(.right-sidebar)");
    expect(generic).toContain(":not(.rs-pane-body)");
    const autoHideBlock = app.slice(app.indexOf("/* Auto-hide scrollbars"), app.indexOf("@supports selector(::-webkit-scrollbar)"));
    const standardReveal = autoHideBlock.match(/html\[data-auto-hide-scrollbars="true"\] :is\(([^)]*)\)\[data-scrollbar-reveal~="vertical"\]\s*\{([^}]*)\}/);
    expect(standardReveal?.[1] ?? "").not.toMatch(/left-sidebar-scroll|main-content|right-sidebar|rs-pane-body/);
    const webkitBlock = app.slice(app.indexOf("@supports selector(::-webkit-scrollbar)"), app.indexOf("/* The code card and wide table strips"));
    expect(webkitBlock).toContain("scrollbar-color: auto");
    expect(webkitBlock).toContain("[data-scrollbar-reveal~=\"vertical\"]::-webkit-scrollbar-thumb");
    expect(webkitBlock).toContain("background-color: var(--scrollbar-thumb)");
    for (const sel of [".left-sidebar-scroll", ".main-content", ".right-sidebar", ".rs-pane-body"]) {
      expect(webkitBlock.slice(0, webkitBlock.indexOf("::-webkit-scrollbar-thumb"))).toContain(sel);
    }
  });

  it("applies the slim auto-hide strip to each tabbed right-sidebar pane and drops the outer gutter", () => {
    expect(app).toContain(".right-sidebar:has(> .right-sidebar-body.rs-tabbed)");
    const tabbed = app.match(/\.right-sidebar:has\(> \.right-sidebar-body\.rs-tabbed\)\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(tabbed).toContain("overflow: hidden");
    expect(tabbed).toContain("scrollbar-gutter: auto");
    const autoHide = app.slice(app.indexOf("/* Auto-hide scrollbars"), app.indexOf("/* The code card and wide table strips"));
    expect(autoHide).toMatch(/html\[data-auto-hide-scrollbars="true"\] :is\([^)]*\.rs-pane-body[^)]*\)\s*\{[^}]*scrollbar-color:\s*transparent transparent;/);
    expect(autoHide).toMatch(/html\[data-auto-hide-scrollbars="true"\] :is\([^)]*\.rs-pane-body[^)]*\)::-webkit-scrollbar-thumb\s*\{[^}]*background-color:\s*transparent;/);
    expect(autoHide).toMatch(/html\[data-auto-hide-scrollbars="true"\] :is\([^)]*\.rs-pane-body[^)]*\)\[data-scrollbar-reveal~="vertical"\]::-webkit-scrollbar-thumb\s*\{[^}]*background-color:\s*var\(--scrollbar-thumb\);/);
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

  it("keeps the breadcrumb popup's 6px WebKit strip and auto-hides its horizontal bar until revealed", () => {
    const breadcrumb = fs.readFileSync(path.join(root, "src/styles/breadcrumb.css"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    const base = /\.page-breadcrumb-menu\s*\{([^}]*)\}/.exec(breadcrumb)?.[1] ?? "";
    expect(breadcrumb).toMatch(/\.page-breadcrumb-menu::-webkit-scrollbar\s*\{[^}]*width:\s*6px;[^}]*height:\s*6px;/);
    // Standard properties on the base rule override ::-webkit-scrollbar in
    // Chromium and make the horizontal thumb vanish in thin overlay mode.
    expect(base).not.toContain("scrollbar-width");
    expect(base).not.toContain("scrollbar-color");
    expect(breadcrumb).toContain("@supports not selector(::-webkit-scrollbar)");
    expect(breadcrumb).toContain('html[data-auto-hide-scrollbars="true"] .page-breadcrumb-menu[data-scrollbar-reveal~="vertical"]::-webkit-scrollbar-thumb:vertical');
    expect(breadcrumb).toMatch(/html\[data-auto-hide-horizontal-scrollbars="true"\] \.page-breadcrumb-menu::-webkit-scrollbar-thumb:horizontal\s*\{[^}]*background-color:\s*transparent;/);
    expect(breadcrumb).toContain('html[data-auto-hide-horizontal-scrollbars="true"] .page-breadcrumb-menu[data-scrollbar-reveal~="horizontal"]::-webkit-scrollbar-thumb:horizontal');
    expect(breadcrumb).toContain('html[data-auto-hide-horizontal-scrollbars="true"] .page-breadcrumb-menu[data-scrollbar-reveal~="horizontal"]::-webkit-scrollbar-thumb:horizontal:hover');
    expect(breadcrumb).toMatch(/html\[data-auto-hide-scrollbars="true"\] \.page-breadcrumb-menu,\s*html\[data-auto-hide-horizontal-scrollbars="true"\] \.page-breadcrumb-menu\s*\{[^}]*scrollbar-color:\s*auto;/);
    // Breadcrumb shares the favorites panel's global auto-hide controller
    // (hover-dwell on desktop, press-and-hold on touch) and the same settings
    // switch (`默认隐藏横向滚动条`) via the root horizontal auto-hide attribute.
    const autoHide = fs.readFileSync(path.join(root, "src/autoHideScrollbars.ts"), "utf8");
    expect(autoHide).toContain('SCROLLBAR_REVEAL_ATTRIBUTE = "data-scrollbar-reveal"');
    expect(autoHide).toContain('AUTO_HIDE_HORIZONTAL_SCROLLBARS_ATTRIBUTE = "data-auto-hide-horizontal-scrollbars"');
    expect(autoHide).toMatch(/if \(autoHideHorizontalScrollbars\(\) && axis !== "vertical"\) parts\.push\("horizontal"\)/);
    expect(autoHide).toContain("event.pointerType === \"touch\"");
    // The popup owns its WebKit strip; generic app-wide auto-hide rules must
    // not overwrite its standard scrollbar-color and swap in a native bar.
    expect(app).not.toMatch(/data-auto-hide-scrollbars="true"\] :is\([^)]*\.page-breadcrumb-menu/);
    expect(app).toContain(":not(.right-sidebar):not(.rs-pane-body):not(.page-breadcrumb-menu)");
  });
});
