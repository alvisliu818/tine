import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, useContext, type JSX } from "solid-js";
import { t } from "../i18n";
import { PaneContext, focusedRouter, openRouteInOtherPane } from "../panes";
import {
  blockRef, expandAncestors, formatForBlock, node as docNode, selectedIds, singleSelectedId,
} from "../document";
import { activeSurface, editingId, editingSurface } from "../editorController";
import { openPageTargetInNewTab, pageTargetFromBlockRef, type PageTarget } from "../router";
import { openPageInSidebar } from "../ui";
import { internalLinkAuxClick, internalLinkDest, internalLinkMouseDown } from "../linkGesture";
import { PageIcon } from "./PageIcon";
import { pageIcon } from "../pageIconBatch";
import { InlineText } from "../render/inline";
import { EmojiText } from "../render/emoji";
import { visibleBody } from "../render/block";
import { FloatingPortal } from "./FloatingPortal";
import { revealOutlineBlock } from "../outlineViewport";
import { useOwnerWindow } from "../windowRealm";
import { backend } from "../backend";
import { pageIdentityKey } from "../pageIdentity";
import type { PageKind } from "../types";
import type { PageRow } from "../editor/queryIr";
import "../styles/breadcrumb.css";

const MENU_LIMIT = 20;
const MENU_WIDTH = 280;
const MENU_GRACE_MS = 300;
const HOVER_DELAY_MS = 160;
const SUBMENU_DELAY_MS = 180;
const LABEL_MAX = 50;

/** One node of the vertical breadcrumb tree. A popup may hang under a row of
 *  the level above; it is rendered inside the same panel, indented under that
 *  row, never in a separate side-by-side panel. */
type PopupItem =
  | { kind: "block"; id: string }
  | { kind: "page"; name: string; pageKind: PageKind; label: string; tags: string[] };
type Popup = {
  key: number;
  level: number;
  items: PopupItem[];
  active: string | null;
  /** The row that opened this level, or null for the menu root. */
  trigger: string | null;
};


/** The page's block path: page → root → … → the focused/selected block.
 *  Hovering a crumb opens one vertical tree with that block's siblings. Every
 *  row that owns children carries a ▸ that expands them in place, indented
 *  below the row; hover also opens a branch after a beat. Clicking a crumb
 *  scrolls to the block and makes it the trail's last level; clicking a row's
 *  text scrolls to it and returns the trail to the caret. Nothing here selects
 *  or edits. */
export function PageBreadcrumb(props: {
  pageName: string;
  pageLabel: string;
  pageTarget: PageTarget;
  roots: readonly string[];
  surface: string;
  /** The page's outline element. Supplied by PageSection so a crumb scrolls
   *  within this page instead of navigating to a zoomed route. */
  within?: () => Element | null;
  /** Page-level properties from the opening pre-block; the page crumb lists
   *  pages whose `tags::` shares a value with this page. */
  pageProperties?: readonly { key: string; value: string }[];
}): JSX.Element {
  const pane = useContext(PaneContext);
  const router = pane?.router ?? focusedRouter();
  const owner = useOwnerWindow();
  const [popups, setPopups] = createSignal<Popup[]>([]);
  /** The block a crumb click made the trail's end. It lasts until the caret
   *  moves elsewhere or a menu row's text is clicked. */
  const [focal, setFocal] = createSignal<string | null>(null);
  let menuEl: HTMLElement | undefined;
  let menuAnchor: HTMLElement | undefined;
  let popupKey = 0;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let expandToken = 0;
  let scrollRaf: number | null = null;
  let relatedCache: { key: string; time: number; items: PopupItem[] } | null = null;

  const currentId = createMemo(() => {
    const edited = editingId();
    if (edited && docNode(edited)?.page === props.pageName) {
      const surface = editingSurface() ?? activeSurface();
      if (surface === null || surface === undefined || surface === props.surface) return edited;
    }
    // A selection is a subtree closure on this line: its single root is the
    // block the person pointed at, while the closure also holds descendants.
    const single = singleSelectedId();
    if (single && docNode(single)?.page === props.pageName) return single;
    for (const id of selectedIds()) {
      if (docNode(id)?.page === props.pageName) return id;
    }
    return null;
  });

  /** The block the trail ends at: the crumb the person clicked, otherwise
   *  whatever the caret or selection points at. */
  const anchorId = createMemo(() => {
    const drilled = focal();
    if (drilled && docNode(drilled)?.page === props.pageName) return drilled;
    return currentId();
  });

  /** Root first, current block last. A block from another page (a stale
   *  selection after navigation) contributes nothing. */
  const path = createMemo(() => {
    const id = anchorId();
    if (!id) return [];
    const ids: string[] = [];
    let cursor: string | null = id;
    while (cursor !== null) {
      const node = docNode(cursor);
      if (!node || node.page !== props.pageName) break;
      ids.unshift(cursor);
      cursor = node.parent;
    }
    return ids;
  });

  const label = (id: string) => {
    const node = docNode(id);
    if (!node) return "…";
    const body = visibleBody(node.raw, formatForBlock(id))[0]?.trim();
    if (body) return body;
    const first = (node.raw.split("\n")[0] ?? "").trim();
    const property = /^([\w-]+)::/.exec(first)?.[1];
    return property ?? (first || "…");
  };

  const menuLabel = (id: string) => {
    const text = label(id);
    return text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX)}…` : text;
  };

  const siblings = (id: string): string[] => {
    const node = docNode(id);
    if (!node) return [];
    const parent = node.parent;
    const list = parent ? docNode(parent)?.children ?? [] : props.roots;
    return windowAround(list, id, MENU_LIMIT);
  };

  const childrenOf = (id: string | null): string[] => {
    if (id === null) return [...props.roots].slice(0, MENU_LIMIT);
    const node = docNode(id);
    return node ? [...node.children].slice(0, MENU_LIMIT) : [];
  };

  const blockItems = (ids: string[]): PopupItem[] => ids.map((id) => ({ kind: "block", id }));

  /** The page's own `tags::` value, from the opening pre-block properties. */
  const pageTags = (): string[] => {
    for (const entry of props.pageProperties ?? []) {
      if (entry.key.toLowerCase() === "tags") return extractTags(entry.value);
    }
    return [];
  };

  /** The reference plugin's page-crumb menu: pages whose `tags::` shares a
   *  value with this page, each labelled with the shared tags. There is no
   *  cheaper index for the intersection, so each tag is queried once and the
   *  result is cached per page/tag set while its crumb is in use. */
  const relatedPages = async (): Promise<PopupItem[]> => {
    const tags = pageTags();
    const cacheKey = `${props.pageName}\0${tags.join("\0")}`;
    if (relatedCache?.key === cacheKey && Date.now() - relatedCache.time < 10_000) return relatedCache.items;
    if (tags.length === 0) {
      relatedCache = { key: cacheKey, time: Date.now(), items: [] };
      return [];
    }
    const pages = new Map<string, Extract<PopupItem, { kind: "page" }>>();
    for (const tag of tags.slice(0, 8)) {
      try {
        const result = await backend().taggedPages(tag);
        if (result.anchor !== "page") continue;
        for (const row of result.pages as PageRow[]) {
          if (pageIdentityKey(row.name) === pageIdentityKey(props.pageName)) continue;
          const value = row.properties.find(([name]) => name.toLowerCase() === "tags")?.[1] ?? "";
          const shared = extractTags(value).filter((candidate) =>
            tags.some((name) => name.toLowerCase() === candidate.toLowerCase()));
          const id = pageIdentityKey(row.name);
          const existing = pages.get(id);
          if (existing) {
            for (const name of shared) {
              if (!existing.tags.some((tagName) => tagName.toLowerCase() === name.toLowerCase())) {
                existing.tags.push(name);
              }
            }
          } else {
            pages.set(id, { kind: "page", name: row.name, pageKind: row.kind, label: row.name, tags: shared });
          }
        }
      } catch {
        // A failed tag read hides some related pages; it never breaks the bar.
      }
    }
    const items: PopupItem[] = [...pages.values()].slice(0, MENU_LIMIT);
    relatedCache = { key: cacheKey, time: Date.now(), items };
    return items;
  };

  const clearTimers = () => {
    if (showTimer !== undefined) clearTimeout(showTimer);
    if (closeTimer !== undefined) clearTimeout(closeTimer);
    showTimer = undefined;
    closeTimer = undefined;
  };

  const closeAll = () => {
    clearTimers();
    if (scrollRaf !== null) { cancelAnimationFrame(scrollRaf); scrollRaf = null; }
    expandToken++;
    menuEl = undefined;
    menuAnchor = undefined;
    setPopups([]);
  };

  const cancelClose = () => {
    if (closeTimer !== undefined) clearTimeout(closeTimer);
    closeTimer = undefined;
  };

  /** Leaving a popup keeps it for the grace period, long enough to cross the
   *  4px gap into a child popup. */
  const scheduleClose = () => {
    cancelClose();
    closeTimer = setTimeout(closeAll, MENU_GRACE_MS);
  };

  /** Keeping the first `keep` levels; closing a level also closes the deeper
   *  ones hanging off it. */
  const trimPopups = (keep: number) => {
    const current = popups();
    if (current.length <= keep) return;
    setPopups(current.slice(0, keep));
    requestAnimationFrame(positionMenu);
  };

  /** The tree is one panel pinned under the crumb that opened it. It grows
   *  downward; there is no side-by-side placement to calculate. */
  const positionMenu = () => {
    const element = menuEl;
    const anchor = menuAnchor;
    if (!element || !anchor) return;
    if (!anchor.isConnected) { closeAll(); return; }
    const rect = anchor.getBoundingClientRect();
    const maxLeft = Math.max(8, owner.innerWidth - MENU_WIDTH - 8);
    const left = Math.max(8, Math.min(rect.left, maxLeft));
    let top = rect.bottom + 4;
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
    const height = element.offsetHeight;
    if (height && top + height + 8 > owner.innerHeight) {
      top = Math.max(8, owner.innerHeight - height - 8);
      element.style.top = `${top}px`;
    }
  };

  const pushPopup = (
    spec: { anchor?: HTMLElement; trigger?: string; items: PopupItem[]; active?: string | null },
    asChild: boolean,
  ) => {
    if (spec.items.length === 0) return;
    const previous = popups();
    const base = asChild ? previous : [];
    const level = base.length;
    if (!asChild) menuAnchor = spec.anchor;
    const key = ++popupKey;
    setPopups([
      ...base,
      {
        key,
        level,
        items: spec.items.slice(0, MENU_LIMIT),
        active: spec.active ?? null,
        trigger: asChild ? spec.trigger ?? null : null,
      },
    ]);
    requestAnimationFrame(positionMenu);
  };

  const hoverOpen = (
    anchor: HTMLElement,
    items: PopupItem[] | (() => Promise<PopupItem[]>),
    active: string | null,
  ) => {
    cancelClose();
    if (showTimer !== undefined) clearTimeout(showTimer);
    const token = ++expandToken;
    showTimer = setTimeout(async () => {
      showTimer = undefined;
      const resolved = typeof items === "function" ? await items() : items;
      if (token !== expandToken) return;
      if (resolved.length > 0) pushPopup({ anchor, items: resolved, active }, false);
    }, HOVER_DELAY_MS);
  };

  /** Hovering a row with children opens them in place, indented under the row.
   *  The tree is one vertical panel; deeper levels never become side panels. */
  const hoverRow = (level: number, id: string) => {
    cancelClose();
    const key = `block:${id}`;
    const open = popups().some((popup) => popup.level === level + 1 && popup.trigger === key);
    if (open) return;
    trimPopups(level + 1);
    if (childrenOf(id).length === 0) return;
    if (showTimer !== undefined) clearTimeout(showTimer);
    const token = ++expandToken;
    showTimer = setTimeout(() => {
      showTimer = undefined;
      if (token !== expandToken) return;
      if (popups().length <= level) return;
      const children = blockItems(childrenOf(id));
      if (children.length === 0) return;
      pushPopup({ trigger: key, items: children, active: currentId() }, true);
    }, SUBMENU_DELAY_MS);
  };

  /** The disclosure arrow expands or collapses that branch without changing
   *  the breadcrumb trail. */
  const toggleRow = (level: number, id: string) => {
    cancelClose();
    const key = `block:${id}`;
    const open = popups().some((popup) => popup.level === level + 1 && popup.trigger === key);
    if (open) { trimPopups(level + 1); return; }
    if (childrenOf(id).length === 0) return;
    if (showTimer !== undefined) clearTimeout(showTimer);
    expandToken++;
    trimPopups(level + 1);
    pushPopup({ trigger: key, items: blockItems(childrenOf(id)), active: currentId() }, true);
  };

  /** Reference-plugin behaviour: reveal collapsed ancestors, scroll the
   *  existing page to the block, flash it, and leave selection/edit state
   *  alone. PageSection supplies its outline; without one (component tests /
   *  unusual hosts) fall back to the router's block navigation. */
  const jump = (id: string) => {
    closeAll();
    setFocal(null);
    const scope = props.within?.() ?? null;
    if (!scope) {
      const ref = blockRef(id);
      if (ref) router.openPageAtBlock({ ...pageTargetFromBlockRef(ref), block: id });
      return;
    }
    expandAncestors(id);
    let tries = 0;
    const reveal = () => {
      revealOutlineBlock(id, scope);
      const element = scope.querySelector<HTMLElement>(`.ls-block[data-block-id="${id}"]`);
      if (!element) {
        if (tries++ < 20) setTimeout(reveal, 50);
        return;
      }
      element.scrollIntoView({ block: "center", behavior: "smooth" });
      element.classList.add("block-flash");
      setTimeout(() => element.classList.remove("block-flash"), 1200);
    };
    reveal();
  };

  /** Clicking a crumb selects that level as the trail's end, like the
   *  reference plugin's selectBlock; its ▸ then offers the next level. */
  const focusCrumb = (id: string) => {
    jump(id);
    setFocal(id);
  };

  const openPageTargetAt = (target: PageTarget, event: MouseEvent) => {
    closeAll();
    setFocal(null);
    const dest = internalLinkDest(event);
    if (dest === "sidebar") openPageInSidebar(target);
    else if (dest === "background") openPageTargetInNewTab(target);
    else if (dest === "pane") openRouteInOtherPane({ kind: "page", ...target });
    else router.openPageTarget(target);
  };

  const openPage = (event: MouseEvent) => openPageTargetAt(props.pageTarget, event);

  const itemKey = (item: PopupItem) =>
    item.kind === "block" ? `block:${item.id}` : `page:${pageIdentityKey(item.name)}`;

  const childPopup = (level: number, key: string) =>
    popups().find((popup) => popup.level === level + 1 && popup.trigger === key);

  /** One vertical tree, rooted in the only visible panel. Each expanded branch
   *  is a group nested directly below its row. */
  function renderPopup(popup: Popup, nested: boolean): JSX.Element {
    return (
      <div class={nested ? "page-breadcrumb-tree-group" : "page-breadcrumb-tree-root"}
        data-level={popup.level}>
        <For each={popup.items}>
          {(item) => {
            const key = itemKey(item);
            const branch = () => childPopup(popup.level, key);
            return (
              <>
                {item.kind === "page" ? (
                  <div class="page-breadcrumb-menu-row" data-depth={popup.level}>
                    <span class="page-breadcrumb-menu-caret-spacer" aria-hidden="true" />
                    <button type="button" role="treeitem" class="page-breadcrumb-menu-item page-breadcrumb-menu-page"
                      title={item.label}
                      onClick={(event) => openPageTargetAt({ name: item.name, pageKind: item.pageKind }, event)}>
                      <span class="page-breadcrumb-menu-label"><EmojiText text={item.label} /></span>
                      <Show when={item.tags.length > 0}>
                        <span class="page-breadcrumb-menu-tags">
                          {item.tags.map((tag) => `#${tag}`).join(" ")}
                        </span>
                      </Show>
                    </button>
                  </div>
                ) : (
                  <div class="page-breadcrumb-menu-row" data-depth={popup.level}
                    onPointerEnter={() => hoverRow(popup.level, item.id)}>
                    <Show when={childrenOf(item.id).length > 0}
                      fallback={<span class="page-breadcrumb-menu-caret-spacer" aria-hidden="true" />}>
                      <button type="button" class="page-breadcrumb-menu-next"
                        title={t("page-breadcrumb-next-level")}
                        aria-label={t("page-breadcrumb-next-level")}
                        aria-expanded={branch() !== undefined}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleRow(popup.level, item.id);
                        }}>
                        <span aria-hidden="true">▸</span>
                      </button>
                    </Show>
                    <button type="button" role="treeitem" class="page-breadcrumb-menu-item"
                      classList={{ current: item.id === popup.active }}
                      title={label(item.id)}
                      onClick={() => jump(item.id)}>
                      <InlineText text={menuLabel(item.id)} format={formatForBlock(item.id)} />
                    </button>
                  </div>
                )}
                <Show when={branch()}>
                  {(open) => (
                    <div class="page-breadcrumb-tree-children">
                      {renderPopup(open(), true)}
                    </div>
                  )}
                </Show>
              </>
            );
          }}
        </For>
      </div>
    );
  }

  createEffect(on(currentId, () => { setFocal(null); closeAll(); }));
  onMount(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target as Element | null)?.closest?.(".page-breadcrumb-menu")) closeAll();
    };
    const onScroll = (event: Event) => {
      if (popups().length === 0) return;
      if ((event.target as Element | null)?.closest?.(".page-breadcrumb-menu")) return;
      if (scrollRaf !== null) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = null;
        positionMenu();
      });
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") closeAll(); };
    owner.document.addEventListener("pointerdown", onPointerDown, true);
    owner.addEventListener("scroll", onScroll, true);
    owner.document.addEventListener("keydown", onKeyDown, true);
    onCleanup(() => {
      clearTimers();
      owner.document.removeEventListener("pointerdown", onPointerDown, true);
      owner.removeEventListener("scroll", onScroll, true);
      owner.document.removeEventListener("keydown", onKeyDown, true);
    });
  });
  onCleanup(clearTimers);

  return (
    <>
      <div class="page-breadcrumb" aria-label={t("page-breadcrumb-block-path")}>
        <a class="crumb crumb-page page-breadcrumb-page"
          data-ref={props.pageName}
          title={props.pageLabel}
          onMouseDown={internalLinkMouseDown}
          onPointerEnter={(event) => hoverOpen(event.currentTarget as HTMLElement, relatedPages, null)}
          onPointerLeave={scheduleClose}
          onClick={openPage}
          onAuxClick={(event) => internalLinkAuxClick(event, () => openPageTargetInNewTab(props.pageTarget))}>
          <Show when={pageIcon(props.pageName)}>
            {(value) => <PageIcon value={value()} name={props.pageName} />}
          </Show>
          <span class="page-breadcrumb-page-label"><EmojiText text={props.pageLabel} /></span>
        </a>
        <For each={path()}>
          {(id, index) => {
            const last = () => index() === path().length - 1;
            return (
              <>
                <span class="crumb-sep" aria-hidden="true">›</span>
                <a class="crumb page-breadcrumb-block" classList={{ current: last() }}
                  data-ref={id}
                  title={label(id)}
                  aria-current={last() ? "location" : undefined}
                  onMouseDown={(event) => event.preventDefault()}
                  onPointerEnter={(event) => hoverOpen(event.currentTarget as HTMLElement, blockItems(siblings(id)), id)}
                  onPointerLeave={scheduleClose}
                  onClick={() => focusCrumb(id)}>
                  <InlineText text={label(id)} format={formatForBlock(id)} />
                </a>
              </>
            );
          }}
        </For>
        <Show when={childrenOf(anchorId()).length > 0}>
          <span class="crumb-sep" aria-hidden="true">›</span>
          <button type="button" class="page-breadcrumb-next"
            title={t("page-breadcrumb-next-level")}
            aria-label={t("page-breadcrumb-next-level")}
            aria-haspopup="tree"
            aria-expanded={popups().length > 0}
            onPointerEnter={(event) => hoverOpen(event.currentTarget as HTMLElement, blockItems(childrenOf(anchorId())), currentId())}
            onPointerLeave={scheduleClose}
            onClick={(event) => {
              event.stopPropagation();
              if (popups().length > 0) { closeAll(); return; }
              pushPopup({
                anchor: event.currentTarget as HTMLElement,
                items: blockItems(childrenOf(anchorId())),
                active: currentId(),
              }, false);
            }}>
            ▸
          </button>
        </Show>
      </div>
      <Show when={popups().length > 0}>
        <FloatingPortal>
          <div class="page-breadcrumb-menu" role="tree" data-level="0"
            ref={(element) => {
              menuEl = element;
              requestAnimationFrame(positionMenu);
            }}
            onPointerEnter={cancelClose}
            onPointerLeave={scheduleClose}>
            {renderPopup(popups()[0]!, false)}
          </div>
        </FloatingPortal>
      </Show>
    </>
  );
}

/** A menu of 20 around the current item, not the first 20 of a huge sibling
 *  set. The current item stays visible and the window never exceeds the limit. */
function windowAround(items: readonly string[], current: string, limit: number): string[] {
  if (items.length <= limit) return [...items];
  const at = items.indexOf(current);
  const start = at < 0 ? 0 : Math.max(0, Math.min(at - Math.floor(limit / 2), items.length - limit));
  return items.slice(start, start + limit);
}

/** A `tags::` value → page names. `[[a]] [[b]]` wins; plain comma lists are the
 *  fallback, as in the reference plugin's extractTags. */
function extractTags(value: string): string[] {
  const out: string[] = [];
  const pattern = /\[\[([^\]]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value)) !== null) {
    const tag = match[1].trim();
    if (tag) out.push(tag);
  }
  if (out.length === 0) {
    for (const part of value.split(/[,，]/)) {
      const tag = part.trim();
      if (tag) out.push(tag);
    }
  }
  return out;
}
