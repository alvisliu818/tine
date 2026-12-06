// A persistent tree in the left sidebar. In its default heading mode it lists
// every heading on the page as an outline; with the setting off it falls back
// to the active page followed by the focused block's ancestors. Clicking a row
// scrolls that block into view and flashes it without changing edit state.
import { For, Show, createEffect, createMemo, createSignal, on, type JSX } from "solid-js";
import { route } from "../router";
import { editingId } from "../editorController";
import {
  clearSelection, depthOf, expandAncestors, formatForBlock, node as docNode,
  pageRoots, selectBlock, selectedIds, singleSelectedId,
} from "../document";
import { breadcrumbLabel, breadcrumbPath } from "../breadcrumbPath";
import { sidebarBreadcrumbHeadingsOnly } from "../breadcrumbSettings";
import { effectiveHeadingLevel, facetsOf } from "../render/facets";
import { pageIcon } from "../pageIconBatch";
import { PageIcon } from "./PageIcon";
import { ReferenceDisclosure } from "./ReferenceDisclosure";
import { revealOutlineBlock } from "../outlineViewport";
import { focusedPaneId } from "../panes";
import { t } from "../i18n";
import { useOwnerWindow } from "../windowRealm";
import "../styles/sidebarBreadcrumb.css";

type CrumbNode = {
  key: string;
  label: string;
  /** A page row scrolls to the top; a block row scrolls to its outline block. */
  blockId?: string;
  /** The routed page name, for the page row's icon lookup. */
  pageName?: string;
  /** 1–6 for heading-outline rows; absent on the page row and non-headings. */
  headingLevel?: number;
  current: boolean;
  children: CrumbNode[];
};

const [expanded, setExpanded] = createSignal(true);

export function SidebarBreadcrumb(): JSX.Element {
  const owner = useOwnerWindow();
  const pageName = createMemo(() => {
    const r = route();
    return r.kind === "page" ? r.name : null;
  });

  /** The last level clicked in this tree. A real sidebar click blurs an active
   *  editor, so the live selection can disappear between mousedown and click;
   *  this keeps the outline on the level the person just chose. */
  const [pinnedId, setPinnedId] = createSignal<string | null>(null);
  createEffect(on(pageName, () => setPinnedId(null)));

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

  /** Every heading on the page, nested under its nearest heading ancestor.
   *  Document structure, not heading level, is the outline: Tine lets a heading
   *  sit under another heading of the same level, and a non-heading parent may
   *  hold the next heading. Collapsed subtrees still contribute. */
  const outline = createMemo<CrumbNode[]>(() => {
    const name = pageName();
    if (!name || !sidebarBreadcrumbHeadingsOnly()) return [];
    const roots: CrumbNode[] = [];
    const visit = (ids: readonly string[], parent: CrumbNode | null) => {
      for (const id of ids) {
        const block = docNode(id);
        if (!block || block.page !== name) continue;
        const facets = facetsOf(block.raw, formatForBlock(id));
        const level = effectiveHeadingLevel(facets, depthOf(id));
        let heading = parent;
        if (level !== null) {
          const row: CrumbNode = {
            key: id,
            label: breadcrumbLabel(id),
            blockId: id,
            headingLevel: level,
            current: id === currentHeadingId(),
            children: [],
          };
          (parent ? parent.children : roots).push(row);
          heading = row;
        }
        visit(block.children, heading);
      }
    };
    visit(pageRoots(name), null);
    return roots;
  });

  const tree = createMemo<CrumbNode | null>(() => {
    const name = pageName();
    if (!name) return null;
    const pageLabel = name.startsWith("hls__") ? name.slice(5) : name;
    const anchor = pathAnchor();
    let children: CrumbNode[];
    if (sidebarBreadcrumbHeadingsOnly()) {
      children = outline();
    } else {
      const ids = breadcrumbPath(name, anchor);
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
    return {
      key: `page:${name}`,
      label: pageLabel,
      pageName: name,
      current: anchor === null,
      children,
    };
  });

  const count = createMemo(() => {
    const root = tree();
    if (!root) return 0;
    const walk = (row: CrumbNode): number =>
      1 + row.children.reduce((sum, child) => sum + walk(child), 0);
    return walk(root);
  });

  const jump = (node: CrumbNode) => {
    if (node.blockId) {
      setPinnedId(node.blockId);
      // Selecting the clicked level keeps the trail on that path: the sidebar
      // click blurs an active editor, and without a selection the trail would
      // collapse to the page after the edit ends.
      selectBlock(node.blockId);
      expandAncestors(node.blockId);
    } else {
      setPinnedId(null);
      clearSelection();
    }
    const scope = owner.document.querySelector<HTMLElement>(
      `[data-pane-id="${focusedPaneId()}"] .main-content`,
    ) ?? owner.document.querySelector<HTMLElement>(".main-content");
    if (!scope) return;
    if (!node.blockId) {
      scope.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    let tries = 0;
    const reveal = () => {
      revealOutlineBlock(node.blockId!, scope);
      const element = scope.querySelector<HTMLElement>(`.ls-block[data-block-id="${node.blockId}"]`);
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
          {t("sidebar-breadcrumb")}
          <span class="nav-section-count">{count()}</span>
        </button>
        <Show when={expanded()}>
          <div id="sidebar-breadcrumb-list" class="sidebar-breadcrumb-tree" role="tree"
            aria-label={t("page-breadcrumb-block-path")}>
            <OutlineBranch nodes={tree() ? [tree()!] : []} onJump={jump} />
          </div>
        </Show>
      </div>
    </Show>
  );
}

/** One row per node; each child list is nested inside its parent row so the
 *  guide line and elbow are real list structure, not computed indent. */
function OutlineBranch(props: { nodes: readonly CrumbNode[]; onJump: (node: CrumbNode) => void }): JSX.Element {
  return (
    <ul class="sidebar-breadcrumb-list" role="group">
      <For each={props.nodes}>
        {(node) => (
          <li class="sidebar-breadcrumb-branch" role="treeitem" aria-current={node.current ? "location" : undefined}>
            <button
              type="button"
              class="sidebar-breadcrumb-row"
              classList={{ current: node.current }}
              data-heading={node.headingLevel}
              title={node.label}
              onClick={() => props.onJump(node)}
            >
              <Show
                when={node.blockId}
                fallback={
                  <span class="sidebar-breadcrumb-page-icon" aria-hidden="true">
                    <Show when={pageIcon(node.pageName ?? node.label)}>
                      {(icon) => <PageIcon value={icon()} name={node.pageName ?? node.label} />}
                    </Show>
                  </span>
                }
              >
                <span class="sidebar-breadcrumb-dot" aria-hidden="true" />
              </Show>
              <span class="sidebar-breadcrumb-label">{node.label}</span>
            </button>
            <Show when={node.children.length > 0}>
              <OutlineBranch nodes={node.children} onJump={props.onJump} />
            </Show>
          </li>
        )}
      </For>
    </ul>
  );
}
