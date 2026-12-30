import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const app = fs.readFileSync(path.join(root, "src/styles/app.css"), "utf8");

function ruleBody(selector: string, mustContain?: RegExp): string {
  const matches = [...app.matchAll(new RegExp(`^${selector}\\s*\\{([^}]*)\\}`, "gm"))];
  if (mustContain) {
    const match = matches.find((candidate) => mustContain.test(candidate[1] ?? ""));
    if (match) return match[1] ?? "";
  }
  return matches[0]?.[1] ?? "";
}

describe("main column / sidebar chrome", () => {
  it("draws a full-height divider between the main column and both sidebars", () => {
    const left = ruleBody("\\.left-sidebar", /width:/);
    expect(left).toContain("border-inline-end: 1px solid var(--border-color)");
    const right = ruleBody("\\.right-sidebar", /width:\s*360px/);
    expect(right).toContain("border-inline-start: 1px solid var(--border-color)");
  });

  it("keeps divider borders off overlay drawers where the sidebar is not beside the main column", () => {
    const drawer = app.match(/\.app-container\[data-mobile-drawer-mode="true"\] \.left-sidebar,\s*\.app-container\[data-mobile-drawer-mode="true"\] \.right-sidebar\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(drawer).toContain("border-inline: 0");
    expect(drawer).toContain("max-width: calc(100% - 44px - var(--system-inset-left) - var(--system-inset-right))");
  });

  it("matches the main topbar background on the right sidebar header and tabbed pane topbar", () => {
    for (const selector of ["\\.right-sidebar-header", "\\.rs-pane-topbar", "\\.rs-tabs"]) {
      expect(ruleBody(selector)).toContain("background: var(--bg-primary)");
    }
  });

  it("uses a pointer hand over resting sidebar tabs and grabbing only while pressed or dragging", () => {
    const tab = ruleBody("\\.rs-tab");
    expect(tab).toContain("cursor: pointer");
    expect(tab).not.toContain("cursor: grab;");
    const main = ruleBody("\\.rs-tab-main");
    expect(main).toContain("cursor: pointer");
    expect(main).not.toContain("cursor: grab;");
    expect(ruleBody("\\.rs-tab:active")).toContain("cursor: grabbing");
    expect(ruleBody("\\.rs-tab-main:active")).toContain("cursor: grabbing");
    expect(app).toMatch(/body\.rs-tab-dragging,\s*body\.rs-tab-dragging \*\s*\{\s*cursor:\s*grabbing !important;/);
  });
});