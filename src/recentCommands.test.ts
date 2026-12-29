import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  clearRecentCommands,
  DEFAULT_RECENT_COMMANDS_LIMIT,
  MAX_RECENT_COMMANDS_LIMIT,
  recentCommandIds,
  recentCommandLimit,
  recentCommandLimitCount,
  recentCommandsEnabled,
  recentCommandsRememberAll,
  recordRecentCommand,
  setRecentCommandLimitCount,
  setRecentCommandsEnabled,
  setRecentCommandsRememberAll,
} from "./recentCommands";

const STORAGE_KEY = "tine.recent-commands.v1";
const stored = new Map<string, string>();
const memoryStorage: Storage = {
  get length() { return stored.size; },
  clear: () => stored.clear(),
  getItem: (key) => stored.get(key) ?? null,
  key: (index) => [...stored.keys()][index] ?? null,
  removeItem: (key) => { stored.delete(key); },
  setItem: (key, value) => { stored.set(key, String(value)); },
};

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage);
  memoryStorage.clear();
  clearRecentCommands();
  setRecentCommandsEnabled(true);
  setRecentCommandsRememberAll(false);
  setRecentCommandLimitCount(DEFAULT_RECENT_COMMANDS_LIMIT);
});

afterEach(() => {
  clearRecentCommands();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("records commands newest-first and moves a re-run command back to the front", () => {
  recordRecentCommand("ui/toggle-code-block-wrap");
  recordRecentCommand("go/home");
  recordRecentCommand("ui/toggle-code-block-wrap");
  expect(recentCommandIds()).toEqual(["ui/toggle-code-block-wrap", "go/home"]);
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({
    version: 1,
    ids: ["ui/toggle-code-block-wrap", "go/home"],
  });
});

it("keeps only the configured number of recent commands and trims when lowered", async () => {
  const saveString = vi.spyOn(backend(), "setAppString").mockResolvedValue(undefined);
  setRecentCommandLimitCount(3);
  expect(recentCommandLimit()).toBe(3);
  for (const id of ["a", "b", "c", "d"]) recordRecentCommand(id);
  expect(recentCommandIds()).toEqual(["d", "c", "b"]);
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).ids).toEqual(["d", "c", "b"]);

  setRecentCommandLimitCount(2);
  expect(recentCommandIds()).toEqual(["d", "c"]);
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).ids).toEqual(["d", "c"]);

  setRecentCommandLimitCount(MAX_RECENT_COMMANDS_LIMIT + 50);
  expect(recentCommandLimitCount()).toBe(MAX_RECENT_COMMANDS_LIMIT);
  await vi.waitFor(() => expect(saveString).toHaveBeenCalledWith("recent_commands_limit", String(MAX_RECENT_COMMANDS_LIMIT)));
});

it("remember-all keeps every distinct command until switched back to a fixed count", async () => {
  const saveString = vi.spyOn(backend(), "setAppString").mockResolvedValue(undefined);
  setRecentCommandsRememberAll(true);
  expect(recentCommandsRememberAll()).toBe(true);
  expect(recentCommandLimit()).toBeNull();
  const ids = Array.from({ length: DEFAULT_RECENT_COMMANDS_LIMIT + 3 }, (_, i) => `cmd/${i}`);
  for (const id of ids) recordRecentCommand(id);
  expect(recentCommandIds()).toHaveLength(ids.length);
  expect(recentCommandIds()[0]).toBe(ids[ids.length - 1]);

  setRecentCommandLimitCount(4);
  setRecentCommandsRememberAll(true);
  setRecentCommandsRememberAll(false);
  expect(recentCommandsRememberAll()).toBe(false);
  expect(recentCommandIds()).toHaveLength(4);
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).ids).toHaveLength(4);
  await vi.waitFor(() => expect(saveString).toHaveBeenCalledWith("recent_commands_limit", "all"));
});

it("stops recording and clears remembered commands when turned off", async () => {
  const saveBool = vi.spyOn(backend(), "setAppBool").mockResolvedValue(undefined);
  recordRecentCommand("a");
  recordRecentCommand("b");
  setRecentCommandsEnabled(false);
  expect(recentCommandsEnabled()).toBe(false);
  expect(recentCommandIds()).toEqual([]);
  expect(localStorage.getItem(STORAGE_KEY)).toBeNull();

  recordRecentCommand("c");
  expect(recentCommandIds()).toEqual([]);
  await vi.waitFor(() => expect(saveBool).toHaveBeenCalledWith("recent_commands_enabled", false));

  setRecentCommandsEnabled(true);
  recordRecentCommand("d");
  expect(recentCommandIds()).toEqual(["d"]);
});
