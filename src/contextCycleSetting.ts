// Configuration for the "Show context" buttons in reference and query panels.
// Each Show click advances through the configured cycle and cumulatively
// reveals sibling blocks above/below the match; the result is stored on the
// link block as the `tine.context` block property (`above=5 below=10`). Cancel
// reverses the cycle one layer at a time.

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

/** The block property holding a link block's shown-context counts. `tine.*` is
 *  Tine's view state, hidden from rendered property chips. */
export const CONTEXT_PROPERTY_KEY = "tine.context";

export const EMPTY_CONTEXT_EXPANSION: ContextExpansion = { above: 0, below: 0 };

export function contextExpansionIsEmpty(expansion: ContextExpansion): boolean {
  return expansion.above <= 0 && expansion.below <= 0;
}

/** One property value: how many sibling blocks are shown above and below. */
export function formatContextExpansion(expansion: ContextExpansion): string {
  const above = Math.max(0, Math.round(expansion.above));
  const below = Math.max(0, Math.round(expansion.below));
  return `above=${above} below=${below}`;
}

/** Parse `above=N below=M`; null when the text carries no count. */
export function parseContextExpansion(value: string | null | undefined): ContextExpansion | null {
  const text = value?.trim();
  if (!text) return null;
  const above = /\babove\s*[=:]\s*(\d+)\b/i.exec(text);
  const below = /\bbelow\s*[=:]\s*(\d+)\b/i.exec(text);
  if (!above && !below) return null;
  const read = (match: RegExpExecArray | null) =>
    match ? Math.min(Number(match[1]), CONTEXT_CYCLE_MAX_COUNT * 100) : 0;
  return { above: read(above), below: read(below) };
}

/** How many configured cycle steps produced `expansion`; null when the counts
 *  do not match a cumulative state (hand-edited value or changed cycle). */
export function contextLayersFor(
  expansion: ContextExpansion,
  steps: readonly ContextCycleStep[] = DEFAULT_CONTEXT_CYCLE,
): number | null {
  const above = Math.max(0, Math.round(expansion.above));
  const below = Math.max(0, Math.round(expansion.below));
  if (above === 0 && below === 0) return 0;
  const active = steps.length ? steps : DEFAULT_CONTEXT_CYCLE;
  let currentAbove = 0;
  let currentBelow = 0;
  const cap = Math.min(100_000, Math.max(above, below) + active.length + 1);
  for (let clicks = 1; clicks <= cap; clicks++) {
    const step = active[(clicks - 1) % active.length];
    if (step.direction === "above" || step.direction === "both") currentAbove += step.count;
    if (step.direction === "below" || step.direction === "both") currentBelow += step.count;
    if (currentAbove === above && currentBelow === below) return clicks;
    if (currentAbove > above || currentBelow > below) return null;
  }
  return null;
}

/** The step the next Show context click applies for this expansion. */
export function contextNextStep(
  expansion: ContextExpansion,
  steps: readonly ContextCycleStep[] = DEFAULT_CONTEXT_CYCLE,
): ContextCycleStep | undefined {
  const active = steps.length ? steps : DEFAULT_CONTEXT_CYCLE;
  const layers = contextLayersFor(expansion, active);
  return active[(layers ?? 0) % active.length];
}

/** One Show context click from `expansion`: adds the next cycle step. */
export function advanceContextExpansion(
  expansion: ContextExpansion,
  steps: readonly ContextCycleStep[] = DEFAULT_CONTEXT_CYCLE,
): ContextExpansion {
  const step = contextNextStep(expansion, steps);
  if (!step) return { ...expansion };
  return {
    above: expansion.above + (step.direction === "above" || step.direction === "both" ? step.count : 0),
    below: expansion.below + (step.direction === "below" || step.direction === "both" ? step.count : 0),
  };
}

/** One Cancel click from `expansion`: removes the last layer the cycle added.
 *  Foreign or hand-edited counts subtract the last configured step that fits. */
export function retreatContextExpansion(
  expansion: ContextExpansion,
  steps: readonly ContextCycleStep[] = DEFAULT_CONTEXT_CYCLE,
): ContextExpansion {
  if (contextExpansionIsEmpty(expansion)) return { above: 0, below: 0 };
  const active = steps.length ? steps : DEFAULT_CONTEXT_CYCLE;
  const layers = contextLayersFor(expansion, active);
  if (layers !== null) return layers === 0 ? { above: 0, below: 0 } : contextExpansionFor(layers - 1, active);
  for (let i = active.length - 1; i >= 0; i--) {
    const step = active[i]!;
    const above = step.direction === "above" || step.direction === "both" ? step.count : 0;
    const below = step.direction === "below" || step.direction === "both" ? step.count : 0;
    if ((above > 0 || below > 0) && above <= expansion.above && below <= expansion.below) {
      return { above: expansion.above - above, below: expansion.below - below };
    }
  }
  return { above: 0, below: 0 };
}

/** Per-link Show/Cancel state over the link block's stored expansion. */
export interface ContextCycleState {
  expansion: () => ContextExpansion;
  nextStep: () => ContextCycleStep | undefined;
  canCancel: () => boolean;
  advance: () => void;
  cancel: () => void;
}

export function contextCycleState(
  read: () => ContextExpansion,
  write: (next: ContextExpansion) => void,
): ContextCycleState {
  return {
    expansion: read,
    nextStep: () => contextNextStep(read(), contextCycle()),
    canCancel: () => !contextExpansionIsEmpty(read()),
    advance: () => write(advanceContextExpansion(read(), contextCycle())),
    cancel: () => write(retreatContextExpansion(read(), contextCycle())),
  };
}

/** Test seam: set the cycle without persisting and seed the write tracker. */
export function resetContextCycleForTests(steps: readonly ContextCycleStep[] = DEFAULT_CONTEXT_CYCLE): void {
  setCycle(normalizeContextCycle(steps));
  seedPreference(cycle);
}
