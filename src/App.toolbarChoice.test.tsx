import { afterEach, expect, it } from "vitest";
import { render } from "solid-js/web";
import { App } from "./App";
import { flattenOutline, resetFlattenOutlineForTests } from "./flattenOutlineSetting";
import { closeSettings, settingsOpen, settingsTabRequest } from "./ui";

let dispose = () => {};
afterEach(() => { dispose(); closeSettings(); resetFlattenOutlineForTests(false); document.body.innerHTML = ""; });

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
