import { afterEach, expect, it, vi } from "vitest";
import { backend } from "../backend";
import { render } from "solid-js/web";
import { Settings } from "./Settings";
import { closeSettings, openSettings } from "../ui";
import { backgroundAutoSave, resetBackgroundAutoSaveForTests } from "../manualSave";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  closeSettings();
  document.body.innerHTML = "";
  resetBackgroundAutoSaveForTests(false);
});

it("offers the window-background auto-save switch in the editor tab and persists it", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  openSettings("editor");
  await tick();

  const field = root.querySelector('.settings-field[data-setting-id="settings-background-autosave"]');
  expect(field).not.toBeNull();
  const toggle = field!.querySelector<HTMLButtonElement>(".settings-toggle")!;
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  toggle.click();
  await tick();
  expect(backgroundAutoSave()).toBe(true);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(saved).toHaveBeenCalledWith("background_autosave", true);
  dispose();
});
