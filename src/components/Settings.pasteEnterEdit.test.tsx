import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { backend } from "../backend";
import { setActiveLocale } from "../i18n";
import { pasteEntersEdit, resetPasteSettingsForTests } from "../pasteSettings";
import { setToasts } from "../toasts";
import { closeSettings, openSettings } from "../ui";
import { Settings } from "./Settings";

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
afterEach(async () => {
  closeSettings();
  await setActiveLocale("en"); setToasts([]);
  vi.restoreAllMocks(); document.body.replaceChildren();
  resetPasteSettingsForTests();
});

it.each(["en", "zh-CN"])("offers a searchable Editor switch for post-paste editing, off by default (%s)", async locale => {
  await setActiveLocale(locale);
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  const root = document.createElement("div"); document.body.append(root);
  const dispose = render(() => <Settings />, root);
  openSettings("editor"); await tick();
  try {
    const row = root.querySelector('[data-setting-id="settings-paste-enter-edit"]');
    expect(row).not.toBeNull();
    const toggle = row!.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    toggle.click(); await tick();
    expect(pasteEntersEdit()).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(saved).toHaveBeenCalledWith("paste_enter_edit", true);
    const search = root.querySelector<HTMLInputElement>(".settings-search-input")!;
    search.value = locale === "zh-CN" ? "阅读态" : "reading";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await tick();
    expect([...root.querySelectorAll(".settings-search-result")]
      .some(result => result.textContent?.includes(row!.querySelector(".settings-label")!.textContent!))).toBe(true);
  } finally { dispose(); }
});