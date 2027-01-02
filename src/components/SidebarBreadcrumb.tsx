// A persistent tree in the left sidebar. In its default heading mode it lists
// every heading on the page, indented by heading level and collapsible; with
// the setting off it falls back to the active page followed by the focused
// block's ancestors. Clicking a row scrolls that block into view and flashes it.
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, type JSX } from "solid-js";
import { route } from "../router";
import { editingId } from "../editorController";
import {
  clearSelection, depthOf, expandAncestors, formatForBlock, node as docNode,
  pageRoots, selectedIds, singleSelectedId,
} from "../document";
import { blurFocusedEditor } from "../editorCommandBridge";
import { breadcrumbLabel, breadcrumbPath } from "../breadcrumbPath";
import { sidebarBreadcrumbHeadingsOnly } from "../breadcrumbSettings";
import { effectiveHeadingLevel, facetsOf } from "../render/facets";
import { ReferenceDisclosure } from "./ReferenceDisclosure";
import { nearestScrollableY } from "./blockParts";
import { revealOutlineBlock } from "../outlineViewport";
import { cssInterfaceZoom } from "../zoom";
import { focusedPaneId } from "../panes";
import { t } from "../i18n";
import { useOwnerWindow, windowOf } from "../windowRealm";
import "../styles/sidebarBreadcrumb.css";

type CrumbNode = {
  key: string;
  label: string;
  /** The outline block this row scrolls to. */
  blockId: string;
  /** 1–6 for heading-outline rows. */
  headingLevel?: number;
  current: boolean;
  children: CrumbNode[];
};

/** The page is the section header, not another tree row. */
type PageOutline = { key: string; label: string; children: CrumbNode[] };

const [expanded, setExpanded] = createSignal(true);
const FLASH_MS = 1200;
const SCROLL_QUIET_MS = 100;
const SCROLL_VERIFY_MS = 90;
const SCROLL_RETRY_MS = 50;
const SCROLL_CAP_MS = 6000;
const SCROLL_MAX_ROUNDS = 24;
const SCROLL_TOLERANCE_PX = 1.5;
const STICKY_ROW = 30;
const PIN_CLEARANCE = 2;

type HeadingPlacement = { element: HTMLElement; row: HTMLElement };

/** The viewport y where `row` should rest: just below the scroll padding, the
 * sticky page chrome and any sticky ancestor pins. The browser's
 * scrollIntoView aligns a sticky-parent row with its own pin slot, so the
 * row's pin (and its sticky descendants' pins) can cover it immediately; a
 * small clearance keeps the actual row visible below the ancestor bars. */
function headingTop(row: HTMLElement, scroller: HTMLElement): number {
  const zoom = cssInterfaceZoom() || 1;
  const style = windowOf(scroller).getComputedStyle(scroller);
  const reserved = Math.max(
    parseFloat(style.scrollPaddingTop) || 0,
    (parseFloat(style.getPropertyValue("--seen-header-height")) || 0)
      + (parseFloat(style.getPropertyValue("--breadcrumb-sticky-height")) || 0),
  );
  let pins = 0;
  for (let el = row.closest(".ls-block")?.parentElement ?? null; el && el !== scroller; el = el.parentElement) {
    if (el.hasAttribute("data-sticky-parent")) pins++;
  }
  const view = scroller.getBoundingClientRect();
  return view.top + (scroller.clientTop + reserved + pins * STICKY_ROW) * zoom + PIN_CLEARANCE * zoom;
}

function locateHeading(scope: HTMLElement, blockId: string): HeadingPlacement | null {
  const element = scope.querySelector<HTMLElement>(`.ls-block[data-block-id="${blockId}"]`);
  if (!element) return null;
  // `.ls-block` contains the whole descendant subtree; scroll the block's
  // own row below its sticky ancestors rather than its whole subtree.
  const row = element.querySelector<HTMLElement>(":scope > .block-main") ?? element;
  return { element, row };
}

/** Keep `row` aligned under the sticky chrome until the windowed outline's
 * lazy windows have mounted and measured along the way. A single smooth
 * scrollTo aims at today's layout: every intermediate window that mounts
 * replaces an estimate with its real height, and the target drifts (or the
 * initial target was clamped to an underestimated scrollHeight), so the
 * browser stops short of the heading. Keep the smooth first leg, then after
 * it settles re-measure and snap the remaining distance until the heading is
 * actually resting in place; only flash after a short verification wait shows
 * no further drift. */
function followScrollerHeading(
  scope: HTMLElement,
  blockId: string,
  first: HeadingPlacement,
  scroller: HTMLElement,
): () => void {
  let stopped = false;
  let landed = false;
  let active = first;
  let rounds = 0;
  const started = Date.now();
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let verify: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let cap: ReturnType<typeof setTimeout> | undefined;
  let remove: ReturnType<typeof setTimeout> | undefined;

  const detach = () => {
    scroller.removeEventListener("scroll", onScroll);
    scroller.removeEventListener("scrollend", onScrollEnd);
    scroller.removeEventListener("wheel", onUserInput);
    scroller.removeEventListener("touchstart", onUserInput);
    scroller.removeEventListener("pointerdown", onUserInput);
  };
  const stop = () => {
    stopped = true;
    detach();
    clearTimeout(quiet);
    clearTimeout(verify);
    clearTimeout(retry);
    clearTimeout(cap);
    clearTimeout(remove);
    quiet = verify = retry = cap = remove = undefined;
    active.element.classList.remove("block-flash");
  };

  const geometry = (row: HTMLElement) => {
    const zoom = cssInterfaceZoom() || 1;
    const delta = row.getBoundingClientRect().top - headingTop(row, scroller);
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const want = Math.min(Math.max(scroller.scrollTop + delta / zoom, 0), max);
    const canMove = Math.abs(want - scroller.scrollTop) > 0.5;
    return { delta, want, canMove };
  };

  const ensure = (): HeadingPlacement | null => {
    let found = locateHeading(scope, blockId);
    if (!found) {
      revealOutlineBlock(blockId, scope);
      found = locateHeading(scope, blockId);
    }
    if (found) active = found;
    return found;
  };

  const flash = () => {
    if (stopped || landed) return;
    landed = true;
    detach();
    clearTimeout(quiet);
    clearTimeout(verify);
    clearTimeout(retry);
    clearTimeout(cap);
    quiet = verify = retry = cap = undefined;
    const element = active.element;
    if (!element.isConnected) return;
    // Restart the CSS animation when the same row is clicked twice.
    void element.offsetWidth;
    element.classList.add("block-flash");
    remove = setTimeout(() => {
      element.classList.remove("block-flash");
      remove = undefined;
    }, FLASH_MS);
  };

  const armQuiet = (ms: number) => {
    clearTimeout(quiet);
    quiet = setTimeout(settle, ms);
  };
  function onScroll(): void {
    if (!stopped && !landed) armQuiet(SCROLL_QUIET_MS);
  }
  function onScrollEnd(): void {
    if (!stopped && !landed) armQuiet(30);
  }
  function onUserInput(): void {
    if (!stopped && !landed) stop();
  }

  const aim = (want: number, smooth: boolean) => {
    if (stopped || landed) return;
    // A loop that somehow never converges still ends and flashes where it is.
    if (rounds++ >= SCROLL_MAX_ROUNDS || Date.now() - started >= SCROLL_CAP_MS) {
      flash();
      return;
    }
    if (smooth) scroller.scrollTo({ top: want, behavior: "smooth" });
    else scroller.scrollTop = want;
    armQuiet(SCROLL_QUIET_MS);
  };

  const confirm = () => {
    if (stopped || landed) return;
    verify = undefined;
    const found = ensure();
    if (!found) {
      if (Date.now() - started >= SCROLL_CAP_MS) {
        flash();
        return;
      }
      retry = setTimeout(settle, SCROLL_RETRY_MS);
      return;
    }
    const { delta, want, canMove } = geometry(found.row);
    if (Math.abs(delta) <= SCROLL_TOLERANCE_PX || !canMove || Date.now() - started >= SCROLL_CAP_MS) {
      flash();
      return;
    }
    aim(want, false);
  };

  const settle = () => {
    if (stopped || landed) return;
    quiet = undefined;
    const found = ensure();
    if (!found) {
      if (Date.now() - started >= SCROLL_CAP_MS) {
        flash();
        return;
      }
      retry = setTimeout(settle, SCROLL_RETRY_MS);
      return;
    }
    const { delta, want, canMove } = geometry(found.row);
    if (Math.abs(delta) <= SCROLL_TOLERANCE_PX || !canMove) {
      // Let IntersectionObserver mounts around the target land before trusting
      // this position; anything later that shifts the row re-aims.
      verify = setTimeout(confirm, SCROLL_VERIFY_MS);
      return;
    }
    aim(want, false);
  };

  scroller.addEventListener("scroll", onScroll, { passive: true });
  scroller.addEventListener("scrollend", onScrollEnd);
  scroller.addEventListener("wheel", onUserInput, { passive: true });
  scroller.addEventListener("touchstart", onUserInput, { passive: true });
  scroller.addEventListener("pointerdown", onUserInput);
  cap = setTimeout(() => {
    if (stopped || landed) return;
    clearTimeout(quiet);
    settle();
  }, SCROLL_CAP_MS);

  const initial = geometry(first.row);
  if (Math.abs(initial.delta) <= SCROLL_TOLERANCE_PX || !initial.canMove) {
    // Already in place, or the scroller cannot move at all: no scroll event
    // will arrive to settle on.
    flash();
  } else {
    aim(initial.want, true);
  }
  return stop;
}

/** Click-to-heading navigation. The non-scrolling fallbacks keep the old
 * behavior (scrollIntoView + wait for its scroll events). */
function navigateToHeading(scope: HTMLElement, blockId: string, first: HeadingPlacement): () => void {
  const scroller = nearestScrollableY(first.row);
  if (!scroller || typeof scroller.scrollTo !== "function") {
    first.row.scrollIntoView({ block: "start", behavior: "smooth" });
    return flashAfterScroll(first.element, scroller);
  }
  return followScrollerHeading(scope, blockId, first, scroller);
}

/** Begin the flash only once the smooth scroll settles: scrollend is
 * definitive; older WebKit falls back to a quiet period after the last scroll.
 * A target that needs no scroll (or has no scroller) flashes next. The
 * returned cleanup cancels a pending reveal or removes an active flash. */
function flashAfterScroll(element: HTMLElement, scroller: HTMLElement | null): () => void {
  let settled = false;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let cap: ReturnType<typeof setTimeout> | undefined;
  let remove: ReturnType<typeof setTimeout> | undefined;
  const off = () => {
    if (scroller) {
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("scrollend", onScrollEnd);
    }
    clearTimeout(quiet);
    clearTimeout(cap);
    quiet = cap = undefined;
  };
  const finish = () => {
    if (settled) return;
    settled = true;
    off();
    // Restart the CSS animation when the same row is clicked twice.
    void element.offsetWidth;
    element.classList.add("block-flash");
    remove = setTimeout(() => element.classList.remove("block-flash"), FLASH_MS);
  };
  const onScroll = () => {
    clearTimeout(quiet);
    quiet = setTimeout(finish, SCROLL_QUIET_MS);
  };
  const onScrollEnd = () => finish();
  if (scroller) {
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("scrollend", onScrollEnd);
    // If scrollIntoView had nothing to scroll, there will be no scroll event.
    quiet = setTimeout(finish, SCROLL_QUIET_MS);
    cap = setTimeout(finish, SCROLL_CAP_MS);
  } else {
    finish();
  }
  return () => {
    settled = true;
    off();
    clearTimeout(remove);
    element.classList.remove("block-flash");
  };
}

export function SidebarBreadcrumb(): JSX.Element {
  const owner = useOwnerWindow();
  const [collapsedIds, setCollapsedIds] = createSignal<ReadonlySet<string>>(new Set());
  const pageName = createMemo(() => {
    const r = route();
    return r.kind === "page" ? r.name : null;
  });
  const pageKey = createMemo(() => pageName() ? `page:${pageName()}` : null);

  /** The last level clicked in this tree. A real sidebar click blurs an active
   *  editor, so the live selection can disappear between mousedown and click;
   *  this keeps the outline on the level the person just chose. */
  const [pinnedId, setPinnedId] = createSignal<string | null>(null);
  let stopNavigation: (() => void) | undefined;
  const cancelNavigation = () => {
    stopNavigation?.();
    stopNavigation = undefined;
  };
  createEffect(on(pageName, () => {
    cancelNavigation();
    setPinnedId(null);
    setCollapsedIds(new Set<string>());
  }));
  onCleanup(cancelNavigation);

  /** The caret/edit target in this page, matching the horizontal bar's rule:
   *  an active edit wins, then the single selection, then any selected block. */
  const anchorId = createMemo(() => {
    const name = pageName();
    if (!name) return null;
    const edited = editingId();
    if (edited && docNode(edited)?.page === name) return edited;
    const single = singleSelectedId();
    if (single && docNode(single)?.page === name) return single;
    for (const id of selectedIds()) {
      if (docNode(id)?.page === name) return id;
    }
    return null;
  });

  const pathAnchor = createMemo(() => {
    const anchor = anchorId();
    if (anchor) return anchor;
    const pinned = pinnedId();
    return pinned && docNode(pinned)?.page === pageName() ? pinned : null;
  });

  /** The heading that owns the current block. A non-heading block highlights
   *  the nearest heading above it, so the outline still marks the reader's
   *  section without inventing a row for the block itself. */
  const currentHeadingId = createMemo(() => {
    let cursor = pathAnchor();
    while (cursor) {
      const block = docNode(cursor);
      if (!block) return null;
      const facets = facetsOf(block.raw, formatForBlock(cursor));
      if (facets.headingLevel !== null || facets.headingAuto) return cursor;
      cursor = block.parent;
    }
    return null;
  });

  /** Every heading on the page, indented by effective heading level. Document
   *  nesting is deliberately ignored: Tine headings can sit under non-heading
   *  blocks or under a same-level heading, but H2 always reads one step under
   *  H1. Collapsed subtrees still contribute; the outline is the page. */
  const outline = createMemo<CrumbNode[]>(() => {
    const name = pageName();
    const root = pageKey();
    if (!name || !root || !sidebarBreadcrumbHeadingsOnly()) return [];
    const roots: CrumbNode[] = [];
    const stack: { level: number; row: CrumbNode }[] = [];
    const visit = (id: string) => {
      const block = docNode(id);
      if (!block || block.page !== name) return;
      const facets = facetsOf(block.raw, formatForBlock(id));
      const level = effectiveHeadingLevel(facets, depthOf(id));
      if (level !== null) {
        while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
        const parent = stack[stack.length - 1]?.row ?? null;
        const row: CrumbNode = {
          key: id,
          label: breadcrumbLabel(id),
          blockId: id,
          headingLevel: level,
          current: id === currentHeadingId(),
          children: [],
        };
        (parent ? parent.children : roots).push(row);
        stack.push({ row, level });
      }
      for (const child of block.children) visit(child);
    };
    for (const pageRoot of pageRoots(name)) visit(pageRoot);
    return roots;
  });

  const tree = createMemo<PageOutline | null>(() => {
    const name = pageName();
    const root = pageKey();
    if (!name || !root) return null;
    const pageLabel = name.startsWith("hls__") ? name.slice(5) : name;
    const anchor = pathAnchor();
    let children: CrumbNode[];
    if (sidebarBreadcrumbHeadingsOnly()) {
      children = outline();
    } else {
      const path = breadcrumbPath(name, anchor);
      // A page block repeats the section header; top-level content blocks do
      // not, even though both can be parentless in the document.
      const ids = path.length > 0
        && !docNode(path[0])?.parent
        && breadcrumbLabel(path[0]) === pageLabel
        ? path.slice(1) : path;
      children = [];
      for (let index = ids.length - 1; index >= 0; index--) {
        const id = ids[index];
        children = [{
          key: id,
          label: breadcrumbLabel(id),
          blockId: id,
          current: index === ids.length - 1,
          children,
        }];
      }
    }
    return { key: root, label: pageLabel, children };
  });

  /** Keep the current heading's ancestors open when the caret moves. Only
   *  opens the chain to the current row; branches the reader folded elsewhere
   *  stay folded. The updater avoids tracking the collapsed set, otherwise
   *  folding the current branch would immediately reopen it. */
  createEffect(() => {
    if (!sidebarBreadcrumbHeadingsOnly()) return;
    const current = currentHeadingId();
    const root = tree();
    if (!current || !root) return;
    const parents = new Map<string, string | null>();
    const walk = (node: CrumbNode, parent: string | null): void => {
      parents.set(node.key, parent);
      for (const child of node.children) walk(child, node.key);
    };
    for (const child of root.children) walk(child, root.key);
    if (!parents.has(current)) return;
    setCollapsedIds(prev => {
      const next = new Set(prev);
      let changed = false;
      let key: string | null = current;
      while (key) {
        const parent: string | null = parents.get(key) ?? null;
        if (!parent) break;
        if (next.delete(parent)) changed = true;
        key = parent;
      }
      return changed ? next : prev;
    });
  });

  const toggle = (key: string) => {
    setCollapsedIds(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const count = createMemo(() => {
    const root = tree();
    if (!root) return 0;
    const walk = (row: CrumbNode): number =>
      1 + row.children.reduce((sum, child) => sum + walk(child), 0);
    return root.children.reduce((sum, child) => sum + walk(child), 0);
  });

  const jump = (node: CrumbNode) => {
    cancelNavigation();
    setPinnedId(node.blockId);
    // Navigating from the outline only reveals and flashes the heading; it
    // must not enter block selection or leave an unrelated block selected.
    // Blur an active editor first so it commits before the click finishes.
    blurFocusedEditor();
    clearSelection();
    expandAncestors(node.blockId);
    const scope = owner.document.querySelector<HTMLElement>(
      `[data-pane-id="${focusedPaneId()}"] .main-content`,
    ) ?? owner.document.querySelector<HTMLElement>(".main-content");
    if (!scope) return;
    let tries = 0;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopScroll: (() => void) | undefined;
    const reveal = () => {
      if (stopped) return;
      revealOutlineBlock(node.blockId, scope);
      const found = locateHeading(scope, node.blockId);
      if (!found) {
        if (tries++ < 20) retry = setTimeout(reveal, 50);
        return;
      }
      stopScroll = navigateToHeading(scope, node.blockId, found);
    };
    stopNavigation = () => {
      stopped = true;
      clearTimeout(retry);
      stopScroll?.();
      stopScroll = undefined;
    };
    reveal();
  };

  return (
    <Show when={tree()}>
      <div class="nav-section sidebar-breadcrumb" data-sidebar-section="breadcrumb">
        <button
          type="button"
          class="nav-section-header nav-first-level nav-section-toggle"
          data-sidebar-section-toggle="breadcrumb"
          aria-expanded={expanded()}
          aria-controls="sidebar-breadcrumb-list"
          onClick={() => setExpanded((open) => !open)}
        >
          <ReferenceDisclosure class="nav-toggle-caret" collapsed={!expanded()} />
          <span class="sidebar-breadcrumb-title" title={tree()?.label}>{tree()?.label}</span>
          <span class="nav-section-count">{count()}</span>
        </button>
        <Show when={expanded()}>
          <div id="sidebar-breadcrumb-list" class="sidebar-breadcrumb-tree sidebar-hscroll-port" role="tree"
            aria-label={tree()?.label}>
            <OutlineBranch
              nodes={tree()?.children ?? []}
              collapsed={collapsedIds()}
              collapsible={sidebarBreadcrumbHeadingsOnly()}
              onToggle={toggle}
              onJump={jump}
            />
          </div>
        </Show>
      </div>
    </Show>
  );
}

/** One row per node; each child list is nested inside its parent row so the
 *  guide line and elbow are real list structure, not computed indent. */
function OutlineBranch(props: {
  nodes: readonly CrumbNode[];
  collapsed: ReadonlySet<string>;
  collapsible: boolean;
  onToggle: (key: string) => void;
  onJump: (node: CrumbNode) => void;
}): JSX.Element {
  return (
    <ul class="sidebar-breadcrumb-list" role="group">
      <For each={props.nodes}>
        {(node) => {
          const hasChildren = () => node.children.length > 0;
          const isCollapsed = () => props.collapsible && props.collapsed.has(node.key);
          return (
            <li class="sidebar-breadcrumb-branch" role="treeitem" aria-current={node.current ? "location" : undefined}>
              <div class="sidebar-breadcrumb-row" classList={{ current: node.current }} data-heading={node.headingLevel}>
                <Show
                  when={props.collapsible && hasChildren()}
                  fallback={props.collapsible ? <span class="sidebar-breadcrumb-caret-spacer" /> : null}
                >
                  <button
                    type="button"
                    class="sidebar-breadcrumb-caret"
                    aria-expanded={!isCollapsed()}
                    aria-label={t(isCollapsed() ? "sidebar-favorites-expand" : "sidebar-favorites-collapse")}
                    onClick={(event) => { event.stopPropagation(); props.onToggle(node.key); }}
                  >
                    <ReferenceDisclosure class="sidebar-breadcrumb-caret-icon" collapsed={isCollapsed()} />
                  </button>
                </Show>
                <button type="button" class="sidebar-breadcrumb-main" title={node.label}
                  onClick={() => props.onJump(node)}>
                  <span class="sidebar-breadcrumb-label">{node.label}</span>
                  <Show when={node.headingLevel}>
                    {(level) => <span class="sidebar-breadcrumb-level">H{level()}</span>}
                  </Show>
                </button>
              </div>
              <Show when={!isCollapsed() && hasChildren()}>
                <OutlineBranch
                  nodes={node.children}
                  collapsed={props.collapsed}
                  collapsible={props.collapsible}
                  onToggle={props.onToggle}
                  onJump={props.onJump}
                />
              </Show>
            </li>
          );
        }}
      </For>
    </ul>
  );
}
