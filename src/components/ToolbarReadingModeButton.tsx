import type { JSX } from "solid-js";
import { t } from "../i18n";
import { mobileReadingMode, setMobileReadingMode } from "../mobileReadingMode";
import { blurFocusedEditor } from "../editorCommandBridge";

/** Shared by the toolbar button and its row in the "…" menu. */
export function toggleMobileReadingMode(): void {
  const next = !mobileReadingMode();
  if (next) blurFocusedEditor();
  setMobileReadingMode(next);
}

/** Mobile toolbar reading-mode toggle. On keeps the ordinary toolbar icon
 *  colour; off (editing allowed) turns the icon red. */
export function ToolbarReadingModeButton(props: { style?: JSX.CSSProperties }) {
  const label = () => t(mobileReadingMode() ? "mobile-reading-mode-on-hint" : "mobile-reading-mode-off-hint");
  return <button
    type="button"
    class="icon-btn topbar-reading-mode"
    classList={{ "reading-mode-off": !mobileReadingMode() }}
    style={props.style}
    aria-pressed={mobileReadingMode()}
    title={label()}
    aria-label={label()}
    data-reading-mode-toggle=""
    data-toolbar-action={props.style ? "reading-mode" : undefined}
    onClick={toggleMobileReadingMode}
  >
    <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 6c-2-1.5-4.5-2-7-2v13c2.5 0 5 .5 7 2 2-1.5 4.5-2 7-2V4c-2.5 0-5 .5-7 2z" />
      <path d="M12 6v13" />
    </svg>
  </button>;
}