import { afterEach, expect, it, vi } from "vitest";
import { backend } from "../backend";
import { render } from "solid-js/web";
import { Settings } from "./Settings";
import { closeSettings, openSettings, rightSidebarOpen, setRightSidebarOpen } from "../ui";
import { resetRightSidebarSettingForTests, rightSidebarEnabled } from "../rightSidebarSetting";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  closeSettings();
  document.body.innerHTML = "";
  resetRightSidebarSettingForTests(true);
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