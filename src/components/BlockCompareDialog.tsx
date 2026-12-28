import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { batch } from "solid-js";
import { blockCompareTarget, closeBlockCompare, type BlockComparePair } from "../blockCompareState";
import { refuseStaleWrite } from "../binding";
import { blockWritable, formatForBlock, node as docNode, setRaw, withUndoUnit } from "../document";
import { BUILTIN_HIDE, joinProps, splitProps } from "../editor/properties";
import { diffLines } from "../gitHistoryDiff";
import { msg, t } from "../i18n";
import { pushToast } from "../toasts";
import { registerTransientLayer } from "../transientLayers";
import { DialogActions } from "./DialogActions";
import "./BlockCompareDialog.css";

function visibleText(id: string): string {
  const node = docNode(id);
  return node ? splitProps(node.raw, BUILTIN_HIDE, formatForBlock(id)).visible : "";
}

/** Side-by-side editor for two blocks, with a live line diff underneath. Both
 *  blocks are editable when their pages allow it; saving writes through the
 *  document module's ordinary setRaw door as one undo unit per changed page set. */
export function BlockCompareDialog(): JSX.Element {
  return <Show when={blockCompareTarget()} keyed>{(pair) => <Dialog pair={pair} />}</Show>;
}

function Dialog(props: { pair: BlockComparePair }): JSX.Element {
  const leftOriginal = visibleText(props.pair.left);
  const rightOriginal = visibleText(props.pair.right);
  const [leftText, setLeftText] = createSignal(leftOriginal);
  const [rightText, setRightText] = createSignal(rightOriginal);
  const [onlyChanges, setOnlyChanges] = createSignal(false);
  let root: HTMLDivElement | undefined;

  const leftNode = () => docNode(props.pair.left);
  const rightNode = () => docNode(props.pair.right);
  const leftEditable = () => !!leftNode() && blockWritable(props.pair.left);
  const rightEditable = () => !!rightNode() && blockWritable(props.pair.right);
  const leftDirty = () => !!leftNode() && leftText() !== leftOriginal;
  const rightDirty = () => !!rightNode() && rightText() !== rightOriginal;
  const anyDirty = () => leftDirty() || rightDirty();
  const canSave = () => !!leftNode() && !!rightNode()
    && ((leftDirty() && leftEditable()) || (rightDirty() && rightEditable()));

  const diff = createMemo(() => diffLines(leftText(), rightText()));
  const diffRows = () => onlyChanges()
    ? diff().rows.filter((row) => row.kind !== "same")
    : diff().rows;

  const reset = () => {
    setLeftText(leftOriginal);
    setRightText(rightOriginal);
  };

  const save = () => {
    if (blockCompareTarget() !== props.pair) return refuseStaleWrite(t("block-compare-title"));
    if (!canSave()) return;
    const changes: { id: string; page: string; raw: string }[] = [];
    for (const item of [
      { id: props.pair.left, draft: leftText(), original: leftOriginal, writable: leftEditable() },
      { id: props.pair.right, draft: rightText(), original: rightOriginal, writable: rightEditable() },
    ]) {
      if (!item.writable || item.draft === item.original) continue;
      const node = docNode(item.id);
      if (!node) return;
      const format = formatForBlock(item.id);
      const current = splitProps(node.raw, BUILTIN_HIDE, format);
      if (current.visible !== item.original) {
        pushToast(msg("block-compare-content-changed"), "warn");
        return;
      }
      const raw = joinProps(item.draft, current.hidden, format, node.raw, BUILTIN_HIDE);
      if (raw !== node.raw) changes.push({ id: item.id, page: node.page, raw });
    }
    if (!changes.length) {
      closeBlockCompare();
      return;
    }
    const pages = [...new Set(changes.map((change) => change.page))];
    batch(() => {
      withUndoUnit("compare-edit-blocks", pages, () => {
        for (const change of changes) setRaw(change.id, change.raw);
      });
    });
    pushToast(msg("block-compare-saved"), "success");
    closeBlockCompare();
  };

  onMount(() => {
    onCleanup(registerTransientLayer({
      id: "block-compare",
      root: () => root ?? null,
      dismiss: () => { closeBlockCompare(); return true; },
    }));
  });

  return (
    <div class="modal-overlay graph-name-overlay" onClick={closeBlockCompare}>
      <div
        ref={root}
        class="export-modal block-compare"
        role="dialog"
        aria-modal="true"
        aria-label={t("block-compare-title")}
        data-block-compare-dialog
        onClick={(event) => event.stopPropagation()}
      >
        <div class="export-head block-compare-head">
          <span class="block-compare-heading">{t("block-compare-title")}</span>
          <button
            type="button"
            class="similar-overview-close"
            aria-label={t("block-compare-close")}
            onClick={closeBlockCompare}
          >×</button>
        </div>

        <div class="block-compare-panels">
          <ComparePanel
            id={props.pair.left}
            side="left"
            label={t("block-compare-left")}
            text={leftText()}
            editable={leftEditable}
            dirty={leftDirty()}
            setText={setLeftText}
            onSave={save}
          />
          <ComparePanel
            id={props.pair.right}
            side="right"
            label={t("block-compare-right")}
            text={rightText()}
            editable={rightEditable}
            dirty={rightDirty()}
            setText={setRightText}
            onSave={save}
          />
        </div>

        <section class="block-compare-diff" aria-label={t("block-compare-diff")}>
          <div class="block-compare-diff-head">
            <span class="block-compare-stats" aria-label={t("block-compare-stats", {
              added: diff().added,
              removed: diff().removed,
            })}>
              <span class="added">+{diff().added}</span>
              <span class="removed">-{diff().removed}</span>
            </span>
            <Show when={diff().added + diff().removed > 0}>
              <button
                type="button"
                class="block-compare-only"
                classList={{ active: onlyChanges() }}
                aria-pressed={onlyChanges()}
                onClick={() => setOnlyChanges((value) => !value)}
              >{t("block-compare-only-changes")}</button>
            </Show>
          </div>
          <Show
            when={diff().added + diff().removed > 0}
            fallback={<p class="block-compare-same">{t("block-compare-same")}</p>}
          >
            <div class="block-compare-diff-scroll" role="region" aria-label={t("block-compare-diff")}>
              <table class="block-compare-diff-table">
                <tbody>
                  <For each={diffRows()}>{(row) => (
                    <tr class={`block-compare-diff-row ${row.kind}`} data-diff-kind={row.kind}>
                      <td class="block-compare-line-no">{row.oldLine ?? ""}</td>
                      <td class="block-compare-line-no">{row.newLine ?? ""}</td>
                      <td class="block-compare-mark">{row.kind === "added" ? "+" : row.kind === "removed" ? "-" : " "}</td>
                      <td class="block-compare-line-text">{row.text || "\u00a0"}</td>
                    </tr>
                  )}</For>
                </tbody>
              </table>
            </div>
          </Show>
        </section>

        <DialogActions
          aux={(
            <Show when={anyDirty()}>
              <button type="button" class="export-btn-secondary" onClick={reset}>
                {t("block-compare-reset")}
              </button>
            </Show>
          )}
          cancel={<button type="button" class="export-btn-secondary" onClick={closeBlockCompare}>{t("block-compare-cancel")}</button>}
          primary={(
            <button type="button" class="export-btn-primary" disabled={!canSave()} onClick={save}>
              {t("block-compare-save")}
            </button>
          )}
        />
      </div>
    </div>
  );
}

function ComparePanel(props: {
  id: string;
  side: "left" | "right";
  label: string;
  text: string;
  editable: () => boolean;
  dirty: boolean;
  setText: (value: string) => void;
  onSave: () => void;
}): JSX.Element {
  const node = () => docNode(props.id);
  return (
    <section
      class="block-compare-panel"
      data-block-compare-side={props.side}
      aria-label={props.label}
    >
      <div class="block-compare-panel-head">
        <span class="block-compare-side-label">{props.label}</span>
        <Show when={node()}>
          {(present) => <span class="block-compare-page">{present().page}</span>}
        </Show>
        <Show when={props.dirty}>
          <span class="block-compare-dirty">{t("block-compare-modified")}</span>
        </Show>
      </div>
      <Show
        when={node()}
        fallback={<p class="block-compare-missing">{t("block-compare-missing")}</p>}
      >
        <textarea
          class="block-compare-textarea"
          data-block-compare-editor={props.side}
          aria-label={props.label}
          spellcheck={false}
          readOnly={!props.editable()}
          value={props.text}
          onInput={(event) => props.setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              props.onSave();
            }
          }}
        />
        <Show when={!props.editable()}>
          <p class="block-compare-readonly">{t("block-compare-readonly")}</p>
        </Show>
      </Show>
    </section>
  );
}