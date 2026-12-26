// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { backend } from "./backend";
import {
  initPaneSnapSetting,
  PANE_SNAP_DEFAULT,
  PANE_SNAP_MAX,
  PANE_SNAP_MIN,
  paneSnapPx,
  resetPaneSnapSettingForTests,
  setPaneSnapPx,
} from "./paneSnapSetting";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  resetPaneSnapSettingForTests();
});

describe("device-local pane divider snap distance", () => {
  it("defaults to 2px", () => {
    resetPaneSnapSettingForTests();
    expect(paneSnapPx()).toBe(PANE_SNAP_DEFAULT);
    expect(PANE_SNAP_DEFAULT).toBe(2);
  });

  it("clamps explicit distances and persists them", async () => {
    const saved = vi.spyOn(backend(), "setAppString").mockResolvedValue();
    setPaneSnapPx(-3);
    expect(paneSnapPx()).toBe(PANE_SNAP_MIN);
    setPaneSnapPx(100);
    expect(paneSnapPx()).toBe(PANE_SNAP_MAX);
    await tick();
    expect(saved).toHaveBeenCalledWith("pane_snap_px", String(PANE_SNAP_MIN));
    expect(saved).toHaveBeenLastCalledWith("pane_snap_px", String(PANE_SNAP_MAX));
  });

  it("ignores non-finite values", async () => {
    const saved = vi.spyOn(backend(), "setAppString").mockResolvedValue();
    setPaneSnapPx(6);
    setPaneSnapPx(Number.NaN);
    await tick();
    expect(paneSnapPx()).toBe(6);
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it("hydrates the stored distance at startup and falls back to 2px on malformed values", async () => {
    vi.spyOn(backend(), "getAppString").mockResolvedValue("4");
    await initPaneSnapSetting();
    expect(paneSnapPx()).toBe(4);

    vi.spyOn(backend(), "getAppString").mockResolvedValue("not-a-number");
    resetPaneSnapSettingForTests();
    await initPaneSnapSetting();
    expect(paneSnapPx()).toBe(PANE_SNAP_DEFAULT);
  });
});