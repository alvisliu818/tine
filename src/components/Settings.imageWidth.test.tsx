import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { backend } from "../backend";
import { closeSettings, openSettings } from "../ui";
import { imageMaxWidthEditor, resetImageWidthSettingForTests } from "../imageWidthSetting";
import { Settings } from "./Settings";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  closeSettings();
  document.body.innerHTML = "";
  resetImageWidthSettingForTests(true);
});

it("offers the image max-width switch in Appearance, default on, and persists it", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  openSettings("appearance");
  await tick();

  const field = root.querySelector('.settings-field[data-setting-id="settings-ui-image-max-width-editor"]');
  expect(field).not.toBeNull();
  const toggle = field!.querySelector<HTMLButtonElement>(".settings-toggle")!;
  expect(toggle.getAttribute("aria-checked")).toBe("true");

  toggle.click();
  await tick();
  expect(imageMaxWidthEditor()).toBe(false);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(saved).toHaveBeenCalledWith("image_max_width_editor", false);
  dispose();
});