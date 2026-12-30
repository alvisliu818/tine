import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { ToolbarSettings } from "./ToolbarSettings";
import { backend } from "../backend";
import { saveToolbarChoice, toolbarActions, toolbarChoice } from "../toolbarChoice";
import { resetToolbarButtonsInMenuForTests, toolbarButtonsInMenu } from "../toolbarMenuSetting";

let dispose = () => {};
afterEach(async () => { dispose(); saveToolbarChoice(null); resetToolbarButtonsInMenuForTests(false); await Promise.resolve(); vi.restoreAllMocks(); document.body.innerHTML = ""; });

it("moves between lists and reorders with accessible touch/keyboard controls, then resets", () => {
  vi.spyOn(backend(), "setAppString").mockResolvedValue();
  const host = document.body.appendChild(document.createElement("div"));
  dispose = render(ToolbarSettings, host);
  host.querySelector<HTMLButtonElement>('[aria-label="Move Calendar to the … menu"]')!.click();
  expect(toolbarChoice()?.bar).not.toContain("calendar");
  expect(host.querySelector('[data-toolbar-section="menu"] [data-toolbar-choice="calendar"]')).not.toBeNull();
  host.querySelector<HTMLButtonElement>('[aria-label="Move Settings up"]')!.click();
  const reordered = toolbarChoice()?.bar ?? [];
  expect(reordered.indexOf("settings")).toBeLessThan(reordered.indexOf("workspaces"));
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Reset toolbar")!.click();
  expect(toolbarChoice()).toBeNull();
  expect(host.querySelectorAll('[data-toolbar-section="bar"] li')).toHaveLength(toolbarActions.length);
});

it("lists and moves every topbar button, including navigation, reading mode and window controls", () => {
  vi.spyOn(backend(), "setAppString").mockResolvedValue();
  const host = document.body.appendChild(document.createElement("div"));
  dispose = render(ToolbarSettings, host);
  for (const id of ["sidebar", "search", "back", "forward", "reading-mode", "minimize", "maximize", "close"]) {
    expect(host.querySelector(`[data-toolbar-section="bar"] [data-toolbar-choice="${id}"]`), id).not.toBeNull();
  }
  host.querySelector<HTMLButtonElement>('[aria-label="Move Search to the … menu"]')!.click();
  host.querySelector<HTMLButtonElement>('[aria-label="Move Minimize to the … menu"]')!.click();
  expect(toolbarChoice()?.bar).not.toContain("search");
  expect(toolbarChoice()?.bar).not.toContain("minimize");
  expect(host.querySelector('[data-toolbar-section="menu"] [data-toolbar-choice="search"]')).not.toBeNull();
  expect(host.querySelector('[data-toolbar-section="menu"] [data-toolbar-choice="minimize"]')).not.toBeNull();
});

it("offers the one-switch topbar-buttons-in-right-click-menu setting, default off, and persists it", async () => {
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  const host = document.body.appendChild(document.createElement("div"));
  dispose = render(ToolbarSettings, host);
  const field = host.querySelector<HTMLElement>('[data-setting-id="settings-ui-toolbar-buttons-in-menu"]')!;
  const toggle = field.querySelector<HTMLButtonElement>(".settings-toggle")!;
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  toggle.click();
  expect(toolbarButtonsInMenu()).toBe(true);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await vi.waitFor(() => expect(saved).toHaveBeenCalledWith("toolbar_buttons_in_menu", true));
  toggle.click();
  expect(toolbarButtonsInMenu()).toBe(false);
  await vi.waitFor(() => expect(saved).toHaveBeenLastCalledWith("toolbar_buttons_in_menu", false));
});