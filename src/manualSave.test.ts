import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { initParser } from "./render/parse";
import { backend } from "./backend";
import { flushAll, isDirty, resetStore, setRaw, unsavedDrafts } from "./document";
import { loadRoutedPage } from "./document/workingSet";
import { bindTestHost, submittedPages } from "./document/host/wiring.test.support";
import { backgroundAutoSave, initManualSaveSetting, resetBackgroundAutoSaveForTests, setBackgroundAutoSave, setExitEditAutoSave, setManualSave } from "./manualSave";
import { saveActiveDocument } from "./saveDocument";
import { installBackgroundFlush } from "./backgroundFlush";
import { setGraphMeta } from "./graphSession";
import { endEdit, startEditing } from "./editorController";

beforeAll(() => initParser());
afterEach(() => {
  setManualSave(false);
  setExitEditAutoSave(false);
  resetBackgroundAutoSaveForTests(false);
  resetStore();
  vi.restoreAllMocks();
});

function loadPage() {
  loadRoutedPage({ name: "Manual", kind: "page", title: "Manual", id: "pages/Manual.md", rev: "r1", pre_block: null,
    blocks: [{ id: "m1", raw: "old", collapsed: false, children: [] }] } as never);
}

it("manual-save mode keeps edits dirty until Ctrl+S (flushAll), and reports them as unsaved", async () => {
  setManualSave(true);
  loadPage();
  await bindTestHost();
  const submit = vi.spyOn(backend(), "pageSubmit");
  setRaw("m1", "new");
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(submit).not.toHaveBeenCalled();
  expect(isDirty("Manual")).toBe(true);
  expect(unsavedDrafts().some((draft) => draft.name === "Manual" && draft.state === "Not saved")).toBe(true);
  // Ctrl+S / flushAll sends the dirty input and waits for publication.
  expect(await flushAll()).toBe(true);
  expect(submittedPages(submit, "Manual").some((dto) => JSON.stringify(dto).includes("new"))).toBe(true);
  expect(isDirty("Manual")).toBe(false);
});

it("hiding the window does not autosave dirty input in manual-save mode", async () => {
  setManualSave(true);
  loadPage();
  await bindTestHost();
  const submit = vi.spyOn(backend(), "pageSubmit");
  setRaw("m1", "while hidden");
  const handlers = new Map<string, () => void>();
  const dispose = installBackgroundFlush({
    endEdit: () => {},
    flushAll: () => flushAll(),
    closeInFlight: () => false,
    isHidden: () => true,
    externalActivityHeld: () => false,
    addEventListener: ((name: string, fn: () => void) => { handlers.set(name, fn); }) as typeof document.addEventListener,
    removeEventListener: ((name: string) => { handlers.delete(name); }) as typeof document.removeEventListener,
  });
  handlers.get("visibilitychange")!();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(submit).not.toHaveBeenCalled();
  expect(isDirty("Manual")).toBe(true);
  dispose();
});

it("background auto-save switch lets hiding the window save dirty input in manual-save mode", async () => {
  setManualSave(true);
  resetBackgroundAutoSaveForTests(true);
  loadPage();
  await bindTestHost();
  const submit = vi.spyOn(backend(), "pageSubmit");
  setRaw("m1", "while in background");
  const handlers = new Map<string, () => void>();
  const dispose = installBackgroundFlush({
    endEdit: () => {},
    flushAll: () => flushAll(),
    closeInFlight: () => false,
    isHidden: () => true,
    externalActivityHeld: () => false,
    addEventListener: ((name: string, fn: () => void) => { handlers.set(name, fn); }) as typeof document.addEventListener,
    removeEventListener: ((name: string) => { handlers.delete(name); }) as typeof document.removeEventListener,
  });
  handlers.get("visibilitychange")!();
  await vi.waitFor(() => expect(submit).toHaveBeenCalled());
  expect(submittedPages(submit, "Manual").some((dto) => JSON.stringify(dto).includes("while in background"))).toBe(true);
  expect(isDirty("Manual")).toBe(false);
  dispose();
});

it("saveActiveDocument saves dirty pages on demand and toasts the result", async () => {
  setGraphMeta({ root: "C:/test-graph" } as never);
  setManualSave(true);
  loadPage();
  await bindTestHost();
  const submit = vi.spyOn(backend(), "pageSubmit");
  setRaw("m1", "saved by shortcut");
  await saveActiveDocument();
  expect(submittedPages(submit, "Manual").some((dto) => JSON.stringify(dto).includes("saved by shortcut"))).toBe(true);
  expect(isDirty("Manual")).toBe(false);
});

it("exit-edit auto-save switch controls saving when block editing ends", async () => {
  setManualSave(true);
  setExitEditAutoSave(false);
  loadPage();
  await bindTestHost();
  const submit = vi.spyOn(backend(), "pageSubmit");
  setRaw("m1", "changed before blur");
  startEditing("m1", 0);
  endEdit("blur");
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(submit).not.toHaveBeenCalled();
  expect(isDirty("Manual")).toBe(true);

  setExitEditAutoSave(true);
  startEditing("m1", 0);
  endEdit("blur");
  await vi.waitFor(() => expect(submit).toHaveBeenCalled());
  await vi.waitFor(() => expect(isDirty("Manual")).toBe(false));
  expect(submittedPages(submit, "Manual").some((dto) => JSON.stringify(dto).includes("changed before blur"))).toBe(true);
});

it("persists the background auto-save choice on this device", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setBackgroundAutoSave(true);
  expect(backgroundAutoSave()).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(saved).toHaveBeenCalledWith("background_autosave", true);
});

it("asks for the device choice with the platform default (manual save on desktop)", async () => {
  const read = vi.spyOn(backend(), "getAppBool");
  await initManualSaveSetting();
  expect(read).toHaveBeenCalledWith("manual_save", true);
  expect(read).toHaveBeenCalledWith("minimize_autosave", true);
  expect(read).toHaveBeenCalledWith("background_autosave", false);
});
