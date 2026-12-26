// Extra pages, blocks and queries carried by an ordinary tab. With the right
// reference sidebar turned off, "open in sidebar" actions append their target
// here instead, so one tab can show several pages and blocks in the same
// scroller. The item cards and their live edit surfaces are the same ones the
// right sidebar uses; this component only supplies the tab-backed collection.

import { For, Show, createEffect, on, type JSX } from "solid-js";
import { ownSelectionSurface } from "../document";
import { sidebarItemKey, type SidebarItem, type SidebarQuery } from "../ui";
import type { PaneRouter } from "../router";
import { activeElement, documentOf } from "../windowRealm";
import { FailureBoundary } from "./FailureBoundary";
import { SurfaceContext } from "./Block";
import { dropViewFolds } from "./block/viewFold";
import {
  SidebarItemView,
  prepareSidebarSurface,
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
  // that is already on screen, bring its card into view without stealing focus.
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
                <FailureBoundary region="This tab item">
                  <SidebarItemView
                    collection={collection}
                    item={item}
                    surfaceKey={key}
                    collapsed={!!item.collapsed}
                    onToggle={collapse}
                    onClose={close}
                    row={{ index: i(), before: () => false, after: () => false }}
                    reorder={false}
                  />
                </FailureBoundary>
              </SurfaceContext.Provider>
            );
          }}
        </For>
      </div>
    </Show>
  );
}