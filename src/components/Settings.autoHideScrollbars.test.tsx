import { afterEach, expect, it, vi } from "vitest";
import { backend } from "../backend";
import { render } from "solid-js/web";
import { Settings } from "./Settings";
import { closeSettings, openSettings } from "../ui";
import { autoHideHorizontalScrollbars, autoHideScrollbars, resetAutoHideScrollbarsForTests, scrollbarRevealOnPressOnly } from "../autoHideScrollbars";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  closeSettings();
  document.body.innerHTML = "";
  resetAutoHideScrollbarsForTests(true);
});

it("offers separate vertical and horizontal hide-scrollbars switches and persists each", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  openSettings("appearance");
  await tick();

  const field = root.querySelector('.settings-field[data-setting-id="settings-ui-auto-hide-scrollbars"]');
  expect(field).not.toBeNull();
  const toggle = field!.querySelector<HTMLButtonElement>(".settings-toggle")!;
  expect(toggle.getAttribute("aria-checked")).toBe("true");

  toggle.click();
  await tick();
  expect(autoHideScrollbars()).toBe(false);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(saved).toHaveBeenCalledWith("auto_hide_scrollbars", false);

  const horizontalField = root.querySelector('.settings-field[data-setting-id="settings-ui-auto-hide-horizontal-scrollbars"]');
  expect(horizontalField).not.toBeNull();
  const horizontalToggle = horizontalField!.querySelector<HTMLButtonElement>(".settings-toggle")!;
  expect(horizontalToggle.getAttribute("aria-checked")).toBe("true");
  horizontalToggle.click();
  await tick();
  expect(autoHideHorizontalScrollbars()).toBe(false);
  expect(horizontalToggle.getAttribute("aria-checked")).toBe("false");
  expect(saved).toHaveBeenCalledWith("auto_hide_horizontal_scrollbars", false);

  const pressOnlyField = root.querySelector('.settings-field[data-setting-id="settings-ui-scrollbar-press-only-reveal"]');
  expect(pressOnlyField).not.toBeNull();
  const pressOnlyToggle = pressOnlyField!.querySelector<HTMLButtonElement>(".settings-toggle")!;
  expect(pressOnlyToggle.getAttribute("aria-checked")).toBe("false");
  pressOnlyToggle.click();
  await tick();
  expect(scrollbarRevealOnPressOnly()).toBe(true);
  expect(pressOnlyToggle.getAttribute("aria-checked")).toBe("true");
  expect(saved).toHaveBeenCalledWith("scrollbar_reveal_on_press_only", true);
  dispose();
});