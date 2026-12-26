import { afterEach, expect, it, vi } from "vitest";
import { backend } from "../backend";
import { render } from "solid-js/web";
import { Settings } from "./Settings";
import { closeSettings, openSettings, rightSidebarOpen, setRightSidebarOpen } from "../ui";
import { resetRightSidebarSettingForTests, rightSidebarEnabled } from "../rightSidebarSetting";
import { resetSplitOpenSettingForTests, splitOpenEnabled, splitOpenRegion } from "../splitOpenSetting";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  closeSettings();
  document.body.innerHTML = "";
  resetRightSidebarSettingForTests(true);
  resetSplitOpenSettingForTests();
  setRightSidebarOpen(false);
});

it("offers the reference sidebar switch, persists it, and closes the panel when turned off", async () => {
  resetRightSidebarSettingForTests(true);
  setRightSidebarOpen(true);
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  openSettings("appearance");
  await tick();

  const field = root.querySelector('.settings-field[data-setting-id="settings-ui-right-sidebar-enabled"]');
  expect(field).not.toBeNull();
  const toggle = field!.querySelector<HTMLButtonElement>(".settings-toggle")!;
  expect(toggle.getAttribute("aria-checked")).toBe("true");

  toggle.click();
  await tick();
  expect(rightSidebarEnabled()).toBe(false);
  expect(rightSidebarOpen()).toBe(false);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(saved).toHaveBeenCalledWith("right_sidebar_enabled", false);

  toggle.click();
  await tick();
  expect(rightSidebarEnabled()).toBe(true);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(saved).toHaveBeenCalledWith("right_sidebar_enabled", true);
  dispose();
});

it("links split-open inversely to the sidebar switch and persists the default split-open region", async () => {
  resetRightSidebarSettingForTests(true);
  resetSplitOpenSettingForTests();
  const savedBool = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  const savedString = vi.spyOn(backend(), "setAppString").mockResolvedValue();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  openSettings("appearance");
  await tick();

  const sidebarToggle = root.querySelector<HTMLButtonElement>(
    '.settings-field[data-setting-id="settings-ui-right-sidebar-enabled"] .settings-toggle',
  )!;
  const splitField = root.querySelector('.settings-field[data-setting-id="settings-ui-split-open-enabled"]')!;
  const splitToggle = splitField.querySelector<HTMLButtonElement>(".settings-toggle")!;
  const regionSelect = root.querySelector<HTMLSelectElement>(
    '.settings-field[data-setting-id="settings-ui-split-open-region"] select',
  )!;
  expect(sidebarToggle.getAttribute("aria-checked")).toBe("true");
  expect(splitToggle.getAttribute("aria-checked")).toBe("false");
  expect(regionSelect.value).toBe("top-right");

  splitToggle.click();
  await tick();
  expect(rightSidebarEnabled()).toBe(false);
  expect(splitOpenEnabled()).toBe(true);
  expect(savedBool).toHaveBeenCalledWith("right_sidebar_enabled", false);

  regionSelect.value = "top-left";
  regionSelect.dispatchEvent(new Event("change", { bubbles: true }));
  await tick();
  expect(splitOpenRegion()).toBe("top-left");
  expect(savedString).toHaveBeenCalledWith("split_open_region", "top-left");

  sidebarToggle.click();
  await tick();
  expect(rightSidebarEnabled()).toBe(true);
  expect(splitOpenEnabled()).toBe(false);

  splitToggle.click();
  await tick();
  expect(rightSidebarEnabled()).toBe(false);
  expect(splitOpenEnabled()).toBe(true);
  dispose();
});