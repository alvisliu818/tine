import { render, t } from "../i18n";
import { For, Show, createEffect, createSignal, onCleanup, type JSX } from "solid-js";
import { internalLinkAuxClick, middleClickMouseDown } from "../linkGesture";
import { toolbarActionLabel, type ToolbarActionId } from "../toolbarChoice";
import { dismissOnOutsidePointer, registerTransientLayer } from "../transientLayers";

export interface TopbarOverflowMenuProps {
  actions: ToolbarActionId[];
  visible: boolean;
  onSidebar?: (trigger?: HTMLElement | null) => void;
  onSearch?: () => void;
  onReadingMode?: () => void;
  onWorkspaces?: () => void;
  onCustomize?: () => void;
  onCalendar: () => void;
  onJournals: (event: MouseEvent) => void;
  /** Share the current page; absent where sharing does not apply (a published export). */
  onShare?: () => void;
  canShare?: () => boolean;
  onToggleTheme: () => void;
  onToggleFlatten?: () => void;
  onToggleRightSidebar: (trigger?: HTMLElement | null) => void;
  onBack: () => void;
  onForward: () => void;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  onMinimize?: () => void;
  onMaximize?: () => void;
  onClose?: () => void;
  /** The shipped default keeps Back/Forward rows in the menu for the narrow
   *  CSS tiers. A saved toolbar choice moves those rows into `actions`. */
  fixedNavigation?: boolean;
  /** Absent where Settings does not apply (a published export). */
  onSettings?: () => void;
}

/**
 * Rows come from the toolbar placement owner, in its menu order. The shipped
 * default retains its fixed Back/Forward rows and container tiers. Shared
 * transient dismissal.
 */
export function TopbarOverflowMenu(props: TopbarOverflowMenuProps): JSX.Element {
  let root: HTMLDivElement | undefined;
  let trigger: HTMLButtonElement | undefined;
  let menu: HTMLDivElement | undefined;
  const [open, setOpen] = createSignal(false);

  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) trigger?.focus();
  };

  createEffect(() => {
    if (!open()) return;
    queueMicrotask(() => menu?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus());
    const unregister = registerTransientLayer({
      id: "topbar-overflow",
      root: () => root ?? null,
      trigger: () => trigger ?? null,
      dismiss: () => { close(true); return true; },
    });
    onCleanup(unregister);
  });
  // `root` already contains the trigger. Focus is NOT restored here, unlike the
  // Escape/Back dismissal above: the user's intent was to click elsewhere.
  dismissOnOutsidePointer({ open, inside: () => [root], dismiss: () => close(false) });

  const run = (action: () => void) => {
    // Restore focus to the "···" trigger before invoking the action. This is
    // correct menu a11y on its own, and it also makes the trigger the opener an
    // action-opened overlay (e.g. the right sidebar drawer) restores focus to on
    // close — instead of focus falling back to the document body (GH #205).
    close(true);
    action();
  };
  const handlers = (): Partial<Record<ToolbarActionId, (event: MouseEvent) => void>> => ({
    sidebar: () => props.onSidebar?.(trigger),
    search: () => props.onSearch?.(),
    back: () => props.onBack(),
    forward: () => props.onForward(),
    calendar: () => props.onCalendar(),
    journals: event => props.onJournals(event),
    share: () => props.onShare?.(),
    theme: () => props.onToggleTheme(),
    flatten: () => props.onToggleFlatten?.(),
    "right-sidebar": () => props.onToggleRightSidebar(trigger),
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
    present.back = table.back;
    present.forward = table.forward;
    present.calendar = table.calendar;
    present.journals = table.journals;
    if (props.onShare) present.share = table.share;
    present.theme = table.theme;
    if (props.onToggleFlatten) present.flatten = table.flatten;
    present["right-sidebar"] = table["right-sidebar"];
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

  return (
    <div class="topbar-overflow" ref={root} data-topbar-overflow-open={open() ? "true" : "false"} style={{ display: props.visible || open() ? "block" : "none" }}>
      <button
        ref={trigger}
        type="button"
        class="icon-btn topbar-overflow-trigger"
        title={t("topbar-overflow-menu-more-toolbar-actions")}
        aria-label={t("topbar-overflow-menu-more-toolbar-actions")}
        aria-haspopup="menu"
        aria-expanded={open()}
        data-topbar-overflow-trigger
        style={{ display: props.visible ? undefined : "none" }}
        onClick={() => setOpen((value) => !value)}
      >···</button>
      <Show when={open()}>
        <div ref={menu} class="topbar-overflow-menu" role="menu" aria-label={t("topbar-overflow-menu-more-toolbar-actions")}>
          <For each={rows()}>{id => {
            const disabled = () => (id === "share" && props.canShare ? !props.canShare() : id === "back" ? !props.canGoBack() : id === "forward" ? !props.canGoForward() : false);
            return <button type="button" role="menuitem" data-topbar-overflow-action={id}
              disabled={disabled()}
              onClick={event => { const handler = definedHandlers()[id]; if (handler) run(() => handler(event)); }}
              // Journals also takes a page link's middle-click (GH #1050).
              onMouseDown={id === "journals" ? middleClickMouseDown : undefined}
              onAuxClick={id === "journals" ? event => internalLinkAuxClick(event, () => run(() => props.onJournals(event))) : undefined}
            >{render(toolbarActionLabel(id))}</button>;
          }}</For>
          <Show when={fixedNavigation()}>
            <div class="topbar-overflow-sep" role="separator" />
            <button type="button" role="menuitem" data-topbar-overflow-action="back" disabled={!props.canGoBack()} onClick={() => run(props.onBack)}>{t("topbar-overflow-menu-back")}</button>
            <button type="button" role="menuitem" data-topbar-overflow-action="forward" disabled={!props.canGoForward()} onClick={() => run(props.onForward)}>{t("topbar-overflow-menu-forward")}</button>
          </Show>
          <Show when={props.onCustomize}>
            <div class="topbar-overflow-settings-sep" role="separator" />
            <button type="button" role="menuitem" onClick={() => run(props.onCustomize!)}>{t("toolbar-customize")}</button>
          </Show>
        </div>
      </Show>
    </div>
  );
}