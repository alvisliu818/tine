import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { QuickSwitcher } from "./QuickSwitcher";
import { closeSwitcher, openCommandPalette } from "../ui";
import { backend } from "../backend";
import * as keybindings from "../keybindings";
import {
  clearRecentCommands,
  DEFAULT_RECENT_COMMANDS_LIMIT,
  setRecentCommandLimitCount,
  setRecentCommandsEnabled,
  setRecentCommandsRememberAll,
} from "../recentCommands";

const runs = vi.hoisted(() => ({
  a: vi.fn(),
  b: vi.fn(),
  c: vi.fn(),
}));

let root: HTMLDivElement;
let dispose: () => void;

function rows(): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(".switcher-row")];
}

function rowLabels(): string[] {
  return rows().map(row => row.querySelector(".switcher-name")?.textContent ?? "");
}

function headers(): string[] {
  return [...root.querySelectorAll<HTMLElement>(".switcher-group-header span:first-child")].map(node => node.textContent ?? "");
}

function clickRow(label: string): void {
  const row = rows().find(item => item.querySelector(".switcher-name")?.textContent === label);
  expect(row, `row ${label}`).toBeDefined();
  row!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
}

function openPalette(): void {
  openCommandPalette();
}

beforeEach(() => {
  vi.spyOn(backend(), "setAppBool").mockResolvedValue(undefined);
  vi.spyOn(backend(), "setAppString").mockResolvedValue(undefined);
  vi.spyOn(keybindings, "paletteCommands").mockReturnValue([
    { id: "test/a", label: "Command A", english: "Command A", binding: "", run: runs.a },
    { id: "test/b", label: "Command B", english: "Command B", binding: "", run: runs.b },
    { id: "test/c", label: "Command C", english: "Command C", binding: "", run: runs.c },
  ]);
  clearRecentCommands();
  setRecentCommandsEnabled(true);
  setRecentCommandsRememberAll(false);
  setRecentCommandLimitCount(DEFAULT_RECENT_COMMANDS_LIMIT);
  root = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <QuickSwitcher />, root);
});

afterEach(() => {
  closeSwitcher();
  dispose();
  document.body.innerHTML = "";
  clearRecentCommands();
  vi.restoreAllMocks();
  runs.a.mockClear();
  runs.b.mockClear();
  runs.c.mockClear();
});

it("shows recently run commands first and moves a re-run command to the front", async () => {
  openPalette();
  await vi.waitFor(() => expect(rowLabels()).toEqual(["Command A", "Command B", "Command C"]));
  expect(headers()).toEqual(["Commands"]);

  clickRow("Command B");
  expect(runs.b).toHaveBeenCalledTimes(1);

  openPalette();
  await vi.waitFor(() => expect(headers()).toEqual(["Recent commands", "Commands"]));
  expect(rowLabels()).toEqual(["Command B", "Command A", "Command C"]);

  clickRow("Command A");
  openPalette();
  await vi.waitFor(() => expect(rowLabels().slice(0, 2)).toEqual(["Command A", "Command B"]));

  // Re-running a recent command moves it back to the top without duplicating it.
  clickRow("Command B");
  openPalette();
  await vi.waitFor(() => expect(rowLabels().slice(0, 2)).toEqual(["Command B", "Command A"]));
  expect(rowLabels()).toHaveLength(3);
});

it("respects the numeric limit and remember-all mode", async () => {
  setRecentCommandLimitCount(1);
  openPalette();
  clickRow("Command A");
  openPalette();
  clickRow("Command B");
  openPalette();
  await vi.waitFor(() => expect(rowLabels().slice(0, 1)).toEqual(["Command B"]));
  expect(headers()).toEqual(["Recent commands", "Commands"]);
  expect(rowLabels()).toEqual(["Command B", "Command A", "Command C"]);

  closeSwitcher();
  setRecentCommandsRememberAll(true);
  openPalette();
  clickRow("Command C");
  openPalette();
  clickRow("Command A");
  openPalette();
  await vi.waitFor(() => expect(headers()).toEqual(["Recent commands"]));
  expect(rowLabels()).toEqual(["Command A", "Command C", "Command B"]);
});

it("hides and stops remembering commands when the feature is disabled", async () => {
  openPalette();
  clickRow("Command A");
  closeSwitcher();
  setRecentCommandsEnabled(false);

  openPalette();
  await vi.waitFor(() => expect(headers()).toEqual(["Commands"]));
  expect(rowLabels()).toEqual(["Command A", "Command B", "Command C"]);
  clickRow("Command B");
  expect(runs.b).toHaveBeenCalledTimes(1);

  openPalette();
  await vi.waitFor(() => expect(headers()).toEqual(["Commands"]));
  setRecentCommandsEnabled(true);
  closeSwitcher();
  openPalette();
  await vi.waitFor(() => expect(headers()).toEqual(["Commands"]));
  clickRow("Command C");
  openPalette();
  await vi.waitFor(() => expect(headers()).toEqual(["Recent commands", "Commands"]));
  expect(rowLabels().slice(0, 1)).toEqual(["Command C"]);
});