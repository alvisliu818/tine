import { t } from "../i18n";
import { graphOwner } from "../owned";
import { ownSelectionSurface } from "../document";
import { rootIsRtl } from "../render/textDirection";
import { BlockList } from "./BlockList";
import { CommentSurface } from "./CommentSurface";
import { resizeSidebar, commitSidebarWidth, setLeftSidebarReserve } from "../sidebarSizing";
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, type JSX } from "solid-js";
import { rightSidebar, setRightSidebar, rightSidebarOpen, toggleRightSidebar, closeRightSidebarItem, closeRightSidebarItemsByKeys, moveRightSidebarItem, closeAllRightSidebarItems, setRightSidebarItemCollapsed, setAllRightSidebarItemsCollapsed, rightSidebarWidth, sidebarOpen, sidebarWidth, sidebarItemKey, adoptResolvedPageName, registerRightSidebarClosePreparation, replaceSidebarBlock, openBlockInSidebar, type SidebarBlock, type SidebarItem, type SidebarQuery } from "../ui";
import { replaceSidebarItem } from "../sidebarReplace";
import { beginRowReorderDrag, rowReorderClickSuppressed, type RowDropTarget } from "./rowReorder";
import { dropSelection, setDragSelectionSuppressed } from "../dragSelectionGuard";
import "../styles/rightSidebarReorder.css";
import { graphEpoch } from "../graphSession";
import { mobileDrawerMode } from "../mobileDrawers";
import { dismissOnOutsidePointer, registerTransientLayer } from "../transientLayers";
import { FloatingPortal } from "./FloatingPortal";
import { MobileDrawerPanel, dismissDrawerAndRestore } from "./MobileDrawerShell";
import { openPageTarget, openPageAtBlock, openPageTargetInNewTab, openInNewTab } from "../router";
import { InlineText } from "../render/inline";
import { visibleBody } from "../render/block";
import { nearestAncestors } from "../render/blockTrail";
import { openRouteInOtherPane } from "../panes";
import { internalLinkAuxClick, internalLinkDest, internalLinkMouseDown } from "../linkGesture";
import { EmojiText } from "../render/emoji";
import { pageIcon } from "../pageIconBatch";
import { PageIcon } from "./PageIcon";
import { backend } from "../backend";
import { admitRead, emptyPage, ensurePageLoaded, pageByName, pageAliasNames, pageLoadRefusalMessage, resolveBlockRef, settleBlockRef, whenPageReplaceable, formatForBlock, blockRef, blockPositionRef, node as docNode } from "../document";
import { Block, CollapseSurfaceContext, OutlineScopeContext, SurfaceContext } from "./Block";
import { dropViewFolds, viewFoldSurface } from "./block/viewFold";
import { TaggedPages } from "./TaggedPages";
import { AliasGroupHeader } from "./AliasGroup";
import { LinkedReferences } from "./LinkedReferences";
import { PageTypingTarget } from "./Page";
import { UnlinkedReferences } from "./UnlinkedReferences";
import { endEditForSurface } from "../editorController";
import { FailureBoundary } from "./FailureBoundary";
import { documentOf, isHTMLElementNode, mainWindow } from "../windowRealm";
import { rightSidebarFocusRequest } from "../ui";
import { QueryMacro } from "./Macro";
import { openThreadsMacroBody, setCommentReviewAuthor } from "../commentReviewQuery";
import {
  activateRightSidebarTab,
  closeAllRightSidebarTabsInPane,
  closeLeftRightSidebarTabs,
  closeOtherRightSidebarTabs,
  closeRightSidebarTabGroup,
  closeRightSidebarTabsToRight,
  focusRightSidebarPane,
  moveRightSidebarTab,
  orderedRightSidebarPaneIds,
  retainRightSidebarTabItem,
  revealRightSidebarTab,
  rightSidebarTabDropIndex,
  rightSidebarTabItemKeys,
  rightSidebarTabKeyForItem,
  rightSidebarTabsMode,
  rightSidebarTabsState,
  setRightSidebarSplitRatio,
  setRightSidebarTabsMode,
  splitRightSidebarTab,
  syncRightSidebarTabs,
  type SidebarTabSplitSide,
  type SidebarTabsLayoutNode,
} from "../rightSidebarTabs";

function surfaceKey(item: SidebarItem): string {
  return `sidebar:${sidebarItemKey(item)}`;
}

/** Tabbed panes get a pane-scoped surface key so the same item split into two
 * panes never registers two editing surfaces under one identity. */
function paneSurfaceKey(paneId: string, item: SidebarItem): string {
  return `sidebar:${paneId}:${sidebarItemKey(item)}`;
}

/** Operations shared by the right sidebar and a tab's extra-items list. */
export interface SidebarList {
  items: () => SidebarItem[];
  surfaceKey: (item: SidebarItem) => string;
  prepareItem: (key: string) => void;
  setItems: (items: SidebarItem[]) => void;
  replaceBlock: (from: SidebarBlock, to: SidebarBlock) => void;
  setQueryAuthor: (item: SidebarQuery, author: string) => void;
}

// Live drop target while a row reorder drag is in progress (GH #211).
const [rsDropTarget, setRsDropTarget] = createSignal<RowDropTarget | null>(null);
/** Pointerdown on a row head starts a reorder drag, unless it landed on an
 *  interactive child (toggle/close button, title link). The drop lands before
 *  or after the target row, within the list only. */
function startRowDrag(from: number, event: PointerEvent) {
  if ((event.target as HTMLElement | null)?.closest("button, a, input, textarea, [contenteditable=\"true\"]")) return;
  beginRowReorderDrag(event, ".right-sidebar-body .rs-item", setRsDropTarget, ({ index, before }) => {
    const at = index + (before ? 0 : 1);
    moveRightSidebarItem(from, at > from ? at - 1 : at);
  });
}
/** The reorder attributes every sidebar row carries. */
function rowAttrs(index: number) {
  const drop = () => rsDropTarget()?.index === index ? rsDropTarget() : null;
  return { index, before: () => drop()?.before === true, after: () => drop()?.before === false };
}
type Row = ReturnType<typeof rowAttrs>;

/** Commit the active textarea synchronously through its blur handler before a
 * disclosure removes the owning surface. Then clear any remaining edit owner
 * (for example when the window-focus preservation path kept edit mode alive). */
function prepareSurfaceForUnmount(key: string) {
  const active = mainWindow.document.activeElement;
  if (isHTMLElementNode(active)) {
    const surface = active.closest<HTMLElement>("[data-sidebar-surface]");
    if (surface?.dataset.sidebarSurface === key) active.blur();
  }
  endEditForSurface("sidebar-collapse", key);
}
export { prepareSurfaceForUnmount as prepareSidebarSurface };

function restoreDisclosureFocus(key: string) {
  queueMicrotask(() => {
    const surface = [...mainWindow.document.querySelectorAll<HTMLElement>("[data-sidebar-surface]")]
      .find((element) => element.dataset.sidebarSurface === key);
    surface?.querySelector<HTMLButtonElement>("[data-right-sidebar-item-toggle]")?.focus();
  });
}

/** Render open sidebar pages and blocks as live editable surfaces. Opening an
 * item may load its page into the shared working set; edits change the same
 * nodes as the main pane. Hidden state renders nothing. O(visible sidebar
 * blocks) plus page-load latency. */
export function RightSidebar(): JSX.Element {
  let body: HTMLDivElement | undefined;
  const list: SidebarList = {
    items: rightSidebar,
    surfaceKey,
    prepareItem: prepareSurfaceForUnmount,
    setItems: setRightSidebar,
    replaceBlock: replaceSidebarBlock,
    setQueryAuthor: setCommentReviewAuthor,
  };
  // Each sidebar item's block folds are presentation-only; drop them once the
  // item leaves the sidebar so a later reopen starts from the document again.
  let sidebarKeys = new Set(rightSidebar().map(surfaceKey));
  createEffect(on(() => rightSidebar().map(surfaceKey), (keys) => {
    const current = new Set(keys);
    for (const key of sidebarKeys) if (!current.has(key)) dropViewFolds(key);
    sidebarKeys = current;
  }, { defer: true }));
  const itemKeys = () => rightSidebar().map(sidebarItemKey);
  const prepareTabbedSurfaces = () => {
    const state = rightSidebarTabsState();
    for (const [paneId, pane] of Object.entries(state.panes)) {
      if (!pane.activeKey) continue;
      for (const itemKey of rightSidebarTabItemKeys(pane.activeKey, state)) {
        prepareSurfaceForUnmount(`sidebar:${paneId}:${itemKey}`);
      }
    }
  };
  syncRightSidebarTabs(itemKeys());
  createEffect(on(itemKeys, (keys) => {
    // Prepare the tabs that are still mounted before reconciliation can switch
    // or remove them, so an in-progress edit commits through its real surface.
    if (rightSidebarTabsMode()) prepareTabbedSurfaces();
    syncRightSidebarTabs(keys);
  }, { defer: true }));
  createEffect(() => {
    const request = rightSidebarFocusRequest();
    if (!request) return;
    queueMicrotask(() => {
      if (rightSidebarFocusRequest() !== request || !rightSidebarOpen()) return;
      if (rightSidebarTabsMode()) {
        prepareTabbedSurfaces();
        const paneId = revealRightSidebarTab(request.key);
        if (body) body.scrollTop = 0;
        const tabKey = rightSidebarTabKeyForItem(request.key);
        const tab = [...(body?.querySelectorAll<HTMLElement>("[data-rs-tab-key]") ?? [])]
          .find((element) => element.dataset.rsTabKey === tabKey);
        tab?.querySelector<HTMLButtonElement>(".rs-tab-main")?.focus();
        const targetSurface = paneId ? `sidebar:${paneId}:${request.key}` : null;
        const item = [...(body?.querySelectorAll<HTMLElement>("[data-sidebar-surface]") ?? [])]
          .find((element) => element.dataset.sidebarSurface === targetSurface);
        item?.scrollIntoView({ block: "nearest" });
        return;
      }
      if (body) body.scrollTop = 0;
      const card = body?.querySelector<HTMLElement>("[data-sidebar-surface]");
      if (card?.dataset.sidebarSurface === `sidebar:${request.key}`) {
        card.querySelector<HTMLButtonElement>("[data-right-sidebar-item-toggle]")?.focus();
      }
    });
  });
  const [sidebarMenu, setSidebarMenu] = createSignal<{ x: number; y: number } | null>(null);
  const [sidebarMenuBox, setSidebarMenuBox] = createSignal({ width: 200, height: 280 });
  let sidebarMenuEl: HTMLDivElement | undefined;
  const closeSidebarMenu = () => setSidebarMenu(null);
  const openSidebarMenuFromEvent = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setSidebarMenu({ x: event.clientX, y: event.clientY });
  };
  createEffect(() => {
    if (!sidebarMenu()) return;
    const unregister = registerTransientLayer({
      id: "right-sidebar-top-menu",
      root: () => sidebarMenuEl ?? null,
      trigger: () => null,
      dismiss: () => { closeSidebarMenu(); return true; },
    });
    onCleanup(unregister);
    queueMicrotask(() => {
      if (!sidebarMenuEl) return;
      setSidebarMenuBox({ width: sidebarMenuEl.offsetWidth || 200, height: sidebarMenuEl.offsetHeight || 280 });
      sidebarMenuEl.querySelector<HTMLButtonElement>("button")?.focus();
    });
  });
  dismissOnOutsidePointer({
    open: () => sidebarMenu() !== null,
    inside: () => [sidebarMenuEl ?? null],
    dismiss: () => closeSidebarMenu(),
  });
  const sidebarMenuPosition = (point: { x: number; y: number }) => {
    const { width, height } = sidebarMenuBox();
    const view = mainWindow;
    return {
      top: `${Math.max(8, Math.min(point.y, view.innerHeight - height - 8))}px`,
      left: `${Math.max(8, Math.min(point.x, view.innerWidth - width - 8))}px`,
    };
  };
  const onSidebarTopMenuKeyDown: JSX.EventHandlerUnion<HTMLDivElement, KeyboardEvent> = (event) => {
    const buttons = [...(sidebarMenuEl?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const index = buttons.indexOf(mainWindow.document.activeElement as HTMLButtonElement);
    let next = index;
    if (event.key === "ArrowDown") next = (index + 1 + buttons.length) % buttons.length;
    else if (event.key === "ArrowUp") next = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    else if (event.key === "Escape") return;
    else return;
    event.preventDefault();
    buttons[next]?.focus();
  };
  const activeFocusedTab = () => {
    const state = rightSidebarTabsState();
    const paneId = state.panes[state.focusedPaneId]
      ? state.focusedPaneId
      : orderedRightSidebarPaneIds(state.layout).find((id) => state.panes[id]);
    const pane = paneId ? state.panes[paneId] : undefined;
    return paneId && pane?.activeKey ? { paneId, key: pane.activeKey } : null;
  };
  const prepareAll = () => {
    if (rightSidebarTabsMode()) prepareTabbedSurfaces();
    else for (const item of rightSidebar()) prepareSurfaceForUnmount(surfaceKey(item));
  };
  onCleanup(registerRightSidebarClosePreparation(prepareAll));
  const toggleTabsMode = () => {
    closeSidebarMenu();
    prepareAll();
    setRightSidebarTabsMode(!rightSidebarTabsMode());
  };
  const splitActiveRightFromMenu = () => {
    const active = activeFocusedTab();
    closeSidebarMenu();
    if (!active) return;
    prepareAll();
    splitRightSidebarTab(active.paneId, active.key, "right");
  };
  const closeSidebarFromMenu = () => {
    closeSidebarMenu();
    if (mobileDrawerMode()) dismissDrawerAndRestore("explicit");
    else toggleRightSidebar();
  };
  // GH #521: the right sidebar's max width keeps the main pane usable beside the
  // left sidebar; a drawer-mode left sidebar overlays instead of taking room.
  createEffect(() => setLeftSidebarReserve(sidebarOpen() && !mobileDrawerMode() ? sidebarWidth() : 0));
  const runBulk = (action: "collapse" | "expand" | "close") => {
    if (action !== "expand") prepareAll();
    if (action === "collapse") setAllRightSidebarItemsCollapsed(true);
    else if (action === "expand") setAllRightSidebarItemsCollapsed(false);
    else closeAllRightSidebarItems();
    closeSidebarMenu();
  };
  return (
      <>
      <MobileDrawerPanel
        open={rightSidebarOpen()}
        side="right"
        label={t("right-sidebar-reference-sidebar")}
        class="right-sidebar"
        style={{
          flex: `0 0 ${rightSidebarWidth()}px`,
          width: `${rightSidebarWidth()}px`,
          "--mobile-drawer-width": `${rightSidebarWidth()}px`,
        }}
      >
        <div
          class="rs-resizer"
          onMouseDown={(e) => {
            e.preventDefault();
            const onMove = (ev: MouseEvent) =>
              resizeSidebar("right", rootIsRtl() ? ev.clientX : mainWindow.innerWidth - ev.clientX);
            const onUp = () => {
              mainWindow.removeEventListener("mousemove", onMove);
              mainWindow.removeEventListener("mouseup", onUp);
              commitSidebarWidth("right");
            };
            mainWindow.addEventListener("mousemove", onMove);
            mainWindow.addEventListener("mouseup", onUp);
          }}
        />
        <Show when={!rightSidebarTabsMode() || rightSidebar().length === 0}>
          <div class="right-sidebar-header" onContextMenu={openSidebarMenuFromEvent} />
        </Show>
        <div
          class="right-sidebar-body"
          classList={{ "rs-tabbed": rightSidebarTabsMode() && rightSidebar().length > 0 }}
          data-right-sidebar-mode={rightSidebarTabsMode() ? "tabs" : "list"}
          ref={body}
        >
          <Show
            when={rightSidebar().length > 0}
            fallback={
              <div class="rs-empty">{t("right-sidebar-nothing-open-shift-click-a-page-or-block")}</div>
            }
          >
            <Show
              when={!rightSidebarTabsMode()}
              fallback={
                <RightSidebarTabsView
                  prepareSurface={(key) => prepareSurfaceForUnmount(key)}
                  onTopMenu={(x, y) => setSidebarMenu({ x, y })}
                />
              }
            >
              <For each={rightSidebar()}>
                {(item, i) => {
                  const key = surfaceKey(item);
                  ownSelectionSurface(key);
                  const collapse = (control: HTMLButtonElement) => {
                    const keepFocus = mainWindow.document.activeElement === control;
                    const next = !item.collapsed;
                    if (next) prepareSurfaceForUnmount(key);
                    setRightSidebarItemCollapsed(i(), next);
                    if (keepFocus) restoreDisclosureFocus(key);
                  };
                  const close = () => {
                    prepareSurfaceForUnmount(key);
                    closeRightSidebarItem(i());
                  };
                  return (
                  // Each sidebar item is its own editing surface, so a block that
                  // also shows in the main pane doesn't fight it for the caret.
                  <SurfaceContext.Provider value={key}>
                    <FailureBoundary region="This sidebar item"><SidebarItemView collection={list} item={item} surfaceKey={key} collapsed={!!item.collapsed} onToggle={collapse} onClose={close} row={rowAttrs(i())} /></FailureBoundary>
                  </SurfaceContext.Provider>
                  );
                }}
              </For>
            </Show>
          </Show>
        </div>
      </MobileDrawerPanel>
      <Show when={sidebarMenu()} keyed>
        {(point) => (
          <FloatingPortal>
            <div
              ref={sidebarMenuEl}
              class="rs-actions-menu rs-sidebar-top-menu"
              role="menu"
              style={sidebarMenuPosition(point)}
              onKeyDown={onSidebarTopMenuKeyDown}
            >
              <Show when={rightSidebarTabsMode() && rightSidebar().length > 0 && activeFocusedTab()}>
                <button type="button" role="menuitem" data-rs-sidebar-action="split-right" onClick={splitActiveRightFromMenu}>{t("right-sidebar-split-tab-right")}</button>
                <div class="rs-tabs-menu-sep" role="separator" />
              </Show>
              <button type="button" role="menuitem" data-right-sidebar-action="collapse-all" onClick={() => runBulk("collapse")}>{t("right-sidebar-collapse-all")}</button>
              <button type="button" role="menuitem" data-right-sidebar-action="expand-all" onClick={() => runBulk("expand")}>{t("right-sidebar-expand-all")}</button>
              <button type="button" role="menuitem" data-right-sidebar-action="close-all" onClick={() => runBulk("close")}>{t("right-sidebar-close-all")}</button>
              <div class="rs-tabs-menu-sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                data-right-sidebar-tabs-toggle
                onClick={toggleTabsMode}
              >{t(rightSidebarTabsMode() ? "right-sidebar-switch-to-list" : "right-sidebar-switch-to-tabs")}</button>
              <div class="rs-tabs-menu-sep" role="separator" />
              <button type="button" role="menuitem" data-rs-sidebar-action="close-sidebar" onClick={closeSidebarFromMenu}>{t("right-sidebar-close-sidebar-t-r")}</button>
            </div>
          </FloatingPortal>
        )}
      </Show>
      </>
  );
}

// Ensure the item's page is loaded into the working set. Return an error signal
// so a failed load is visible while the item stays available for retry.
// Re-runs on graphEpoch so a sidebar restored *before* the graph is open
// retries once it opens. A load refused because another file holding the name
// has unsaved work says so and re-runs once that page is replaceable, instead
// of leaving an empty body observing nothing (GH #254 family, master 7bd793bd0).
export function useEnsurePage(
  name: () => string,
  kind: () => "journal" | "page",
  path: () => string | undefined,
  enabled: () => boolean,
) {
  const uid = createUniqueId();
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [retry, setRetry] = createSignal(0);
  createEffect(() => {
    if (!enabled()) return;
    retry();
    setLoadError(null);
    const epoch = graphEpoch();
    const n = name();
    const k = kind();
    const p = path();
    const loaded = pageByName(n);
    if (n && (!loaded || (p && loaded.id !== p))) {
      let active = true;
      let stopWaiting: (() => void) | undefined;
      onCleanup(() => { active = false; stopWaiting?.(); });
      void admitRead(graphOwner(() => active && epoch === graphEpoch()), () => p ? backend().getPageByPath(p) : backend().getPage(n, k), dto => [n, ...(dto ? [dto.name] : [])], (dto) => {
          // Drop a load that resolved after a graph switch — otherwise it would
          // insert an old-graph page into the new graph's working set.
          if (!active || epoch !== graphEpoch()) return;
          // Like the main pane, a name with no file is an editable empty page.
          // An exact file path that disappeared must not become a new page.
          const pageDto = dto ?? (!p ? emptyPage(n, k) : null);
          if (pageDto) {
            // Alias-map warmup usually canonicalizes before the item is created.
            // A restored/early mixed-case item can race it; adopt the backend's
            // canonical page name before the exact-keyed store renders the body.
            if (!p && k === "page" && pageDto.name !== n) adoptResolvedPageName(n, pageDto.name);
            const refusal = ensurePageLoaded(pageDto);
            if (!refusal) return;
            setLoadError(pageLoadRefusalMessage(refusal));
            stopWaiting = whenPageReplaceable(refusal.page, `sidebar:${uid}`, () => setRetry((count) => count + 1));
          }
        })
        .catch(() => {
          if (active && epoch === graphEpoch()) setLoadError("Could not load this sidebar page. Collapse and expand to retry.");
        });
    }
  });
  return loadError;
}

export function SidebarItemView(props: {
  item: SidebarItem;
  collection: SidebarList;
  surfaceKey: string;
  collapsed: boolean;
  onToggle: (control: HTMLButtonElement) => void;
  onClose: () => void;
  row: Row;
  reorder?: boolean;
}): JSX.Element {
  const shared = () => ({ collection: props.collection, surfaceKey: props.surfaceKey, collapsed: props.collapsed, onToggle: props.onToggle, onClose: props.onClose, row: props.row, reorder: props.reorder });
  const collapseSurface = createMemo(() => viewFoldSurface(props.surfaceKey));
  return (
    <CollapseSurfaceContext.Provider value={collapseSurface()}>
      <Switch>
        <Match when={props.item.kind === "page"}>
          <PageItem item={props.item as Extract<SidebarItem, { kind: "page" }>} {...shared()} />
        </Match>
        <Match when={props.item.kind === "query"}>
          <QueryItem item={props.item as SidebarQuery} {...shared()} />
        </Match>
        <Match when={props.item.kind === "block"}>
          <BlockItem item={props.item as Extract<SidebarItem, { kind: "block" }>} {...shared()} />
        </Match>
      </Switch>
    </CollapseSurfaceContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Tabbed-panes mode for the right sidebar ("分标签页分区").
//
// The historical stacked list stays the default; this view turns the same
// right-sidebar items into tabs of a small split-pane tree. A pane can be
// split right/down from a tab's context menu (or the active tab's split
// button); tabs can move between panes and close independently.

interface RightSidebarTabMenuState {
  paneId: string;
  key: string;
  x: number;
  y: number;
}

function sidebarTabLabel(item: SidebarItem): string {
  if (item.kind === "page") return item.name;
  if (item.kind === "query") {
    return item.scope === "graph"
      ? t("comment-review-title-graph")
      : t("comment-review-title-page", { page: item.page });
  }
  const id = resolveBlockRef(item, { navigation: true });
  const node = id ? docNode(id) : undefined;
  const line = node ? visibleBody(node.raw, formatForBlock(node.id))[0] ?? "" : "";
  return line.trim() || item.page;
}

function RightSidebarTabItem(props: {
  paneId: string;
  itemKey: string;
  index: number;
  memberCount: () => number;
  itemByKey: () => Map<string, SidebarItem>;
  collection: SidebarList;
  closeTab: () => void;
}): JSX.Element {
  const item = () => props.itemByKey().get(props.itemKey);
  const surfaceKey = `sidebar:${props.paneId}:${props.itemKey}`;
  ownSelectionSurface(surfaceKey);
  const globalIndex = () => rightSidebar().findIndex((current) => sidebarItemKey(current) === props.itemKey);
  const toggle = (control: HTMLButtonElement) => {
    const current = item();
    const index = globalIndex();
    if (!current || index < 0) return;
    const keepFocus = mainWindow.document.activeElement === control;
    const next = !current.collapsed;
    if (next) prepareSurfaceForUnmount(surfaceKey);
    setRightSidebarItemCollapsed(index, next);
    if (keepFocus) restoreDisclosureFocus(surfaceKey);
  };
  const close = () => {
    if (props.memberCount() <= 1) {
      props.closeTab();
      return;
    }
    prepareSurfaceForUnmount(surfaceKey);
    const index = globalIndex();
    if (index >= 0) closeRightSidebarItem(index);
  };
  const row = () => ({ index: props.index, before: () => false, after: () => false });
  return (
    <Show when={item()} fallback={<div class="rs-item-body rs-item-loading" />}>
      {(current) => (
        <SurfaceContext.Provider value={surfaceKey}>
          <FailureBoundary region="This sidebar item">
            <SidebarItemView
              collection={props.collection}
              item={current()}
              surfaceKey={surfaceKey}
              collapsed={!!current().collapsed && props.memberCount() > 1}
              onToggle={toggle}
              onClose={close}
              row={row()}
              reorder={false}
            />
          </FailureBoundary>
        </SurfaceContext.Provider>
      )}
    </Show>
  );
}

function RightSidebarTabBody(props: {
  paneId: string;
  itemKey: string;
  itemByKey: () => Map<string, SidebarItem>;
  closeTab: () => void;
}): JSX.Element {
  const memberKeys = () => rightSidebarTabItemKeys(props.itemKey, rightSidebarTabsState());
  const memberItems = () => memberKeys()
    .map((key) => props.itemByKey().get(key))
    .filter((item): item is SidebarItem => item !== undefined);
  const collection: SidebarList = {
    items: memberItems,
    surfaceKey: (item) => paneSurfaceKey(props.paneId, item),
    prepareItem: prepareSurfaceForUnmount,
    setItems: (next) => {
      const currentKeys = memberKeys();
      const nextByKey = new Map(next.map((item) => [sidebarItemKey(item), item] as const));
      const keptKeys = currentKeys.filter((key) => nextByKey.has(key));
      if (keptKeys.length === 1 && currentKeys.length > 1) {
        const keepKey = keptKeys[0]!;
        const keepItem = nextByKey.get(keepKey)!;
        const orphans = retainRightSidebarTabItem(props.itemKey, keepKey);
        const orphanSet = new Set(orphans);
        setRightSidebar(rightSidebar()
          .filter((item) => !orphanSet.has(sidebarItemKey(item)))
          .map((item) => sidebarItemKey(item) === keepKey ? keepItem : item));
        return;
      }
      // Collapse-state edits keep every member; persist the mapped items.
      const current = rightSidebar();
      setRightSidebar(current.map((item) => nextByKey.get(sidebarItemKey(item)) ?? item));
    },
    replaceBlock: replaceSidebarBlock,
    setQueryAuthor: setCommentReviewAuthor,
  };
  return (
    <div class="rs-tab-group" classList={{ multi: memberKeys().length > 1 }}>
      <For each={memberKeys()}>
        {(key, index) => (
          <RightSidebarTabItem
            paneId={props.paneId}
            itemKey={key}
            index={index()}
            memberCount={() => memberKeys().length}
            itemByKey={props.itemByKey}
            collection={collection}
            closeTab={props.closeTab}
          />
        )}
      </For>
    </div>
  );
}

interface SidebarTabDragSource {
  paneId: string;
  key: string;
}

interface SidebarTabDropTarget {
  paneId: string;
  key: string;
  after: boolean;
}

const [sidebarTabDrag, setSidebarTabDrag] = createSignal<SidebarTabDragSource | null>(null);
const [sidebarTabDrop, setSidebarTabDrop] = createSignal<SidebarTabDropTarget | null>(null);
let sidebarTabClickSuppressed = false;
let activeSidebarTabDragCleanup: (() => void) | null = null;

function cancelRightSidebarTabDrag() {
  activeSidebarTabDragCleanup?.();
}

/** Pointer-drag a right-sidebar tab to reorder it inside its pane or drop it
 * onto another pane's tab strip. A 4px threshold keeps ordinary clicks,
 * middle-click close and context menus untouched. */
function startRightSidebarTabDrag(
  event: PointerEvent,
  fromPaneId: string,
  key: string,
  prepareTab: (paneId: string, tabKey: string) => void,
) {
  if (event.button !== 0 || event.isPrimary === false || event.pointerType === "touch") return;
  const origin = event.target as HTMLElement | null;
  if (origin?.closest(".rs-tab-close")) return;
  activeSidebarTabDragCleanup?.();
  const doc = documentOf(event);
  const pointerId = event.pointerId;
  const startX = event.clientX;
  const startY = event.clientY;
  let started = false;
  let finished = false;
  let drop: SidebarTabDropTarget | null = null;
  let lastX = startX;
  let lastY = startY;
  let scrollTimer: ReturnType<typeof setInterval> | undefined;
  let scrollEl: HTMLElement | null = null;
  let scrollDir = 0;

  function stopAutoScroll() {
    if (scrollTimer !== undefined) {
      clearInterval(scrollTimer);
      scrollTimer = undefined;
    }
    scrollEl = null;
    scrollDir = 0;
  }

  function autoScrollTick() {
    if (!scrollEl || !scrollDir) return;
    scrollEl.scrollLeft += scrollDir * 12;
    updateDrop(lastX, lastY);
  }

  function ensureAutoScroll(strip: HTMLElement | null | undefined, x: number) {
    if (!strip || strip.scrollWidth <= strip.clientWidth) {
      stopAutoScroll();
      return;
    }
    const rect = strip.getBoundingClientRect();
    const edge = Math.min(28, rect.width * 0.25);
    const dir = x <= rect.left + edge ? -1 : x >= rect.right - edge ? 1 : 0;
    if (!dir) {
      stopAutoScroll();
      return;
    }
    if (scrollEl !== strip) {
      stopAutoScroll();
      scrollEl = strip;
    }
    scrollDir = dir;
    if (scrollTimer === undefined) scrollTimer = setInterval(autoScrollTick, 16);
  }

  function updateDrop(x: number, y: number) {
    const hit = doc.elementFromPoint(x, y) as HTMLElement | null;
    const tabEl = hit?.closest<HTMLElement>(".rs-tab");
    const strip = tabEl?.closest<HTMLElement>(".rs-tabs") ?? hit?.closest<HTMLElement>(".rs-tabs");
    ensureAutoScroll(strip, x);
    if (tabEl?.dataset.rsTabPane && tabEl.dataset.rsTabKey) {
      const paneId = tabEl.dataset.rsTabPane;
      const targetKey = tabEl.dataset.rsTabKey;
      if (paneId === fromPaneId && targetKey === key) {
        drop = null;
        setSidebarTabDrop(null);
        return;
      }
      const rect = tabEl.getBoundingClientRect();
      drop = { paneId, key: targetKey, after: x >= rect.left + rect.width / 2 };
      setSidebarTabDrop(drop);
      return;
    }
    const paneId = strip?.closest<HTMLElement>(".rs-pane")?.dataset.rsPaneId;
    const lastKey = paneId ? rightSidebarTabsState().panes[paneId]?.tabKeys.slice(-1)[0] : undefined;
    if (paneId && lastKey && !(paneId === fromPaneId && lastKey === key)) {
      drop = { paneId, key: lastKey, after: true };
      setSidebarTabDrop(drop);
      return;
    }
    drop = null;
    setSidebarTabDrop(null);
  }

  const cleanup = () => {
    if (finished) return;
    finished = true;
    if (activeSidebarTabDragCleanup === cleanup) activeSidebarTabDragCleanup = null;
    stopAutoScroll();
    doc.removeEventListener("pointermove", onMove);
    doc.removeEventListener("pointerup", onUp);
    doc.removeEventListener("pointercancel", onCancel);
    doc.body.classList.remove("rs-tab-dragging");
    setDragSelectionSuppressed(false, doc);
    setSidebarTabDrag(null);
    setSidebarTabDrop(null);
  };

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId || finished) return;
    if (!started) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
      started = true;
      doc.body.classList.add("rs-tab-dragging");
      setDragSelectionSuppressed(true, doc);
      setSidebarTabDrag({ paneId: fromPaneId, key });
    }
    if (ev.cancelable) ev.preventDefault();
    dropSelection(doc);
    lastX = ev.clientX;
    lastY = ev.clientY;
    updateDrop(lastX, lastY);
  };

  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId || finished) return;
    if (!started) {
      cleanup();
      return;
    }
    const target = drop;
    cleanup();
    sidebarTabClickSuppressed = true;
    setTimeout(() => { sidebarTabClickSuppressed = false; }, 0);
    if (!target) return;
    const state = rightSidebarTabsState();
    const from = state.panes[fromPaneId];
    const to = state.panes[target.paneId];
    if (!from || !to) return;
    prepareTab(fromPaneId, key);
    if (target.paneId === fromPaneId) {
      if (from.activeKey && from.activeKey !== key) prepareTab(fromPaneId, from.activeKey);
    } else if (to.activeKey && to.activeKey !== key) {
      prepareTab(target.paneId, to.activeKey);
    }
    const index = rightSidebarTabDropIndex(state, fromPaneId, key, target.paneId, target.key, target.after);
    if (index !== null) moveRightSidebarTab(fromPaneId, key, target.paneId, index);
  };

  const onCancel = (ev: PointerEvent) => {
    if (ev.pointerId === pointerId) cleanup();
  };

  activeSidebarTabDragCleanup = cleanup;
  doc.addEventListener("pointermove", onMove);
  doc.addEventListener("pointerup", onUp);
  doc.addEventListener("pointercancel", onCancel);
}

function RightSidebarTabPane(props: {
  paneId: string;
  itemByKey: () => Map<string, SidebarItem>;
  onMenu: (menu: RightSidebarTabMenuState) => void;
  onTopMenu: (x: number, y: number) => void;
  prepareSurface: (key: string) => void;
}): JSX.Element {
  const pane = () => rightSidebarTabsState().panes[props.paneId];
  const activeKey = () => pane()?.activeKey ?? null;
  const prepareTab = (key: string) => {
    const state = rightSidebarTabsState();
    for (const itemKey of rightSidebarTabItemKeys(key, state)) {
      const item = props.itemByKey().get(itemKey);
      if (item) props.prepareSurface(paneSurfaceKey(props.paneId, item));
    }
  };
  const activate = (key: string) => {
    const state = rightSidebarTabsState();
    if (activeKey() === key && state.focusedPaneId === props.paneId) return;
    const current = activeKey();
    if (current && current !== key) prepareTab(current);
    activateRightSidebarTab(props.paneId, key);
  };
  const close = (key: string) => {
    prepareTab(key);
    const orphans = closeRightSidebarTabGroup(props.paneId, key);
    closeRightSidebarItemsByKeys(orphans);
  };
  let tabsEl: HTMLDivElement | undefined;
  const keepActiveTabVisible = () => {
    const el = tabsEl;
    const key = activeKey();
    const count = pane()?.tabKeys.length ?? 0;
    if (!el || !key || count === 0) return;
    queueMicrotask(() => {
      if (!tabsEl || tabsEl !== el) return;
      const tab = [...el.querySelectorAll<HTMLElement>(".rs-tab")]
        .find((candidate) => candidate.dataset.rsTabKey === key);
      if (!tab) return;
      const style = getComputedStyle(el);
      const paddingStart = parseFloat(style.paddingLeft) || 0;
      const paddingEnd = parseFloat(style.paddingRight) || 0;
      const usableRight = Math.max(1, el.clientWidth - paddingEnd - 4);
      const stripRect = el.getBoundingClientRect();
      const tabRect = tab.getBoundingClientRect();
      const contentLeft = tabRect.left - stripRect.left + el.scrollLeft;
      const contentRight = contentLeft + tabRect.width;
      if (contentLeft - paddingStart < el.scrollLeft) {
        el.scrollLeft = Math.max(0, contentLeft - paddingStart);
      } else if (contentRight > el.scrollLeft + usableRight) {
        el.scrollLeft = contentRight - usableRight;
      }
    });
  };
  createEffect(keepActiveTabVisible);
  createEffect(() => {
    const el = tabsEl;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => keepActiveTabVisible());
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  });
  const onTabsWheel: JSX.EventHandlerUnion<HTMLDivElement, WheelEvent> = (event) => {
    const el = event.currentTarget;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    if (el.scrollWidth <= el.clientWidth) return;
    event.preventDefault();
    el.scrollLeft += event.deltaY;
  };
  const onTabsKeyDown: JSX.EventHandlerUnion<HTMLDivElement, KeyboardEvent> = (event) => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest(".rs-tab-main")) return;
    const keys = pane()?.tabKeys ?? [];
    if (!keys.length) return;
    const currentKey = target.closest<HTMLElement>(".rs-tab")?.dataset.rsTabKey;
    const index = currentKey ? keys.indexOf(currentKey) : -1;
    let next = index;
    const forward = rootIsRtl() ? "ArrowLeft" : "ArrowRight";
    const backward = rootIsRtl() ? "ArrowRight" : "ArrowLeft";
    if (event.key === forward) next = (index + 1 + keys.length) % keys.length;
    else if (event.key === backward) next = (index - 1 + keys.length) % keys.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = keys.length - 1;
    else return;
    event.preventDefault();
    const nextKey = keys[next];
    if (!nextKey) return;
    if (nextKey !== activeKey()) activate(nextKey);
    queueMicrotask(() => {
      const tab = [...(tabsEl?.querySelectorAll<HTMLElement>(".rs-tab") ?? [])]
        .find((candidate) => candidate.dataset.rsTabKey === nextKey);
      tab?.querySelector<HTMLButtonElement>(".rs-tab-main")?.focus();
    });
  };
  const tabClass = (key: string) => {
    const drag = sidebarTabDrag();
    const drop = sidebarTabDrop();
    return {
      "rs-tab-dragging": drag?.paneId === props.paneId && drag.key === key,
      "rs-tab-drop-before": drop?.paneId === props.paneId && drop.key === key && !drop.after,
      "rs-tab-drop-after": drop?.paneId === props.paneId && drop.key === key && drop.after,
    };
  };
  return (
    <div
      class="rs-pane"
      classList={{ focused: rightSidebarTabsState().focusedPaneId === props.paneId }}
      data-rs-pane-id={props.paneId}
      onPointerDown={() => focusRightSidebarPane(props.paneId)}
    >
      <div
        class="rs-pane-topbar"
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          props.onTopMenu(event.clientX, event.clientY);
        }}
      >
        <div
          ref={tabsEl}
          class="rs-tabs"
          role="tablist"
          aria-label={t("right-sidebar-sidebar")}
          onWheel={onTabsWheel}
          onKeyDown={onTabsKeyDown}
        >
          <For each={pane()?.tabKeys ?? []}>
            {(key) => {
              const item = () => props.itemByKey().get(key);
              return (
                <div
                  class="rs-tab"
                  classList={{
                    active: activeKey() === key,
                    ...tabClass(key),
                  }}
                  data-rs-tab-key={key}
                  data-rs-tab-pane={props.paneId}
                  onPointerDown={(event) => startRightSidebarTabDrag(event, props.paneId, key, prepareTab)}
                  onAuxClick={(event) => {
                    if (event.button === 1) {
                      event.preventDefault();
                      close(key);
                    }
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    const anchor = event.currentTarget as HTMLElement;
                    const rect = anchor.getBoundingClientRect();
                    const keyboard = event.clientX === 0 && event.clientY === 0;
                    props.onMenu({
                      paneId: props.paneId,
                      key,
                      x: keyboard ? rect.left + 8 : event.clientX,
                      y: keyboard ? rect.bottom : event.clientY,
                    });
                  }}
                >
                  <button
                    class="rs-tab-main"
                    type="button"
                    role="tab"
                    aria-selected={activeKey() === key}
                    tabIndex={activeKey() === key ? 0 : -1}
                    title={item() ? sidebarTabLabel(item()!) : undefined}
                    onClick={() => {
                      if (sidebarTabClickSuppressed) return;
                      activate(key);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        activate(key);
                      }
                    }}
                  >
                    <span class="rs-tab-label">{item() ? sidebarTabLabel(item()!) : "…"}</span>
                    <Show when={rightSidebarTabItemKeys(key, rightSidebarTabsState()).length > 1}>
                      <span class="rs-tab-count">{rightSidebarTabItemKeys(key, rightSidebarTabsState()).length}</span>
                    </Show>
                  </button>
                  <button
                    class="rs-tab-close"
                    type="button"
                    tabIndex={activeKey() === key ? 0 : -1}
                    title={t("right-sidebar-close-tab")}
                    aria-label={t("right-sidebar-close-tab")}
                    onClick={(event) => { event.stopPropagation(); close(key); }}
                  >✕</button>
                </div>
              );
            }}
          </For>
        </div>
      </div>
      <div class="rs-pane-body" role="tabpanel">
        <Show when={activeKey()} keyed>
          {(key) => (
            <RightSidebarTabBody
              paneId={props.paneId}
              itemKey={key}
              itemByKey={props.itemByKey}
              closeTab={() => close(key)}
            />
          )}
        </Show>
      </div>
    </div>
  );
}

function startRightSidebarSplitResize(
  event: PointerEvent,
  path: readonly number[],
  dir: "row" | "col",
  splitEl: HTMLElement | null,
) {
  if (!splitEl) return;
  event.preventDefault();
  const rect = splitEl.getBoundingClientRect();
  const win = mainWindow;
  const onMove = (ev: PointerEvent) => {
    const ratio = dir === "row"
      ? (ev.clientX - rect.left) / Math.max(1, rect.width)
      : (ev.clientY - rect.top) / Math.max(1, rect.height);
    setRightSidebarSplitRatio(path, ratio);
  };
  const onUp = () => {
    win.removeEventListener("pointermove", onMove);
    win.removeEventListener("pointerup", onUp);
    win.document.body.classList.remove("rs-resizing");
  };
  win.addEventListener("pointermove", onMove);
  win.addEventListener("pointerup", onUp);
  win.document.body.classList.add("rs-resizing");
}

function RightSidebarTabsTree(props: {
  node: SidebarTabsLayoutNode;
  path: number[];
  itemByKey: () => Map<string, SidebarItem>;
  onMenu: (menu: RightSidebarTabMenuState) => void;
  onTopMenu: (x: number, y: number) => void;
  prepareSurface: (key: string) => void;
}): JSX.Element {
  const node = () => props.node;
  return (
    <Switch>
      <Match when={node().kind === "pane"}>
        <RightSidebarTabPane
          paneId={(node() as Extract<SidebarTabsLayoutNode, { kind: "pane" }>).paneId}
          itemByKey={props.itemByKey}
          onMenu={props.onMenu}
          onTopMenu={props.onTopMenu}
          prepareSurface={props.prepareSurface}
        />
      </Match>
      <Match when={node().kind === "split"}>
        {(() => {
          const split = () => node() as Extract<SidebarTabsLayoutNode, { kind: "split" }>;
          const dir = () => split().dir;
          const ratio = () => split().ratio;
          return (
            <div class={`rs-split rs-split-${dir()}`} data-rs-split-dir={dir()}>
              <div class="rs-split-child" style={{ "flex-grow": String(ratio()), "flex-basis": "0" }}>
                <RightSidebarTabsTree
                  node={split().children[0]}
                  path={[...props.path, 0]}
                  itemByKey={props.itemByKey}
                  onMenu={props.onMenu}
                  onTopMenu={props.onTopMenu}
                  prepareSurface={props.prepareSurface}
                />
              </div>
              <div
                class="rs-split-seam"
                data-rs-split-seam={dir()}
                role="separator"
                title={t("right-sidebar-split-seam-hint")}
                aria-label={t("right-sidebar-split-seam-hint")}
                aria-orientation={dir() === "row" ? "vertical" : "horizontal"}
                onDblClick={() => setRightSidebarSplitRatio(props.path, 0.5)}
                onPointerDown={(event) =>
                  startRightSidebarSplitResize(event, props.path, dir(), event.currentTarget.parentElement)
                }
              />
              <div class="rs-split-child" style={{ "flex-grow": String(1 - ratio()), "flex-basis": "0" }}>
                <RightSidebarTabsTree
                  node={split().children[1]}
                  path={[...props.path, 1]}
                  itemByKey={props.itemByKey}
                  onMenu={props.onMenu}
                  onTopMenu={props.onTopMenu}
                  prepareSurface={props.prepareSurface}
                />
              </div>
            </div>
          );
        })()}
      </Match>
    </Switch>
  );
}

function RightSidebarTabsView(props: {
  prepareSurface: (key: string) => void;
  onTopMenu: (x: number, y: number) => void;
}): JSX.Element {
  const itemByKey = createMemo(() => new Map(rightSidebar().map((item) => [sidebarItemKey(item), item] as const)));
  const [menu, setMenu] = createSignal<RightSidebarTabMenuState | null>(null);
  let menuEl: HTMLDivElement | undefined;

  onCleanup(() => cancelRightSidebarTabDrag());
  const prepareTab = (paneId: string, key: string) => {
    const state = rightSidebarTabsState();
    for (const itemKey of rightSidebarTabItemKeys(key, state)) {
      const item = itemByKey().get(itemKey);
      if (item) props.prepareSurface(paneSurfaceKey(paneId, item));
    }
  };
  const split = (menuState: RightSidebarTabMenuState, side: SidebarTabSplitSide) => {
    prepareTab(menuState.paneId, menuState.key);
    splitRightSidebarTab(menuState.paneId, menuState.key, side);
    setMenu(null);
  };
  const move = (menuState: RightSidebarTabMenuState, toPaneId: string) => {
    const destination = rightSidebarTabsState().panes[toPaneId];
    prepareTab(menuState.paneId, menuState.key);
    if (destination?.activeKey && destination.activeKey !== menuState.key) {
      prepareTab(toPaneId, destination.activeKey);
    }
    moveRightSidebarTab(menuState.paneId, menuState.key, toPaneId);
    setMenu(null);
  };
  const close = (menuState: RightSidebarTabMenuState) => {
    prepareTab(menuState.paneId, menuState.key);
    const orphans = closeRightSidebarTabGroup(menuState.paneId, menuState.key);
    closeRightSidebarItemsByKeys(orphans);
    setMenu(null);
  };
  const removeOrphanItems = (keys: readonly string[]) => {
    closeRightSidebarItemsByKeys(keys);
  };
  const closeOthers = (menuState: RightSidebarTabMenuState) => {
    const pane = rightSidebarTabsState().panes[menuState.paneId];
    if (pane) {
      for (const key of pane.tabKeys) {
        if (key !== menuState.key) prepareTab(menuState.paneId, key);
      }
      removeOrphanItems(closeOtherRightSidebarTabs(menuState.paneId, menuState.key));
    }
    setMenu(null);
  };
  const closeLeft = (menuState: RightSidebarTabMenuState) => {
    const pane = rightSidebarTabsState().panes[menuState.paneId];
    const index = pane?.tabKeys.indexOf(menuState.key) ?? -1;
    if (pane && index > 0) {
      for (const key of pane.tabKeys.slice(0, index)) prepareTab(menuState.paneId, key);
      removeOrphanItems(closeLeftRightSidebarTabs(menuState.paneId, menuState.key));
    }
    setMenu(null);
  };
  const closeToRight = (menuState: RightSidebarTabMenuState) => {
    const pane = rightSidebarTabsState().panes[menuState.paneId];
    const index = pane?.tabKeys.indexOf(menuState.key) ?? -1;
    if (pane && index >= 0) {
      for (const key of pane.tabKeys.slice(index + 1)) prepareTab(menuState.paneId, key);
      removeOrphanItems(closeRightSidebarTabsToRight(menuState.paneId, menuState.key));
    }
    setMenu(null);
  };
  const closePane = (menuState: RightSidebarTabMenuState) => {
    const pane = rightSidebarTabsState().panes[menuState.paneId];
    if (pane) {
      for (const key of pane.tabKeys) prepareTab(menuState.paneId, key);
      removeOrphanItems(closeAllRightSidebarTabsInPane(menuState.paneId));
    }
    setMenu(null);
  };
  const paneTabKeys = (paneId: string) => rightSidebarTabsState().panes[paneId]?.tabKeys ?? [];
  const hasOtherTabs = (menuState: RightSidebarTabMenuState) =>
    paneTabKeys(menuState.paneId).some((key) => key !== menuState.key);
  const hasTabsToLeft = (menuState: RightSidebarTabMenuState) => {
    const keys = paneTabKeys(menuState.paneId);
    const index = keys.indexOf(menuState.key);
    return index > 0;
  };
  const hasTabsToRight = (menuState: RightSidebarTabMenuState) => {
    const keys = paneTabKeys(menuState.paneId);
    const index = keys.indexOf(menuState.key);
    return index >= 0 && index < keys.length - 1;
  };
  const [menuBox, setMenuBox] = createSignal({ width: 188, height: 200 });
  const menuPosition = (state: RightSidebarTabMenuState) => {
    const { width, height } = menuBox();
    const view = mainWindow;
    return {
      top: `${Math.max(8, Math.min(state.y, view.innerHeight - height - 8))}px`,
      left: `${Math.max(8, Math.min(state.x, view.innerWidth - width - 8))}px`,
    };
  };
  createEffect(() => {
    const current = menu();
    if (!current) return;
    const unregister = registerTransientLayer({
      id: "right-sidebar-tabs-menu",
      root: () => menuEl ?? null,
      trigger: () => null,
      dismiss: () => { setMenu(null); return true; },
    });
    onCleanup(unregister);
    queueMicrotask(() => {
      const el = menuEl;
      if (!el) return;
      setMenuBox({ width: el.offsetWidth || 188, height: el.offsetHeight || 200 });
      el.querySelector<HTMLButtonElement>("button")?.focus();
    });
  });
  dismissOnOutsidePointer({
    open: () => menu() !== null,
    inside: () => [menuEl ?? null],
    dismiss: () => setMenu(null),
  });
  const onMenuKeyDown: JSX.EventHandlerUnion<HTMLDivElement, KeyboardEvent> = (event) => {
    const buttons = [...(menuEl?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const index = buttons.indexOf(mainWindow.document.activeElement as HTMLButtonElement);
    let next = index;
    if (event.key === "ArrowDown") next = (index + 1 + buttons.length) % buttons.length;
    else if (event.key === "ArrowUp") next = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    else return;
    event.preventDefault();
    buttons[next]?.focus();
  };

  return (
    <>
      <RightSidebarTabsTree
        node={rightSidebarTabsState().layout}
        path={[]}
        itemByKey={itemByKey}
        onMenu={(next) => setMenu(next)}
        onTopMenu={props.onTopMenu}
        prepareSurface={props.prepareSurface}
      />
      <Show when={menu()} keyed>
        {(current) => (
          <FloatingPortal>
            <div
              ref={menuEl}
              class="rs-actions-menu rs-tabs-menu"
              role="menu"
              style={menuPosition(current)}
              onKeyDown={onMenuKeyDown}
            >
              <button type="button" role="menuitem" data-rs-tab-action="split-right" onClick={() => split(current, "right")}>
                {t("right-sidebar-split-tab-right")}
              </button>
              <button type="button" role="menuitem" data-rs-tab-action="split-down" onClick={() => split(current, "bottom")}>
                {t("right-sidebar-split-tab-down")}
              </button>
              <For each={orderedRightSidebarPaneIds().map((paneId, index) => ({ paneId, index })).filter(({ paneId }) => paneId !== current.paneId)}>
                {({ paneId, index }) => (
                  <button type="button" role="menuitem" data-rs-tab-action="move" data-rs-pane-target={paneId} onClick={() => move(current, paneId)}>
                    {t("right-sidebar-move-tab-to-pane", { pane: String(index + 1) })}
                  </button>
                )}
              </For>
              <Show when={hasOtherTabs(current)}>
                <div class="rs-tabs-menu-sep" role="separator" />
                <button type="button" role="menuitem" data-rs-tab-action="close-others" onClick={() => closeOthers(current)}>
                  {t("right-sidebar-close-other-tabs")}
                </button>
                <Show when={hasTabsToLeft(current)}>
                  <button type="button" role="menuitem" data-rs-tab-action="close-left" onClick={() => closeLeft(current)}>
                    {t("right-sidebar-close-tabs-to-left")}
                  </button>
                </Show>
                <Show when={hasTabsToRight(current)}>
                  <button type="button" role="menuitem" data-rs-tab-action="close-right" onClick={() => closeToRight(current)}>
                    {t("right-sidebar-close-tabs-to-right")}
                  </button>
                </Show>
                <button type="button" role="menuitem" data-rs-tab-action="close-pane" onClick={() => closePane(current)}>
                  {t("right-sidebar-close-pane-tabs")}
                </button>
              </Show>
              <div class="rs-tabs-menu-sep" role="separator" />
              <button type="button" role="menuitem" data-rs-tab-action="close" onClick={() => close(current)}>
                {t("right-sidebar-close-tab")}
              </button>
            </div>
          </FloatingPortal>
        )}
      </Show>
    </>
  );
}

/** The shared item actions menu. `ItemActions` opens it from a `⋯` button;
 *  tab extras open the same menu from the fold icon's context menu. */
export function ItemActionMenu(props: {
  menuId: string;
  open: () => boolean;
  close: (focusTrigger?: boolean) => void;
  trigger: () => HTMLElement | null | undefined;
  point?: { x: number; y: number } | null;
  index: number;
  surfaceKey: string;
  collection: SidebarList;
  page?: { name: string; pageKind: "journal" | "page"; path?: string };
  onClose: () => void;
  includeClose?: boolean;
}): JSX.Element {
  let menu: HTMLDivElement | undefined;
  const [pos, setPos] = createSignal({ top: 0, left: 0 });
  const count = () => props.collection.items().length;
  const prepareOthers = () => props.collection.items().forEach((it, i) => {
    if (i !== props.index) props.collection.prepareItem(props.collection.surfaceKey(it));
  });
  const closeOthers = () => {
    const item = props.collection.items()[props.index];
    if (item) props.collection.setItems([{ ...item, collapsed: false }]);
  };
  const collapseOthers = () => {
    props.collection.setItems(props.collection.items().map((item, i) => i === props.index ? item : { ...item, collapsed: true }));
  };
  const run = (action: () => void) => () => { action(); props.close(true); };
  const placeMenu = () => {
    const trigger = props.trigger();
    if (!trigger) return;
    const view = trigger.ownerDocument.defaultView ?? mainWindow;
    const rect = trigger.getBoundingClientRect();
    const width = menu?.offsetWidth || 148;
    const height = menu?.offsetHeight || 0;
    const point = props.point;
    if (point) {
      setPos({
        top: Math.max(8, Math.min(point.y, view.innerHeight - height - 8)),
        left: Math.max(8, Math.min(point.x, view.innerWidth - width - 8)),
      });
      return;
    }
    setPos({
      top: Math.max(8, Math.min(rect.bottom + 4, view.innerHeight - height - 8)),
      left: Math.max(8, Math.min(rect.left, view.innerWidth - width - 8)),
    });
  };
  createEffect(() => {
    if (!props.open()) return;
    // Track the context-menu point as well as open state so a second
    // right-click moves the menu instead of leaving it at the old spot.
    props.point?.x;
    props.point?.y;
    placeMenu();
    queueMicrotask(() => { placeMenu(); menu?.querySelector<HTMLButtonElement>("button")?.focus(); });
    const unregister = registerTransientLayer({
      id: props.menuId,
      root: () => menu ?? null,
      trigger: () => props.trigger() ?? null,
      dismiss: () => { props.close(true); return true; },
    });
    onCleanup(unregister);
  });
  dismissOnOutsidePointer({ open: props.open, inside: () => [props.trigger() ?? null, menu ?? null], dismiss: () => props.close(false) });
  const onKeyDown: JSX.EventHandlerUnion<HTMLDivElement, KeyboardEvent> = (event) => {
    const buttons = [...(menu?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const index = buttons.indexOf(mainWindow.document.activeElement as HTMLButtonElement);
    let next = index;
    if (event.key === "ArrowDown") next = (index + 1 + buttons.length) % buttons.length;
    else if (event.key === "ArrowUp") next = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    else return; // Escape: the global transient registry owns it
    event.preventDefault();
    buttons[next]?.focus();
  };
  return (
    <Show when={props.open()}>
      <FloatingPortal>
        <div
          ref={menu}
          id={props.menuId}
          class="rs-actions-menu rs-item-menu"
          role="menu"
          style={{ top: `${pos().top}px`, left: `${pos().left}px` }}
          onKeyDown={onKeyDown}
        >
          <Show when={count() > 1}>
            <button type="button" role="menuitem" data-right-sidebar-item-action="close-others" onClick={run(() => { prepareOthers(); closeOthers(); })}>{t("right-sidebar-close-others")}</button>
            <button type="button" role="menuitem" data-right-sidebar-item-action="collapse-others" onClick={run(() => { prepareOthers(); collapseOthers(); })}>{t("right-sidebar-collapse-others")}</button>
          </Show>
          <Show when={props.page}>
            {(p) => <button type="button" role="menuitem" data-right-sidebar-item-action="open-as-page" onClick={run(() => openPageTarget({ name: p().name, pageKind: p().pageKind, path: p().path }))}>{t("right-sidebar-open-as-page")}</button>}
          </Show>
          <Show when={props.includeClose}>
            <button type="button" role="menuitem" data-right-sidebar-item-action="close" onClick={run(() => props.onClose())}>{t("right-sidebar-close")}</button>
          </Show>
        </div>
      </FloatingPortal>
    </Show>
  );
}

export function ItemActions(props: { index: number; surfaceKey: string; collection: SidebarList; page?: { name: string; pageKind: "journal" | "page"; path?: string }; collapsed: boolean; onClose: () => void }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const menuId = `rs-item-menu-${createUniqueId()}`;
  let button: HTMLButtonElement | undefined;
  const count = () => props.collection.items().length;
  const close = (focusTrigger = false) => {
    setOpen(false);
    if (focusTrigger) queueMicrotask(() => { if (button?.isConnected) button.focus(); });
  };
  return (
    <div class="rs-item-actions">
      <Show when={count() > 1 || props.page}>
      <button
        ref={button}
        class="rs-actions-button"
        type="button"
        title={t("right-sidebar-more-actions")}
        aria-label={t("right-sidebar-more-actions")}
        aria-haspopup="menu"
        aria-expanded={open()}
        aria-controls={open() ? menuId : undefined}
        data-right-sidebar-item-actions
        onClick={() => setOpen(!open())}
      >⋯</button>
      </Show>
      <button class="rs-close" onClick={props.onClose} title={t("right-sidebar-close")}>✕</button>
      <ItemActionMenu
        menuId={menuId}
        open={open}
        close={close}
        trigger={() => button ?? null}
        index={props.index}
        surfaceKey={props.surfaceKey}
        collection={props.collection}
        page={props.page}
        onClose={props.onClose}
      />
    </div>
  );
}

function PageItem(props: {
  item: { name: string; pageKind: "journal" | "page"; path?: string };
  collection: SidebarList;
  surfaceKey: string;
  collapsed: boolean;
  onToggle: (control: HTMLButtonElement) => void;
  onClose: () => void;
  row: Row;
  reorder?: boolean;
}): JSX.Element {
  const loadError = useEnsurePage(
    () => props.item.name,
    () => props.item.pageKind,
    () => props.item.path,
    () => !props.collapsed,
  );
  const page = () => {
    const loaded = pageByName(props.item.name);
    return props.item.path && loaded?.id !== props.item.path ? undefined : loaded;
  };
  const bodyId = `rs-item-body-${createUniqueId()}`;
  return (
    <div class="rs-item" data-sidebar-surface={props.surfaceKey} data-row-index={props.row.index} classList={{ collapsed: props.collapsed, "row-drop-before": props.row.before(), "row-drop-after": props.row.after() }}>
      <div class="rs-item-head" onPointerDown={(event) => { if (props.reorder !== false) startRowDrag(props.row.index, event); }}>
        <button class="rs-item-toggle" type="button" aria-label={props.collapsed ? t("right-sidebar-expand-sidebar-item") : t("right-sidebar-collapse-sidebar-item")} aria-expanded={!props.collapsed} aria-controls={bodyId} data-right-sidebar-item-toggle onClick={(event) => props.onToggle(event.currentTarget)}>
          <span aria-hidden="true">▸</span>
        </button>
        <a class="rs-item-title" onMouseDown={internalLinkMouseDown} onClick={(e) => {
          if (rowReorderClickSuppressed()) return;
          const target = { name: props.item.name, pageKind: props.item.pageKind, path: props.item.path };
          // The shift destination (right sidebar) is meaningless for a title
          // already IN the sidebar, so it keeps the ordinary navigation.
          const dest = internalLinkDest(e);
          if (dest === "background") openPageTargetInNewTab(target);
          else if (dest === "pane") openRouteInOtherPane({ kind: "page", ...target });
          else openPageTarget(target);
        }} onAuxClick={(e) => internalLinkAuxClick(e, () =>
          openPageTargetInNewTab({ name: props.item.name, pageKind: props.item.pageKind, path: props.item.path }))}>
          <Show when={pageIcon(props.item.name)}>{icon => <><PageIcon value={icon()} name={props.item.name} />{" "}</>}</Show><EmojiText text={props.item.name} />
        </a>
        <ItemActions index={props.row.index} surfaceKey={props.surfaceKey} collection={props.collection} page={props.item} collapsed={props.collapsed} onClose={props.onClose} />
      </div>
      <Show when={!props.collapsed}>
        <Show when={page()} fallback={<div id={bodyId} class="rs-item-body rs-item-loading">{loadError() ?? ""}</div>}>
          <div id={bodyId} class="rs-item-body">
            {/* The page's alias group, as in the main pane's header (AL2). The
                sidebar keeps its properties block, so a click here edits nothing. */}
            <AliasGroupHeader
              name={page()!.name}
              declared={pageAliasNames(page()!)}
              inGraph={!page()!.guide}
            />
            <CommentSurface page={page()}><BlockList ids={page()!.roots} /></CommentSurface>
            {/* The same producer the main pane uses: a page opened only here still
                gets its phantom empty bullet and a trailing target (GH #483). */}
            <PageTypingTarget page={page} surface={props.surfaceKey} />
            {/* OG shows a page's Linked/Unlinked References in the sidebar view too,
                not just the main pane. Same lazy components, so this stays cheap. */}
            <Show when={props.item.pageKind !== "journal"}>
              <FailureBoundary region="Tagged Pages"><TaggedPages name={props.item.name} /></FailureBoundary>
            </Show>
            <FailureBoundary region="Linked References">
              <LinkedReferences name={props.item.name} />
            </FailureBoundary>
            <FailureBoundary region="Unlinked References">
              <UnlinkedReferences name={props.item.name} />
            </FailureBoundary>
          </div>
        </Show>
      </Show>
    </div>
  );
}

function BlockItem(props: {
  item: { uuid: string; page: string; pageKind: "journal" | "page"; path?: string; blockPos?: number[] };
  collection: SidebarList;
  surfaceKey: string;
  collapsed: boolean;
  onToggle: (control: HTMLButtonElement) => void;
  onClose: () => void;
  row: Row;
  reorder?: boolean;
}): JSX.Element {
  const loadError = useEnsurePage(
    () => props.item.page,
    () => props.item.pageKind,
    () => props.item.path,
    () => !props.collapsed,
  );
  // Resolve the durable sidebar identity back to the current live store node so
  // edits stay propagated even while its store key is still transient.
  const node = () => {
    const id = resolveBlockRef(props.item, { navigation: true });
    return id ? docNode(id) : undefined;
  };
  // A restored item names its ID-less block by position (navigation never writes an
  // `id::`); once its page loads, swap the position for the block's live key.
  createEffect(() => {
    const item = props.item;
    if (!item.blockPos) return;
    const settled = settleBlockRef(item);
    if (!settled || settled.blockPos) return;
    const { blockPos: _drop, ...rest } = item;
    props.collection.replaceBlock(item as SidebarBlock, { ...rest, kind: "block", uuid: settled.uuid } as SidebarBlock);
  });
  const pageLoaded = () => {
    const loaded = pageByName(props.item.page);
    return !!loaded && (!props.item.path || loaded.id === props.item.path);
  };
  const title = () => {
    const n = node();
    return n?.page ?? props.item.page;
  };
  // GH #640, OG `breadcrumb` (block.cljs) as the sidebar uses it: the page, then
  // the block's ancestors (not the block itself), at most the nearest three after
  // a "⋯" (src/render/blockTrail.ts).
  const trail = () => { const n = node(); return n ? nearestAncestors(n.id) : null; };
  const shownAncestors = () => trail()?.ids ?? [];
  const openCrumb = (aid: string, event: MouseEvent) => {
    if (rowReorderClickSuppressed()) return;
    const ref = blockPositionRef(blockRef(aid));
    const dest = internalLinkDest(event);
    const where = { ...(ref.path ? { path: ref.path } : {}), ...(ref.blockPos ? { blockPos: [...ref.blockPos] } : {}) };
    const route = { kind: "page" as const, name: ref.page, pageKind: ref.pageKind, block: ref.uuid, ...where };
    if (dest === "sidebar") openBlockInSidebar(ref);
    else if (dest === "background") openInNewTab(route);
    else if (dest === "pane") openRouteInOtherPane(route);
    else replaceSidebarItem(props.item as SidebarBlock, { kind: "block", uuid: ref.uuid, page: ref.page, pageKind: ref.pageKind, ...where, collapsed: false });
  };
  const bodyId = `rs-item-body-${createUniqueId()}`;
  return (
    <div class="rs-item" data-sidebar-surface={props.surfaceKey} data-row-index={props.row.index} classList={{ collapsed: props.collapsed, "row-drop-before": props.row.before(), "row-drop-after": props.row.after() }}>
      <div class="rs-item-head" onPointerDown={(event) => { if (props.reorder !== false) startRowDrag(props.row.index, event); }}>
        <button class="rs-item-toggle" type="button" aria-label={props.collapsed ? t("right-sidebar-expand-sidebar-item") : t("right-sidebar-collapse-sidebar-item")} aria-expanded={!props.collapsed} aria-controls={bodyId} data-right-sidebar-item-toggle onClick={(event) => props.onToggle(event.currentTarget)}>
          <span aria-hidden="true">▸</span>
        </button>
        <a
          class="rs-item-title"
          onClick={() => rowReorderClickSuppressed() || openPageAtBlock({
            name: props.item.page,
            pageKind: props.item.pageKind,
            block: props.item.uuid,
            path: props.item.path,
          })}
          title={t("right-sidebar-on", { page: String(props.item.page) })}
        >
          {title()}
        </a>
        <Show when={shownAncestors().length}>
          <span class="rs-item-crumbs">
            <Show when={trail()?.more}>
              <span class="crumb-sep">›</span><span class="rs-crumb-more">⋯</span>
            </Show>
            <For each={shownAncestors()}>
              {(aid) => (
                <>
                  <span class="crumb-sep">›</span>
                  <a class="rs-crumb" onMouseDown={internalLinkMouseDown} onClick={(e) => openCrumb(aid, e)}
                    onAuxClick={(e) => internalLinkAuxClick(e, () => openCrumb(aid, e))}>
                    <InlineText text={visibleBody(docNode(aid)?.raw ?? "", formatForBlock(aid))[0] || "…"} format={formatForBlock(aid)} />
                  </a>
                </>
              )}
            </For>
          </span>
        </Show>
        <ItemActions index={props.row.index} surfaceKey={props.surfaceKey} collection={props.collection} collapsed={props.collapsed} onClose={props.onClose} />
      </div>
      <Show when={!props.collapsed}>
        <Show
          when={node()}
          fallback={
            <Show
              when={pageLoaded()}
              fallback={<div id={bodyId} class="rs-item-body rs-item-loading">{loadError() ?? ""}</div>}
            >
              <div id={bodyId} class="rs-item-body rs-item-missing">{t("right-sidebar-this-block-is-no-longer-available")}</div>
            </Show>
          }
        >
          {(n) => (
            <div id={bodyId} class="rs-item-body">
              {/* GH #358: a block parked here is the root of this view, like a
                  zoom root: its children render regardless of the source
                  outline's collapsed flag (collapsed:: is not mutated), while
                  descendants keep their own collapse state. */}
              <OutlineScopeContext.Provider value={{ roots: [n().id], forceExpandedRoot: n().id }}>
                <CommentSurface page={pageByName(n().page)} roots={[n().id]}><Block id={n().id} forceExpanded /></CommentSurface>
              </OutlineScopeContext.Provider>
            </div>
          )}
        </Show>
      </Show>
    </div>
  );
}

/** The open-threads review (DESIGN §12): an unsaved query run without a block. Its rows are the
 * ordinary live result blocks (edits, replies and Resolve write the real comment blocks through
 * the usual door). The head carries the author filter; the scope is the item's identity. */
function QueryItem(props: {
  item: SidebarQuery;
  collection: SidebarList;
  surfaceKey: string;
  collapsed: boolean;
  onToggle: (control: HTMLButtonElement) => void;
  onClose: () => void;
  row: Row;
  reorder?: boolean;
}): JSX.Element {
  const bodyId = `rs-item-body-${createUniqueId()}`;
  const title = () => props.item.scope === "graph"
    ? t("comment-review-title-graph")
    : t("comment-review-title-page", { page: props.item.page });
  const commit = (input: HTMLInputElement) => props.collection.setQueryAuthor(props.item, input.value);
  return (
    <div class="rs-item rs-query-item" data-sidebar-surface={props.surfaceKey} data-row-index={props.row.index} data-comment-review={props.item.scope}
      classList={{ collapsed: props.collapsed, "row-drop-before": props.row.before(), "row-drop-after": props.row.after() }}>
      <div class="rs-item-head" onPointerDown={(event) => { if (props.reorder !== false) startRowDrag(props.row.index, event); }}>
        <button class="rs-item-toggle" type="button" aria-label={props.collapsed ? t("right-sidebar-expand-sidebar-item") : t("right-sidebar-collapse-sidebar-item")} aria-expanded={!props.collapsed} aria-controls={bodyId} data-right-sidebar-item-toggle onClick={(event) => props.onToggle(event.currentTarget)}>
          <span aria-hidden="true">▸</span>
        </button>
        <span class="rs-item-title" title={title()}>{title()}</span>
        <ItemActions index={props.row.index} surfaceKey={props.surfaceKey} collection={props.collection} collapsed={props.collapsed} onClose={props.onClose} />
      </div>
      <Show when={!props.collapsed}>
        <div id={bodyId} class="rs-item-body">
          <label class="rs-review-author">
            <span>{t("comment-review-author-label")}</span>
            <input type="text" value={props.item.author ?? ""} placeholder={t("comment-review-author-placeholder")}
              data-comment-review-author
              onChange={(event) => commit(event.currentTarget)}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commit(event.currentTarget); } }} />
          </label>
          {/* Keyed by the query text: a new scope or author is a new question. */}
          <Show when={openThreadsMacroBody(props.item)} keyed>
            {(body) => <QueryMacro body={body} currentPage={props.item.scope === "page" ? props.item.page : undefined} />}
          </Show>
        </div>
      </Show>
    </div>
  );
}
