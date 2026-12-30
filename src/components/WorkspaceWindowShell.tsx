import { t } from "../i18n";
import { Show, createEffect, createSignal, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { PaneEdgeHighlights, PaneSelectHint, PaneTree } from "../App";
import { TabBar } from "./TabBar";
import { FailureBoundary } from "./FailureBoundary";
import { WindowOverlays } from "./WindowOverlays";
import { ResizeGripStrips, WindowControlButtons } from "./WindowChrome";
import { osDrawsWindowControls } from "../nativeChrome";
import {
  firstPaneId,
  focusedRouterOf,
  layoutHasMultiplePanes,
  layoutRoot,
  paneRouter,
  visibleLayoutNode,
} from "../panes";
import { routeTitle } from "../router";
import { dimInactiveBlocks, documentMode, openSwitcher, wideMode } from "../ui";
import { WindowContext, windowById } from "../windowRealm";
import { flatLevelNumbers, flatOutlineArrows, flatOutlineBullets, flattenOutline, setFlattenOutline } from "../flattenOutlineSetting";
import { collapseToggleHoverLeft } from "../collapseToggleSetting";
import { imageMaxWidthEditor } from "../imageWidthSetting";
import {
  isFloatingWorkspaceWindow,
  minimizeWorkspaceWindow,
  requestCloseWorkspaceWindow,
  resizeWorkspaceWindow,
  startWorkspaceWindowDrag,
  toggleWorkspaceWindowMaximize,
  toggleWorkspaceWindowPinned,
  workspaceWindowMaximized,
  workspaceWindowPinned,
} from "../workspaceWindows";
import { ToolbarFlattenButton } from "./ToolbarFlattenButton";
import { TopbarOverflowMenu } from "./TopbarOverflowMenu";
import { toolbarButtonsInMenu } from "../toolbarMenuSetting";

/**
 * A workspace window's whole UI (OG-MULTIWINDOW): its own pane tree with tabs,
 * back/forward on its focused pane, and the app overlays while the user is in
 * it. There is no left sidebar and no right sidebar in a workspace window.
 *
 * Floating windows (block/tab viewer) share this implementation: the same pane
 * tree and overlays, with a compact title bar carrying the always-on-top pin
 * instead of the tab strip. Every native floating surface goes through here.
 */
export function WorkspaceWindowShell(props: { windowId: string }): JSX.Element {
  const id = props.windowId;
  const floating = () => isFloatingWorkspaceWindow(id);
  const router = () => focusedRouterOf(id);
  const title = () => routeTitle(router().route());
  const [topbarMenuPoint, setTopbarMenuPoint] = createSignal<{ x: number; y: number } | null>(null);
  const onFloatingTitlebarMouseDown = (event: MouseEvent) => {
    if (!floating() || event.button !== 0) return;
    const target = event.target as Element | null;
    if (target?.closest(".topbar-overflow-menu, button, input, textarea, select, a")) return;
    event.preventDefault();
    if (event.detail === 2) {
      void toggleWorkspaceWindowMaximize(id);
      return;
    }
    startWorkspaceWindowDrag(id);
  };
  createEffect(() => {
    if (!toolbarButtonsInMenu()) setTopbarMenuPoint(null);
  });
  createEffect(() => {
    const win = windowById(id);
    if (win) win.document.title = `${title()} — Tine`;
  });
  return (
    <WindowContext.Provider value={id}>
      <div
        class="app-container workspace-window"
        classList={{
          "floating-window": floating(),
          "sidebar-collapsed": true,
          "wide-mode": wideMode(),
          "document-mode": documentMode(),
          "dim-mode": dimInactiveBlocks(),
        }}
        data-workspace-window={id}
        data-floating-window={floating() ? id : undefined}
        data-flatten-outline={flattenOutline() ? "true" : "false"}
        data-flatten-level-numbers={flatLevelNumbers() ? "true" : "false"}
        data-flatten-arrows={flatOutlineArrows() ? "true" : "false"}
        data-flatten-bullets={flatOutlineBullets() ? "true" : "false"}
        data-image-max-width-editor={imageMaxWidthEditor() ? "true" : "false"}
        data-collapse-toggle-hover-left={collapseToggleHoverLeft() ? "true" : "false"}
      >
        <div class="main-container">
          <header
            class="topbar"
            classList={{ "workspace-window-topbar": !floating(), "floating-window-topbar": floating() }}
            onMouseDown={onFloatingTitlebarMouseDown}
            onContextMenu={(event) => {
              if (!toolbarButtonsInMenu()) return;
              if ((event.target as Element | null)?.closest(".topbar-overflow-menu")) return;
              event.preventDefault();
              setTopbarMenuPoint({ x: event.clientX, y: event.clientY });
            }}
          >
            <Show
              when={floating()}
              fallback={
                <>
                  <Show when={!toolbarButtonsInMenu()}>
                  <div class="topbar-left">
                    <button class="icon-btn" title={t("workspace-window-shell-search-ctrl-k")} aria-label={t("workspace-window-shell-search")} data-search-trigger data-pane-focus-neutral onClick={() => openSwitcher()}>
                      <svg viewBox="0 0 24 24" class="nav-icon">
                        <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="1.7" />
                        <line x1="16.5" y1="16.5" x2="21" y2="21" stroke="currentColor" stroke-width="1.7" />
                      </svg>
                    </button>
                    <button class="icon-btn topbar-navigation-action" title={t("workspace-window-shell-go-back")} data-pane-focus-neutral disabled={!router().canGoBack()} onClick={() => router().goBack()}>
                      <svg viewBox="0 0 24 24" class="nav-icon">
                        <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
                      </svg>
                    </button>
                    <button class="icon-btn topbar-navigation-action" title={t("workspace-window-shell-go-forward")} data-pane-focus-neutral disabled={!router().canGoForward()} onClick={() => router().goForward()}>
                      <svg viewBox="0 0 24 24" class="nav-icon">
                        <path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
                      </svg>
                    </button>
                  </div>
                  </Show>
                  <Show when={!layoutHasMultiplePanes(layoutRoot(id))} fallback={<div class="topbar-spacer" />}>
                    {/* Keyed on the sole pane's id: TabBar freezes its router at mount. */}
                    <Show when={firstPaneId(layoutRoot(id))} keyed>
                      {(soloId) => <FailureBoundary region="The tabs"><TabBar router={paneRouter(soloId)} /></FailureBoundary>}
                    </Show>
                  </Show>
                </>
              }
            >
              <div class="floating-window-title">{title()}</div>
              <Show when={!toolbarButtonsInMenu()}>
                <div class="floating-window-actions">
                  <ToolbarFlattenButton />
                  <button
                    type="button"
                    class="icon-btn floating-window-pin"
                    data-floating-pin
                    aria-pressed={workspaceWindowPinned(id)}
                    aria-label={workspaceWindowPinned(id) ? t("floating-window-unpin") : t("floating-window-pin")}
                    title={workspaceWindowPinned(id) ? t("floating-window-unpin") : t("floating-window-pin")}
                    onClick={() => toggleWorkspaceWindowPinned(id)}
                  >
                    <svg viewBox="0 0 24 24" class="nav-icon">
                      <path d="M9 3h6l-1 6 4 3v2H6v-2l4-3-1-6z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" />
                      <path d="M12 14v7" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
                    </svg>
                  </button>
                  {/* Frameless floating windows draw the system buttons in this
                      same bar (main-window chrome); the native-frame setting and
                      macOS keep the OS-drawn controls instead. */}
                  <Show when={!osDrawsWindowControls()}>
                    <span class="topbar-sep floating-window-separator" aria-hidden="true" />
                    <FailureBoundary region="Window controls">
                      <WindowControlButtons
                        maximized={() => workspaceWindowMaximized(id)}
                        onMinimize={() => minimizeWorkspaceWindow(id)}
                        onMaximize={() => void toggleWorkspaceWindowMaximize(id)}
                        onClose={() => requestCloseWorkspaceWindow(id)}
                      />
                    </FailureBoundary>
                  </Show>
                </div>
              </Show>
            </Show>
            <Show when={toolbarButtonsInMenu()}>
              <FailureBoundary region="The toolbar menu">
                <TopbarOverflowMenu
                  actions={floating() ? ["flatten"] : ["search", "back", "forward"]}
                  openRequest={topbarMenuPoint()}
                  fixedNavigation={false}
                  onSearch={() => openSwitcher()}
                  onToggleFlatten={() => setFlattenOutline(!flattenOutline())}
                  onBack={() => router().goBack()}
                  onForward={() => router().goForward()}
                  canGoBack={() => router().canGoBack()}
                  canGoForward={() => router().canGoForward()}
                  extraRows={floating() ? [
                    {
                      id: "pin",
                      label: () => workspaceWindowPinned(id) ? t("floating-window-unpin") : t("floating-window-pin"),
                      pressed: () => workspaceWindowPinned(id),
                      onSelect: () => toggleWorkspaceWindowPinned(id),
                    },
                    ...(osDrawsWindowControls() ? [] : [
                      {
                        id: "minimize",
                        label: () => t("window-chrome-minimize"),
                        onSelect: () => minimizeWorkspaceWindow(id),
                      },
                      {
                        id: "maximize",
                        label: () => workspaceWindowMaximized(id) ? t("window-chrome-restore") : t("window-chrome-maximize"),
                        onSelect: () => void toggleWorkspaceWindowMaximize(id),
                      },
                      {
                        id: "close",
                        label: () => t("window-chrome-close"),
                        onSelect: () => requestCloseWorkspaceWindow(id),
                      },
                    ]),
                  ] : undefined}
                />
              </FailureBoundary>
            </Show>
          </header>
          <div class="content-row">
            <div class="drawer-workspace">
              <PaneEdgeHighlights />
              <PaneSelectHint />
              <PaneTree node={visibleLayoutNode(id)} path={[]} />
            </div>
          </div>
        </div>
        <WindowOverlays windowId={id} />
        <Show when={floating() && !osDrawsWindowControls() && !workspaceWindowMaximized(id)}>
          <FailureBoundary region="Window resize grips">
            <ResizeGripStrips onStartResize={(dir) => resizeWorkspaceWindow(id, dir)} />
          </FailureBoundary>
        </Show>
      </div>
    </WindowContext.Provider>
  );
}

/** The renderer src/workspaceWindows.ts installs (via main.tsx). */
export function renderWorkspaceWindowShell(windowId: string, mount: HTMLElement): () => void {
  return render(() => <WorkspaceWindowShell windowId={windowId} />, mount);
}
