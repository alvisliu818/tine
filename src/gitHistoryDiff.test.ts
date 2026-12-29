import { describe, expect, it } from "vitest";
import { diffLineCounts, diffLines, splitDiffRows, splitVersionLines } from "./gitHistoryDiff";

describe("git history line diff", () => {
  it("treats CRLF, LF and a final newline as formatting only", () => {
    expect(diffLines("a\r\nb\r\n", "a\nb").rows.map((row) => row.kind)).toEqual(["same", "same"]);
    expect(splitVersionLines("")).toEqual([]);
    expect(splitVersionLines("\n")).toEqual([""]);
  });

  it("reports changed lines as removals before additions with correct line numbers", () => {
    const result = diffLines("one\ntwo\nthree\n", "one\nTWO\nthree\nfour\n");
    expect(result.added).toBe(2);
    expect(result.removed).toBe(1);
    expect(result.same).toBe(2);
    expect(result.rows).toEqual([
      { kind: "same", oldLine: 1, newLine: 1, text: "one" },
      { kind: "removed", oldLine: 2, newLine: null, text: "two" },
      { kind: "added", oldLine: null, newLine: 2, text: "TWO" },
      { kind: "same", oldLine: 3, newLine: 3, text: "three" },
      { kind: "added", oldLine: null, newLine: 4, text: "four" },
    ]);
  });

  it("shows a pure creation as added lines and a deletion as removed lines", () => {
    expect(diffLines("", "a\nb\n").rows).toEqual([
      { kind: "added", oldLine: null, newLine: 1, text: "a" },
      { kind: "added", oldLine: null, newLine: 2, text: "b" },
    ]);
    expect(diffLines("a\nb\n", "").rows).toEqual([
      { kind: "removed", oldLine: 1, newLine: null, text: "a" },
      { kind: "removed", oldLine: 2, newLine: null, text: "b" },
    ]);
  });

  it("keeps the surrounding lines aligned when lines are inserted in the middle", () => {
    const result = diffLines("a\nb\nc\nd\n", "a\nb\nx\ny\nc\nd\n");
    expect(result.rows.map((row) => row.kind)).toEqual(["same", "same", "added", "added", "same", "same"]);
    expect(result.rows.filter((row) => row.kind === "added").map((row) => row.newLine)).toEqual([3, 4]);
    expect(result.rows.filter((row) => row.kind === "same").map((row) => [row.oldLine, row.newLine])).toEqual([
      [1, 1], [2, 2], [3, 5], [4, 6],
    ]);
  });

  it("falls back to remove-all then add-all when the DP table would be too large", () => {
    const oldText = Array.from({ length: 2100 }, (_, i) => `old ${i}`).join("\n");
    const newText = Array.from({ length: 2100 }, (_, i) => `new ${i}`).join("\n");
    const result = diffLines(oldText, newText);
    expect(result.removed).toBe(2100);
    expect(result.added).toBe(2100);
    expect(result.same).toBe(0);
    expect(result.rows[0]).toEqual({ kind: "removed", oldLine: 1, newLine: null, text: "old 0" });
    expect(result.rows[2100]).toEqual({ kind: "added", oldLine: null, newLine: 1, text: "new 0" });
  });

  it("computes the same line totals with diffLineCounts without building rows", () => {
    const cases: [string, string][] = [
      ["", ""],
      ["a\nb\nc\n", "a\nB\nc\nd\n"],
      ["first\r\nsecond\r\nthird", "first\nsecond\nthird"],
      ["x\ny\nz", ""],
      [Array.from({ length: 150 }, (_, i) => `line ${i}`).join("\n"), Array.from({ length: 150 }, (_, i) => i === 75 ? "changed" : `line ${i}`).join("\n")],
    ];
    for (const [oldText, newText] of cases) {
      const full = diffLines(oldText, newText);
      expect(diffLineCounts(oldText, newText)).toEqual({ added: full.added, removed: full.removed, same: full.same });
    }
  });

  it("pairs changed lines into aligned left/right split rows with placeholders", () => {
    const result = diffLines("one\ntwo\nthree\n", "one\nTWO\nthree\nfour\n");
    const pairs = splitDiffRows(result.rows);
    expect(pairs.map((pair) => [pair.left?.text ?? null, pair.right?.text ?? null])).toEqual([
      ["one", "one"],
      ["two", "TWO"],
      ["three", "three"],
      [null, "four"],
    ]);
    expect(pairs.map((pair) => pair.left?.kind ?? null)).toEqual(["same", "removed", "same", null]);
    expect(pairs.map((pair) => pair.right?.kind ?? null)).toEqual(["same", "added", "same", "added"]);

    const removed = splitDiffRows(diffLines("alpha\nbeta\n", "").rows);
    expect(removed.map((pair) => [pair.left?.text ?? null, pair.right])).toEqual([
      ["alpha", null],
      ["beta", null],
    ]);
  });
});