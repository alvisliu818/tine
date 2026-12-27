// Block-level comparison: identical runs stay folded and only differing blocks
// open by default; close/suffix trimming aligns near duplicates and pairs a
// changed block into one "changed" row.
import { expect, it } from "vitest";
import { compareBlocks, compareSegments, compareSignature, flattenBlocks } from "./similarCompare";
import type { BlockDto } from "./types";

const block = (id: string, raw: string, children: BlockDto[] = []): BlockDto => ({
  id, raw, collapsed: false, children,
});

it("normalizes line endings and trailing whitespace but keeps content changes", () => {
  expect(compareSignature("alpha  \r\nbeta\t")).toBe(compareSignature("alpha\nbeta"));
  expect(compareSignature("Alpha")).not.toBe(compareSignature("alpha"));
  expect(compareSignature("alpha beta")).not.toBe(compareSignature("alpha  beta"));
});

it("flattens nested blocks in document order with depth", () => {
  const tree = [block("a", "one", [block("b", "two", [block("c", "three")]), block("d", "four")]), block("e", "five")];
  expect(flattenBlocks(tree).map((b) => `${b.depth}:${b.raw}`)).toEqual([
    "0:one", "1:two", "2:three", "1:four", "0:five",
  ]);
});

it("folds identical runs and highlights only the changed block", () => {
  const origin = [block("1", "h1", [])];
  const copy = [block("1", "h1", [])];
  for (let i = 0; i < 8; i++) {
    const raw = `section ${i} explains the workflow step ${i} in detail`;
    origin.push(block(`o${i}`, raw));
    copy.push(block(`c${i}`, i === 5 ? "section 5 now points at a completely different procedure" : raw));
  }
  const result = compareBlocks(origin, copy);
  expect(result.same).toBe(8);
  expect(result.diff).toBe(1);
  const changed = result.rows.filter((row) => row.kind !== "same");
  expect(changed).toHaveLength(1);
  expect(changed[0]).toMatchObject({
    kind: "changed",
    left: { raw: "section 5 explains the workflow step 5 in detail", depth: 0 },
    right: { raw: "section 5 now points at a completely different procedure", depth: 0 },
  });
  const segments = compareSegments(result.rows);
  expect(segments.map((s) => s.kind)).toEqual(["same", "diff", "same"]);
  expect(segments[0].kind === "same" && segments[0].rows.length).toBe(6);
  expect(segments[2].kind === "same" && segments[2].rows.length).toBe(2);
});

it("reports additions and removals around folded identical runs", () => {
  const left = [block("a", "one"), block("c", "three")];
  const right = [block("a", "one"), block("d", "extra"), block("c", "three"), block("e", "tail")];
  const result = compareBlocks(left, right);
  expect(result.rows.map((row) => row.kind)).toEqual(["same", "added", "same", "added"]);
  expect(result.rows[1].right?.raw).toBe("extra");
  expect(result.rows[3].right?.raw).toBe("tail");
  expect(result.same).toBe(2);
  expect(result.diff).toBe(2);
  expect(result.rows.every((row) => row.kind !== "same" || row.left?.raw === row.right?.raw)).toBe(true);
  const removal = compareBlocks(
    [block("a", "one"), block("b", "two"), block("c", "three")],
    [block("a", "one"), block("c", "three")],
  );
  expect(removal.rows.map((row) => row.kind)).toEqual(["same", "removed", "same"]);
  expect(removal.rows[1].left?.raw).toBe("two");
});

it("pairs a replaced block as one changed row", () => {
  const result = compareBlocks(
    [block("a", "one"), block("b", "old line"), block("c", "three")],
    [block("a", "one"), block("d", "new line"), block("c", "three")],
  );
  expect(result.rows.map((row) => row.kind)).toEqual(["same", "changed", "same"]);
  expect(result.rows[1]).toMatchObject({ left: { raw: "old line" }, right: { raw: "new line" } });
  expect(result.same).toBe(2);
  expect(result.diff).toBe(1);
});

it("handles empty and identical pages", () => {
  expect(compareBlocks([], [])).toEqual({ rows: [], same: 0, diff: 0 });
  const same = compareBlocks([block("a", "one"), block("b", "two")], [block("a", "one"), block("b", "two")]);
  expect(same.same).toBe(2);
  expect(same.diff).toBe(0);
  expect(same.rows.every((row) => row.kind === "same")).toBe(true);
});