// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  initTabBarSettings,
  resetTabMinWidthForTests,
  setTabMinWidth,
  tabMinWidth,
  TAB_MIN_WIDTH_DEFAULT,
  TAB_MIN_WIDTH_MAX,
  TAB_MIN_WIDTH_MIN,
} from "./tabBarSettings";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  resetTabMinWidthForTests();
  document.documentElement.style.removeProperty("--tab-min-width");
});

describe("device-local minimum tab width", () => {
  it("defaults to 80px and mirrors it to the root CSS variable", () => {
    resetTabMinWidthForTests();
    expect(tabMinWidth()).toBe(TAB_MIN_WIDTH_DEFAULT);
    expect(document.documentElement.style.getPropertyValue("--tab-min-width")).toBe(`${TAB_MIN_WIDTH_DEFAULT}px`);
  });

  it("clamps explicit widths, updates the CSS variable and persists the value", async () => {
    const saved = vi.spyOn(backend(), "setAppString").mockResolvedValue();
    setTabMinWidth(12);
    expect(tabMinWidth()).toBe(TAB_MIN_WIDTH_MIN);
    expect(document.documentElement.style.getPropertyValue("--tab-min-width")).toBe(`${TAB_MIN_WIDTH_MIN}px`);

    setTabMinWidth(1000);
    expect(tabMinWidth()).toBe(TAB_MIN_WIDTH_MAX);
    expect(document.documentElement.style.getPropertyValue("--tab-min-width")).toBe(`${TAB_MIN_WIDTH_MAX}px`);
    await tick();
    expect(saved).toHaveBeenCalledWith("tab_min_width", String(TAB_MIN_WIDTH_MIN));
    expect(saved).toHaveBeenLastCalledWith("tab_min_width", String(TAB_MIN_WIDTH_MAX));
  });

  it("ignores non-finite widths", async () => {
    const saved = vi.spyOn(backend(), "setAppString").mockResolvedValue();
    setTabMinWidth(120);
    setTabMinWidth(Number.NaN);
    await tick();
    expect(tabMinWidth()).toBe(120);
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it("hydrates the stored width at startup and falls back to the default on malformed values", async () => {
    vi.spyOn(backend(), "getAppString").mockResolvedValue("132");
    await initTabBarSettings();
    expect(tabMinWidth()).toBe(132);
    expect(document.documentElement.style.getPropertyValue("--tab-min-width")).toBe("132px");

    vi.spyOn(backend(), "getAppString").mockResolvedValue("not-a-width");
    resetTabMinWidthForTests();
    await initTabBarSettings();
    expect(tabMinWidth()).toBe(TAB_MIN_WIDTH_DEFAULT);
    expect(document.documentElement.style.getPropertyValue("--tab-min-width")).toBe(`${TAB_MIN_WIDTH_DEFAULT}px`);
  });

  it("keeps a change made while the startup read is pending", async () => {
    vi.spyOn(backend(), "setAppString").mockResolvedValue();
    const pending: Array<(value: string) => void> = [];
    vi.spyOn(backend(), "getAppString").mockImplementation(() => new Promise((resolve) => { pending.push(resolve); }));
    const started = initTabBarSettings();
    setTabMinWidth(140);
    for (const release of pending) release("96");
    await started;
    expect(tabMinWidth()).toBe(140);
    expect(document.documentElement.style.getPropertyValue("--tab-min-width")).toBe("140px");
  });
});