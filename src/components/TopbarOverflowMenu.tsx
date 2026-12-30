import { render, t } from "../i18n";
import { For, Show, createEffect, createSignal, onCleanup, untrack, type JSX } from "solid-js";
import { internalLinkAuxClick, middleClickMouseDown } from "../linkGesture";
import { toolbarActionLabel, type ToolbarActionId } from "../toolbarChoice";
import { dismissOnOutsidePointer, registerTransientLayer } from "../transientLayers";
import { documentOf, windowOf } from "../windowRealm";

export interface TopbarMenuOpenRequest {
  x: number;
  y: number;
}

export interface TopbarMenuExtraRow {
  id: string;
  label: string | (() => string);
  pressed?: () => boolean;
  disabled?: () => boolean;
  onSelect: () => void;
}

export interface TopbarOverflowMenuProps {
  actions: ToolbarActionId[];
  /** A new object asks the menu to open at that viewport point. */
  openRequest?: TopbarMenuOpenRequest | null;
  onSidebar?: (trigger?: HTMLElement | null) => void;
  onSearch?: () => void;
  onReadingMode?: () => void;
  onWorkspaces?: () => void;
  onCustomize?: () => void;
  onCalendar?: () => void;
  onJournals?: (event: MouseEvent) => void;
  /** Share the current page; absent where sharing does not apply (a published export). */
  onShare?: () => void;
  canShare?: () => boolean;
  onToggleTheme?: () => void;
  onToggleFlatten?: () => void;
  onToggleRightSidebar?: (trigger?: HTMLElement | null) => void;
  onBack?: () => void;
  onForward?: () => void;
  canGoBack?: () => boolean;
  canGoForward?: () => boolean;
  onMinimize?: () => void;
  onMaximize?: () => void;
  onClose?: () => void;
  /** Preferred over the static "Maximize" label when the window is already maximized. */
  maximized?: () => boolean;
  /** The shipped default keeps Back/Forward rows in the menu for the narrow
   *  CSS tiers. A saved toolbar choice moves those rows into `actions`. */
  fixedNavigation?: boolean;
  /** Absent where Settings does not apply (a published export). */
  onSettings?: () => void;
  /** Extra host-specific rows (for example a floating window's pin toggle). */
  extraRows?: TopbarMenuExtraRow[];
}

/**
 * The toolbar menu, opened at the topbar right-click point. Rows come from the
 * toolbar placement owner, in its menu order. The shipped default retains its
 * fixed Back/Forward rows and container tiers. Shared transient dismissal.
 */
export function TopbarOverflowMenu(props: TopbarOverflowMenuProps): JSX.Element {
  let root: HTMLDivElement | undefined;
  let menu: HTMLDivElement | undefined;
  const [open, setOpen] = createSignal(false);
  const [position, setPosition] = createSignal({ left: 0, top: 0 });
  let returnFocus: HTMLElement | null = null;

  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus && returnFocus?.isConnected) returnFocus.focus();
    returnFocus = null;
  };

  const placeAt = (x: number, y: number) => {
    setPosition({ left: x, top: y });
    setOpen(true);
    queueMicrotask(() => {
      if (!menu) return;
      const win = windowOf(menu);
      const rect = menu.getBoundingClientRect();
      const width = rect.width || 174;
      const height = rect.height || 0;
      const margin = 8;
      const left = Math.max(margin, Math.min(x, Math.max(margin, win.innerWidth - width - margin)));
      const top = Math.max(margin, Math.min(y, Math.max(margin, win.innerHeight - height - margin)));
      if (left !== x || top !== y) setPosition({ left, top });
    });
  };

  createEffect(() => {
    const request = props.openRequest;
    if (!request) return;
    const active = root ? documentOf(root).activeElement : document.activeElement;
    if (!untrack(open) && active instanceof HTMLElement && !root?.contains(active)) returnFocus = active;
    placeAt(request.x, request.y);
  });

  createEffect(() => {
    if (!open()) return;
    queueMicrotask(() => menu?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus());
    const unregister = registerTransientLayer({
      id: "topbar-overflow",
      root: () => root ?? null,
      trigger: () => null,
      dismiss: () => { close(true); return true; },
    });
    onCleanup(unregister);
  });
  dismissOnOutsidePointer({ open, inside: () => [root], dismiss: () => close(false) });

  const run = (action: () => void) => {
    close(true);
    action();
  };
  const handlers = (): Partial<Record<ToolbarActionId, (event: MouseEvent) => void>> => ({
    sidebar: () => props.onSidebar?.(null),
    search: () => props.onSearch?.(),
    back: () => props.onBack?.(),
    forward: () => props.onForward?.(),
    calendar: () => props.onCalendar?.(),
    journals: event => props.onJournals?.(event),
    share: () => props.onShare?.(),
    theme: () => props.onToggleTheme?.(),
    flatten: () => props.onToggleFlatten?.(),
    "right-sidebar": () => props.onToggleRightSidebar?.(null),
    workspaces: () => props.onWorkspaces?.(),
    settings: () => props.onSettings?.(),
    "reading-mode": () => props.onReadingMode?.(),
    minimize: () => props.onMinimize?.(),
    maximize: () => props.onMaximize?.(),
    close: () => props.onClose?.(),
  });
  const definedHandlers = () => {
    const table = handlers();
    const present: Partial<Record<ToolbarActionId, (event: MouseEvent) => void>> = {};
    if (props.onSidebar) present.sidebar = table.sidebar;
    if (props.onSearch) present.search = table.search;
    if (props.onBack) present.back = table.back;
    if (props.onForward) present.forward = table.forward;
    if (props.onCalendar) present.calendar = table.calendar;
    if (props.onJournals) present.journals = table.journals;
    if (props.onShare) present.share = table.share;
    if (props.onToggleTheme) present.theme = table.theme;
    if (props.onToggleFlatten) present.flatten = table.flatten;
    if (props.onToggleRightSidebar) present["right-sidebar"] = table["right-sidebar"];
    if (props.onWorkspaces) present.workspaces = table.workspaces;
    if (props.onSettings) present.settings = table.settings;
    if (props.onReadingMode) present["reading-mode"] = table["reading-mode"];
    if (props.onMinimize) present.minimize = table.minimize;
    if (props.onMaximize) present.maximize = table.maximize;
    if (props.onClose) present.close = table.close;
    return present;
  };
  const fixedNavigation = () => props.fixedNavigation !== false;
  const rows = () => {
    const table = definedHandlers();
    return props.actions.filter(id => table[id] && !(fixedNavigation() && (id === "back" || id === "forward")));
  };
  const currentPosition = () => position();

  return (
    <div class="topbar-overflow" ref={root} data-topbar-overflow-open={open() ? "true" : "false"}>
      <Show when={open()}>
        <div ref={menu} class="topbar-overflow-menu" role="menu" aria-label={t("topbar-overflow-menu-more-toolbar-actions")}
          style={{ left: `${currentPosition().left}px`, top: `${currentPosition().top}px` }}>
          <For each={rows()}>{id => {
            const disabled = () => (id === "share" && props.canShare ? !props.canShare() : id === "back" ? !(props.canGoBack?.() ?? false) : id === "forward" ? !(props.canGoForward?.() ?? false) : false);
            return <button type="button" role="menuitem" data-topbar-overflow-action={id}
              disabled={disabled()}
              onClick={event => { const handler = definedHandlers()[id]; if (handler) run(() => handler(event)); }}
              // Journals also takes a page link's middle-click (GH #1050).
              onMouseDown={id === "journals" ? middleClickMouseDown : undefined}
              onAuxClick={id === "journals" ? event => internalLinkAuxClick(event, () => run(() => props.onJournals?.(event))) : undefined}
            >{id === "maximize" && props.maximized?.() ? t("window-chrome-restore") : render(toolbarActionLabel(id))}</button>;
          }}</For>
          <For each={props.extraRows ?? []}>{row => (
            <button type="button" role="menuitem" data-topbar-overflow-action={row.id}
              aria-pressed={row.pressed ? row.pressed() : undefined}
              disabled={row.disabled?.() ?? false}
              onClick={() => run(row.onSelect)}
            >{typeof row.label === "function" ? row.label() : row.label}</button>
          )}</For>
          <Show when={fixedNavigation() && props.onBack && props.onForward}>
            <div class="topbar-overflow-sep" role="separator" />
            <button type="button" role="menuitem" data-topbar-overflow-action="back" disabled={!(props.canGoBack?.() ?? false)} onClick={() => run(() => props.onBack!())}>{t("topbar-overflow-menu-back")}</button>
            <button type="button" role="menuitem" data-topbar-overflow-action="forward" disabled={!(props.canGoForward?.() ?? false)} onClick={() => run(() => props.onForward!())}>{t("topbar-overflow-menu-forward")}</button>
          </Show>
          <Show when={props.onCustomize}>
            <div class="topbar-overflow-settings-sep" role="separator" />
            <button type="button" role="menuitem" onClick={() => run(() => props.onCustomize!())}>{t("toolbar-customize")}</button>
          </Show>
        </div>
      </Show>
    </div>
  );
}