import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { createSignal } from "solid-js";
import { clearTransientLayersForTest, dismissTopTransient } from "../transientLayers";
import { TopbarOverflowMenu, type TopbarMenuOpenRequest, type TopbarOverflowMenuProps } from "./TopbarOverflowMenu";
import { toolbarActions } from "../toolbarChoice";

let dispose = () => {};

afterEach(() => {
  dispose();
  dispose = () => {};
  clearTransientLayersForTest();
  document.body.innerHTML = "";
});

function mount(overrides: Partial<TopbarOverflowMenuProps> = {}) {
  const [request, setRequest] = createSignal<TopbarMenuOpenRequest | null>(null);
  const defaults: TopbarOverflowMenuProps = {
    actions: toolbarActions.map(action => action.id),
    onCalendar: vi.fn(),
    onJournals: vi.fn(),
    onToggleTheme: vi.fn(),
    onToggleFlatten: vi.fn(),
    onToggleRightSidebar: vi.fn(),
    onBack: vi.fn(),
    onForward: vi.fn(),
    canGoBack: () => true,
    canGoForward: () => true,
    ...overrides,
  };
  const host = document.createElement("div");
  document.body.appendChild(host);
  dispose = render(() => <TopbarOverflowMenu {...defaults} openRequest={request()} />, host);
  const open = (x = 40, y = 60) => setRequest({ x, y });
  return { host, actions: defaults, open };
}

describe("TopbarOverflowMenu", () => {
  it("has no always-visible more button and opens at the requested viewport point", async () => {
    const { host, open } = mount();
    expect(host.querySelector(".topbar-overflow-trigger")).toBeNull();
    expect(host.querySelector("[data-topbar-overflow-trigger]")).toBeNull();
    expect(host.querySelector(".topbar-overflow-menu")).toBeNull();

    open(140, 80);
    await Promise.resolve();
    const menu = host.querySelector<HTMLElement>(".topbar-overflow-menu")!;
    expect(menu).not.toBeNull();
    expect(menu.style.left).toBe("140px");
    expect(menu.style.top).toBe("80px");
  });

  it("repositions an open menu from the pointer and clamps it inside the viewport", async () => {
    const { host, open } = mount();
    open(1020, 760);
    await Promise.resolve();
    const menu = host.querySelector<HTMLElement>(".topbar-overflow-menu")!;
    expect(menu.style.left).toBe(`${Math.max(8, window.innerWidth - 174 - 8)}px`);
    expect(menu.style.top).toBe(`${Math.max(8, window.innerHeight - 8)}px`);

    open(120, 48);
    await Promise.resolve();
    expect(host.querySelector(".topbar-overflow-menu")).not.toBeNull();
    expect(menu.style.left).toBe("120px");
    expect(menu.style.top).toBe("48px");
  });

  it("runs the same shared action handlers for every collapsed toolbar control", () => {
    const { host, actions, open } = mount();

    for (const [id, handler] of [
      ["calendar", actions.onCalendar],
      ["journals", actions.onJournals],
      ["theme", actions.onToggleTheme],
      ["flatten", actions.onToggleFlatten],
      ["right-sidebar", actions.onToggleRightSidebar],
      ["back", actions.onBack],
      ["forward", actions.onForward],
    ] as const) {
      open();
      host.querySelector<HTMLButtonElement>(`[data-topbar-overflow-action="${id}"]`)!.click();
      expect(handler).toHaveBeenCalledTimes(1);
      expect(host.querySelector(".topbar-overflow-menu")).toBeNull();
    }
  });

  it("shows Restore for the maximize row while the window is maximized", () => {
  const { host, open } = mount({ actions: ["minimize", "maximize", "close"], maximized: () => true, onMinimize: () => {}, onMaximize: () => {}, onClose: () => {} });
  open();
  expect(host.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="maximize"]')!.textContent).toBe("Restore");
});

it("renders and runs host-specific extra rows", () => {
  const onPin = vi.fn();
  const { host, open } = mount({ actions: [], extraRows: [{ id: "pin", label: () => "Pin on top", onSelect: onPin }] });
  open();
  const row = host.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="pin"]')!;
  expect(row.textContent).toBe("Pin on top");
  row.click();
  expect(onPin).toHaveBeenCalledTimes(1);
  expect(host.querySelector(".topbar-overflow-menu")).toBeNull();
});

it("keeps the chosen optional order and ends with Customize toolbar (GH #926)", () => {
    const onSettings = vi.fn();
    const onCustomize = vi.fn();
    const { host, open } = mount({ onSettings, onShare: vi.fn(), actions: ["theme", "settings"], onCustomize });
    open();
    const rows = [...host.querySelectorAll<HTMLButtonElement>("[data-topbar-overflow-action]")].filter(row => !["back", "forward"].includes(row.dataset.topbarOverflowAction!));
    expect(rows.map(row => row.dataset.topbarOverflowAction)).toEqual(["theme", "settings"]);
    expect(host.querySelector('[role="menu"] button:last-child')!.textContent).toBe("Customize toolbar…");
    rows[1].click();
    expect(onSettings).toHaveBeenCalledOnce();
    expect(host.querySelector(".topbar-overflow-menu")).toBeNull();
  });

  it("omits the Settings row where Settings does not apply (a published export)", () => {
    const { host, open } = mount();
    open();
    expect(host.querySelector('[data-topbar-overflow-action="settings"]')).toBeNull();
  });

  it("offers Share as the twin of the topbar button: shown only when wired, disabled with no page", () => {
    const bare = mount();
    bare.open();
    expect(bare.host.querySelector('[data-topbar-overflow-action="share"]')).toBeNull();
    dispose(); dispose = () => {}; document.body.innerHTML = "";

    const none = mount({ onShare: vi.fn(), canShare: () => false });
    none.open();
    expect(none.host.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="share"]')!.disabled).toBe(true);
    dispose(); dispose = () => {}; document.body.innerHTML = "";

    const { host, actions, open } = mount({ onShare: vi.fn(), canShare: () => true });
    open();
    host.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="share"]')!.click();
    expect(actions.onShare).toHaveBeenCalledTimes(1);
    expect(host.querySelector(".topbar-overflow-menu")).toBeNull();
  });

  it("is a transient-layer popover that dismisses on Escape and restores prior focus", async () => {
    const previous = document.body.appendChild(document.createElement("button"));
    previous.focus();
    const { host, open } = mount();
    open(140, 80);
    await Promise.resolve();
    expect(host.querySelector('[role="menu"]')).not.toBeNull();
    expect(document.activeElement?.getAttribute("role")).toBe("menuitem");

    expect(dismissTopTransient("escape")).toBe(true);
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(previous);
  });

  it("dismisses on an outside pointerdown and keeps a mousedown inside the menu open", () => {
    const { host, open } = mount();
    open();
    expect(host.querySelector('[role="menu"]')).not.toBeNull();

    const item = host.querySelector<HTMLButtonElement>('[data-topbar-overflow-action="theme"]')!;
    item.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(host.querySelector('[role="menu"]')).not.toBeNull();

    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });

  it("closes on an outside mousedown (GH #205 follow-up)", () => {
    const { host, open } = mount();
    open();
    expect(host.querySelector('[role="menu"]')).not.toBeNull();

    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });

  it("renders every movable topbar action as one ordered row when the toolbar is customized", () => {
    const onSidebar = vi.fn(), onSearch = vi.fn(), onReadingMode = vi.fn(), onMinimize = vi.fn(), onMaximize = vi.fn(), onClose = vi.fn();
    const actions = ["sidebar", "search", "minimize", "maximize", "close", "back", "forward", "reading-mode"] as const;
    const { host, open } = mount({
      actions: [...actions], fixedNavigation: false,
      onSidebar, onSearch, onReadingMode, onMinimize, onMaximize, onClose,
    });
    open();
    expect([...host.querySelectorAll<HTMLButtonElement>("[data-topbar-overflow-action]")]
      .map(row => row.dataset.topbarOverflowAction)).toEqual([...actions]);
    const clickRow = (id: string) => {
      if (!host.querySelector(`[data-topbar-overflow-action="${id}"]`)) open();
      host.querySelector<HTMLButtonElement>(`[data-topbar-overflow-action="${id}"]`)!.click();
    };
    for (const [id, handler] of [
      ["sidebar", onSidebar], ["search", onSearch], ["minimize", onMinimize],
      ["maximize", onMaximize], ["close", onClose], ["reading-mode", onReadingMode],
    ] as const) {
      clickRow(id);
      expect(handler).toHaveBeenCalledTimes(1);
    }
  });
});