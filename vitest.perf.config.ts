import { defineConfig } from "vitest/config";
import base from "./vitest.config";

// The two wall-clock budgets run alone, one worker, with retries: a performance
// gate asks whether this machine can do the work inside the budget at least
// once, not whether it can do it in the same instant as five other test files.
// The sharded default suite still runs their correctness work with the timing
// gate off (`TINE_PERF_GATE` unset).
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ["src/selectionColdCost.test.ts", "src/document/admissionBudgets.test.ts"],
    setupFiles: [...(base.test!.setupFiles as string[]), "./src/testSetup.perf.ts"],
    maxWorkers: 1,
    minWorkers: 1,
    retry: 2,
  },
});
