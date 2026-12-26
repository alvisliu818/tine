import { afterEach, expect, it } from "vitest";
import { render } from "solid-js/web";
import { App } from "./App";
import { closeSettings, closeSwitcher, setSidebarOpen, settingsOpen, settingsTabRequest, sidebarOpen, switcherOpen } from "./ui";
import { saveToolbarChoice, toolbarActions } from "./toolbarChoice";

let dispose = () => {};
afterEach(async () => { dispose(); closeSettings(); closeSwitcher(); setSidebarOpen(true); saveToolbarChoice(null); await Promise.resolve(); document.body.innerHTML = ""; });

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

it("does not expose flatten outline as a topbar button", () => {
  const host = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <App />, host);
  expect(host.querySelector('[data-toolbar-action="flatten"]')).toBeNull();
  expect(toolbarActions.some(action => action.id === ("flatten" as string))).toBe(false);
});