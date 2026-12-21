// The flattened outline has no indent to show a level change, so the small
// arrow at each end of a children group is the only structure cue left: it must
// stay inside the bullet column (the fold arrow's column ends at 18px, the dot
// starts at 26px), sit clear of the dot, line up with a row's bullet centre
// (32px rows), and never take a click.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = fs.readFileSync(path.join(process.cwd(), "src/styles/flatten.css"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");
const theme = fs.readFileSync(path.join(process.cwd(), "src/styles/theme.css"), "utf8");
const FLAT = '.app-container[data-flatten-outline="true"]';

/** Every body whose selector list names `selector` exactly (the shared
 *  `::before, ::after` rule included), joined. */
function body(selector: string): string {
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter((match) => match[1].replace(/\s+/g, " ").split(",").some((part) => part.trim() === selector))
    .map((match) => match[2]).join("\n");
}

const px = (text: string, property: string): number => {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // The lookbehind keeps `top`/`bottom` from matching inside `border-top` etc.
  const value = text.match(new RegExp(`(?<![\\w-])${escaped}:\\s*(-?[\\d.]+)px`))?.[1];
  if (value == null) throw new Error(`${property} is not a pixel declaration`);
  return Number(value);
};

describe("flattened outline level arrows", () => {
  it("drops the indent and the 1px guide that would rebuild it", () => {
    expect(body(`${FLAT} .block-children-container`)).toContain("margin-inline-start: 0");
    expect(body(`${FLAT} .block-children`)).toContain("border-inline-start-width: 0");
  });

  it("keeps an arrow box inside the bullet column, clear of the dot", () => {
    const arrow = body(`${FLAT} .block-children::before`);
    const start = px(arrow, "inset-inline-start");
    // 18px is where the fold arrow's column ends; the dot spans 26..32px, and
    // the head inside the mask ends 5.5px into its 7px box.
    expect(start).toBeGreaterThanOrEqual(16);
    expect(start + 5.5).toBeLessThanOrEqual(23);
    expect(px(arrow, "width")).toBe(7);
    expect(px(arrow, "height")).toBe(10);
    // The arm inside the mask sits 5px down, on the row's bullet centre.
    expect(px(arrow, "top") + 5).toBe(16);
    expect(px(body(`${FLAT} .block-children::after`), "bottom") + 5).toBe(16);
  });

  it("draws the 1px rounded line and its '>' head from one mask", () => {
    const container = body(`${FLAT} .block-children-container`);
    expect(container).toContain("--flat-arrow: url(\"data:image/svg+xml,");
    expect(container).toContain("M0.5 0.5V3Q0.5 5 2.5 5H5");
    expect(container).toContain("M3.5 3.2L5.5 5L3.5 6.8");
    expect(container).toContain("stroke-linecap='round'");
    const arrow = body(`${FLAT} .block-children::before`);
    expect(arrow).toContain("mask: var(--flat-arrow) center / 100% 100% no-repeat");
    // A mirrored row flips the same box.
    expect(body(`${FLAT} .ls-block[dir="rtl"] .block-children::before`)).toContain("transform: scaleX(-1)");
  });

  it("paints the arrow in the level hue and never intercepts a click", () => {
    const arrow = body(`${FLAT} .block-children::before`);
    expect(arrow).toContain("background-color: var(--flat-elbow, var(--flat-level");
    expect(arrow).toContain("pointer-events: none");
    expect(body(`${FLAT} .block-children-container`)).toContain("--flat-level: var(--gl-c1, var(--guide-color))");
  });

  it("ships six cycling hues and paints them only in the flat outline", () => {
    expect([...theme.matchAll(/--flat-bullet-\d:\s*#[0-9a-f]{6}/g)]).toHaveLength(6);
    expect(body(`${FLAT} .bullet`)).toContain("background: var(--flat-bullet-color, var(--tine-bullet-color, var(--bullet-color)))");
    expect(css).not.toMatch(/^\.bullet\s*\{/m);
  });
});
