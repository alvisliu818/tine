import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { Settings } from "./Settings";
import { closeSettings, openSettings } from "../ui";
import { backend } from "../backend";
import {
  clearRecentCommands,
  DEFAULT_RECENT_COMMANDS_LIMIT,
  recentCommandLimitCount,
  recentCommandsEnabled,
  recentCommandsRememberAll,
  setRecentCommandLimitCount,
  setRecentCommandsEnabled,
  setRecentCommandsRememberAll,
} from "../recentCommands";

afterEach(() => {
  closeSettings();
  document.body.innerHTML = "";
  clearRecentCommands();
  setRecentCommandsEnabled(true);
  setRecentCommandsRememberAll(false);
  setRecentCommandLimitCount(DEFAULT_RECENT_COMMANDS_LIMIT);
  vi.restoreAllMocks();
});

it("edits the recent-command switch, count and remember-all option", async () => {
  const saveBool = vi.spyOn(backend(), "setAppBool").mockResolvedValue(undefined);
  const saveString = vi.spyOn(backend(), "setAppString").mockResolvedValue(undefined);
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <Settings />, root);
  try {
    openSettings("editor");
    await vi.waitFor(() => expect(root.querySelector(".settings-modal")).not.toBeNull());
    const disclosure = root.querySelector<HTMLButtonElement>(".settings-advanced-toggle");
    if (disclosure?.getAttribute("aria-expanded") === "false") disclosure.click();
    const field = await vi.waitFor(() => {
      const found = root.querySelector<HTMLElement>('[data-setting-id="settings-ui-recent-commands"]');
      expect(found).not.toBeNull();
      return found!;
    });
    const toggle = field.querySelector<HTMLButtonElement>('[role="switch"]')!;
    const count = field.querySelector<HTMLInputElement>("[data-recent-commands-limit]")!;
    const all = field.querySelector<HTMLInputElement>("[data-recent-commands-all]")!;

    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(count.value).toBe("10");
    expect(count.disabled).toBe(false);
    expect(all.checked).toBe(false);
    expect(all.disabled).toBe(false);

    count.value = "7";
    count.dispatchEvent(new Event("change", { bubbles: true }));
    expect(recentCommandLimitCount()).toBe(7);
    await vi.waitFor(() => expect(saveString).toHaveBeenCalledWith("recent_commands_limit", "7"));

    all.checked = true;
    all.dispatchEvent(new Event("change", { bubbles: true }));
    expect(recentCommandsRememberAll()).toBe(true);
    expect(count.disabled).toBe(true);
    await vi.waitFor(() => expect(saveString).toHaveBeenCalledWith("recent_commands_limit", "all"));

    all.checked = false;
    all.dispatchEvent(new Event("change", { bubbles: true }));
    expect(recentCommandsRememberAll()).toBe(false);
    expect(count.disabled).toBe(false);
    expect(count.value).toBe("7");
    await vi.waitFor(() => expect(saveString).toHaveBeenCalledWith("recent_commands_limit", "7"));

    toggle.click();
    expect(recentCommandsEnabled()).toBe(false);
    expect(count.disabled).toBe(true);
    expect(all.disabled).toBe(true);
    await vi.waitFor(() => expect(saveBool).toHaveBeenCalledWith("recent_commands_enabled", false));

    toggle.click();
    expect(recentCommandsEnabled()).toBe(true);
    expect(count.disabled).toBe(false);
    expect(all.disabled).toBe(false);
    await vi.waitFor(() => expect(saveBool).toHaveBeenCalledWith("recent_commands_enabled", true));
  } finally {
    dispose();
  }
});
