// The page title, page properties, and the breadcrumb row share the same left
// content edge. A crumb's horizontal padding is useful for its hover box, but
// on the leading crumb it inset the text to the right of the other two.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = fs.readFileSync(path.join(process.cwd(), "src/styles/breadcrumb.css"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");

describe("breadcrumb left alignment", () => {
  it("removes the leading crumb's start padding so its text aligns with the title and properties", () => {
    const rule = /\.page-breadcrumb\s*>\s*\.crumb:first-child\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/padding-inline-start:\s*0(?:px)?\s*;/);
  });
});