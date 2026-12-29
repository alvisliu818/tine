import { For, Show, createEffect, createMemo, createSignal, on, type JSX } from "solid-js";
import { t } from "../i18n";
import { backend } from "../backend";
import { changed } from "../changeKeys";
import { createGraphResource } from "../graphResource";
import { graphOwner, latestOwner, readOwned } from "../owned";
import { readOr } from "../resourceRead";
import type { SimilarPageRef } from "../types";
import {
  compareBlocks,
  compareSegments,
  duplicateEvidence,
  type CompareBlock,
  type CompareRow,
  type CompareRowKind,
  type DuplicateRowMark,
  type DuplicateSideMark,
  type DuplicateTextSpan,
} from "../similarCompare";
import { ResourceFailure } from "./ResourceFailure";
import "./SimilarCompare.css";

export interface SimilarComparePair {
  a: SimilarPageRef;
  b: SimilarPageRef;
}

const refKey = (ref: SimilarPageRef) => `${ref.kind}\0${ref.name}`;
const COMPARE_PAGE_SIZE = 100;
const COMPARE_PAGE_STEP = 200;

/** Read-only side-by-side block comparison of two pages in a similar cluster
 *  or topic pair. Identical runs fold into one row; changed/added/removed
 *  blocks open by default. Nothing here writes to the graph. */
export function SimilarCompare(props: {
  pair: SimilarComparePair;
  candidates: SimilarPageRef[];
  onPair: (pair: SimilarComparePair) => void;
}): JSX.Element {
  const owners = {};
  const pairKey = () => `${refKey(props.pair.a)}\0${refKey(props.pair.b)}`;
  const [answer, { refetch }] = createGraphResource(
    () => `${pairKey()}\0${changed("publication")}`,
    async () => {
      const client = backend();
      const owner = latestOwner(owners, "similar-compare", graphOwner());
      const a = props.pair.a;
      const b = props.pair.b;
      const [left, right] = await Promise.all([
        readOwned(owner, client.getPage(a.name, a.kind)),
        readOwned(owner, client.getPage(b.name, b.kind)),
      ]);
      if (left.kind !== "current" || right.kind !== "current") return undefined;
      return { left: left.value, right: right.value };
    },
  );
  const pages = createMemo(() => readOr(answer, undefined, "similar compare"));
  const result = createMemo(() => {
    const data = pages();
    if (!data?.left || !data?.right) return undefined;
    return compareBlocks(data.left.blocks, data.right.blocks);
  });
  const segments = createMemo(() => {
    const value = result();
    return value ? compareSegments(value.rows) : [];
  });
  const duplicates = createMemo(() => {
    const value = result();
    return value ? duplicateEvidence(value.rows) : undefined;
  });
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set<string>());
  const [diffOnly, setDiffOnly] = createSignal(false);
  const [activeDiff, setActiveDiff] = createSignal<string | null>(null);
  const [visibleLimit, setVisibleLimit] = createSignal(COMPARE_PAGE_SIZE);
  let container: HTMLDivElement | undefined;
  createEffect(on(pairKey, () => {
    setExpanded(new Set<string>());
    setDiffOnly(false);
    setActiveDiff(null);
  }, { defer: true }));
  const visibleSegments = createMemo(() =>
    diffOnly() ? segments().filter((segment) => segment.kind === "diff") : segments());
  createEffect(on([segments, diffOnly], () => {
    setVisibleLimit(COMPARE_PAGE_SIZE);
  }, { defer: true }));
  const shownSegments = createMemo(() => visibleSegments().slice(0, visibleLimit()));
  const hiddenSegmentCount = createMemo(() => Math.max(0, visibleSegments().length - shownSegments().length));
  const diffKeys = createMemo(() =>
    segments().filter((segment) => segment.kind === "diff").map((segment) => segment.key));
  const diffKeyIndex = createMemo(() => new Map(diffKeys().map((key, index) => [key, index] as const)));
  const activeDiffPosition = createMemo(() => {
    const key = activeDiff();
    const index = key ? diffKeyIndex().get(key) : undefined;
    return index === undefined ? 0 : index + 1;
  });
  const stepDiff = (delta: number) => {
    const keys = diffKeys();
    if (!keys.length) return;
    const current = activeDiff();
    const index = current ? diffKeyIndex().get(current) : undefined;
    const currentIndex = index ?? -1;
    const nextIndex = currentIndex < 0
      ? (delta > 0 ? 0 : keys.length - 1)
      : (currentIndex + delta + keys.length) % keys.length;
    const key = keys[nextIndex]!;
    setActiveDiff(key);
    const scrollToRow = () => container
      ?.querySelector<HTMLElement>(`[data-compare-key="${key}"]`)
      ?.scrollIntoView?.({ block: "center" });
    const segmentIndex = visibleSegments().findIndex((segment) => segment.key === key);
    if (segmentIndex >= visibleLimit()) {
      setVisibleLimit(segmentIndex + 1);
      queueMicrotask(scrollToRow);
    } else {
      scrollToRow();
    }
  };

  const toggle = (key: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const pick = (side: "a" | "b", key: string) => {
    const picked = props.candidates.find((candidate) => refKey(candidate) === key);
    if (!picked) return;
    const other = side === "a" ? props.pair.b : props.pair.a;
    if (refKey(picked) === refKey(other)) return;
    props.onPair(side === "a" ? { a: picked, b: props.pair.b } : { a: props.pair.a, b: picked });
  };
  const kindLabel = (kind: CompareRowKind) => {
    if (kind === "changed") return t("similar-compare-changed");
    if (kind === "removed") return t("similar-compare-removed");
    return t("similar-compare-added");
  };

  return (
    <div class="similar-compare" ref={(element) => { container = element; }}>
      <div class="similar-compare-pickers">
        <select
          class="similar-compare-select"
          aria-label={t("similar-compare-left")}
          value={refKey(props.pair.a)}
          onChange={(event) => pick("a", event.currentTarget.value)}
        >
          <For each={props.candidates}>
            {(candidate) => (
              <option value={refKey(candidate)} disabled={refKey(candidate) === refKey(props.pair.b)}>
                {candidate.name}
              </option>
            )}
          </For>
        </select>
        <button
          type="button"
          class="similar-compare-swap"
          title={t("similar-compare-swap")}
          aria-label={t("similar-compare-swap")}
          onClick={() => props.onPair({ a: props.pair.b, b: props.pair.a })}
        >
          ⇄
        </button>
        <select
          class="similar-compare-select"
          aria-label={t("similar-compare-right")}
          value={refKey(props.pair.b)}
          onChange={(event) => pick("b", event.currentTarget.value)}
        >
          <For each={props.candidates}>
            {(candidate) => (
              <option value={refKey(candidate)} disabled={refKey(candidate) === refKey(props.pair.a)}>
                {candidate.name}
              </option>
            )}
          </For>
        </select>
      </div>

      <Show when={answer.loading && !pages()}>
        <p class="similar-overview-note">{t("similar-compare-loading")}</p>
      </Show>
      <ResourceFailure of={answer} what={t("similar-compare-title")} onRetry={() => void refetch()} />
      <Show when={pages() && (!pages()!.left || !pages()!.right)}>
        <p class="similar-overview-empty">{t("similar-compare-missing")}</p>
      </Show>
      <Show when={result()}>
        {(value) => (
          <>
            <div class="similar-compare-summary">
              <span>{t("similar-compare-stats", { diff: String(value().diff), same: String(value().same) })}</span>
              <Show when={(duplicates()?.blocks ?? 0) > 0 || (duplicates()?.partial ?? 0) > 0}>
                <span class="similar-compare-duplicate-summary" data-compare-duplicate-summary>
                  <Show when={(duplicates()?.blocks ?? 0) > 0}>
                    {t("similar-compare-duplicate-summary", { blocks: String(duplicates()!.blocks) })}
                  </Show>
                  <Show when={(duplicates()?.blocks ?? 0) > 0 && (duplicates()?.partial ?? 0) > 0}>{" · "}</Show>
                  <Show when={(duplicates()?.partial ?? 0) > 0}>
                    {t("similar-compare-duplicate-summary-partial", { partial: String(duplicates()!.partial) })}
                  </Show>
                </span>
              </Show>
              <Show when={value().diff === 0 && value().same > 0}>
                <span class="similar-compare-identical">{t("similar-compare-no-diff")}</span>
              </Show>
              <Show when={value().diff > 0}>
                <span class="similar-compare-nav">
                  <button
                    type="button"
                    class="similar-compare-nav-btn"
                    data-compare-prev-diff
                    title={t("similar-compare-prev-diff")}
                    aria-label={t("similar-compare-prev-diff")}
                    onClick={() => stepDiff(-1)}
                  >↑</button>
                  <Show when={activeDiffPosition() > 0}>
                    <span class="similar-compare-diff-position" data-compare-diff-position>
                      {t("similar-compare-diff-position", {
                        current: String(activeDiffPosition()),
                        total: String(value().diff),
                      })}
                    </span>
                  </Show>
                  <button
                    type="button"
                    class="similar-compare-nav-btn"
                    data-compare-next-diff
                    title={t("similar-compare-next-diff")}
                    aria-label={t("similar-compare-next-diff")}
                    onClick={() => stepDiff(1)}
                  >↓</button>
                </span>
              </Show>
              <button
                type="button"
                class="similar-compare-diff-only"
                classList={{ active: diffOnly() }}
                data-compare-diff-only
                aria-pressed={diffOnly()}
                disabled={value().diff === 0}
                onClick={() => setDiffOnly((current) => !current)}
              >
                {t("similar-compare-diff-only")}
              </button>
            </div>
            <Show when={value().rows.length === 0}>
              <p class="similar-overview-empty">{t("similar-compare-empty")}</p>
            </Show>
            <div class="similar-compare-rows">
              <For each={shownSegments()}>
                {(segment) => (
                  <Show
                    when={segment.kind === "same"}
                    fallback={
                      <CompareRowView
                        row={(segment as Extract<typeof segment, { kind: "diff" }>).row}
                        kindLabel={kindLabel((segment as Extract<typeof segment, { kind: "diff" }>).row.kind)}
                        rowKey={segment.key}
                        active={activeDiff() === segment.key}
                        mark={duplicates()?.byRow.get((segment as Extract<typeof segment, { kind: "diff" }>).row)}
                      />
                    }
                  >
                    <div class="similar-compare-fold" data-compare-same>
                      <button
                        type="button"
                        class="similar-compare-fold-toggle"
                        aria-expanded={expanded().has(segment.key)}
                        onClick={() => toggle(segment.key)}
                      >
                        <span class="similar-compare-fold-count">
                          <span class="similar-compare-duplicate-kind" data-compare-duplicate-kind="block">
                            {t("similar-compare-duplicate-block")}
                          </span>
                          {t("similar-compare-same-folded", { count: String((segment as Extract<typeof segment, { kind: "same" }>).rows.length) })}
                        </span>
                        <span class="similar-compare-fold-action">
                          {expanded().has(segment.key) ? t("similar-compare-collapse") : t("similar-compare-expand")}
                        </span>
                      </button>
                      <Show when={expanded().has(segment.key)}>
                        <SameSegmentRows
                          rows={(segment as Extract<typeof segment, { kind: "same" }>).rows}
                          markFor={(row) => duplicates()?.byRow.get(row)}
                        />
                      </Show>
                    </div>
                  </Show>
                )}
              </For>
              <Show when={hiddenSegmentCount() > 0}>
                <button
                  type="button"
                  class="similar-compare-show-more"
                  data-compare-show-more
                  onClick={() => setVisibleLimit((current) => current + COMPARE_PAGE_STEP)}
                >
                  {t("similar-compare-show-more", { count: String(hiddenSegmentCount()) })}
                </button>
              </Show>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}

/** Expanded identical runs can span thousands of blocks; render a window and
 *  reveal more on request so expanding one fold stays responsive. */
function SameSegmentRows(props: {
  rows: readonly CompareRow[];
  markFor: (row: CompareRow) => DuplicateRowMark | undefined;
}): JSX.Element {
  const [limit, setLimit] = createSignal(COMPARE_PAGE_SIZE);
  const shown = () => props.rows.slice(0, limit());
  const hidden = () => Math.max(0, props.rows.length - shown().length);
  return (
    <>
      <For each={shown()}>
        {(row) => <CompareRowView row={row} kindLabel="" mark={props.markFor(row)} />}
      </For>
      <Show when={hidden() > 0}>
        <button
          type="button"
          class="similar-compare-show-more"
          data-compare-same-load-more
          onClick={() => setLimit((current) => current + COMPARE_PAGE_STEP)}
        >
          {t("similar-compare-show-more", { count: String(Math.min(COMPARE_PAGE_STEP, hidden())) })}
        </button>
      </Show>
    </>
  );
}

function renderSpans(raw: string, spans: readonly DuplicateTextSpan[] = []): JSX.Element {
  if (!spans.length) return raw;
  const parts: JSX.Element[] = [];
  let at = 0;
  for (const span of spans) {
    const start = Math.max(at, Math.min(span.start, raw.length));
    const end = Math.max(start, Math.min(span.end, raw.length));
    if (end <= start) continue;
    if (start > at) parts.push(raw.slice(at, start));
    parts.push(
      <mark
        class="similar-compare-duplicate-fragment"
        data-compare-duplicate-fragment
        title={t("similar-compare-duplicate-fragment")}
      >
        {raw.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  if (at < raw.length) parts.push(raw.slice(at));
  return <>{parts}</>;
}

function CompareRowView(props: {
  row: CompareRow;
  kindLabel: string;
  rowKey?: string;
  active?: boolean;
  mark?: { left?: DuplicateSideMark; right?: DuplicateSideMark };
}): JSX.Element {
  const row = () => props.row;
  const sideMark = (side: "left" | "right") => props.mark?.[side];
  const duplicateLabel = (side: "left" | "right") => {
    const mark = sideMark(side);
    if (mark?.whole) return t("similar-compare-duplicate-block");
    if (mark?.spans.length) return t("similar-compare-duplicate-partial");
    return undefined;
  };
  const text = (block: CompareBlock | undefined, side: "left" | "right") => (
    <Show when={block} fallback={<span class="similar-compare-absent">—</span>}>
      {(present) => (
        <span class="similar-compare-text" style={{ "padding-left": `${present().depth * 14}px` }}>
          {renderSpans(present().raw, sideMark(side)?.spans)}
        </span>
      )}
    </Show>
  );
  const hasWhole = (side: "left" | "right") => !!sideMark(side)?.whole;
  const hasPartial = (side: "left" | "right") => {
    const mark = sideMark(side);
    return !!mark && !mark.whole && mark.spans.length > 0;
  };
  const duplicateKind = (side: "left" | "right") => (hasWhole(side) ? "block" : hasPartial(side) ? "partial" : undefined);
  return (
    <div
      class="similar-compare-row"
      classList={{ active: !!props.active }}
      data-compare-row={row().kind}
      data-compare-key={props.rowKey}
      data-compare-active={props.active ? "true" : undefined}
    >
      <div
        class="similar-compare-cell left"
        classList={{
          diff: row().kind === "changed" || row().kind === "removed",
          absent: !row().left,
          duplicate: hasWhole("left"),
          "duplicate-partial": hasPartial("left"),
        }}
      >
        <Show when={props.kindLabel && row().kind !== "added"}>
          <span class="similar-compare-kind" data-kind={row().kind}>{props.kindLabel}</span>
        </Show>
        <Show when={duplicateLabel("left")}>
          {(label) => (
            <span class="similar-compare-duplicate-kind" data-compare-duplicate-kind={duplicateKind("left")}>
              {label()}
            </span>
          )}
        </Show>
        {text(row().left, "left")}
      </div>
      <div
        class="similar-compare-cell right"
        classList={{
          diff: row().kind === "changed" || row().kind === "added",
          absent: !row().right,
          duplicate: hasWhole("right"),
          "duplicate-partial": hasPartial("right"),
        }}
      >
        <Show when={props.kindLabel && row().kind === "added"}>
          <span class="similar-compare-kind" data-kind={row().kind}>{props.kindLabel}</span>
        </Show>
        <Show when={duplicateLabel("right")}>
          {(label) => (
            <span class="similar-compare-duplicate-kind" data-compare-duplicate-kind={duplicateKind("right")}>
              {label()}
            </span>
          )}
        </Show>
        {text(row().right, "right")}
      </div>
    </div>
  );
}