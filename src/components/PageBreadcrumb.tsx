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
import "../styles/breadcrumb.css";

const MENU_LIMIT = 20;
const MENU_GRACE_MS = 300;
const HOVER_DELAY_MS = 160;

type MenuSection = { title: string; items: string[]; current: string | null };

/** The page's block path: page → root → … → the focused/selected block.
 *  Hovering a crumb opens one menu with that block's siblings and, below them,
 *  its children (the next level); hovering the page crumb lists the page's
 *  root blocks. Clicking a crumb scrolls to the block and flashes it, without
 *  selecting or editing it. */
export function PageBreadcrumb(props: {
  pageName: string;
  pageLabel: string;
  pageTarget: PageTarget;
  roots: readonly string[];
  surface: string;
  /** The page's outline element. Supplied by PageSection so a crumb scrolls
   *  within this page instead of navigating to a zoomed route. */
  within?: () => Element | null;
}): JSX.Element {
  const pane = useContext(PaneContext);
  const router = pane?.router ?? focusedRouter();
  const owner = useOwnerWindow();
  const [menu, setMenu] = createSignal<{
    left: number; top: number; sections: MenuSection[];
  } | null>(null);
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTimers = () => {
    if (showTimer !== undefined) clearTimeout(showTimer);
    if (closeTimer !== undefined) clearTimeout(closeTimer);
    showTimer = undefined;
    closeTimer = undefined;
  };
  const closeMenu = () => { clearTimers(); setMenu(null); };
  const closeSoon = () => {
    if (closeTimer !== undefined) clearTimeout(closeTimer);
    closeTimer = setTimeout(() => setMenu(null), MENU_GRACE_MS);
  };
  const keepMenu = () => {
    if (closeTimer !== undefined) clearTimeout(closeTimer);
    closeTimer = undefined;
  };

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

  /** Root first, current block last. A block from another page (a stale
   *  selection after navigation) contributes nothing. */
  const path = createMemo(() => {
    const id = currentId();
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

  const menuAnchor = (element: HTMLElement, sections: MenuSection[]) => {
    const visible = sections.filter((section) => section.items.length > 0);
    if (visible.length === 0) { closeMenu(); return; }
    clearTimers();
    showTimer = setTimeout(() => {
      const rect = element.getBoundingClientRect();
      const width = 240;
      const left = Math.max(8, Math.min(rect.left, owner.innerWidth - width - 8));
      setMenu({ left, top: rect.bottom + 4, sections: visible });
    }, HOVER_DELAY_MS);
  };

  const crumbSections = (id: string): MenuSection[] => [
    { title: t("page-breadcrumb-siblings"), items: siblings(id), current: id },
    { title: t("page-breadcrumb-next-level"), items: childrenOf(id), current: null },
  ];

  /** Reference-plugin behaviour: reveal collapsed ancestors, scroll the
   *  existing page to the block, flash it, and leave selection/edit state
   *  alone. PageSection supplies its outline; without one (component tests /
   *  unusual hosts) fall back to the router's block navigation. */
  const jump = (id: string) => {
    closeMenu();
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

  const openPage = (event: MouseEvent) => {
    const dest = internalLinkDest(event);
    if (dest === "sidebar") openPageInSidebar(props.pageTarget);
    else if (dest === "background") openPageTargetInNewTab(props.pageTarget);
    else if (dest === "pane") openRouteInOtherPane({ kind: "page", ...props.pageTarget });
    else router.openPageTarget(props.pageTarget);
  };

  createEffect(on(currentId, () => closeMenu()));
  onMount(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target as Element | null)?.closest?.(".page-breadcrumb-menu")) closeMenu();
    };
    const onScroll = (event: Event) => {
      if (!(event.target as Element | null)?.closest?.(".page-breadcrumb-menu")) closeMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") closeMenu(); };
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
          onPointerEnter={(event) => menuAnchor(event.currentTarget as HTMLElement, [
            { title: t("page-breadcrumb-next-level"), items: childrenOf(null), current: null },
          ])}
          onPointerLeave={closeSoon}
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
                  onPointerEnter={(event) => menuAnchor(event.currentTarget as HTMLElement, crumbSections(id))}
                  onPointerLeave={closeSoon}
                  onClick={() => jump(id)}>
                  <InlineText text={label(id)} format={formatForBlock(id)} />
                </a>
              </>
            );
          }}
        </For>
        <Show when={childrenOf(currentId()).length > 0}>
          <span class="crumb-sep" aria-hidden="true">›</span>
          <button type="button" class="page-breadcrumb-next"
            title={t("page-breadcrumb-next-level")}
            aria-label={t("page-breadcrumb-next-level")}
            aria-haspopup="menu"
            aria-expanded={menu() !== null}
            onPointerEnter={(event) => menuAnchor(event.currentTarget as HTMLElement, [
              { title: t("page-breadcrumb-next-level"), items: childrenOf(currentId()), current: null },
            ])}
            onPointerLeave={closeSoon}
            onClick={(event) => {
              event.stopPropagation();
              if (menu()) closeMenu();
              else menuAnchor(event.currentTarget as HTMLElement, [
                { title: t("page-breadcrumb-next-level"), items: childrenOf(currentId()), current: null },
              ]);
            }}>
            ▸
          </button>
        </Show>
      </div>
      <Show when={menu()}>
        {(open) => (
          <FloatingPortal>
            <div class="page-breadcrumb-menu" role="menu"
              style={{ left: `${open().left}px`, top: `${open().top}px` }}
              onPointerEnter={keepMenu}
              onPointerLeave={closeSoon}>
              <For each={open().sections}>
                {(section, sectionIndex) => (
                  <>
                    <Show when={sectionIndex() > 0}>
                      <div class="page-breadcrumb-menu-sep" role="separator" />
                    </Show>
                    <div class="page-breadcrumb-menu-title">{section.title}</div>
                    <For each={section.items}>
                      {(id) => (
                        <button type="button" role="menuitem" class="page-breadcrumb-menu-item"
                          classList={{ current: id === section.current }}
                          title={label(id)}
                          onClick={() => jump(id)}>
                          <span class="page-breadcrumb-menu-bullet" aria-hidden="true">•</span>
                          <InlineText text={label(id)} format={formatForBlock(id)} />
                        </button>
                      )}
                    </For>
                  </>
                )}
              </For>
            </div>
          </FloatingPortal>
        )}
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
