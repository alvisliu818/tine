// The serial performance-budget step: turn on the wall-clock gates that the
// sharded suites keep off (another worker's scheduler pause is not this code's
// cost). See vitest.perf.config.ts and `pnpm run test:perf`.
process.env.TINE_PERF_GATE = "1";
