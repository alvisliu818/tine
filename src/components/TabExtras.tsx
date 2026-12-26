// Extra pages, blocks and queries carried by an ordinary tab. With the right
// reference sidebar turned off, "open in sidebar" actions open a normal split
// tab and append later targets after it, so one tab can show several pages and
// blocks in the same scroller. Pages and blocks render with the ordinary
// page/block view; block extras keep a page breadcrumb above the block, and a
// hover-revealed fold handle sits before the breadcrumb or page title. Its
// right-click menu owns the item's more/close actions.

import { For, Show, createEffect, createMemo, createSignal, createUniqueId, on, type JSX } from "solid-js";
import {
  node as docNode,
  ownSelectionSurface,
  pageByName,
  pageHeaderProperties,
  resolveBlockRef,
  settleBlockRef,
} from "../document";
import { sidebarItemKey, type SidebarBlock, type SidebarItem, type SidebarPage, type SidebarQuery } from "../ui";
import { pageTargetFromFeedPage, type PaneRouter } from "../router";
import { activeElement, documentOf } from "../windowRealm";
import { t } from "../i18n";
import { FailureBoundary } from "./FailureBoundary";
import { Block, CollapseSurfaceContext, OutlineScopeContext, SurfaceContext } from "./Block";
import { CommentSurface } from "./CommentSurface";
import { dropViewFolds, viewFoldSurface } from "./block/viewFold";
import { PageBreadcrumb } from "./PageBreadcrumb";
import { PageExtraReferences, PageSection } from "./Page";
import {
  ItemActionMenu,
  SidebarItemView,
  prepareSidebarSurface,
  useEnsurePage,
  type SidebarList,
} from "./RightSidebar";

function restoreToggleFocus(root: ParentNode | undefined, key: string): void {
  queueMicrotask(() => {
    if (!root) return;
    const cards = [...root.querySelectorAll<HTMLElement>("[data-sidebar-surface]")];
    const card = cards.find((element) => element.dataset.sidebarSurface === key);
    card?.querySelector<HTMLButtonElement>("[data-right-sidebar-item-toggle]")?.focus();
  });
}

/** A page or block appended to a tab: ordinary page/block rendering with the
 *  fold and item actions revealed before the breadcrumb or title while hovered. */
function InlineExtraItem(props: {
  item: SidebarPage | SidebarBlock;
  index: number;
  collection: SidebarList;
  surfaceKey: string;
  collapsed: boolean;
  onToggle: (control: HTMLButtonElement) => void;
  onClose: () => void;
}): JSX.Element {
  const loadError = useEnsurePage(
    () => props.item.kind === "page" ? props.item.name : props.item.page,
    () => props.item.pageKind,
    () => props.item.path,
    () => props.item.kind === "block" || !props.collapsed,
  );
  const page = () => {
    if (props.item.kind !== "page") return undefined;
    const loaded = pageByName(props.item.name);
    return props.item.path && loaded?.id !== props.item.path ? undefined : loaded;
  };
  const blockNode = () => {
    if (props.item.kind !== "block") return undefined;
    const id = resolveBlockRef(props.item, { navigation: true });
    return id ? docNode(id) : undefined;
  };
  createEffect(() => {
    const item = props.item;
    if (item.kind !== "block" || !item.blockPos) return;
    const settled = settleBlockRef(item);
    if (!settled || settled.blockPos) return;
    const { blockPos: _drop, ...rest } = item;
    props.collection.replaceBlock(item, { ...rest, kind: "block", uuid: settled.uuid });
  });
  const blockPageLoaded = () => {
    if (props.item.kind !== "block") return false;
    const loaded = pageByName(props.item.page);
    return !!loaded && (!props.item.path || loaded.id === props.item.path);
  };
  const blockPage = () => {
    const n = blockNode();
    return n ? pageByName(n.page) : undefined;
  };
  const blockBreadcrumb = () => (
    <Show when={blockPage()}>
      {(loaded) => (
        <Show when={blockNode()}>
          {(n) => (
            <PageBreadcrumb
              pageName={loaded().name}
              pageLabel={loaded().title}
              pageTarget={pageTargetFromFeedPage(loaded())}
              roots={loaded().roots}
              surface={props.surfaceKey}
              pageProperties={pageHeaderProperties(loaded()).map(([key, value]) => ({ key, value }))}
              zoomRoot={n().id}
            />
          )}
        </Show>
      )}
    </Show>
  );
  const collapsedLabel = () => props.item.kind === "page" ? props.item.name : props.item.page;
  const bodyId = `tab-extra-body-${createUniqueId()}`;
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [menuPoint, setMenuPoint] = createSignal<{ x: number; y: number } | null>(null);
  const menuId = `tab-extra-menu-${createUniqueId()}`;
  let toggle: HTMLButtonElement | undefined;
  const closeMenu = (focusTrigger = false) => {
    setMenuOpen(false);
    if (focusTrigger) queueMicrotask(() => { if (toggle?.isConnected) toggle.focus(); });
  };
  const openFoldMenu = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setMenuPoint({ x: event.clientX, y: event.clientY });
    setMenuOpen(true);
  };
  const toggleButton = (inline: boolean) => (
    <button
      ref={(el) => { toggle = el; }}
      class={inline ? "tab-extra-toggle tab-extra-inline-toggle" : "tab-extra-toggle"}
      type="button"
      aria-label={props.collapsed ? t("right-sidebar-expand-sidebar-item") : t("right-sidebar-collapse-sidebar-item")}
      aria-expanded={!props.collapsed}
      aria-controls={bodyId}
      data-right-sidebar-item-toggle
      onContextMenu={openFoldMenu}
      onClick={(event) => {
        if (menuOpen()) closeMenu();
        props.onToggle(event.currentTarget);
      }}
    >
      <span aria-hidden="true">▸</span>
    </button>
  );
  return (
    <div
      class="tab-extra-item"
      classList={{
        collapsed: props.collapsed,
        "tab-extra-item-page": props.item.kind === "page",
        "tab-extra-item-block": props.item.kind === "block",
      }}
      data-sidebar-surface={props.surfaceKey}
      data-tab-extra-kind={props.item.kind}
    >
      <Show
        when={!props.collapsed}
        fallback={
          <div id={bodyId} class="tab-extra-collapsed" data-tab-extra-collapsed>
            {toggleButton(false)}
            <Show
              when={props.item.kind === "block" && blockPage() && blockNode()}
              fallback={<span class="tab-extra-collapsed-label">{collapsedLabel()}</span>}
            >
              <div class="tab-extra-block-breadcrumb">{blockBreadcrumb()}</div>
            </Show>
          </div>
        }
      >
        <div id={bodyId} class="tab-extra-body">
          <Show
            when={props.item.kind === "page"}
            fallback={
              <Show
                when={blockNode()}
                fallback={
                  <Show
                    when={blockPageLoaded()}
                    fallback={<div class="tab-extra-loading tab-extra-missing">{loadError() ?? ""}</div>}
                  >
                    <div class="tab-extra-missing">{t("right-sidebar-this-block-is-no-longer-available")}</div>
                  </Show>
                }
              >
                {(n) => (
                  <div class="page tab-extra-block-page">
                    <Show when={blockPage()}>
                      <div class="tab-extra-block-breadcrumb">
                        {toggleButton(true)}
                        {blockBreadcrumb()}
                      </div>
                    </Show>
                    <div class="page-blocks">
                      <OutlineScopeContext.Provider value={{ roots: [n().id], forceExpandedRoot: n().id }}>
                        <CommentSurface page={pageByName(n().page)} roots={[n().id]}>
                          <Block id={n().id} forceExpanded />
                        </CommentSurface>
                      </OutlineScopeContext.Provider>
                    </div>
                  </div>
                )}
              </Show>
            }
          >
            <Show
              when={page()}
              fallback={<div class="tab-extra-loading tab-extra-missing">{loadError() ?? ""}</div>}
            >
              {(loaded) => (
                <div class="page tab-extra-page-content">
                  <PageSection
                    page={loaded()}
                    routed={false}
                    surface={props.surfaceKey}
                    titleAccessory={toggleButton(true)}
                  />
                  <PageExtraReferences page={loaded()} />
                </div>
              )}
            </Show>
          </Show>
        </div>
      </Show>
      <ItemActionMenu
        menuId={menuId}
        open={menuOpen}
        close={closeMenu}
        trigger={() => toggle ?? null}
        point={menuPoint()}
        index={props.index}
        surfaceKey={props.surfaceKey}
        collection={props.collection}
        page={props.item.kind === "page" ? props.item : undefined}
        onClose={props.onClose}
        includeClose
      />
    </div>
  );
}

function QueryExtraItem(props: {
  item: SidebarQuery;
  index: number;
  collection: SidebarList;
  surfaceKey: string;
  collapsed: boolean;
  onToggle: (control: HTMLButtonElement) => void;
  onClose: () => void;
}): JSX.Element {
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [menuPoint, setMenuPoint] = createSignal<{ x: number; y: number } | null>(null);
  const menuId = `tab-extra-query-menu-${createUniqueId()}`;
  let wrap: HTMLDivElement | undefined;
  const trigger = () => wrap?.querySelector<HTMLButtonElement>("[data-right-sidebar-item-toggle]") ?? null;
  const closeMenu = (focusTrigger = false) => {
    setMenuOpen(false);
    if (focusTrigger) queueMicrotask(() => { const el = trigger(); if (el?.isConnected) el.focus(); });
  };
  const onContextMenu = (event: MouseEvent) => {
    const target = event.target as Element | null;
    if (!target?.closest?.("[data-right-sidebar-item-toggle]")) return;
    event.preventDefault();
    event.stopPropagation();
    setMenuPoint({ x: event.clientX, y: event.clientY });
    setMenuOpen(true);
  };
  return (
    <div class="tab-extra-query" ref={wrap} onContextMenu={onContextMenu}>
      <SidebarItemView
        collection={props.collection}
        item={props.item}
        surfaceKey={props.surfaceKey}
        collapsed={props.collapsed}
        onToggle={props.onToggle}
        onClose={props.onClose}
        row={{ index: props.index, before: () => false, after: () => false }}
        reorder={false}
      />
      <ItemActionMenu
        menuId={menuId}
        open={menuOpen}
        close={closeMenu}
        trigger={trigger}
        point={menuPoint()}
        index={props.index}
        surfaceKey={props.surfaceKey}
        collection={props.collection}
        onClose={props.onClose}
        includeClose
      />
    </div>
  );
}

export function TabExtras(props: { router: PaneRouter }): JSX.Element {
  const tab = () => props.router.activeTab();
  const items = (): SidebarItem[] => tab().extras ?? [];
  let root: HTMLDivElement | undefined;
  const surfaceKey = (item: SidebarItem) => `tab:${props.router.paneId}:${tab().id}:${sidebarItemKey(item)}`;
  const prepare = (item: SidebarItem) => prepareSidebarSurface(surfaceKey(item));

  const collection: SidebarList = {
    items,
    surfaceKey,
    prepareItem: prepareSidebarSurface,
    setItems: (next) => props.router.setActiveTabExtras(() => next),
    replaceBlock: (from, to) => {
      const current = items();
      if (!current.includes(from)) return;
      collection.setItems(current.map((item) => (item === from ? to : item)));
    },
    setQueryAuthor: (item: SidebarQuery, author: string) => {
      const trimmed = author.trim();
      if ((item.author ?? "") === trimmed) return;
      collection.setItems(items().map((current) => {
        if (current !== item) return current;
        const { author: _drop, ...rest } = current;
        return trimmed ? { ...rest, author: trimmed } : rest;
      }));
    },
  };

  let knownKeys = new Set<string>();
  createEffect(on(() => items().map((item) => surfaceKey(item)), (keys) => {
    const current = new Set(keys);
    for (const key of knownKeys) if (!current.has(key)) dropViewFolds(key);
    knownKeys = current;
  }, { defer: true }));

  // When a page/block/query is appended (or promoted to the top) in the tab
  // that is already on screen, bring its item into view without stealing focus.
  let lastTabId = "";
  let lastKeys: string[] = [];
  createEffect(() => {
    const id = tab().id;
    const keys = items().map(sidebarItemKey);
    if (id !== lastTabId) {
      lastTabId = id;
      lastKeys = keys;
      return;
    }
    const previous = new Set(lastKeys);
    const added = keys.find((key) => !previous.has(key));
    lastKeys = keys;
    if (!added) return;
    const targetKey = `tab:${props.router.paneId}:${id}:${added}`;
    queueMicrotask(() => {
      if (!root) return;
      const cards = [...root.querySelectorAll<HTMLElement>("[data-sidebar-surface]")];
      cards.find((element) => element.dataset.sidebarSurface === targetKey)?.scrollIntoView?.({ block: "nearest" });
    });
  });

  return (
    <Show when={items().length > 0}>
      <div class="tab-extras" ref={root} data-tab-extras data-tab-extras-tab={tab().id}>
        <For each={items()}>
          {(item, i) => {
            const key = surfaceKey(item);
            const collapseSurface = createMemo(() => viewFoldSurface(key));
            ownSelectionSurface(key);
            const collapse = (control: HTMLButtonElement) => {
              const keepFocus = activeElement() === control;
              const next = !item.collapsed;
              if (next) prepare(item);
              collection.setItems(items().map((current, index) => index === i() ? { ...current, collapsed: next } : current));
              if (keepFocus) restoreToggleFocus(root ? documentOf(root) : undefined, key);
            };
            const close = () => {
              prepare(item);
              collection.setItems(items().filter((_, index) => index !== i()));
            };
            return (
              <SurfaceContext.Provider value={key}>
                <CollapseSurfaceContext.Provider value={collapseSurface()}>
                  <FailureBoundary region="This tab item">
                    <Show
                      when={item.kind !== "query"}
                      fallback={
                        <QueryExtraItem
                          item={item as SidebarQuery}
                          index={i()}
                          collection={collection}
                          surfaceKey={key}
                          collapsed={!!item.collapsed}
                          onToggle={collapse}
                          onClose={close}
                        />
                      }
                    >
                      <InlineExtraItem
                        item={item as SidebarPage | SidebarBlock}
                        index={i()}
                        collection={collection}
                        surfaceKey={key}
                        collapsed={!!item.collapsed}
                        onToggle={collapse}
                        onClose={close}
                      />
                    </Show>
                  </FailureBoundary>
                </CollapseSurfaceContext.Provider>
              </SurfaceContext.Provider>
            );
          }}
        </For>
      </div>
    </Show>
  );
}