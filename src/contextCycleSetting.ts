// Device-local configuration for the "Show context" button in reference and
// query panels. Each click advances through the cycle and cumulatively reveals
// that step's sibling blocks above and/or below every matched block.

import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg, renderEnglish } from "./i18n";
import { loadPreference, seedPreference, writePreference } from "./preferenceWrites";

export type ContextCycleDirection = "above" | "below" | "both";

export interface ContextCycleStep {
  direction: ContextCycleDirection;
  count: number;
}

export interface ContextExpansion {
  above: number;
  below: number;
}

export const CONTEXT_CYCLE_MAX_STEPS = 6;
export const CONTEXT_CYCLE_MAX_COUNT = 200;
export const DEFAULT_CONTEXT_CYCLE: readonly ContextCycleStep[] = [
  { direction: "below", count: 10 },
  { direction: "above", count: 5 },
];

const KEY = "context_cycle";

function cleanCount(value: unknown): number | null {
  const count = Number(value);
  if (!Number.isFinite(count) || count < 1) return null;
  return Math.min(CONTEXT_CYCLE_MAX_COUNT, Math.round(count));
}

/** Valid steps only, at most the cap; empty or malformed input falls back to
 *  the default cycle so the button always does something predictable. */
export function normalizeContextCycle(steps: readonly unknown[]): ContextCycleStep[] {
  const normalized: ContextCycleStep[] = [];
  for (const raw of steps) {
    if (!raw || typeof raw !== "object") continue;
    const { direction, count: value } = raw as { direction?: unknown; count?: unknown };
    if (direction !== "above" && direction !== "below" && direction !== "both") continue;
    const count = cleanCount(value);
    if (count === null) continue;
    normalized.push({ direction, count });
    if (normalized.length >= CONTEXT_CYCLE_MAX_STEPS) break;
  }
  return normalized.length ? normalized : DEFAULT_CONTEXT_CYCLE.map((step) => ({ ...step }));
}

export function parseContextCycle(value: string): ContextCycleStep[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return normalizeContextCycle(Array.isArray(parsed) ? parsed : []);
  } catch {
    return normalizeContextCycle([]);
  }
}

/** Cumulative sibling counts after `clicks` presses of the cycle button. */
export function contextExpansionFor(clicks: number, steps: readonly ContextCycleStep[] = DEFAULT_CONTEXT_CYCLE): ContextExpansion {
  const expansion: ContextExpansion = { above: 0, below: 0 };
  const active = steps.length ? steps : DEFAULT_CONTEXT_CYCLE;
  for (let click = 0; click < clicks; click++) {
    const step = active[click % active.length];
    if (step.direction === "above" || step.direction === "both") expansion.above += step.count;
    if (step.direction === "below" || step.direction === "both") expansion.below += step.count;
  }
  return expansion;
}

const [cycle, setCycle] = createSignal<ContextCycleStep[]>(normalizeContextCycle(DEFAULT_CONTEXT_CYCLE));

/** Reactive: the configured click cycle for both panels' context buttons. */
export const contextCycle = cycle;

export function setContextCycle(steps: readonly ContextCycleStep[]): void {
  const normalized = normalizeContextCycle(steps);
  writePreference(cycle, setCycle, normalized, (value) => backend().setAppString(KEY, JSON.stringify(value)), msg("toast-save-context-cycle-failed"));
}

export function initContextCycle(): Promise<void> {
  return loadPreference(cycle, setCycle, () => backend().getAppString(KEY, JSON.stringify(DEFAULT_CONTEXT_CYCLE)), parseContextCycle, renderEnglish(msg("settings-ui-context-cycle")));
}

/** Per-link click state: each click advances the cycle and accumulation. */
export interface ContextCycleState {
  clicks: () => number;
  expansion: () => ContextExpansion;
  nextStep: () => ContextCycleStep | undefined;
  advance: () => void;
  reset: () => void;
}

/** One link's cycle state held inside a shared per-occurrence click map. */
export function contextCycleStateAt(
  key: string,
  read: () => Readonly<Record<string, number>>,
  write: (next: Record<string, number> | ((previous: Record<string, number>) => Record<string, number>)) => void,
): ContextCycleState {
  const clicks = () => read()[key] ?? 0;
  return {
    clicks,
    expansion: () => contextExpansionFor(clicks(), contextCycle()),
    nextStep: () => {
      const steps = contextCycle();
      return steps.length ? steps[clicks() % steps.length] : undefined;
    },
    advance: () => write((previous) => ({ ...previous, [key]: (previous[key] ?? 0) + 1 })),
    reset: () => write((previous) => {
      if (!(key in previous)) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    }),
  };
}

/** Test seam: set the cycle without persisting and seed the write tracker. */
export function resetContextCycleForTests(steps: readonly ContextCycleStep[] = DEFAULT_CONTEXT_CYCLE): void {
  setCycle(normalizeContextCycle(steps));
  seedPreference(cycle);
}
