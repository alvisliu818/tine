import { For, Show, createMemo, createSignal, onCleanup, onMount, untrack, type JSX } from "solid-js";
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

interface SubtreeBlock {
  id: string;
  depth: number;
  original: string;
}

function visibleText(id: string): string {
  const node = docNode(id);
  return node ? splitProps(node.raw, BUILTIN_HIDE, formatForBlock(id)).visible : "";
}

/** Preorder flattening of a block and every descendant, including folded ones.
 *  Blank descendant rows are omitted from the editor/diff but their children
 *  still appear at their tree depth. */
function collectSubtree(rootId: string): SubtreeBlock[] {
  const out: SubtreeBlock[] = [];
  const visit = (id: string, depth: number) => {
    const node = docNode(id);
    if (!node) return;
    const visible = visibleText(id);
    const included = depth === 0 || visible.trim() !== "";
    if (included) out.push({ id, depth, original: visible });
    const childDepth = included ? depth + 1 : depth;
    for (const child of node.children) visit(child, childDepth);
  };
  visit(rootId, 0);
  return out;
}

function draftMap(rows: readonly SubtreeBlock[]): Record<string, string> {
  return Object.fromEntries(rows.map((row) => [row.id, row.original]));
}

/** Indented outline form of a side's draft, used for the line diff. */
function outlineText(rows: readonly SubtreeBlock[], drafts: Record<string, string>): string {
  const lines: string[] = [];
  for (const row of rows) {
    const indent = "\t".repeat(row.depth);
    const text = drafts[row.id] ?? row.original;
    text.split("\n").forEach((line, index) => {
      lines.push(`${indent}${index === 0 ? "- " : "  "}${line}`);
    });
  }
  return lines.join("\n");
}

/** Side-by-side editor for two blocks and their descendants, with a live line
 *  diff underneath. Every visible block in either subtree is editable when its
 *  page allows it; saving writes through setRaw as one undo unit covering all
 *  changed pages. */
export function BlockCompareDialog(): JSX.Element {
  return <Show when={blockCompareTarget()} keyed>{(pair) => <Dialog pair={pair} />}</Show>;
}

function Dialog(props: { pair: BlockComparePair }): JSX.Element {
  const leftRows = untrack(() => collectSubtree(props.pair.left));
  const rightRows = untrack(() => collectSubtree(props.pair.right));
  const [leftDrafts, setLeftDrafts] = createSignal(draftMap(leftRows));
  const [rightDrafts, setRightDrafts] = createSignal(draftMap(rightRows));
  const [onlyChanges, setOnlyChanges] = createSignal(false);
  let root: HTMLDivElement | undefined;

  const leftNode = () => docNode(props.pair.left);
  const rightNode = () => docNode(props.pair.right);
  const leftDirty = () => leftRows.some((row) => leftDrafts()[row.id] !== row.original);
  const rightDirty = () => rightRows.some((row) => rightDrafts()[row.id] !== row.original);
  const anyDirty = () => leftDirty() || rightDirty();

  const pendingChanges = () => {
    const changes: { id: string; page: string; original: string; draft: string }[] = [];
    for (const [rows, drafts] of [[leftRows, leftDrafts()], [rightRows, rightDrafts()]] as const) {
      for (const row of rows) {
        const draft = drafts[row.id];
        if (draft === undefined || draft === row.original || !blockWritable(row.id)) continue;
        const node = docNode(row.id);
        if (node) changes.push({ id: row.id, page: node.page, original: row.original, draft });
      }
    }
    return changes;
  };
  const canSave = () => !!leftNode() && !!rightNode() && pendingChanges().length > 0;

  const leftOutline = createMemo(() => outlineText(leftRows, leftDrafts()));
  const rightOutline = createMemo(() => outlineText(rightRows, rightDrafts()));
  const diff = createMemo(() => diffLines(leftOutline(), rightOutline()));
  const diffRows = () => onlyChanges()
    ? diff().rows.filter((row) => row.kind !== "same")
    : diff().rows;

  const reset = () => {
    setLeftDrafts(draftMap(leftRows));
    setRightDrafts(draftMap(rightRows));
  };

  const structureUnchanged = (rootId: string, rows: readonly SubtreeBlock[]): boolean => {
    const current = collectSubtree(rootId);
    if (current.length !== rows.length) return false;
    return current.every((row, index) => {
      const original = rows[index]!;
      return row.id === original.id && row.depth === original.depth && row.original === original.original;
    });
  };

  const save = () => {
    if (blockCompareTarget() !== props.pair) return refuseStaleWrite(t("block-compare-title"));
    if (!canSave()) return;
    if (!structureUnchanged(props.pair.left, leftRows) || !structureUnchanged(props.pair.right, rightRows)) {
      pushToast(msg("block-compare-content-changed"), "warn");
      return;
    }
    const changes: { id: string; page: string; raw: string }[] = [];
    for (const item of pendingChanges()) {
      const node = docNode(item.id);
      if (!node) return;
      const format = formatForBlock(item.id);
      const current = splitProps(node.raw, BUILTIN_HIDE, format);
      if (current.visible !== item.original) {
        pushToast(msg("block-compare-content-changed"), "warn");
        return;
      }
      const raw = joinProps(item.draft, current.hidden, format, node.raw, BUILTIN_HIDE);
      if (raw !== node.raw) changes.push({ id: item.id, page: item.page, raw });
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
            rootId={props.pair.left}
            side="left"
            label={t("block-compare-left")}
            rows={leftRows}
            drafts={leftDrafts()}
            dirty={leftDirty()}
            setDraft={(id, value) => setLeftDrafts((current) => ({ ...current, [id]: value }))}
            onSave={save}
          />
          <ComparePanel
            rootId={props.pair.right}
            side="right"
            label={t("block-compare-right")}
            rows={rightRows}
            drafts={rightDrafts()}
            dirty={rightDirty()}
            setDraft={(id, value) => setRightDrafts((current) => ({ ...current, [id]: value }))}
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
  rootId: string;
  side: "left" | "right";
  label: string;
  rows: readonly SubtreeBlock[];
  drafts: Record<string, string>;
  dirty: boolean;
  setDraft: (id: string, value: string) => void;
  onSave: () => void;
}): JSX.Element {
  const node = () => docNode(props.rootId);
  const descendants = () => props.rows.filter((row) => row.depth > 0).length;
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
        <Show when={descendants() > 0}>
          <span class="block-compare-count">
            {t("block-compare-descendant-count", { count: descendants() })}
          </span>
        </Show>
        <Show when={props.dirty}>
          <span class="block-compare-dirty">{t("block-compare-modified")}</span>
        </Show>
      </div>
      <Show when={node() && !blockWritable(props.rootId)}>
        <p class="block-compare-readonly">{t("block-compare-readonly")}</p>
      </Show>
      <Show
        when={node()}
        fallback={<p class="block-compare-missing">{t("block-compare-missing")}</p>}
      >
        <div
          class="block-compare-subtree"
          data-block-compare-editor={props.side}
        >
          <For each={props.rows}>{(row, index) => (
            <SubtreeEditorRow
              row={row}
              index={index() + 1}
              side={props.side}
              label={props.label}
              text={props.drafts[row.id] ?? row.original}
              editable={() => blockWritable(row.id)}
              dirty={props.drafts[row.id] !== row.original}
              setText={(value) => props.setDraft(row.id, value)}
              onSave={props.onSave}
            />
          )}</For>
        </div>
      </Show>
    </section>
  );
}

function SubtreeEditorRow(props: {
  row: SubtreeBlock;
  index: number;
  side: "left" | "right";
  label: string;
  text: string;
  editable: () => boolean;
  dirty: boolean;
  setText: (value: string) => void;
  onSave: () => void;
}): JSX.Element {
  const lineCount = () => Math.max(1, props.text.split("\n").length);
  return (
    <div
      class="block-compare-block-row"
      classList={{ dirty: props.dirty, nested: props.row.depth > 0 }}
      style={{
        "padding-left": `${props.row.depth * 14}px`,
        "--compare-indent": `${props.row.depth * 14}px`,
      }}
      data-block-compare-block={props.row.id}
      data-block-compare-depth={props.row.depth}
    >
      <span class="block-compare-block-bullet" aria-hidden="true">•</span>
      <textarea
        class="block-compare-block-textarea"
        data-block-compare-block-editor={props.row.id}
        aria-label={t("block-compare-block-editor", { index: props.index })}
        title={`${props.label} · ${t("block-compare-block-editor", { index: props.index })}`}
        spellcheck={false}
        rows={Math.min(lineCount(), 20)}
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
    </div>
  );
}