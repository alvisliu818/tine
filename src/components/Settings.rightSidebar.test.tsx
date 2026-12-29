import { afterEach, expect, it, vi } from "vitest";
import { backend } from "../backend";
import { render } from "solid-js/web";
import { Settings } from "./Settings";
import { closeSettings, openSettings, rightSidebarOpen, setRightSidebarOpen } from "../ui";
import { resetRightSidebarSettingForTests, rightSidebarEnabled } from "../rightSidebarSetting";
import { resetSplitOpenSettingForTests, splitOpenEnabled, splitOpenRegion } from "../splitOpenSetting";
import { resetShiftOpenModeForTests, shiftOpenChoice } from "../sidebarOpenMode";
import { PANE_SNAP_MAX, paneSnapPx, resetPaneSnapSettingForTests } from "../paneSnapSetting";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  closeSettings();
  document.body.innerHTML = "";
  resetRightSidebarSettingForTests(true);
  resetSplitOpenSettingForTests();
  resetShiftOpenModeForTests();
  resetPaneSnapSettingForTests();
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

it("keeps the sidebar and split-open switches independent, persists them, and saves the two-way Shift choice", async () => {
  resetRightSidebarSettingForTests(true);
  resetSplitOpenSettingForTests();
  resetShiftOpenModeForTests();
  setRightSidebarOpen(true);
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
  const shiftSelect = root.querySelector<HTMLSelectElement>(
    '.settings-field[data-setting-id="settings-ui-shift-open-mode"] select',
  )!;
  const regionSelect = root.querySelector<HTMLSelectElement>(
    '.settings-field[data-setting-id="settings-ui-split-open-region"] select',
  )!;
  expect(sidebarToggle.getAttribute("aria-checked")).toBe("true");
  expect(splitToggle.getAttribute("aria-checked")).toBe("false");
  expect(shiftSelect.value).toBe("sidebar");
  expect(shiftSelect.options).toHaveLength(2);
  expect(regionSelect.value).toBe("top-right");

  // Turning split-open on now leaves the sidebar switch and open panel alone.
  splitToggle.click();
  await tick();
  expect(rightSidebarEnabled()).toBe(true);
  expect(rightSidebarOpen()).toBe(true);
  expect(splitOpenEnabled()).toBe(true);
  expect(sidebarToggle.getAttribute("aria-checked")).toBe("true");
  expect(savedBool).toHaveBeenCalledWith("split_open_enabled", true);

  shiftSelect.value = "split";
  shiftSelect.dispatchEvent(new Event("change", { bubbles: true }));
  await tick();
  expect(shiftOpenChoice()).toBe("split");
  expect(savedString).toHaveBeenCalledWith("shift_open_mode", "split");

  regionSelect.value = "top-left";
  regionSelect.dispatchEvent(new Event("change", { bubbles: true }));
  await tick();
  expect(splitOpenRegion()).toBe("top-left");
  expect(savedString).toHaveBeenCalledWith("split_open_region", "top-left");

  // Turning the sidebar off closes its panel but keeps split-open enabled.
  sidebarToggle.click();
  await tick();
  expect(rightSidebarEnabled()).toBe(false);
  expect(rightSidebarOpen()).toBe(false);
  expect(splitOpenEnabled()).toBe(true);
  expect(splitToggle.getAttribute("aria-checked")).toBe("true");

  // Both can be on together again, then split-open can be turned off alone.
  sidebarToggle.click();
  await tick();
  expect(rightSidebarEnabled()).toBe(true);
  expect(splitOpenEnabled()).toBe(true);
  splitToggle.click();
  await tick();
  expect(rightSidebarEnabled()).toBe(true);
  expect(splitOpenEnabled()).toBe(false);
  dispose();
});

it("edits and persists the split divider snap distance", async () => {
  resetPaneSnapSettingForTests();
  const saved = vi.spyOn(backend(), "setAppString").mockResolvedValue();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  openSettings("appearance");
  await tick();

  const input = root.querySelector<HTMLInputElement>(
    '.settings-field[data-setting-id="settings-ui-pane-snap-px"] input',
  )!;
  expect(input).not.toBeNull();
  expect(input.value).toBe("2");

  input.value = "5";
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await tick();
  expect(paneSnapPx()).toBe(5);
  expect(saved).toHaveBeenCalledWith("pane_snap_px", "5");

  input.value = "99";
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await tick();
  expect(paneSnapPx()).toBe(PANE_SNAP_MAX);
  expect(input.value).toBe(String(PANE_SNAP_MAX));
  dispose();
});