import { afterEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import { initPasteSettings, pasteEntersEdit, resetPasteSettingsForTests, setPasteEntersEdit } from "./pasteSettings";
import { setToasts, toasts } from "./toasts";

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
afterEach(() => {
  vi.restoreAllMocks();
  resetPasteSettingsForTests();
  setToasts([]);
});

it("defaults to staying in reading mode and restores the saved choice", async () => {
  expect(pasteEntersEdit()).toBe(false);
  const read = vi.spyOn(backend(), "getAppBool").mockImplementation(async (_key, fallback) => fallback);
  await initPasteSettings();
  expect(read).toHaveBeenCalledWith("paste_enter_edit", false);
  expect(pasteEntersEdit()).toBe(false);
  read.mockResolvedValue(true);
  await initPasteSettings();
  expect(pasteEntersEdit()).toBe(true);
});

it("persists the switch and rolls back a failed write", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setPasteEntersEdit(true);
  expect(pasteEntersEdit()).toBe(true);
  await tick();
  expect(saved).toHaveBeenCalledWith("paste_enter_edit", true);
  saved.mockRejectedValue(new Error("disk"));
  setPasteEntersEdit(false);
  expect(pasteEntersEdit()).toBe(false);
  await tick();
  expect(pasteEntersEdit()).toBe(true);
  expect(toasts()).toHaveLength(1);
});

it("does not let a late startup read overwrite the user's new choice", async () => {
  let resolveRead!: (value: boolean) => void;
  vi.spyOn(backend(), "getAppBool").mockImplementation((key, fallback) => key === "paste_enter_edit"
    ? new Promise(done => { resolveRead = done; })
    : Promise.resolve(fallback));
  vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  const loaded = initPasteSettings();
  setPasteEntersEdit(true);
  resolveRead(false);
  await loaded; await tick();
  expect(pasteEntersEdit()).toBe(true);
});