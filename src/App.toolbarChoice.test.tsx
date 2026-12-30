import { afterEach, expect, it } from "vitest";
import { render } from "solid-js/web";
import { App } from "./App";
import { flattenOutline, resetFlattenOutlineForTests } from "./flattenOutlineSetting";
import { closeSettings, closeSwitcher, setSidebarOpen, settingsOpen, settingsTabRequest, sidebarOpen, switcherOpen } from "./ui";
import { saveToolbarChoice, toolbarActions } from "./toolbarChoice";
import { resetToolbarButtonsInMenuForTests } from "./toolbarMenuSetting";

let dispose = () => {};
afterEach(async () => { dispose(); closeSettings(); closeSwitcher(); setSidebarOpen(true); saveToolbarChoice(null); resetToolbarButtonsInMenuForTests(false); await Promise.resolve(); resetFlattenOutlineForTests(false); document.body.innerHTML = ""; });

function rightClickTopbar(host: ParentNode, x = 640, y = 12) {
  const header = host.querySelector<HTMLElement>("header.topbar")!;
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y });
  header.dispatchEvent(event);
  return event;
}

it("GH #926: the toolbar menu opens toolbar customization", () => {
  const host = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <App />, host);
  rightClickTopbar(host);
  const customize = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(button => button.textContent === "Customize toolbar…");
  expect(customize, "the toolbar must offer the approved customization route").toBeDefined();
  customize!.click();
  expect(settingsOpen()).toBe(true);
  expect(settingsTabRequest()).toBe("toolbar");
});

it("opens the toolbar menu at the topbar right-click point without a more button", () => {
  const host = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <App />, host);
  expect(host.querySelector("[data-topbar-overflow-trigger]")).toBeNull();
  const event = rightClickTopbar(host, 640, 12);
  expect(event.defaultPrevented).toBe(true);
  const menu = host.querySelector<HTMLElement>(".topbar-overflow-menu");
  expect(menu).not.toBeNull();
  expect(menu!.style.left).toBe("640px");
  expect(menu!.style.top).toBe("12px");
});

it("hosts fixed navigation buttons in the toolbar menu when the toolbar is customized and wires their handlers", () => {
  saveToolbarChoice({ bar: [], menu: toolbarActions.map(action => action.id) });
  setSidebarOpen(true);
  const host = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <App />, host);
  expect(host.querySelector<HTMLElement>(".topbar-left")!.style.display).toBe("none");

  rightClickTopbar(host, 500, 10);
  const rows = [...host.querySelectorAll<HTMLButtonElement>("[data-topbar-overflow-action]")];
  const ids = rows.map(row => row.dataset.topbarOverflowAction);
  expect(ids).toEqual(expect.arrayContaining(["sidebar", "search", "back", "forward"]));
  expect(new Set(ids).size).toBe(ids.length);

  host.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="sidebar"]')!.click();
  expect(sidebarOpen()).toBe(false);

  rightClickTopbar(host, 500, 10);
  host.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="search"]')!.click();
  expect(switcherOpen()).toBe(true);
});

it("one switch hides topbar action buttons and offers them in the topbar right-click menu", () => {
  resetToolbarButtonsInMenuForTests(true);
  const host = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <App />, host);
  expect(host.querySelector<HTMLElement>(".topbar-left")!.style.display).toBe("none");
  expect(host.querySelector<HTMLElement>('[data-toolbar-action="flatten"]')!.style.display).toBe("none");
  expect(host.querySelector('[data-toolbar-action="settings"]')).toBeNull();

  rightClickTopbar(host, 500, 10);
  const rows = [...host.querySelectorAll<HTMLButtonElement>("[data-topbar-overflow-action]")];
  const ids = rows.map(row => row.dataset.topbarOverflowAction);
  expect(ids).toEqual(expect.arrayContaining(["sidebar", "search", "back", "forward", "calendar", "journals", "theme", "flatten", "right-sidebar", "settings"]));
  expect(new Set(ids).size).toBe(ids.length);
  host.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="sidebar"]')!.click();
  expect(sidebarOpen()).toBe(false);
  expect(host.querySelector<HTMLButtonElement>('[data-toolbar-action="sidebar"]')?.style.display).toBe("none");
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