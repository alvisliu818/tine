import { afterEach, expect, it, vi } from "vitest";
import { backend } from "../backend";
import { render } from "solid-js/web";
import { Settings } from "./Settings";
import { closeSettings, openSettings } from "../ui";
import { resetTabMinWidthForTests, tabMinWidth, TAB_MIN_WIDTH_MAX, TAB_MIN_WIDTH_MIN } from "../tabBarSettings";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  closeSettings();
  document.body.innerHTML = "";
  resetTabMinWidthForTests();
  document.documentElement.style.removeProperty("--tab-min-width");
});

it("offers a minimum tab width input and persists it", async () => {
  const saved = vi.spyOn(backend(), "setAppString").mockResolvedValue();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  openSettings("appearance");
  await tick();

  const field = root.querySelector('.settings-field[data-setting-id="settings-tab-min-width"]');
  expect(field).not.toBeNull();
  const input = field!.querySelector<HTMLInputElement>('input[type="number"]')!;
  expect(input.value).toBe("80");
  expect(input.min).toBe(String(TAB_MIN_WIDTH_MIN));
  expect(input.max).toBe(String(TAB_MIN_WIDTH_MAX));

  input.value = "120";
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await tick();
  expect(tabMinWidth()).toBe(120);
  expect(document.documentElement.style.getPropertyValue("--tab-min-width")).toBe("120px");
  expect(saved).toHaveBeenCalledWith("tab_min_width", "120");
  dispose();
});