import { t } from "../i18n";
import { ReferenceDisclosure } from "./ReferenceDisclosure";
// The left sidebar's Favorites list (family 22): one flat run of rows in
// pre-order, indented by depth. The visible index IS `data-row-index`, so a
// drop found by elementFromPoint needs no translation, and a label row and a
// favorite row drag on exactly the same terms.
import { For, Show, createResource, createSignal, type JSX } from "solid-js";
import { resolveBlockBatched, blockRefTarget } from "../resolveBatch";
import { changed } from "../changeKeys";
import { readOr } from "../resourceRead";
import { visibleBody } from "../render/block";
import { formatForPage } from "../document";
import { openPageTarget, replaceActiveRoute, openInNewTab } from "../router";
import { openRouteInOtherPane } from "../panes";
import { openBlockInSidebar, openBlockRefContextMenu } from "../ui";
import { internalLinkAuxClick, internalLinkDest, internalLinkMouseDown } from "../linkGesture";
import {
  addFavoriteGroup, deleteFavoriteGroup, favoritesLayout, moveFavoriteRow,
  renameFavoriteGroup, setFavoriteRowCollapsed,
} from "../favorites";
import { type FavRow, isWithin, itemKind, resolveDrop, visibleRows } from "../favoritesLayout";
import { SidebarTitle } from "./SidebarTitle";
import { pageIcon } from "../pageIconBatch";
import type { PageKind } from "../types";
import { backend } from "../backend";
import { graphOwner, latestOwner, readOwned } from "../owned";
import { pageIdentityKey } from "../pageIdentity";
import { referenceKey } from "../referenceKeys";
import type { PageRow } from "../editor/queryIr";
import { beginRowReorderDrag, rowReorderClickSuppressed, type RowDropTarget } from "./rowReorder";
import "../styles/favorites.css";

/** Nesting step in px; also one pointer "step" right when choosing a depth. */
const INDENT_PX = 16;
/** The tag tree is a view over `tags::`, not a second arrangement. Keep it
 *  bounded: a malformed or enormous graph must not turn the sidebar into an
 *  unbounded recursive query. */
const MAX_TAG_DEPTH = 8;
const TAGGED_LIMIT = 30;

/** Favorite Tree ordering: `fixed::` first (lower values first), then name. */
function fixedOrder(page: PageRow): number {
  const value = page.properties.find(([key]) => key.toLowerCase() === "fixed")?.[1];
  const parsed = value === undefined ? Number.NaN : Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

function sortTaggedPages(pages: readonly PageRow[]): PageRow[] {
  return [...pages].sort((left, right) =>
    fixedOrder(left) - fixedOrder(right) || left.name.localeCompare(right.name));
}

/** One page's tagged children, owned like every other graph read. A failed or
 *  stale read is an empty list, never a sidebar crash. */
async function readTaggedChildren(name: string, owners: object, key: string): Promise<PageRow[]> {
  try {
    const owner = latestOwner(owners, key, graphOwner());
    const read = await readOwned(owner, backend().taggedPages(name));
    if (read.kind !== "current" || read.value.anchor !== "page") return [];
    return sortTaggedPages(read.value.pages);
  } catch {
    return [];
  }
}

/** A page nested under a favorite through its `tags::` property. Every row
 *  loads only its own direct children; expanding one level never walks the
 *  whole graph. Cycles and repeated pages are cut by the ancestor list. */
function SidebarTagPage(props: {
  page: PageRow;
  depth: number;
  ancestors: string[];
  isActive: (name: string) => boolean;
  targetName: (name: string, kind: PageKind) => string;
  open: (name: string, kind: PageKind, gesture: "normal" | "sidebar" | "new-tab" | "pane" | "context", point?: { x: number; y: number }) => void;
}): JSX.Element {
  const [expanded, setExpanded] = createSignal(false);
  const owners = {};
  const name = props.page.name;
  const kind = props.page.kind;
  const [answer] = createResource(
    () => props.depth >= MAX_TAG_DEPTH ? null : `${name}\0${changed(referenceKey("tags", name))}`,
    () => readTaggedChildren(name, owners, "favorite-tagged"),
  );
  const children = () => (answer() ?? [])
    .filter((page) => pageIdentityKey(page.name) !== pageIdentityKey(name)
      && !props.ancestors.includes(pageIdentityKey(page.name)))
    .slice(0, TAGGED_LIMIT);
  const style = () => ({ "padding-left": `${6 + props.depth * INDENT_PX}px` });
  const open = (gesture: "normal" | "sidebar" | "new-tab" | "pane", point?: { x: number; y: number }) =>
    props.open(name, kind, gesture, point);
  return (
    <>
      <div class="nav-page nav-tag-page" classList={{ active: props.isActive(props.targetName(name, kind)) }}
        style={style()}
        onMouseDown={internalLinkMouseDown}
        onClick={(event) => {
          const dest = internalLinkDest(event);
          open(dest === "sidebar" ? "sidebar" : dest === "background" ? "new-tab" : dest === "pane" ? "pane" : "normal");
        }}
        onAuxClick={(event) => internalLinkAuxClick(event, () => open("new-tab"))}
        onContextMenu={(event) => {
          event.preventDefault();
          props.open(name, kind, "context", { x: event.clientX, y: event.clientY });
        }}
      >
        <Show when={children().length > 0} fallback={<span class="nav-fav-spacer" />}>
          <button type="button" class="nav-fav-group-toggle" aria-expanded={expanded()}
            aria-label={expanded() ? t("sidebar-favorites-collapse-tagged-pages") : t("sidebar-favorites-expand-tagged-pages")}
            onClick={(event) => { event.stopPropagation(); setExpanded(!expanded()); }}>
            <ReferenceDisclosure class="nav-toggle-caret" collapsed={!expanded()} />
          </button>
        </Show>
        <span class="nav-tag-mark" aria-hidden="true">#</span>
        <SidebarTitle icon={pageIcon(name) || "⭐"} pageName={name} text={name} fullTitle={name} />
      </div>
      <Show when={expanded() && children().length > 0}>
        <For each={children()}>
          {(child) => <SidebarTagPage page={child} depth={props.depth + 1}
            ancestors={[...props.ancestors, pageIdentityKey(name)]}
            isActive={props.isActive} targetName={props.targetName} open={props.open} />}
        </For>
      </Show>
    </>
  );
}

const [dropTarget, setDropTarget] = createSignal<RowDropTarget | null>(null);
const [dropDepth, setDropDepth] = createSignal(0);

/** Resolve a drop at `target` for the row at `from`, over the rows that remain
 *  once the dragged subtree is lifted out. Depth is the dragged row's own
 *  depth plus one level per indent step the pointer moved right of the grab. */
function resolveFor(rows: FavRow[], from: number, target: RowDropTarget) {
  const origin = rows[from];
  const slot = target.index + (target.before ? 0 : 1);
  const kept = rows.map((row, i) => ({ row, i })).filter(({ row }) => !isWithin(row.path, origin.path));
  const restSlot = kept.filter(({ i }) => i < slot).length;
  return resolveDrop(kept.map(({ row }) => row), restSlot, origin.depth + Math.round(target.dx / INDENT_PX));
}

function startDrag(from: number, event: PointerEvent) {
  if ((event.target as HTMLElement | null)?.closest("button, a, input, [contenteditable=\"true\"]")) return;
  const rows = visibleRows(favoritesLayout());
  beginRowReorderDrag(event, "#sidebar-favorites-list .nav-page",
    (target) => {
      if (target) setDropDepth(resolveFor(rows, from, target).depth);
      setDropTarget(target);
    },
    (target) => {
      const { parent, index } = resolveFor(rows, from, target);
      moveFavoriteRow(rows[from].path, parent, index);
    },
    // Touch and pen: hold still to pick a row up, move first and the list scrolls
    // (D-20261019-FT1, the Tabs list's gesture, GH #704). Mouse is unchanged.
    { touchHold: true });
}

/** The favorites tree. `targetName` is used only for the active highlight;
 *  `open` receives the favorite's stored name. Click opens, shift-click opens
 *  in the right sidebar, middle-click opens a new tab. Page favorites may
 *  also expose a recursive `tags::` subtree through the # expander. */
export function SidebarFavorites(props: {
  isActive: (name: string) => boolean;
  targetName: (name: string, kind: PageKind) => string;
  open: (name: string, kind: PageKind, gesture: "normal" | "sidebar" | "new-tab" | "pane" | "context", point?: { x: number; y: number }) => void;
  onActiveNavigationComplete?: () => void;
}): JSX.Element {
  return (
    <div id="sidebar-favorites-list">
      <For each={visibleRows(favoritesLayout())}>
        {(row, i) => {
          const [block] = createResource(
            () => row.node.blockId ? `${row.node.blockId}\0${changed(`block:${row.node.blockId}`)}` : null,
            () => resolveBlockBatched(row.node.blockId!),
          );
          const source = () => readOr(block, undefined, "favorite block");
          const dropping = () => dropTarget()?.index === i();
          const rowClass = () => ({ "row-drop-before": dropping() && dropTarget()!.before, "row-drop-after": dropping() && !dropTarget()!.before });
          const style = () => ({
            "padding-inline-start": `${6 + row.depth * INDENT_PX}px`,
            ...(dropping() ? { "--fav-drop-indent": `${6 + dropDepth() * INDENT_PX}px` } : {}),
          });
          const toggle = (
            <Show when={row.node.children.length > 0} fallback={<span class="nav-fav-spacer" />}>
              <button type="button" class="nav-fav-group-toggle" aria-expanded={!row.node.collapsed}
                aria-label={row.node.collapsed ? t("sidebar-favorites-expand") : t("sidebar-favorites-collapse")}
                onClick={() => setFavoriteRowCollapsed(row.path, !row.node.collapsed)}>
                <ReferenceDisclosure class="nav-toggle-caret" collapsed={!!row.node.collapsed} />
              </button>
            </Show>
          );
          const name = row.node.target;
          const [tagExpanded, setTagExpanded] = createSignal(false);
          const tagOwners = {};
          // Peek one level on mount: the expander is offered only when the
          // favorite actually has a tagged subtree. The children themselves
          // are already in hand, so opening the row is instant.
          const [tagAnswer] = createResource(
            () => (name !== null && !row.node.blockId
              ? `${name}\0${changed(referenceKey("tags", name))}`
              : null),
            () => readTaggedChildren(name!, tagOwners, "favorite-root"),
          );
          const tagChildren = () => (tagAnswer() ?? [])
            .filter((page) => name === null || pageIdentityKey(page.name) !== pageIdentityKey(name))
            .slice(0, TAGGED_LIMIT);
          if (name === null && !row.node.blockId) return (
            <div class="nav-page nav-fav-group" data-row-index={i()} classList={rowClass()} style={style()}
              onPointerDown={(e) => startDrag(i(), e)}>
              {toggle}
              <input class="nav-fav-group-name" size={Math.max(row.node.raw.length, 4)} value={row.node.raw}
                aria-label={t("sidebar-favorites-rename-group", { groupName: String(row.node.raw) })}
                onChange={(e) => renameFavoriteGroup(row.path, e.currentTarget.value)} />
              {/* Deleting a group keeps its favorites (they move up), so no confirm. */}
              <button type="button" class="nav-fav-group-delete" title={t("sidebar-favorites-delete-this-group-what-it-holds-moves-up")}
                aria-label={t("sidebar-favorites-delete-group", { groupName: String(row.node.raw) })} onClick={() => deleteFavoriteGroup(row.path)}>×</button>
            </div>
          );
          const kind = row.node.kind ?? itemKind(name ?? "");
          const title = () => row.node.blockId ? (source()?.blocks[0] ? visibleBody(source()!.blocks[0].raw, formatForPage(source()!.page)).join(" ") : row.node.blockId) : name!;
          const open = (gesture: "normal" | "sidebar" | "new-tab" | "pane" | "context", point?: { x: number; y: number }) => {
            if (!row.node.blockId) { props.open(name!, kind, gesture, point); return; }
            const group = source();
            if (!group) return;
            const target = blockRefTarget(row.node.blockId, group);
            const route = { kind: "page" as const, name: target.page, pageKind: target.pageKind, block: target.uuid, ...(target.path ? { path: target.path } : {}) };
            if (gesture === "sidebar") openBlockInSidebar(target);
            else if (gesture === "new-tab") openInNewTab(route);
            else if (gesture === "pane") openRouteInOtherPane(route);
            else if (gesture === "context" && point) openBlockRefContextMenu(point.x, point.y, target.uuid, target.page, target.pageKind, target.path);
            else { openPageTarget(route); replaceActiveRoute(route); props.onActiveNavigationComplete?.(); }
          };
          return (
            <>
              <div class="nav-page" data-row-index={i()} classList={{ active: name !== null && props.isActive(props.targetName(name, kind)), ...rowClass() }}
                style={style()}
                onPointerDown={(e) => startDrag(i(), e)}
                onMouseDown={internalLinkMouseDown}
                onClick={(e) => {
                  if (rowReorderClickSuppressed()) return;
                  const dest = internalLinkDest(e);
                  open(dest === "sidebar" ? "sidebar" : dest === "background" ? "new-tab" : dest === "pane" ? "pane" : "normal");
                }}
                onAuxClick={(e) => internalLinkAuxClick(e, () => open("new-tab"))}
                onContextMenu={(e) => {
                  e.preventDefault();
                  open("context", { x: e.clientX, y: e.clientY });
                }}
              >
                {toggle}
                {/* ⭐ via EmojiText: WebKitGTK's Skia COLRv1 path crashes painting a
                    raw color-emoji glyph on hardened libstdc++ (#29). */}
                <SidebarTitle icon={name ? pageIcon(name) || "⭐" : "⭐"} pageName={name ?? undefined} text={title()} fullTitle={title()} />
                <Show when={name !== null && !row.node.blockId && tagChildren().length > 0}>
                  <button type="button" class="nav-fav-tag-toggle" aria-expanded={tagExpanded()}
                    aria-label={tagExpanded() ? t("sidebar-favorites-collapse-tagged-pages") : t("sidebar-favorites-expand-tagged-pages")}
                    title={t("sidebar-favorites-tagged-pages")}
                    onClick={(event) => { event.stopPropagation(); setTagExpanded(!tagExpanded()); }}>
                    <span class="nav-tag-mark" aria-hidden="true">#</span>
                    <ReferenceDisclosure class="nav-toggle-caret" collapsed={!tagExpanded()} />
                  </button>
                </Show>
              </div>
              <Show when={tagExpanded() && tagChildren().length > 0}>
                <For each={tagChildren()}>
                  {(child) => <SidebarTagPage page={child} depth={row.depth + 1}
                    ancestors={[pageIdentityKey(name!)]}
                    isActive={props.isActive} targetName={props.targetName} open={props.open} />}
                </For>
              </Show>
            </>
          );
        }}
      </For>
      <button type="button" class="nav-fav-add-group" onClick={() => addFavoriteGroup()}>{t("sidebar-favorites-new-group")}</button>
    </div>
  );
}
