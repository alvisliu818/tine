import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
vi.hoisted(() => { globalThis.__TINE_PLATFORM__ = "android"; });
import { render } from "solid-js/web";
import { backend } from "../backend";
import { initParser } from "../render/parse";
import { loadSingle } from "../document/workingSet";
import { blockPageReadOnly, pageByName, pageReadOnly, resetStore, setRaw } from "../document";
import { doc } from "../document/model";
import { startEditing, endEdit, editingId } from "../editorController";
import { Block } from "./Block";
import { ToolbarReadingModeButton } from "./ToolbarReadingModeButton";
import { installTouchMedia, setTouchInput } from "../tests/touchMediaTestkit";
import {
  initMobileReadingMode, mobileReadingMode, mobileReadingModeActive, mobileReadingModeAvailable,
  resetMobileReadingModeForTests, setMobileReadingMode,
} from "../mobileReadingMode";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeAll(async () => {
  await initParser();
  installTouchMedia();
});
beforeEach(() => {
  setTouchInput(true);
  resetMobileReadingModeForTests(true);
  loadSingle({
    name: "P", title: "P", kind: "page", pre_block: null,
    blocks: [{ id: "b", raw: "hello", collapsed: false, children: [] }],
  });
});
afterEach(() => {
  endEdit("blur");
  resetStore();
  resetMobileReadingModeForTests(true);
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

it("defaults on for mobile touch devices and persists the toggle on this device", async () => {
  expect(mobileReadingModeAvailable()).toBe(true);
  expect(mobileReadingMode()).toBe(true);
  expect(mobileReadingModeActive()).toBe(true);

  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  setMobileReadingMode(false);
  expect(mobileReadingMode()).toBe(false);
  await tick();
  expect(saved).toHaveBeenCalledWith("mobile_reading_mode", false);

  vi.spyOn(backend(), "getAppBool").mockResolvedValue(false);
  resetMobileReadingModeForTests(true);
  await initMobileReadingMode();
  expect(mobileReadingMode()).toBe(false);
});

it("keeps the ordinary toolbar icon when on and turns it red when off", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <ToolbarReadingModeButton />, root);
  try {
    const button = root.querySelector<HTMLButtonElement>("[data-reading-mode-toggle]")!;
    expect(button.classList.contains("reading-mode-off")).toBe(false);
    expect(button.getAttribute("aria-pressed")).toBe("true");

    vi.spyOn(backend(), "setAppBool").mockResolvedValue();
    button.click();
    await tick();
    expect(mobileReadingMode()).toBe(false);
    expect(button.classList.contains("reading-mode-off")).toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("false");

    const css = (await import("node:fs")).readFileSync("src/styles/app.css", "utf8");
    expect(css).toMatch(/\.topbar-reading-mode\.reading-mode-off\s*,\s*\.topbar-reading-mode\.reading-mode-off \.nav-icon\s*\{[^}]*color:\s*var\(--tine-danger-color,/s);
  } finally {
    dispose();
  }
});

it("makes blocks read-only while on and restores editing when turned off", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Block id="b" />, root);
  try {
    expect(pageReadOnly(pageByName("P"))).toBe(true);
    expect(blockPageReadOnly("b")).toBe(true);
    const wrapper = root.querySelector<HTMLElement>(".block-content-wrapper")!;
    wrapper.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    expect(editingId()).toBeNull();
    startEditing("b", 0);
    expect(editingId()).toBeNull();
    setRaw("b", "changed");
    expect(doc.byId.b.raw).toBe("hello");

    resetMobileReadingModeForTests(false);
    expect(pageReadOnly(pageByName("P"))).toBe(false);
    wrapper.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    expect(editingId()).toBe("b");
    setRaw("b", "changed");
    expect(doc.byId.b.raw).toBe("changed");
  } finally {
    dispose();
  }
});
