import { afterEach, describe, expect, it, vi } from "vitest";
import { installBackgroundAutosave } from "./backgroundAutosave";
import { flushAll, resetStore, setRaw } from "./document";
import { loadSingle } from "./document/workingSet";
import { bindTestHost, submittedPages } from "./document/host/wiring.test.support";
import { backend } from "./backend";
import { endEdit } from "./editorController";

afterEach(() => {
  vi.restoreAllMocks();
  resetStore();
});

function fakeWindow() {
  const hooks: { focusLost(): void } = { focusLost: () => {} };
  const cleanup = vi.fn();
  const subscribe = vi.fn(async (next: typeof hooks) => {
    hooks.focusLost = next.focusLost;
    return cleanup;
  });
  return { hooks, cleanup, subscribe };
}

describe("window background auto-save", () => {
  it("ignores focus loss while the switch is off", async () => {
    const win = fakeWindow();
    const save = vi.fn();
    let enabled = false;
    const dispose = installBackgroundAutosave({ enabled: () => enabled, save, subscribe: win.subscribe });
    await Promise.resolve();
    win.hooks.focusLost();
    await Promise.resolve();
    expect(save).not.toHaveBeenCalled();
    enabled = true;
    win.hooks.focusLost();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    dispose();
    expect(win.cleanup).toHaveBeenCalledOnce();
  });

  it("coalesces duplicate focus-loss signals while a save is running", async () => {
    const win = fakeWindow();
    let finish!: () => void;
    const save = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const dispose = installBackgroundAutosave({ enabled: () => true, save, subscribe: win.subscribe });
    await Promise.resolve();
    win.hooks.focusLost();
    win.hooks.focusLost();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save).toHaveBeenCalledOnce();
    finish();
    await Promise.resolve();
    dispose();
    expect(win.cleanup).toHaveBeenCalledOnce();
  });

  it("honors a late listener registration after dispose", async () => {
    let resolve!: (cleanup: () => void) => void;
    const cleanup = vi.fn();
    const dispose = installBackgroundAutosave({
      enabled: () => true,
      save: () => {},
      subscribe: () => new Promise<() => void>((r) => { resolve = r; }),
    });
    dispose();
    resolve(cleanup);
    await Promise.resolve();
    await Promise.resolve();
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("flushes a dirty page through the real host path", async () => {
    loadSingle({ name: "Bg", kind: "page", title: "Bg", pre_block: null, id: "pages/Bg.md", rev: "r1",
      blocks: [{ id: "leaf", raw: "old", collapsed: false, children: [] }] });
    await bindTestHost();
    const write = vi.spyOn(backend(), "pageSubmit");
    setRaw("leaf", "before background");
    const win = fakeWindow();
    const dispose = installBackgroundAutosave({
      enabled: () => true,
      save: async () => { endEdit("blur"); await flushAll(); },
      subscribe: win.subscribe,
    });
    await Promise.resolve();
    win.hooks.focusLost();
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(submittedPages(write)[0].blocks[0].raw).toBe("before background");
    dispose();
  });
});
