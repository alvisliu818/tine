import { afterEach, expect, it, vi } from "vitest";
import { backend } from "../backend";
import { render } from "solid-js/web";
import { Settings } from "./Settings";
import { closeSettings, openSettings } from "../ui";
import { flatLevelNumbers, flatOutlineArrows, flatOutlineBullets, flattenOutline, resetFlattenOutlineForTests } from "../flattenOutlineSetting";
import { collapseToggleHoverLeft, resetCollapseToggleSettingForTests } from "../collapseToggleSetting";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  closeSettings();
  document.body.innerHTML = "";
  resetFlattenOutlineForTests(false);
  resetCollapseToggleSettingForTests(false);
});

it("offers the flatten outline switch and persists it", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  openSettings("appearance");
  await tick();

  const field = root.querySelector('.settings-field[data-setting-id="settings-ui-flatten-outline"]');
  expect(field).not.toBeNull();
  const toggle = field!.querySelector<HTMLButtonElement>(".settings-toggle")!;
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  toggle.click();
  await tick();
  expect(flattenOutline()).toBe(true);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(saved).toHaveBeenCalledWith("flatten_outline", true);
  dispose();
});

it("offers the left-of-bullet fold icon hover switch and persists it", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  openSettings("appearance");
  await tick();

  const field = root.querySelector('.settings-field[data-setting-id="settings-ui-collapse-toggle-hover-left"]');
  expect(field).not.toBeNull();
  const toggle = field!.querySelector<HTMLButtonElement>(".settings-toggle")!;
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  toggle.click();
  await tick();
  expect(collapseToggleHoverLeft()).toBe(true);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(saved).toHaveBeenCalledWith("collapse_toggle_hover_left", true);
  dispose();
});

it("offers the three flatten cues as independent switches and persists each", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  openSettings("appearance");
  await tick();

  for (const [id, signal, key] of [
    ["settings-ui-flatten-outline-numbers", flatLevelNumbers, "flatten_outline_numbers"],
    ["settings-ui-flatten-outline-arrows", flatOutlineArrows, "flatten_outline_arrows"],
    ["settings-ui-flatten-outline-bullets", flatOutlineBullets, "flatten_outline_bullets"],
  ] as const) {
    const field = root.querySelector(`.settings-field[data-setting-id="${id}"]`);
    expect(field).not.toBeNull();
    const toggle = field!.querySelector<HTMLButtonElement>(".settings-toggle")!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    toggle.click();
    await tick();
    expect(signal()).toBe(false);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(saved).toHaveBeenCalledWith(key, false);
  }
  dispose();
});
