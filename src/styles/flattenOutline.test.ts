// The flattened outline has no indent to show a level change, so the small
// arrow a row draws at the boundary is the only structure cue left. Two shapes,
// both in the bullet column's free space (15..23px: past the fold arrow's column
// and short of the dot at 23..29px), painted in that row's own level hue, on the
// row's bullet centre (32px rows), and never taking a click:
//   enter (indent one level)  — line drops from the row above, rounds at its
//                               bottom-left, head points right at this dot;
//   leave (outdent one level) — line runs in from the right along the top,
//                               rounds down at its top-left, head points down.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = fs.readFileSync(path.join(process.cwd(), "src/styles/flatten.css"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");
const theme = fs.readFileSync(path.join(process.cwd(), "src/styles/theme.css"), "utf8");
const FLAT = '.app-container[data-flatten-outline="true"]';

const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((match) => ({
  selector: match[1].replace(/\s+/g, " ").trim(),
  text: match[2],
}));

/** Merge the declarations of every rule whose selector matches, last wins. */
function decl(selector: (text: string) => boolean): Map<string, string> {
  const map = new Map<string, string>();
  for (const rule of rules) {
    if (!selector(rule.selector)) continue;
    for (const entry of rule.text.split(";")) {
      const at = entry.indexOf(":");
      if (at > 0) map.set(entry.slice(0, at).trim(), entry.slice(at + 1).trim());
    }
  }
  return map;
}

const exact = (selector: string) => (text: string) => text === selector;
const px = (map: Map<string, string>, property: string): number => {
  const value = map.get(property)?.match(/^(-?[\d.]+)px$/)?.[1];
  if (value == null) throw new Error(`no ${property}px declaration`);
  return Number(value);
};

// A rule's selector list is one string: the shared enter+leave rule names both
// shapes, the per-shape rules name one.
const ENTER_MARK = ".block-children > .ls-block:first-child::before";
const ENTER_WINDOWED = ".outline-window:first-child > .ls-block:first-child::before";
const LEAVE_MARK = ":has(> .block-children-container) + .ls-block::before";
const enter = () => decl((text) => text.includes(ENTER_MARK) || text.includes(ENTER_WINDOWED));
const leave = () => decl((text) => text.includes(LEAVE_MARK));

describe("flattened outline level arrows", () => {
  it("drops the indent and the 1px guide that would rebuild it", () => {
    expect(decl(exact(`${FLAT} .block-children-container`)).get("margin-inline-start")).toBe("0");
    expect(decl(exact(`${FLAT} .block-children`)).get("border-inline-start-width")).toBe("0");
  });

  it("hides the guide-line fold-all target when flattened rows have no guide line", () => {
    const P = '.ls-block[data-flatten-children="true"]';
    const map = decl((selector) =>
      selector === `${FLAT} .block-children-container > .block-children-left-border, ${P} > .block-children-container > .block-children-left-border`);
    expect(map.get("display")).toBe("none");
  });

  it("draws the entering arrow on a group's first row, the leaving arrow on the outdented row", () => {
    expect(css).toMatch(/\.block-children > \.ls-block:first-child::before/);
    expect(css).toMatch(/\.outline-window:first-child > \.ls-block:first-child::before/);
    expect(css).toMatch(/:has\(> \.block-children-container\) \+ \.ls-block::before/);
    expect(enter().get("mask")).toContain("var(--flat-enter)");
    expect(leave().get("mask")).toContain("var(--flat-leave)");
  });

  it("keeps both arrow boxes inside the bullet column, clear of the dot", () => {
    for (const map of [enter(), leave()]) {
      // 18px is where the fold arrow's column ends; the dot spans 23..29px.
      expect(map.get("inset-inline-start")).toBe("15px");
      expect(map.get("width")).toBe("8px");
      expect(px(map, "inset-inline-start") + px(map, "width")).toBe(23);
      expect(map.get("pointer-events")).toBe("none");
    }
  });

  it("puts the entering arm on the row's bullet centre and leaves from the top down", () => {
    // Enter: an 18px box whose horizontal arm is 15px in, 1px from the row top
    // → 16px = the row's bullet centre.
    expect(px(enter(), "height")).toBe(18);
    expect(px(enter(), "top") + 15).toBe(16);
    // Leave: the top bar is near the row top (2px in), the head drops past the
    // bullet centre (21.8px in) toward the row's lower half.
    expect(px(leave(), "height")).toBe(26);
    expect(px(leave(), "top") + 2).toBeLessThan(16);
    expect(px(leave(), "top") + 21.8).toBeGreaterThan(16);
  });

  it("drops down then points right to enter, and comes in from the right then points down to leave", () => {
    const root = decl(exact(FLAT));
    // Enter: stem x=1.5 falls from the top, rounds at its bottom-left (Q), arm
    // at y=15; the head is a right-pointing chevron ending at x=6.2.
    expect(root.get("--flat-enter")).toContain("M1.5 0.5V11.5Q1.5 15 5 15H5.6");
    expect(root.get("--flat-enter")).toContain("M4.2 13.2L6.2 15L4.2 16.8");
    // Leave: top bar runs in from the right (x=6.5), rounds down at its top-left
    // (Q) and drops to y=21; the head is a downward chevron ending at y=21.8.
    expect(root.get("--flat-leave")).toContain("M6.5 2H5Q2 2 2 5V21");
    expect(root.get("--flat-leave")).toContain("M0.6 19.4L2 21.8L3.4 19.4");
    expect(root.get("--flat-enter")).toContain("stroke-linecap='round'");
  });

  it("paints each arrow in its row's own level hue and mirrors it in right-to-left rows", () => {
    for (const map of [enter(), leave()]) {
      expect(map.get("background-color")).toBe("var(--flat-elbow, var(--flat-bullet-color, var(--tine-bullet-color, var(--bullet-color))))");
    }
    expect(decl(exact(`${FLAT}[data-flatten-arrows="true"] .ls-block[dir="rtl"]::before`)).get("transform")).toBe("scaleX(-1)");
  });

  it("gates arrows, numbers and dots behind their own independent switches", () => {
    const ARROWS = `${FLAT}[data-flatten-arrows="true"]`;
    const NUMBERS = `${FLAT}[data-flatten-level-numbers="true"]`;
    // Arrows only exist with the arrows switch on (off by attribute = no rules).
    expect(css).toContain(`${ARROWS} .block-children > .ls-block:first-child::before`);
    expect(css).toContain(`${ARROWS} .block-children > .outline-list > .outline-window:first-child > .ls-block:first-child::before`);
    expect(css).toContain(`${ARROWS} :is(.block-children, .page-blocks, .outline-window) > .ls-block:has(> .block-children-container) + .ls-block::before`);
    // Numbers sit beside the dot (row 30px+) in the level hue and take no clicks.
    const number = decl(exact(`${NUMBERS} .bullet-container::after`));
    expect(number.get("content")).toBe("attr(data-flat-level)");
    expect(number.get("position")).toBe("absolute");
    expect(number.get("inset-inline-start")).toBe("12px");
    expect(number.get("pointer-events")).toBe("none");
    expect(number.get("color")).toBe("var(--flat-elbow, var(--flat-bullet-color, var(--tine-bullet-color, var(--bullet-color))))");
    // Ordered rows have no dot: the level number is a static flex item before
    // the ordinal, aligned with the unordered row's number column, and the
    // ordinal takes the level hue.
    const orderedNumber = decl(exact(`${NUMBERS} .bullet-container.ordered::after`));
    expect(orderedNumber.get("content")).toBe("attr(data-flat-level)");
    expect(orderedNumber.get("position")).toBe("static");
    expect(orderedNumber.get("width")).toBe("auto");
    expect(orderedNumber.get("order")).toBe("-1");
    expect(orderedNumber.get("transform")).toBe("none");
    expect(orderedNumber.get("margin-inline-start")).toBe("12px");
    expect(decl(exact(`${FLAT} .bullet-container.ordered .bullet-order`)).get("color"))
      .toBe("var(--flat-bullet-color, var(--tine-bullet-color, var(--bullet-color)))");
    // Dots off hides the mark but keeps its slot and click target.
    expect(decl(exact(`${FLAT}[data-flatten-bullets="false"] .bullet`)).get("opacity")).toBe("0");
  });

  it("centres the level number in the dot's place once the dots are off", () => {
    const replaced = decl(exact(`${FLAT}[data-flatten-level-numbers="true"][data-flatten-bullets="false"] .bullet-container::after`));
    // The bullet slot is the 16px box the dot centred in (row 18..34px).
    expect(replaced.get("inset-inline-start")).toBe("0");
    expect(replaced.get("width")).toBe("16px");
    expect(replaced.get("text-align")).toBe("center");
    // An ordered row with dots off matches that same centred column.
    const ordered = decl(exact(`${FLAT}[data-flatten-level-numbers="true"][data-flatten-bullets="false"] .bullet-container.ordered::after`));
    expect(ordered.get("margin-inline-start")).toBe("0");
    expect(ordered.get("width")).toBe("16px");
    expect(ordered.get("text-align")).toBe("center");
  });

  it("ships six cycling hues and paints them only in the flat outline", () => {
    expect([...theme.matchAll(/--flat-bullet-\d:\s*#[0-9a-f]{6}/g)]).toHaveLength(6);
    expect(decl(exact(`${FLAT} .bullet`)).get("background"))
      .toBe("var(--flat-bullet-color, var(--tine-bullet-color, var(--bullet-color)))");
  });

  it("gives pinned ancestor rows the same level hue, number and dot visibility", () => {
    const hue = "var(--flat-bullet-color, var(--tine-bullet-color, var(--bullet-color)))";
    expect(decl((selector) => selector.includes(".sticky-ancestor-dot") && !selector.includes("data-flatten-bullets")).get("background")).toBe(hue);
    expect(decl((selector) => selector.includes(".sticky-ancestor-dot") && selector.includes("data-flatten-bullets")).get("opacity")).toBe("0");
    const number = decl((selector) =>
      selector.includes(".sticky-ancestor-bullet::after")
      && selector.includes('data-flatten-level-numbers="true"')
      && !selector.includes("data-flatten-bullets"));
    expect(number.get("content")).toBe("attr(data-flat-level)");
    expect(number.get("position")).toBe("absolute");
    expect(number.get("inset-inline-start")).toBe("12px");
    expect(number.get("color")).toBe("var(--flat-elbow, var(--flat-bullet-color, var(--tine-bullet-color, var(--bullet-color))))");
    const numberWithoutDots = decl((selector) =>
      selector.includes(".sticky-ancestor-bullet::after")
      && selector.includes('data-flatten-bullets="false"'));
    expect(numberWithoutDots.get("inset-inline-start")).toBe("0");
    expect(numberWithoutDots.get("width")).toBe("16px");
    expect(numberWithoutDots.get("text-align")).toBe("center");
  });

  it("flattens the direct children of a block carrying the flatten property", () => {
    const P = ".ls-block[data-flatten-children=\"true\"]";
    expect(decl(exact(`${P} > .block-children-container`)).get("margin-inline-start")).toBe("0");
    expect(decl(exact(`${P} > .block-children-container > .block-children`)).get("border-inline-start-width")).toBe("0");
    expect(decl(exact(P)).get("--flat-enter")).toContain("M1.5 0.5V11.5Q1.5 15 5 15H5.6");
    expect(css).toContain('.ls-block[data-flatten-row="true"] > .block-main .bullet');
    expect(css).toContain('[data-flatten-level-numbers="true"] .ls-block[data-flatten-row="true"] > .block-main .bullet-container::after');
    const rowOrdered = '.app-container[data-flatten-level-numbers="true"] .ls-block[data-flatten-row="true"] > .block-main .bullet-container.ordered::after';
    expect(decl(exact(rowOrdered)).get("content")).toBe("attr(data-flat-level)");
    expect(decl(exact(rowOrdered)).get("position")).toBe("static");
    expect(decl(exact(rowOrdered)).get("order")).toBe("-1");
    expect(decl(exact(rowOrdered)).get("margin-inline-start")).toBe("12px");
    const rowOrderedOff = '.app-container[data-flatten-level-numbers="true"][data-flatten-bullets="false"] .ls-block[data-flatten-row="true"] > .block-main .bullet-container.ordered::after';
    expect(decl(exact(rowOrderedOff)).get("margin-inline-start")).toBe("0");
    expect(decl(exact(rowOrderedOff)).get("width")).toBe("16px");
    expect(decl(exact(rowOrderedOff)).get("text-align")).toBe("center");
    expect(decl(exact('.ls-block[data-flatten-row="true"] > .block-main .bullet-container.ordered .bullet-order')).get("color"))
      .toBe("var(--flat-bullet-color, var(--tine-bullet-color, var(--bullet-color)))");
    expect(css).toContain('[data-flatten-arrows="true"] .block-children > .ls-block[data-flatten-row="true"]:first-child::before');
  });
});
