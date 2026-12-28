// Block-level comparison: identical runs stay folded and only differing blocks
// open by default; close/suffix trimming aligns near duplicates and pairs a
// changed block into one "changed" row.
import { expect, it } from "vitest";
import {
  commonTextSpans,
  compareBlocks,
  compareSegments,
  compareSignature,
  duplicateEvidence,
  flattenBlocks,
} from "./similarCompare";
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

it("aligns large near-duplicate pages beyond the DP cell budget", () => {
  const total = 2200;
  const left = Array.from({ length: total }, (_, i) =>
    block(`l${i}`, `section ${i} explains step ${i} of the workflow`));
  const right = left.map((item, i) => block(`r${i}`, item.raw));
  right[0] = block("r0", "opening section rewritten differently");
  right.splice(1100, 0, block("inserted", "a new inserted section between existing steps"));
  right[total] = block(`r${total}`, "closing section rewritten differently");
  const result = compareBlocks(left, right);
  expect(result.diff).toBe(3);
  expect(result.rows.filter((row) => row.kind === "added").map((row) => row.right?.raw))
    .toEqual(["a new inserted section between existing steps"]);
  expect(result.rows.filter((row) => row.kind === "changed").map((row) => row.right?.raw)).toEqual([
    "opening section rewritten differently",
    "closing section rewritten differently",
  ]);
  expect(result.same).toBe(total - 2);
});

it("marks whole duplicate rows and moved blocks across pages", () => {
  const left = [block("a", "shared one"), block("b", "moved block content"), block("c", "unique alpha")];
  const right = [block("a", "shared one"), block("c", "unique alpha"), block("b", "moved block content")];
  const result = compareBlocks(left, right);
  const evidence = duplicateEvidence(result.rows);
  const mark = (i: number) => evidence.byRow.get(result.rows[i]);
  expect(result.rows.map((row) => row.kind)).toEqual(["same", "added", "same", "removed"]);
  expect(mark(0)?.left?.whole && mark(0)?.right?.whole).toBe(true);
  expect(mark(1)?.right?.whole).toBe(true);
  expect(mark(1)?.left).toBeUndefined();
  expect(mark(3)?.left?.whole).toBe(true);
  expect(mark(3)?.right).toBeUndefined();
  expect(evidence.blocks).toBe(4);
});

it("highlights shared fragments inside changed blocks, including Chinese text", () => {
  const left = "the release checklist includes deploy verify and rollback steps";
  const right = "the release checklist includes deploy verify and monitoring steps";
  const result = compareBlocks([block("a", left)], [block("b", right)]);
  const mark = duplicateEvidence(result.rows).byRow.get(result.rows[0]);
  expect(mark?.left?.whole).toBe(false);
  expect(mark?.right?.whole).toBe(false);
  const leftText = (mark?.left?.spans ?? []).map((span) => left.slice(span.start, span.end)).join("");
  expect(leftText).toContain("release checklist includes deploy verify and");
  expect(leftText).toContain("steps");
  expect((mark?.right?.spans ?? []).map((span) => right.slice(span.start, span.end)).join(""))
    .toContain("release checklist includes deploy verify and");
  const evidence = duplicateEvidence(result.rows);
  expect(evidence.partial).toBe(1);

  const chineseLeft = "第一步准备模型并校验配置";
  const chineseRight = "第一步准备模型并启动服务";
  const spans = commonTextSpans(chineseLeft, chineseRight);
  expect(spans.left.map((span) => chineseLeft.slice(span.start, span.end)).join("")).toContain("第一步准备模型并");
});

it("ignores short accidental overlaps when marking partial duplicates", () => {
  expect(commonTextSpans("int x = 1", "int y = 2")).toEqual({ left: [], right: [] });
});