import { afterEach, expect, it } from "vitest";
import { render } from "solid-js/web";
import { App } from "./App";
import { flattenOutline, resetFlattenOutlineForTests } from "./flattenOutlineSetting";
import { closeSettings, closeSwitcher, setSidebarOpen, settingsOpen, settingsTabRequest, sidebarOpen, switcherOpen } from "./ui";
import { saveToolbarChoice, toolbarActions } from "./toolbarChoice";

let dispose = () => {};
afterEach(async () => { dispose(); closeSettings(); closeSwitcher(); setSidebarOpen(true); saveToolbarChoice(null); await Promise.resolve(); resetFlattenOutlineForTests(false); document.body.innerHTML = ""; });

it("GH #926: the toolbar menu opens toolbar customization", () => {
  const host = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <App />, host);
  host.querySelector<HTMLButtonElement>("[data-topbar-overflow-trigger]")!.click();
  const customize = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(button => button.textContent === "Customize toolbar…");
  expect(customize, "the toolbar must offer the approved customization route").toBeDefined();
  customize!.click();
  expect(settingsOpen()).toBe(true);
  expect(settingsTabRequest()).toBe("toolbar");
});

it("opens the toolbar menu from a topbar right-click", () => {
  const host = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <App />, host);
  const header = host.querySelector<HTMLElement>("header.topbar")!;
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  header.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(host.querySelector(".topbar-overflow-menu")).not.toBeNull();
});

it("hosts fixed navigation buttons in the … menu when the toolbar is customized and wires their handlers", () => {
  saveToolbarChoice({ bar: [], menu: toolbarActions.map(action => action.id) });
  setSidebarOpen(true);
  const host = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <App />, host);
  expect(host.querySelector<HTMLElement>(".topbar-left")!.style.display).toBe("none");

  const trigger = host.querySelector<HTMLButtonElement>("[data-topbar-overflow-trigger]")!;
  trigger.click();
  const rows = [...host.querySelectorAll<HTMLButtonElement>("[data-topbar-overflow-action]")];
  const ids = rows.map(row => row.dataset.topbarOverflowAction);
  expect(ids).toEqual(expect.arrayContaining(["sidebar", "search", "back", "forward"]));
  expect(new Set(ids).size).toBe(ids.length);

  host.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="sidebar"]')!.click();
  expect(sidebarOpen()).toBe(false);

  trigger.click();
  host.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="search"]')!.click();
  expect(switcherOpen()).toBe(true);
});

it("keeps the flatten toolbar button's chrome the same whether flatten is on or off", () => {
  resetFlattenOutlineForTests(false);
  const host = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <App />, host);
  const button = host.querySelector<HTMLButtonElement>('[data-toolbar-action="flatten"]')!;
  expect(button).not.toBeNull();
  const chrome = button.className;
  expect(button.getAttribute("aria-pressed")).toBe("false");
  button.click();
  expect(flattenOutline()).toBe(true);
  expect(button.className).toBe(chrome);
  expect(button.getAttribute("aria-pressed")).toBe("true");
});