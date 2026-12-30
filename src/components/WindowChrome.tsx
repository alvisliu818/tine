import { t } from "../i18n";
import { createSignal, For, Show, type JSX } from "solid-js";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { reportUiFailure } from "../uiFailure";
import { isMobilePlatform } from "../nativeChrome";

// Frameless-window chrome. Native decorations are off (so the toolbar doubles as
// the title bar and we save a row), which means we must supply what the window
// manager normally would: minimize / maximize / close buttons, and — because
// KWin gives an undecorated window no resize border — our own edge/corner grips.
// Window dragging itself is handled by `data-tauri-drag-region` on the toolbar.

// `ResizeDirection` from the API is a string-union *type*, not a runtime value,
// so we just use the literals.
export type Dir = "North" | "South" | "East" | "West" | "NorthEast" | "NorthWest" | "SouthEast" | "SouthWest";

// Shared maximize state: the maximize button swaps its glyph, and the resize
// grips hide while maximized (a maximized window can't be edge-resized, and the
// grips would otherwise sit on top of the content's scrollbar at the edge).
const [maximized, setMaximized] = createSignal(false);
export { maximized };

/** Desktop: track maximized state with one native read per resize. Call once
 * in Tauri; mobile is a no-op because its OS owns the window. Returns a cleanup.
 * A failed desktop read keeps the last state and shows a fixed toast. */
export function installWindowChrome(): () => void {
  if (isMobilePlatform) return () => {};
  const w = getCurrentWindow();
  const sync = () => void w.isMaximized().then(setMaximized).catch((error) => reportUiFailure("window-state", error));
  sync();
  let un = () => {};
  let closed = false;
  // A listener that registers after cleanup is released at once, so a late
  // registration never outlives the installer (I-20/I-21).
  void w.onResized(sync).then((u) => { if (closed) u(); else un = u; })
    .catch((error) => reportUiFailure("window-state", error));
  return () => { closed = true; un(); un = () => {}; };
}

/** Run one native window action; a rejected request is reported, never lost. */
function windowAction(request: () => Promise<unknown>): void {
  void request().catch((error) => reportUiFailure("window-action", error));
}

export type WindowControlAction = "minimize" | "maximize" | "close";

/** Run a window control from the toolbar menu as well as the titlebar cluster. */
export function runWindowControl(action: WindowControlAction): void {
  const w = getCurrentWindow();
  if (action === "minimize") windowAction(() => w.minimize());
  else if (action === "maximize") windowAction(() => w.toggleMaximize());
  else windowAction(() => w.close());
}

/** Minimize / maximize-restore / close buttons with caller-supplied actions.
 *  Shared by the main toolbar and frameless floating windows, whose buttons live
 *  in another native window and therefore cannot use `getCurrentWindow()`. */
export function WindowControlButtons(props: {
  actionStyle?: (action: WindowControlAction) => JSX.CSSProperties;
  maximized: () => boolean;
  onMinimize: () => void;
  onMaximize: () => void;
  onClose: () => void;
}): JSX.Element {
  const action = (id: WindowControlAction): JSX.CSSProperties | undefined => props.actionStyle?.(id);
  return (
    <div class="win-controls">
      <button class="win-btn" style={action("minimize")} data-toolbar-action={props.actionStyle ? "minimize" : undefined}
        title={t("window-chrome-minimize")} onClick={props.onMinimize}>
        <svg viewBox="0 0 12 12" width="11" height="11">
          <line x1="2.5" y1="6" x2="9.5" y2="6" stroke="currentColor" stroke-width="1.1" />
        </svg>
      </button>
      <button
        class="win-btn"
        style={action("maximize")} data-toolbar-action={props.actionStyle ? "maximize" : undefined}
        title={props.maximized() ? t("window-chrome-restore") : t("window-chrome-maximize")}
        onClick={props.onMaximize}
      >
        <Show
          when={props.maximized()}
          fallback={
            <svg viewBox="0 0 12 12" width="11" height="11">
              <rect x="2.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.1" />
            </svg>
          }
        >
          <svg viewBox="0 0 12 12" width="11" height="11">
            <rect x="2.5" y="3.5" width="6" height="6" fill="none" stroke="currentColor" stroke-width="1.1" />
            <path d="M4.5 3.5 V2.5 H9.5 V7.5 H8.5" fill="none" stroke="currentColor" stroke-width="1.1" />
          </svg>
        </Show>
      </button>
      <button class="win-btn win-close" style={action("close")} data-toolbar-action={props.actionStyle ? "close" : undefined}
        title={t("window-chrome-close")} onClick={props.onClose}>
        <svg viewBox="0 0 12 12" width="11" height="11">
          <path d="M3 3 L9 9 M9 3 L3 9" stroke="currentColor" stroke-width="1.1" />
        </svg>
      </button>
    </div>
  );
}

/** Minimize / maximize-restore / close cluster for the far right of the main toolbar. */
export function WindowControls(props: { actionStyle?: (action: WindowControlAction) => JSX.CSSProperties } = {}): JSX.Element {
  const w = getCurrentWindow();
  return (
    <WindowControlButtons
      actionStyle={props.actionStyle}
      maximized={maximized}
      onMinimize={() => windowAction(() => w.minimize())}
      onMaximize={() => windowAction(() => w.toggleMaximize())}
      onClose={() => windowAction(() => w.close())}
    />
  );
}

const GRIPS: { dir: Dir; cls: string }[] = [
  { dir: "North", cls: "grip-n" },
  { dir: "South", cls: "grip-s" },
  { dir: "East", cls: "grip-e" },
  { dir: "West", cls: "grip-w" },
  { dir: "NorthWest", cls: "grip-nw" },
  { dir: "NorthEast", cls: "grip-ne" },
  { dir: "SouthWest", cls: "grip-sw" },
  { dir: "SouthEast", cls: "grip-se" },
];

/** Thin invisible edge/corner strips that start a window resize on drag.
 *  `ResizeGripStrips` takes the native resize action, so frameless floating
 *  windows (rendered from another native window) can share the same strips. */
export function ResizeGripStrips(props: { onStartResize: (dir: Dir) => void }): JSX.Element {
  return (
    <For each={GRIPS}>
      {(g) => (
        <div
          class={`resize-grip ${g.cls}`}
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            props.onStartResize(g.dir);
          }}
        />
      )}
    </For>
  );
}

/** Main-window resize grips: run the native resize on this webview's window. */
export function ResizeGrips(): JSX.Element {
  const w = getCurrentWindow();
  return <ResizeGripStrips onStartResize={(dir) => windowAction(() => w.startResizeDragging(dir))} />;
}
