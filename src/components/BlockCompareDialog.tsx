import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack, type JSX } from "solid-js";
import { batch } from "solid-js";
import { createStore } from "solid-js/store";
import { blockCompareTarget, closeBlockCompare, type BlockComparePair } from "../blockCompareState";
import { refuseStaleWrite } from "../binding";
import { blockWritable, formatForBlock, node as docNode, setRaw, withUndoUnit } from "../document";
import { BUILTIN_HIDE, joinProps, splitProps } from "../editor/properties";
import { diffLineCounts } from "../gitHistoryDiff";
import { msg, t } from "../i18n";
import { openInNewTab, type BlockCompareRoute, type PaneRouter } from "../router";
import { compareSignature } from "../similarCompare";
import { pushToast } from "../toasts";
import { registerTransientLayer } from "../transientLayers";
import { isFloatingWorkspaceWindow, openRouteInFloatingWindow, workspaceWindowsSupported } from "../workspaceWindows";
import { useWindowId } from "../windowRealm";
import { DialogActions } from "./DialogActions";
import "./BlockCompareDialog.css";

interface SubtreeBlock {
  id: string;
  depth: number;
  original: string;
}

type RowChange = "same" | "changed" | "removed" | "added";

interface AlignedRow {
  key: string;
  left?: SubtreeBlock;
  right?: SubtreeBlock;
}

type SurfaceMode = "modal" | "tab" | "window";

/** Render huge block subtrees in chunks so both editors stay responsive. */
const BLOCK_COMPARE_PAGE_SIZE = 100;
const BLOCK_COMPARE_PAGE_STEP = 200;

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
  const drafts: Record<string, string> = {};
  for (const row of rows) drafts[row.id] = row.original;
  return drafts;
}

/** Indented outline form of a side's draft, used for the line-diff stats.
 *  Unchanged rows reuse their cached formatted block while editing one row. */
function outlineText(
  rows: readonly SubtreeBlock[],
  drafts: Record<string, string>,
  cache?: Map<string, { text: string; part: string }>,
): string {
  const parts: string[] = [];
  for (const row of rows) {
    const text = drafts[row.id] ?? row.original;
    const cached = cache?.get(row.id);
    if (cached && cached.text === text) {
      parts.push(cached.part);
      continue;
    }
    const indent = "\t".repeat(row.depth);
    const part = text
      .split("\n")
      .map((line, index) => `${indent}${index === 0 ? "- " : "  "}${line}`)
      .join("\n");
    cache?.set(row.id, { text, part });
    parts.push(part);
  }
  return parts.join("\n");
}

const MAX_ALIGN_CELLS = 4_000_000;

/** Align two flattened subtrees by depth + normalized text. Equal prefix and
 *  suffix bypass the LCS table; a changed hunk pairs removals and additions in
 *  order so both split panels keep corresponding rows aligned. */
function alignSubtreeRows(left: readonly SubtreeBlock[], right: readonly SubtreeBlock[]): AlignedRow[] {
  const sig = (row: SubtreeBlock) => `${row.depth}\u0000${compareSignature(row.original)}`;
  const sigLeft = left.map(sig);
  const sigRight = right.map(sig);
  const rows: AlignedRow[] = [];
  let serial = 0;
  const pushSame = (l: SubtreeBlock, r: SubtreeBlock) => {
    rows.push({ key: `s${serial++}`, left: l, right: r });
  };
  const pushHunk = (removed: SubtreeBlock[], added: SubtreeBlock[]) => {
    const paired = Math.min(removed.length, added.length);
    for (let i = 0; i < paired; i++) {
      rows.push({ key: `c${serial++}`, left: removed[i]!, right: added[i]! });
    }
    for (let i = paired; i < removed.length; i++) rows.push({ key: `l${serial++}`, left: removed[i]! });
    for (let i = paired; i < added.length; i++) rows.push({ key: `r${serial++}`, right: added[i]! });
  };

  let prefix = 0;
  while (prefix < left.length && prefix < right.length && sigLeft[prefix] === sigRight[prefix]) {
    pushSame(left[prefix]!, right[prefix]!);
    prefix++;
  }
  let endLeft = left.length;
  let endRight = right.length;
  while (endLeft > prefix && endRight > prefix && sigLeft[endLeft - 1] === sigRight[endRight - 1]) {
    endLeft--;
    endRight--;
  }
  const n = endLeft - prefix;
  const m = endRight - prefix;
  if (n > 0 || m > 0) {
    if (n > 0 && m > 0 && n * m <= MAX_ALIGN_CELLS) {
      const width = m + 1;
      const table = new Uint32Array((n + 1) * width);
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          const at = i * width + j;
          table[at] = sigLeft[prefix + i] === sigRight[prefix + j]
            ? table[(i + 1) * width + j + 1] + 1
            : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
        }
      }
      let removed: SubtreeBlock[] = [];
      let added: SubtreeBlock[] = [];
      const flush = () => {
        if (removed.length || added.length) {
          pushHunk(removed, added);
          removed = [];
          added = [];
        }
      };
      let i = 0;
      let j = 0;
      while (i < n || j < m) {
        if (i < n && j < m && sigLeft[prefix + i] === sigRight[prefix + j]) {
          flush();
          pushSame(left[prefix + i]!, right[prefix + j]!);
          i++;
          j++;
        } else if (j < m && (i === n || table[i * width + j + 1] >= table[(i + 1) * width + j])) {
          added.push(right[prefix + j]!);
          j++;
        } else {
          removed.push(left[prefix + i]!);
          i++;
        }
      }
      flush();
    } else {
      const paired = Math.min(n, m);
      for (let i = 0; i < paired; i++) {
        if (sigLeft[prefix + i] === sigRight[prefix + i]) pushSame(left[prefix + i]!, right[prefix + i]!);
        else pushHunk([left[prefix + i]!], [right[prefix + i]!]);
      }
      for (let i = paired; i < n; i++) pushHunk([left[prefix + i]!], []);
      for (let i = paired; i < m; i++) pushHunk([], [right[prefix + i]!]);
    }
  }
  for (let i = 0; i < left.length - endLeft; i++) {
    pushSame(left[endLeft + i]!, right[endRight + i]!);
  }
  return rows;
}

function pairChange(pair: AlignedRow, leftDrafts: Record<string, string>, rightDrafts: Record<string, string>): RowChange {
  if (!pair.left) return "added";
  if (!pair.right) return "removed";
  const leftText = leftDrafts[pair.left.id] ?? pair.left.original;
  const rightText = rightDrafts[pair.right.id] ?? pair.right.original;
  if (pair.left.depth === pair.right.depth
    && (leftText === rightText || compareSignature(leftText) === compareSignature(rightText))) {
    return "same";
  }
  return "changed";
}

function pairDirty(pair: AlignedRow, leftDrafts: Record<string, string>, rightDrafts: Record<string, string>): boolean {
  if (pair.left && leftDrafts[pair.left.id] !== pair.left.original) return true;
  if (pair.right && rightDrafts[pair.right.id] !== pair.right.original) return true;
  return false;
}

/** Side-by-side editor for two blocks and their descendants. Differences live
 *  inside the split panels (highlighted rows, with an optional only-differences
 *  filter that scrolls to the first changed row). Every visible block in either
 *  subtree is editable when its page allows it; saving writes through setRaw as
 *  one undo unit covering all changed pages. */
export function BlockCompareDialog(): JSX.Element {
  return <Show when={blockCompareTarget()} keyed>{(pair) => (
    <BlockCompareEditor pair={pair} mode="modal" onClose={closeBlockCompare} />
  )}</Show>;
}

/** The same comparison editor as a tab (or inside a floating window). */
export function BlockCompareTab(props: { route: BlockCompareRoute; router: PaneRouter }): JSX.Element {
  const windowId = useWindowId();
  return (
    <Show when={props.route} keyed>
      {(route) => (
        <BlockCompareEditor
          pair={{ left: route.left, right: route.right }}
          mode={isFloatingWorkspaceWindow(windowId) ? "window" : "tab"}
          onClose={() => { props.router.closeActiveTab(); }}
        />
      )}
    </Show>
  );
}

function BlockCompareEditor(props: {
  pair: BlockComparePair;
  mode: SurfaceMode;
  onClose: () => void;
}): JSX.Element {
  const leftRows = untrack(() => collectSubtree(props.pair.left));
  const rightRows = untrack(() => collectSubtree(props.pair.right));
  const alignedRows = untrack(() => alignSubtreeRows(leftRows, rightRows));
  const leftIndex = new Map<string, number>();
  for (let index = 0; index < leftRows.length; index++) leftIndex.set(leftRows[index]!.id, index + 1);
  const rightIndex = new Map<string, number>();
  for (let index = 0; index < rightRows.length; index++) rightIndex.set(rightRows[index]!.id, index + 1);
  const [leftDrafts, setLeftDrafts] = createStore<Record<string, string>>(draftMap(leftRows));
  const [rightDrafts, setRightDrafts] = createStore<Record<string, string>>(draftMap(rightRows));
  const [onlyChanges, setOnlyChanges] = createSignal(false);
  const [pairLimit, setPairLimit] = createSignal(BLOCK_COMPARE_PAGE_SIZE);
  let root: HTMLDivElement | undefined;

  const leftNode = () => docNode(props.pair.left);
  const rightNode = () => docNode(props.pair.right);
  const leftDirty = createMemo(() => leftRows.some((row) => leftDrafts[row.id] !== row.original));
  const rightDirty = createMemo(() => rightRows.some((row) => rightDrafts[row.id] !== row.original));
  const anyDirty = createMemo(() => leftDirty() || rightDirty());

  const pendingChanges = createMemo(() => {
    const changes: { id: string; page: string; original: string; draft: string }[] = [];
    for (const [rows, drafts] of [[leftRows, leftDrafts], [rightRows, rightDrafts]] as const) {
      for (const row of rows) {
        const draft = drafts[row.id];
        if (draft === undefined || draft === row.original || !blockWritable(row.id)) continue;
        const node = docNode(row.id);
        if (node) changes.push({ id: row.id, page: node.page, original: row.original, draft });
      }
    }
    return changes;
  });
  const canSave = () => !!leftNode() && !!rightNode() && pendingChanges().length > 0;

  const leftOutlineCache = new Map<string, { text: string; part: string }>();
  const rightOutlineCache = new Map<string, { text: string; part: string }>();
  const leftOutline = createMemo(() => outlineText(leftRows, leftDrafts, leftOutlineCache));
  const rightOutline = createMemo(() => outlineText(rightRows, rightDrafts, rightOutlineCache));
  const diff = createMemo(() => diffLineCounts(leftOutline(), rightOutline()));
  const diffCount = () => diff().added + diff().removed;

  const visiblePairs = createMemo(() => {
    if (!onlyChanges()) return alignedRows;
    const left = leftDrafts;
    const right = rightDrafts;
    return alignedRows.filter((pair) => pairChange(pair, left, right) !== "same" || pairDirty(pair, left, right));
  });
  createEffect(() => {
    onlyChanges();
    setPairLimit(BLOCK_COMPARE_PAGE_SIZE);
  });
  const shownPairs = createMemo(() => visiblePairs().slice(0, pairLimit()));
  const hiddenPairCount = createMemo(() => Math.max(0, visiblePairs().length - shownPairs().length));

  const scrollToFirstDifference = () => {
    queueMicrotask(() => {
      for (const side of ["left", "right"] as const) {
        const container = root?.querySelector<HTMLElement>(`[data-block-compare-editor="${side}"]`);
        const target = container?.querySelector<HTMLElement>('[data-block-compare-changed="true"]');
        target?.scrollIntoView?.({ block: "start" });
      }
    });
  };

  const toggleOnlyChanges = () => {
    const next = !onlyChanges();
    setOnlyChanges(next);
    if (next) scrollToFirstDifference();
  };

  const reset = () => {
    setOnlyChanges(false);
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
    if (props.mode === "modal" && blockCompareTarget() !== props.pair) return refuseStaleWrite(t("block-compare-title"));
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
      props.onClose();
      return;
    }
    const pages = [...new Set(changes.map((change) => change.page))];
    batch(() => {
      withUndoUnit("compare-edit-blocks", pages, () => {
        for (const change of changes) setRaw(change.id, change.raw);
      });
    });
    pushToast(msg("block-compare-saved"), "success");
    props.onClose();
  };

  const compareRoute = (): BlockCompareRoute => ({
    kind: "block-compare",
    left: props.pair.left,
    right: props.pair.right,
  });
  const openCompareTab = () => {
    openInNewTab(compareRoute(), true);
    props.onClose();
  };
  const openCompareWindow = () => {
    const id = openRouteInFloatingWindow(compareRoute());
    if (id && props.mode === "modal") props.onClose();
  };

  onMount(() => {
    if (props.mode !== "modal") return;
    onCleanup(registerTransientLayer({
      id: "block-compare",
      root: () => root ?? null,
      dismiss: () => { props.onClose(); return true; },
    }));
  });

  const content = (
    <>
      <div class="export-head block-compare-head">
        <span class="block-compare-heading">{t("block-compare-title")}</span>
        <div class="block-compare-head-actions">
          <span class="block-compare-stats" aria-label={t("block-compare-stats", {
            added: diff().added,
            removed: diff().removed,
          })}>
            <span class="added">+{diff().added}</span>
            <span class="removed">-{diff().removed}</span>
          </span>
          <Show when={diffCount() === 0}>
            <span class="block-compare-same-inline">{t("block-compare-same")}</span>
          </Show>
          <Show when={diffCount() > 0}>
            <button
              type="button"
              class="block-compare-text-btn block-compare-only"
              classList={{ active: onlyChanges() }}
              aria-pressed={onlyChanges()}
              onClick={toggleOnlyChanges}
            >{t("block-compare-only-changes")}</button>
          </Show>
          <Show when={props.mode === "modal"}>
            <button
              type="button"
              class="block-compare-text-btn"
              data-block-compare-open-tab
              onClick={openCompareTab}
            >{t("block-compare-open-tab")}</button>
            <Show when={workspaceWindowsSupported()}>
              <button
                type="button"
                class="block-compare-text-btn"
                data-block-compare-open-window
                onClick={openCompareWindow}
              >{t("block-compare-open-window")}</button>
            </Show>
          </Show>
          <Show when={props.mode === "tab" && workspaceWindowsSupported()}>
            <button
              type="button"
              class="block-compare-text-btn"
              data-block-compare-open-window
              onClick={openCompareWindow}
            >{t("block-compare-open-window")}</button>
          </Show>
          <Show when={props.mode === "modal"}>
            <button
              type="button"
              class="similar-overview-close"
              aria-label={t("block-compare-close")}
              onClick={props.onClose}
            >×</button>
          </Show>
        </div>
      </div>

      <div class="block-compare-panels">
        <ComparePanel
          rootId={props.pair.left}
          side="left"
          label={t("block-compare-left")}
          pairs={shownPairs()}
          leftDrafts={leftDrafts}
          rightDrafts={rightDrafts}
          dirty={leftDirty()}
          descendants={leftRows.filter((row) => row.depth > 0).length}
          indexById={leftIndex}
          setDraft={(id, value) => setLeftDrafts(id, value)}
          onSave={save}
        />
        <ComparePanel
          rootId={props.pair.right}
          side="right"
          label={t("block-compare-right")}
          pairs={shownPairs()}
          leftDrafts={leftDrafts}
          rightDrafts={rightDrafts}
          dirty={rightDirty()}
          descendants={rightRows.filter((row) => row.depth > 0).length}
          indexById={rightIndex}
          setDraft={(id, value) => setRightDrafts(id, value)}
          onSave={save}
        />
      </div>

      <Show when={hiddenPairCount() > 0}>
        <div class="block-compare-more">
          <button
            type="button"
            class="export-btn-secondary"
            data-block-compare-load-more
            onClick={() => setPairLimit((limit) => limit + BLOCK_COMPARE_PAGE_STEP)}
          >
            {t("block-compare-show-more", { count: hiddenPairCount() })}
          </button>
        </div>
      </Show>

      <DialogActions
        aux={(
          <Show when={anyDirty()}>
            <button type="button" class="export-btn-secondary" onClick={reset}>
              {t("block-compare-reset")}
            </button>
          </Show>
        )}
        cancel={<button type="button" class="export-btn-secondary" onClick={props.onClose}>{t("block-compare-cancel")}</button>}
        primary={(
          <button type="button" class="export-btn-primary" disabled={!canSave()} onClick={save}>
            {t("block-compare-save")}
          </button>
        )}
      />
    </>
  );

  return (
    <Show
      when={props.mode === "modal"}
      fallback={(
        <div class="block-compare-route" data-block-compare-route>
          <div
            ref={root}
            class="block-compare block-compare-embedded"
            role="region"
            aria-label={t("block-compare-title")}
            data-block-compare-dialog
          >
            {content}
          </div>
        </div>
      )}
    >
      <div class="modal-overlay graph-name-overlay" onClick={props.onClose}>
        <div
          ref={root}
          class="export-modal block-compare"
          role="dialog"
          aria-modal="true"
          aria-label={t("block-compare-title")}
          data-block-compare-dialog
          onClick={(event) => event.stopPropagation()}
        >
          {content}
        </div>
      </div>
    </Show>
  );
}

function ComparePanel(props: {
  rootId: string;
  side: "left" | "right";
  label: string;
  pairs: readonly AlignedRow[];
  leftDrafts: Record<string, string>;
  rightDrafts: Record<string, string>;
  dirty: boolean;
  descendants: number;
  indexById: ReadonlyMap<string, number>;
  setDraft: (id: string, value: string) => void;
  onSave: () => void;
}): JSX.Element {
  const node = () => docNode(props.rootId);
  const draftOf = (row: SubtreeBlock) =>
    props.side === "left" ? props.leftDrafts[row.id] ?? row.original : props.rightDrafts[row.id] ?? row.original;
  const sideDirty = (row: SubtreeBlock) => draftOf(row) !== row.original;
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
        <Show when={props.descendants > 0}>
          <span class="block-compare-count">
            {t("block-compare-descendant-count", { count: props.descendants })}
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
          <Show
            when={props.pairs.length > 0}
            fallback={<p class="block-compare-same">{t("block-compare-same")}</p>}
          >
            <For each={props.pairs}>{(pair) => {
              const row = () => (props.side === "left" ? pair.left : pair.right);
              const kind = () => pairChange(pair, props.leftDrafts, props.rightDrafts);
              return (
                <Show
                  when={row()}
                  fallback={(
                    <div
                      class="block-compare-block-row placeholder"
                      style={{
                        "padding-left": `${(props.side === "left" ? pair.right?.depth ?? 0 : pair.left?.depth ?? 0) * 14}px`,
                        "--compare-indent": `${(props.side === "left" ? pair.right?.depth ?? 0 : pair.left?.depth ?? 0) * 14}px`,
                      }}
                      data-block-compare-changed="true"
                      data-block-compare-placeholder="true"
                      aria-label={t("block-compare-missing-counterpart")}
                    >
                      <span class="block-compare-block-bullet" aria-hidden="true">•</span>
                      <div class="block-compare-placeholder-box">{t("block-compare-missing-counterpart")}</div>
                    </div>
                  )}
                >
                  {(present) => (
                    <SubtreeEditorRow
                      row={present()}
                      index={props.indexById.get(present().id) ?? 1}
                      side={props.side}
                      label={props.label}
                      text={draftOf(present())}
                      editable={() => blockWritable(present().id)}
                      dirty={sideDirty(present())}
                      changeKind={kind()}
                      setText={(value) => props.setDraft(present().id, value)}
                      onSave={props.onSave}
                    />
                  )}
                </Show>
              );
            }}</For>
          </Show>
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
  changeKind: RowChange;
  setText: (value: string) => void;
  onSave: () => void;
}): JSX.Element {
  const lineCount = () => Math.max(1, props.text.split("\n").length);
  return (
    <div
      class="block-compare-block-row"
      classList={{
        dirty: props.dirty,
        nested: props.row.depth > 0,
        changed: props.changeKind !== "same",
        removed: props.changeKind === "removed",
        added: props.changeKind === "added",
      }}
      style={{
        "padding-left": `${props.row.depth * 14}px`,
        "--compare-indent": `${props.row.depth * 14}px`,
      }}
      data-block-compare-block={props.row.id}
      data-block-compare-depth={props.row.depth}
      data-block-compare-changed={props.changeKind !== "same" ? "true" : undefined}
      data-block-compare-kind={props.changeKind}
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