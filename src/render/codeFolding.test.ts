import { describe, it, expect } from "vitest";
import { codeFoldRanges } from "./codeFolding";

function folds(lines: string[], lang: string) {
  return Object.fromEntries(codeFoldRanges(lines, lang));
}

describe("codeFoldRanges", () => {
  it("folds matching bracket pairs across lines without folding same-line pairs", () => {
    const lines = [
      "function f() {",
      "  const one = { a: 1 };",
      "  if (one) {",
      "    return one;",
      "  }",
      "}",
    ];
    expect(folds(lines, "js")).toEqual({ 0: 5, 2: 4 });
  });

  it("ignores braces inside strings, templates, and comments", () => {
    const lines = [
      "const text = `{",
      "  not a block: }",
      "`;",
      "const one = '{';",
      "// { ignored",
      "/* also {", 
      "   ignored } */",
      "if (ready) {",
      "  run();",
      "}",
    ];
    expect(folds(lines, "js")).toEqual({ 7: 9 });
  });

  it("supports Python indentation blocks plus bracketed literals and triple strings", () => {
    const lines = [
      "def f(x): # note {",
      "    doc = \"\"\"",
      "    def not_code():",
      "        {",
      "    \"\"\"",
      "    if x:",
      "        return {",
      "            'a': 1,",
      "        }",
      "",
      "    return None",
      "",
      "print(f(1))",
    ];
    expect(folds(lines, "python")).toEqual({ 0: 10, 5: 8, 6: 8 });
  });

  it("folds nested YAML indentation blocks and skips comment-only lines", () => {
    const lines = [
      "root:",
      "  child:",
      "    - a",
      "    # {",
      "  other: 1",
      "tail:",
      "  x: 1",
    ];
    expect(folds(lines, "yaml")).toEqual({ 0: 4, 1: 2, 5: 6 });
  });

  it("handles Rust lifetimes without treating them as unterminated strings", () => {
    const lines = [
      "fn keep<'a>(x: &'a str) -> &'a str {",
      "    x",
      "}",
    ];
    expect(folds(lines, "rust")).toEqual({ 0: 2 });
  });

  it("does not treat a CSS hex color as a hash comment in an unlabelled fence", () => {
    const lines = [
      ".card {",
      "  color: #fff;",
      "  background: red;",
      "}",
    ];
    expect(folds(lines, "")).toEqual({ 0: 3 });
  });

  it("ignores unmatched closers and keeps the outermost range for a shared start", () => {
    const lines = [
      "}",
      "if (a) {",
      "  if (b) {",
      "    run();",
      "  }",
      "}",
    ];
    expect(folds(lines, "ts")).toEqual({ 1: 5, 2: 4 });
  });

  it("returns no ranges for a single-line or flat code block", () => {
    expect(folds(["const a = { x: 1 };"], "js")).toEqual({});
    expect(folds(["a", "b"], "python")).toEqual({});
  });
});
