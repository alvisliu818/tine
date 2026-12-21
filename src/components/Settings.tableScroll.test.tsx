import { afterEach, expect, it, vi } from "vitest";
import { backend } from "../backend";
import { render } from "solid-js/web";
import { Settings } from "./Settings";
import { closeSettings, openSettings } from "../ui";
import { resetTableHorizontalScrollForTests, tableHorizontalScroll } from "../tableLayoutSetting";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  closeSettings();
  document.body.innerHTML = "";
  resetTableHorizontalScrollForTests(false);
});

it("offers the table horizontal scroll switch and persists it", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  openSettings("appearance");
  await tick();

  const field = root.querySelector('.settings-field[data-setting-id="settings-ui-table-horizontal-scroll"]');
  expect(field).not.toBeNull();
  const toggle = field!.querySelector<HTMLButtonElement>(".settings-toggle")!;
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  toggle.click();
  await tick();
  expect(tableHorizontalScroll()).toBe(true);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(saved).toHaveBeenCalledWith("table_horizontal_scroll", true);
  dispose();
});
