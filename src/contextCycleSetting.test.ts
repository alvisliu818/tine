import { afterEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  CONTEXT_CYCLE_MAX_COUNT, CONTEXT_CYCLE_MAX_STEPS, DEFAULT_CONTEXT_CYCLE, advanceContextExpansion,
  contextCycle, contextCycleState, contextExpansionFor, contextExpansionIsEmpty, contextLayersFor,
  contextNextStep, formatContextExpansion, initContextCycle, normalizeContextCycle,
  parseContextCycle, parseContextExpansion, resetContextCycleForTests, retreatContextExpansion,
  setContextCycle,
} from "./contextCycleSetting";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  resetContextCycleForTests();
  vi.restoreAllMocks();
});

it("cycles down 10 then up 5 by default, cumulatively", () => {
  expect(contextExpansionFor(0)).toEqual({ above: 0, below: 0 });
  expect(contextExpansionFor(1)).toEqual({ above: 0, below: 10 });
  expect(contextExpansionFor(2)).toEqual({ above: 5, below: 10 });
  expect(contextExpansionFor(3)).toEqual({ above: 5, below: 20 });
  expect(contextExpansionFor(4)).toEqual({ above: 10, below: 20 });
});

it("supports a single both-sides step and repeats it on every click", () => {
  const steps = [{ direction: "both" as const, count: 10 }];
  expect(contextExpansionFor(1, steps)).toEqual({ above: 10, below: 10 });
  expect(contextExpansionFor(2, steps)).toEqual({ above: 20, below: 20 });
});

it("normalizes malformed cycles and clamps counts and step count", () => {
  expect(parseContextCycle("not json")).toEqual(DEFAULT_CONTEXT_CYCLE);
  expect(parseContextCycle("[]")).toEqual(DEFAULT_CONTEXT_CYCLE);
  expect(parseContextCycle(JSON.stringify([
    { direction: "sideways", count: 2 },
    { direction: "above", count: 0 },
    { direction: "above", count: 9999 },
    { direction: "both", count: "7" },
  ]))).toEqual([
    { direction: "above", count: CONTEXT_CYCLE_MAX_COUNT },
    { direction: "both", count: 7 },
  ]);
  expect(normalizeContextCycle(Array.from({ length: 10 }, () => ({ direction: "below", count: 1 }))))
    .toHaveLength(CONTEXT_CYCLE_MAX_STEPS);
});

it("persists edits and loads the saved cycle through the device preference", async () => {
  const read = vi.spyOn(backend(), "getAppString").mockResolvedValue(JSON.stringify([{ direction: "above", count: 3 }]));
  await initContextCycle();
  expect(read).toHaveBeenCalledOnce();
  expect(contextCycle()).toEqual([{ direction: "above", count: 3 }]);

  const saved = vi.spyOn(backend(), "setAppString").mockResolvedValue();
  setContextCycle([{ direction: "both", count: 4 }]);
  await tick();
  expect(contextCycle()).toEqual([{ direction: "both", count: 4 }]);
  expect(saved).toHaveBeenCalledWith("context_cycle", JSON.stringify([{ direction: "both", count: 4 }]));
});

it("formats and parses the stored above/below counts", () => {
  expect(formatContextExpansion({ above: 5, below: 10 })).toBe("above=5 below=10");
  expect(parseContextExpansion("above=5 below=10")).toEqual({ above: 5, below: 10 });
  expect(parseContextExpansion("below=3")).toEqual({ above: 0, below: 3 });
  expect(parseContextExpansion("above: 7")).toEqual({ above: 7, below: 0 });
  expect(parseContextExpansion("garbage")).toBeNull();
  expect(parseContextExpansion("")).toBeNull();
  expect(parseContextExpansion(null)).toBeNull();
  expect(contextExpansionIsEmpty({ above: 0, below: 0 })).toBe(true);
  expect(contextExpansionIsEmpty({ above: 0, below: 10 })).toBe(false);
});

it("finds the cycle layer that produced stored counts", () => {
  expect(contextLayersFor({ above: 0, below: 0 })).toBe(0);
  expect(contextLayersFor({ above: 0, below: 10 })).toBe(1);
  expect(contextLayersFor({ above: 5, below: 10 })).toBe(2);
  expect(contextLayersFor({ above: 5, below: 20 })).toBe(3);
  expect(contextLayersFor({ above: 3, below: 7 })).toBeNull();
});

it("advances and reverses the cycle one layer at a time", () => {
  let expansion = { above: 0, below: 0 };
  expect(contextNextStep(expansion)).toEqual({ direction: "below", count: 10 });
  expansion = advanceContextExpansion(expansion);
  expect(expansion).toEqual({ above: 0, below: 10 });
  expect(contextNextStep(expansion)).toEqual({ direction: "above", count: 5 });
  expansion = advanceContextExpansion(expansion);
  expect(expansion).toEqual({ above: 5, below: 10 });
  expect(retreatContextExpansion(expansion)).toEqual({ above: 0, below: 10 });
  expect(retreatContextExpansion({ above: 0, below: 10 })).toEqual({ above: 0, below: 0 });
  expect(retreatContextExpansion({ above: 0, below: 15 })).toEqual({ above: 0, below: 5 });
});

it("drives per-link state from the stored expansion", () => {
  let expansion = { above: 0, below: 0 };
  const state = contextCycleState(() => expansion, (next) => { expansion = next; });
  expect(state.expansion()).toEqual({ above: 0, below: 0 });
  expect(state.canCancel()).toBe(false);
  expect(state.nextStep()).toEqual({ direction: "below", count: 10 });
  state.advance();
  expect(expansion).toEqual({ above: 0, below: 10 });
  expect(state.canCancel()).toBe(true);
  expect(state.nextStep()).toEqual({ direction: "above", count: 5 });
  state.advance();
  expect(expansion).toEqual({ above: 5, below: 10 });
  state.cancel();
  expect(expansion).toEqual({ above: 0, below: 10 });
  state.cancel();
  expect(expansion).toEqual({ above: 0, below: 0 });
  expect(state.canCancel()).toBe(false);
});
