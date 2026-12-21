import type { JSX } from "solid-js";
import { t } from "../i18n";
import { flattenOutline, setFlattenOutline } from "../flattenOutlineSetting";
import { ToolbarActionIcon } from "./ToolbarActionIcon";

/** The toolbar's flatten-outline toggle. Its chrome looks the same whether the
 *  outline is flat or not (aria-pressed carries the state); placement (display)
 *  stays with the toolbar layout on the app container. */
export function ToolbarFlattenButton(props: { style?: JSX.CSSProperties }) {
  return <button class="icon-btn topbar-optional-action" data-toolbar-action="flatten"
    style={props.style} aria-pressed={flattenOutline()}
    title={t("settings-ui-flatten-outline")} onClick={() => setFlattenOutline(!flattenOutline())}>
    <ToolbarActionIcon id="flatten" />
  </button>;
}
