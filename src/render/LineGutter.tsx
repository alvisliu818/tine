import { For, Show, type JSX } from "solid-js";

/** Code card inset shared by reading and editing. O(1) from the displayed line count. */
export function codeGutterStyle(lineCount: number): JSX.CSSProperties {
  return { "--code-line-digits": String(String(lineCount).length) };
}

export interface CodeGutterFold {
  end: number;
  collapsed: boolean;
}

/** Calculator/code line gutter. Code mirrors line heights, including soft wraps,
 * without measuring layout; numbers stay on the first visual row of each line.
 * A code card renders its gutter inside its `code` element, so the mirror inherits
 * whatever text layout styles the code (Tine's wrap setting, a theme, custom.css,
 * live or not) and cannot break a line elsewhere (GH #970).
 * O(lines of the displayed payload); callers supply already-parsed content.
 *
 * Foldable reading-view code cards pass `visible` (actual 0-based line indices,
 * skipping folded lines) and `folds`, which adds a code-fold disclosure button
 * beside each foldable line.
 */
export function LineGutter(props: {
  lines: string[];
  code?: boolean;
  visible?: readonly number[];
  folds?: ReadonlyMap<number, CodeGutterFold>;
  onToggleFold?: (start: number) => void;
  foldTitle?: (start: number, end: number, collapsed: boolean) => string;
}): JSX.Element {
  const visible = () => props.visible ?? props.lines.map((_, i) => i);
  const foldAt = (idx: number) => props.code ? props.folds?.get(idx) : undefined;
  const foldLabel = (idx: number, fold: CodeGutterFold) =>
    props.foldTitle?.(idx, fold.end, fold.collapsed) ?? "";
  const hasFolds = () => !!props.code && !!props.folds && props.folds.size > 0;

  return <div class="calc-gutter" classList={{ "code-gutter": props.code }} aria-hidden={hasFolds() ? undefined : "true"}>
    <For each={visible()}>{(idx) => {
      const fold = () => foldAt(idx);
      return <div class="gutter-row"><span class="calc-lineno" aria-hidden="true">{idx + 1}</span><Show when={props.code}><span class="gutter-mirror" aria-hidden="true">{(props.lines[idx] || "\u00a0")}{(fold()?.collapsed ?? false) && <span class="code-fold-mirror-badge" />}</span></Show><Show when={fold()}>{(info) => (
        <button type="button" class="code-fold-toggle" data-fold-start={idx} aria-expanded={info().collapsed ? "false" : "true"} aria-label={foldLabel(idx, info())} title={foldLabel(idx, info())} onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); props.onToggleFold?.(idx); }}><svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M5.5 3.5 10 8l-4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg></button>
      )}</Show></div>;
    }}</For>
  </div>;
}
