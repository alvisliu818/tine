import { afterEach, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

// Each case re-imports the keybindings graph (the module registry is reset):
// on a loaded host that alone outran the 60 s test timeout.
it.each([
  ["Linux x86_64", "desktop", "mod+q"],
  ["Win32", "desktop", "mod+q"],
  ["MacIntel", "desktop", ""],
  ["MacIntel", "ios", ""],
  ["Linux armv8", "android", ""],
])("Quit's default on %s / %s is %s", async (platform, host, binding) => {
  vi.resetModules();
  vi.stubGlobal("navigator", { platform, userAgent: "", language: "en-US" });
  vi.stubGlobal("__TINE_PLATFORM__", host);
  const { commandDefaults } = await import("./keybindings");
  expect(commandDefaults().find(command => command.id === "app/quit")?.binding).toBe(binding);
}, 120_000);
