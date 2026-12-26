import { afterEach, expect, it, vi } from "vitest";
import { backend } from "../backend";
import { render } from "solid-js/web";
import { Settings } from "./Settings";
import { closeSettings, openSettings } from "../ui";
import { autoHideScrollbars, resetAutoHideScrollbarsForTests } from "../autoHideScrollbars";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  closeSettings();
  document.body.innerHTML = "";
  resetAutoHideScrollbarsForTests(true);
});

it("offers the hide-scrollbars-by-default switch and persists it", async () => {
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
  dispose();
});