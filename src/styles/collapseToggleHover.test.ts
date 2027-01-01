import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const css = readFileSync("src/styles/app.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
  selectors: match[1].split(/,(?![^(]*\))/).map((selector) => selector.trim().replace(/\s+/g, " ")),
  body: match[2],
}));
const scoped = rules.filter((rule) => rule.selectors.some((selector) => selector.includes('data-collapse-toggle-hover-left="true"')));
const opacity = (rule: { body: string }) => /(?:^|;)\s*opacity\s*:\s*([^;]+)/.exec(rule.body)?.[1]?.trim() ?? null;

describe("fold arrow hover-left preference", () => {
  it("hides block-hover reveals only when the app-container enables it", () => {
    const hide = scoped.find((rule) =>
      rule.selectors.some((sel) => sel.includes(".ls-block:hover > .block-main > .block-controls > .collapse-toggle.has-children")));
    expect(hide).toBeDefined();
    expect(opacity(hide!)).toBe("0");
    for (const selector of hide!.selectors) expect(selector).toContain('.app-container[data-collapse-toggle-hover-left="true"]');
  });

  it("reveals the arrow only from its own left-of-bullet hover target", () => {
    const show = scoped.find((rule) =>
      rule.selectors.some((sel) => sel.endsWith(".collapse-toggle.has-children:hover")) && opacity(rule) === "1");
    expect(show).toBeDefined();
    expect(show!.selectors.every((sel) => sel.includes(".ls-block > .block-main > .block-controls > .collapse-toggle.has-children:hover"))).toBe(true);
  });

  it("also scopes the right sidebar's softer reveal", () => {
    const sidebar = scoped.find((rule) =>
      rule.selectors.some((sel) => sel.includes(".right-sidebar .rs-item:hover .collapse-toggle.has-children")));
    expect(sidebar).toBeDefined();
    expect(opacity(sidebar!)).toBe("0");
  });

  it("does not show a pointer cursor on a leaf block's empty fold column", () => {
    const pointer = rules.find((rule) =>
      rule.selectors.includes(".collapse-toggle") && /(?:^|;)\s*cursor\s*:\s*pointer/.test(rule.body));
    const leaf = rules.find((rule) =>
      rule.selectors.includes(".collapse-toggle:not(.has-children):not(.disabled)") && /(?:^|;)\s*cursor\s*:\s*default/.test(rule.body));
    expect(pointer).toBeDefined();
    expect(leaf).toBeDefined();
    expect(rules.indexOf(leaf!)).toBeGreaterThan(rules.indexOf(pointer!));
  });
});
