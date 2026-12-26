import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backend } from "./backend";
import { commandDefaults, installKeybindings, paletteCommands, runGlobalCommand } from "./keybindings";
import { flattenOutline, resetFlattenOutlineForTests } from "./flattenOutlineSetting";
import { resetShortcutOverride, setShortcutOverride, shortcutOverrides } from "./ui";

const ID = "ui/toggle-flatten-outline";
let uninstall: (() => void) | null = null;

function press(init: KeyboardEventInit & { key: string }): void {
  document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
}

beforeEach(() => {
  localStorage.clear();
  resetFlattenOutlineForTests(false);
});
afterEach(() => {
  uninstall?.();
  uninstall = null;
  resetShortcutOverride(ID);
  resetFlattenOutlineForTests(false);
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("the flatten outline command", () => {
  it("is listed in the command palette and Shortcuts registry without a default binding", () => {
    const command = paletteCommands().find(item => item.id === ID);
    expect(command).toMatchObject({ label: "Toggle flatten outline", binding: "" });
    expect(commandDefaults().find(item => item.id === ID)).toMatchObject({ binding: "", scope: "global" });
  });

  it("toggles from the palette command and remembers the choice", async () => {
    const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
    expect(flattenOutline()).toBe(false);
    expect(runGlobalCommand(ID)).toBe(true);
    expect(flattenOutline()).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(saved).toHaveBeenCalledWith("flatten_outline", true);
    expect(runGlobalCommand(ID)).toBe(true);
    expect(flattenOutline()).toBe(false);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(saved).toHaveBeenLastCalledWith("flatten_outline", false);
  });

  it("follows a shortcut recorded in Settings", () => {
    resetShortcutOverride(ID);
    setShortcutOverride(ID, "mod+shift+l");
    expect(shortcutOverrides()[ID]).toBe("mod+shift+l");
    uninstall = installKeybindings(shortcutOverrides());
    expect(paletteCommands().find(item => item.id === ID)?.binding).toBe("mod+shift+l");

    press({ key: "l", ctrlKey: true, shiftKey: true });
    expect(flattenOutline()).toBe(true);
    press({ key: "l", ctrlKey: true, shiftKey: true });
    expect(flattenOutline()).toBe(false);
  });

  it("follows a config.edn :shortcuts entry for the command", () => {
    // App merges graphMeta().shortcuts (config.edn :shortcuts) with local overrides.
    resetShortcutOverride(ID);
    uninstall = installKeybindings({ [ID]: "mod+alt+shift+l" });
    expect(paletteCommands().find(item => item.id === ID)?.binding).toBe("mod+alt+shift+l");

    press({ key: "l", ctrlKey: true, altKey: true, shiftKey: true });
    expect(flattenOutline()).toBe(true);
  });
});