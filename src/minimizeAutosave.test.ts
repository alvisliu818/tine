import { afterEach, describe, expect, it, vi } from "vitest";
import { installMinimizeAutosave } from "./minimizeAutosave";
import { flushAll, resetStore, setRaw } from "./document";
import { loadSingle } from "./document/workingSet";
import { bindTestHost, submittedPages } from "./document/host/wiring.test.support";
import { backend } from "./backend";
import { endEdit } from "./editorController";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetStore();
});

function fakeWindow(initial = false) {
  let minimized = initial;
  const hooks: { minimized(): void; focusLost(): void } = { minimized: () => {}, focusLost: () => {} };
  const cleanup = vi.fn();
  const subscribe = vi.fn(async (next: typeof hooks) => {
    hooks.minimized = next.minimized;
    hooks.focusLost = next.focusLost;
    return cleanup;
  });
  return {
    hooks,
    cleanup,
    subscribe,
    setMinimized(value: boolean) { minimized = value; },
    isMinimized: vi.fn(async () => minimized),
  };
}

describe("minimize auto-save", () => {
  it("coalesces duplicate minimize signals while a save is running", async () => {
    const win = fakeWindow(true);
    let finish!: () => void;
    const save = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const dispose = installMinimizeAutosave({ enabled: () => true, isMinimized: win.isMinimized, save, subscribe: win.subscribe });
    await Promise.resolve();
    win.hooks.minimized();
    win.hooks.minimized();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save).toHaveBeenCalledOnce();
    finish();
    await Promise.resolve();
    dispose();
    expect(win.cleanup).toHaveBeenCalledOnce();
  });

  it("ignores ordinary resizes and disabled saves", async () => {
    const win = fakeWindow(false);
    const save = vi.fn();
    let enabled = true;
    const dispose = installMinimizeAutosave({ enabled: () => enabled, isMinimized: win.isMinimized, save, subscribe: win.subscribe });
    await Promise.resolve();
    win.hooks.minimized();
    await Promise.resolve();
    expect(save).not.toHaveBeenCalled();
    win.setMinimized(true);
    enabled = false;
    win.hooks.minimized();
    await Promise.resolve();
    expect(save).not.toHaveBeenCalled();
    dispose();
  });

  it("checks after a focus loss settles (macOS miniaturize) and cancels on dispose", async () => {
    vi.useFakeTimers();
    const win = fakeWindow(true);
    const save = vi.fn();
    const dispose = installMinimizeAutosave({ enabled: () => true, isMinimized: win.isMinimized, save, subscribe: win.subscribe, focusSettleMs: 400 });
    await Promise.resolve();
    win.hooks.focusLost();
    await vi.advanceTimersByTimeAsync(399);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await Promise.resolve();
    expect(save).toHaveBeenCalledOnce();
    win.hooks.focusLost();
    dispose();
    await vi.advanceTimersByTimeAsync(400);
    await Promise.resolve();
    expect(save).toHaveBeenCalledOnce();
  });

  it("flushes a dirty page through the real host path", async () => {
    loadSingle({ name: "Min", kind: "page", title: "Min", pre_block: null, id: "pages/Min.md", rev: "r1",
      blocks: [{ id: "leaf", raw: "old", collapsed: false, children: [] }] });
    await bindTestHost();
    const write = vi.spyOn(backend(), "pageSubmit");
    setRaw("leaf", "before minimize");
    const win = fakeWindow(true);
    const dispose = installMinimizeAutosave({
      enabled: () => true,
      isMinimized: win.isMinimized,
      save: async () => { endEdit("blur"); await flushAll(); },
      subscribe: win.subscribe,
    });
    await Promise.resolve();
    win.hooks.minimized();
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(submittedPages(write)[0].blocks[0].raw).toBe("before minimize");
    dispose();
  });

  it("honors a late listener registration after dispose", async () => {
    let resolve!: (cleanup: () => void) => void;
    const cleanup = vi.fn();
    const dispose = installMinimizeAutosave({
      enabled: () => true,
      isMinimized: async () => true,
      save: () => {},
      subscribe: () => new Promise<() => void>((r) => { resolve = r; }),
    });
    dispose();
    resolve(cleanup);
    await Promise.resolve();
    await Promise.resolve();
    expect(cleanup).toHaveBeenCalledOnce();
  });
});
