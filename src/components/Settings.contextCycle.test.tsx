import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { backend } from "../backend";
import { Settings } from "./Settings";
import { closeSettings, openSettings } from "../ui";
import { contextCycle, resetContextCycleForTests } from "../contextCycleSetting";

afterEach(() => {
  vi.restoreAllMocks();
  closeSettings();
  resetContextCycleForTests();
  document.body.innerHTML = "";
});

it("edits the context click cycle (direction and range) and persists it", async () => {
  const saved = vi.spyOn(backend(), "setAppString").mockResolvedValue();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  try {
    openSettings("appearance");
    const field = await vi.waitFor(() => {
      const found = root.querySelector<HTMLElement>('.settings-field[data-setting-id="settings-ui-context-cycle"]');
      expect(found).not.toBeNull();
      return found!;
    });
    const rows = () => [...field.querySelectorAll<HTMLElement>(".context-cycle-row")];
    expect(rows()).toHaveLength(2);
    expect(rows()[0].querySelector("select")!.value).toBe("below");
    expect(rows()[0].querySelector<HTMLInputElement>("input")!.value).toBe("10");
    expect(rows()[1].querySelector("select")!.value).toBe("above");
    expect(rows()[1].querySelector<HTMLInputElement>("input")!.value).toBe("5");

    const direction = rows()[0].querySelector("select")!;
    direction.value = "both";
    direction.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(saved).toHaveBeenLastCalledWith("context_cycle",
      JSON.stringify([{ direction: "both", count: 10 }, { direction: "above", count: 5 }])));

    rows()[1].querySelector<HTMLButtonElement>(".context-cycle-remove")!.click();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(contextCycle()).toEqual([{ direction: "both", count: 10 }]);
    await vi.waitFor(() => expect(saved).toHaveBeenLastCalledWith("context_cycle",
      JSON.stringify([{ direction: "both", count: 10 }])));

    field.querySelector<HTMLButtonElement>(".context-cycle-add")!.click();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(contextCycle()).toEqual([{ direction: "both", count: 10 }, { direction: "below", count: 10 }]);
  } finally {
    dispose();
  }
});
