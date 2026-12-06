// A persistent vertical breadcrumb tree in the left sidebar: the active page,
// then the focused block's ancestors down to the block itself. It mirrors the
// popup trail instead of listing siblings; clicking a row scrolls that block
// into view and flashes it without changing selection or edit state.
import { Show, createEffect, createMemo, createSignal, on, type JSX } from "solid-js";
import { route } from "../router";
import { editingId } from "../editorController";
import { clearSelection, expandAncestors, node as docNode, selectBlock, selectedIds, singleSelectedId } from "../document";
import { breadcrumbLabel, breadcrumbPath } from "../breadcrumbPath";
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
  current: boolean;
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
   *  this keeps the trail on the level the person just chose. */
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

  const nodes = createMemo<CrumbNode[]>(() => {
    const name = pageName();
    if (!name) return [];
    const ids = breadcrumbPath(name, pathAnchor());
    const pageLabel = name.startsWith("hls__") ? name.slice(5) : name;
    const rows: CrumbNode[] = [
      { key: `page:${name}`, label: pageLabel, pageName: name, current: ids.length === 0 },
    ];
    ids.forEach((id, index) => {
      rows.push({ key: id, label: breadcrumbLabel(id), blockId: id, current: index === ids.length - 1 });
    });
    return rows;
  });

  const jump = (node: CrumbNode) => {
    if (node.blockId) {
      setPinnedId(node.blockId);
      // Selecting the clicked level keeps the tree on that path: the sidebar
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
    <Show when={pageName()}>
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
          <span class="nav-section-count">{nodes().length}</span>
        </button>
        <Show when={expanded()}>
          <div id="sidebar-breadcrumb-list" class="sidebar-breadcrumb-tree" role="tree"
            aria-label={t("page-breadcrumb-block-path")}>
            <Branch nodes={nodes()} onJump={jump} />
          </div>
        </Show>
      </div>
    </Show>
  );
}

/** One row per path level; each child list is nested inside its parent row so
 *  the guide line and the elbow are real list structure, not computed indent. */
function Branch(props: { nodes: readonly CrumbNode[]; onJump: (node: CrumbNode) => void }): JSX.Element {
  const head = () => props.nodes[0];
  return (
    <Show when={head()}>
      {(node) => (
        <ul class="sidebar-breadcrumb-list" role="group">
          <li class="sidebar-breadcrumb-branch" role="treeitem" aria-current={node().current ? "location" : undefined}>
            <button
              type="button"
              class="sidebar-breadcrumb-row"
              classList={{ current: node().current }}
              title={node().label}
              onClick={() => props.onJump(node())}
            >
              <Show
                when={node().blockId}
                fallback={
                  <span class="sidebar-breadcrumb-page-icon" aria-hidden="true">
                    <Show when={pageIcon(node().pageName ?? node().label)}>
                      {(icon) => <PageIcon value={icon()} name={node().pageName ?? node().label} />}
                    </Show>
                  </span>
                }
              >
                <span class="sidebar-breadcrumb-dot" aria-hidden="true" />
              </Show>
              <span class="sidebar-breadcrumb-label">{node().label}</span>
            </button>
            <Show when={props.nodes.length > 1}>
              <Branch nodes={props.nodes.slice(1)} onJump={props.onJump} />
            </Show>
          </li>
        </ul>
      )}
    </Show>
  );
}
