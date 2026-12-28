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
  type CompareBlock,
  type CompareRow,
  type CompareRowKind,
} from "../similarCompare";
import { ResourceFailure } from "./ResourceFailure";
import "./SimilarCompare.css";

export interface SimilarComparePair {
  a: SimilarPageRef;
  b: SimilarPageRef;
}

const refKey = (ref: SimilarPageRef) => `${ref.kind}\0${ref.name}`;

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
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set<string>());
  const [diffOnly, setDiffOnly] = createSignal(false);
  const [activeDiff, setActiveDiff] = createSignal<string | null>(null);
  let container: HTMLDivElement | undefined;
  createEffect(on(pairKey, () => {
    setExpanded(new Set<string>());
    setDiffOnly(false);
    setActiveDiff(null);
  }, { defer: true }));
  const visibleSegments = createMemo(() =>
    diffOnly() ? segments().filter((segment) => segment.kind === "diff") : segments());
  const diffKeys = createMemo(() =>
    segments().filter((segment) => segment.kind === "diff").map((segment) => segment.key));
  const activeDiffPosition = () => {
    const key = activeDiff();
    const index = key ? diffKeys().indexOf(key) : -1;
    return index >= 0 ? index + 1 : 0;
  };
  const stepDiff = (delta: number) => {
    const keys = diffKeys();
    if (!keys.length) return;
    const current = activeDiff();
    const currentIndex = current ? keys.indexOf(current) : -1;
    const nextIndex = currentIndex < 0
      ? (delta > 0 ? 0 : keys.length - 1)
      : (currentIndex + delta + keys.length) % keys.length;
    const key = keys[nextIndex]!;
    setActiveDiff(key);
    container
      ?.querySelector<HTMLElement>(`[data-compare-key="${key}"]`)
      ?.scrollIntoView?.({ block: "center" });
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
              <For each={visibleSegments()}>
                {(segment) => (
                  <Show
                    when={segment.kind === "same"}
                    fallback={
                      <CompareRowView
                        row={(segment as Extract<typeof segment, { kind: "diff" }>).row}
                        kindLabel={kindLabel((segment as Extract<typeof segment, { kind: "diff" }>).row.kind)}
                        rowKey={segment.key}
                        active={activeDiff() === segment.key}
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
                          {t("similar-compare-same-folded", { count: String((segment as Extract<typeof segment, { kind: "same" }>).rows.length) })}
                        </span>
                        <span class="similar-compare-fold-action">
                          {expanded().has(segment.key) ? t("similar-compare-collapse") : t("similar-compare-expand")}
                        </span>
                      </button>
                      <Show when={expanded().has(segment.key)}>
                        <For each={(segment as Extract<typeof segment, { kind: "same" }>).rows}>
                          {(row) => <CompareRowView row={row} kindLabel="" />}
                        </For>
                      </Show>
                    </div>
                  </Show>
                )}
              </For>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}

function CompareRowView(props: { row: CompareRow; kindLabel: string; rowKey?: string; active?: boolean }): JSX.Element {
  const row = () => props.row;
  const text = (block: CompareBlock | undefined) => (
    <Show when={block} fallback={<span class="similar-compare-absent">—</span>}>
      {(present) => (
        <span class="similar-compare-text" style={{ "padding-left": `${present().depth * 14}px` }}>{present().raw}</span>
      )}
    </Show>
  );
  return (
    <div
      class="similar-compare-row"
      classList={{ active: !!props.active }}
      data-compare-row={row().kind}
      data-compare-key={props.rowKey}
      data-compare-active={props.active ? "true" : undefined}
    >
      <div class="similar-compare-cell left" classList={{ diff: row().kind === "changed" || row().kind === "removed", absent: !row().left }}>
        <Show when={props.kindLabel && row().kind !== "added"}>
          <span class="similar-compare-kind" data-kind={row().kind}>{props.kindLabel}</span>
        </Show>
        {text(row().left)}
      </div>
      <div class="similar-compare-cell right" classList={{ diff: row().kind === "changed" || row().kind === "added", absent: !row().right }}>
        <Show when={props.kindLabel && row().kind === "added"}>
          <span class="similar-compare-kind" data-kind={row().kind}>{props.kindLabel}</span>
        </Show>
        {text(row().right)}
      </div>
    </div>
  );
}