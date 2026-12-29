import { For, Show, createEffect, createMemo, createSignal, on, type JSX } from "solid-js";
import { t } from "../i18n";
import { backend } from "../backend";
import { changed } from "../changeKeys";
import { createGraphResource } from "../graphResource";
import { graphOwner, latestOwner, readOwned } from "../owned";
import { readOr } from "../resourceRead";
import type { SimilarPageRef } from "../types";
import { mergeBlockPreview } from "../similarMerge";
import { ResourceFailure } from "./ResourceFailure";
import "./SimilarMerge.css";

export interface SimilarMergeChoice {
  keep: SimilarPageRef;
  source: SimilarPageRef;
}

export interface SimilarMergeTarget {
  choice: SimilarMergeChoice;
  keepPath: string;
  sourcePath: string;
}

export interface SimilarMergeProgress {
  done: number;
  total: number;
  current: string;
}

const refKey = (ref: SimilarPageRef) => `${ref.kind}\0${ref.name}`;

/** Preview and explicit confirmation for merging one similar page into another.
 *  The actual write is performed by the caller through the existing
 *  `renameOrMergePage` transaction (blocks appended, aliases united, references
 *  repointed, source moved to recoverable trash). This panel itself reads only. */
export function SimilarMerge(props: {
  choice: SimilarMergeChoice;
  candidates: SimilarPageRef[];
  onChoice: (choice: SimilarMergeChoice) => void;
  onConfirm: (target: SimilarMergeTarget) => void;
  onConfirmAll?: () => void;
  confirming: boolean;
  progress?: SimilarMergeProgress | null;
  error: string | null;
}): JSX.Element {
  const owners = {};
  const orderKey = () => `${refKey(props.choice.keep)}\0${refKey(props.choice.source)}`;
  const [answer, { refetch }] = createGraphResource(
    () => `${orderKey()}\0${changed("publication")}`,
    async () => {
      const client = backend();
      const owner = latestOwner(owners, "similar-merge", graphOwner());
      const keep = props.choice.keep;
      const source = props.choice.source;
      const [keepRead, sourceRead] = await Promise.all([
        readOwned(owner, client.getPage(keep.name, keep.kind)),
        readOwned(owner, client.getPage(source.name, source.kind)),
      ]);
      if (keepRead.kind !== "current" || sourceRead.kind !== "current") return undefined;
      return { keep: keepRead.value, source: sourceRead.value };
    },
  );
  const pages = createMemo(() => readOr(answer, undefined, "similar merge"));
  const preview = createMemo(() => {
    const data = pages();
    if (!data?.keep || !data?.source) return undefined;
    return mergeBlockPreview(data.keep.blocks, data.source.blocks);
  });
  const MERGE_PREVIEW_STEP = 200;
  const MERGE_PREVIEW_INITIAL = 100;
  const [sourceOnly, setSourceOnly] = createSignal(false);
  const [blockLimit, setBlockLimit] = createSignal(MERGE_PREVIEW_INITIAL);
  createEffect(on(orderKey, () => {
    setSourceOnly(false);
    setBlockLimit(MERGE_PREVIEW_INITIAL);
  }, { defer: true }));
  const visibleBlocks = () => {
    const value = preview();
    if (!value) return [];
    return sourceOnly() ? value.blocks.filter((item) => item.from === "source") : value.blocks;
  };
  const shownBlocks = createMemo(() => visibleBlocks().slice(0, blockLimit()));
  const hiddenBlocks = () => Math.max(0, visibleBlocks().length - shownBlocks().length);
  const pick = (side: "keep" | "source", key: string) => {
    const picked = props.candidates.find((candidate) => refKey(candidate) === key);
    if (!picked) return;
    const other = side === "keep" ? props.choice.source : props.choice.keep;
    if (refKey(picked) === refKey(other)) return;
    props.onChoice(side === "keep"
      ? { keep: picked, source: props.choice.source }
      : { keep: props.choice.keep, source: picked });
  };
  const swap = () => props.onChoice({ keep: props.choice.source, source: props.choice.keep });
  const confirm = () => {
    const data = pages();
    if (!data?.keep || !data?.source || props.confirming) return;
    props.onConfirm({
      choice: props.choice,
      keepPath: data.keep.id,
      sourcePath: data.source.id,
    });
  };

  return (
    <div class="similar-merge">
      <div class="similar-merge-pickers">
        <label class="similar-merge-field">
          <span class="similar-merge-field-label">{t("similar-merge-keep")}</span>
          <select
            class="similar-compare-select"
            aria-label={t("similar-merge-keep")}
            value={refKey(props.choice.keep)}
            onChange={(event) => pick("keep", event.currentTarget.value)}
          >
            <For each={props.candidates}>
              {(candidate) => (
                <option value={refKey(candidate)} disabled={refKey(candidate) === refKey(props.choice.source)}>
                  {candidate.name}
                </option>
              )}
            </For>
          </select>
        </label>
        <button
          type="button"
          class="similar-compare-swap"
          title={t("similar-compare-swap")}
          aria-label={t("similar-compare-swap")}
          onClick={swap}
        >
          ⇄
        </button>
        <label class="similar-merge-field">
          <span class="similar-merge-field-label">{t("similar-merge-source")}</span>
          <select
            class="similar-compare-select"
            aria-label={t("similar-merge-source")}
            value={refKey(props.choice.source)}
            onChange={(event) => pick("source", event.currentTarget.value)}
          >
            <For each={props.candidates}>
              {(candidate) => (
                <option value={refKey(candidate)} disabled={refKey(candidate) === refKey(props.choice.keep)}>
                  {candidate.name}
                </option>
              )}
            </For>
          </select>
        </label>
      </div>

      <Show when={answer.loading && !pages()}>
        <p class="similar-overview-note">{t("similar-compare-loading")}</p>
      </Show>
      <ResourceFailure of={answer} what={t("similar-merge-title")} onRetry={() => void refetch()} />
      <Show when={pages() && (!pages()!.keep || !pages()!.source)}>
        <p class="similar-overview-empty">{t("similar-merge-missing")}</p>
      </Show>

      <Show when={preview()}>
        {(value) => (
          <>
            <p class="similar-merge-summary">
              {t("similar-merge-summary", {
                keep: props.choice.keep.name,
                source: props.choice.source.name,
                blocks: String(value().sourceCount),
              })}
            </p>
            <Show when={value().duplicateCount > 0}>
              <p class="similar-merge-warning" data-merge-duplicates>
                {t("similar-merge-duplicate-note", { count: String(value().duplicateCount) })}
              </p>
            </Show>
            <ul class="similar-merge-effects">
              <li>{t("similar-merge-effect-refs", { source: props.choice.source.name, keep: props.choice.keep.name })}</li>
              <li>{t("similar-merge-effect-trash", { source: props.choice.source.name })}</li>
            </ul>
            <div class="similar-merge-preview-head">
              <h4 class="similar-merge-preview-title">{t("similar-merge-preview-title")}</h4>
              <button
                type="button"
                class="similar-merge-source-only"
                classList={{ active: sourceOnly() }}
                data-merge-source-only
                aria-pressed={sourceOnly()}
                title={t("similar-merge-source-only-title")}
                onClick={() => { setSourceOnly((current) => !current); setBlockLimit(MERGE_PREVIEW_INITIAL); }}
              >
                {t("similar-merge-source-only")}
              </button>
            </div>
            <div class="similar-merge-preview" data-merge-preview>
              <Show when={visibleBlocks().length === 0}>
                <p class="similar-overview-empty">
                  {sourceOnly() ? t("similar-merge-source-empty") : t("similar-compare-empty")}
                </p>
              </Show>
              <For each={shownBlocks()}>
                {(item) => (
                  <div
                    class="similar-merge-block"
                    classList={{ duplicate: item.duplicate }}
                    data-merge-from={item.from}
                    style={{ "padding-left": `${item.block.depth * 14 + 9}px` }}
                  >
                    <Show when={item.from === "source"}>
                      <span class="similar-merge-from-badge">{t("similar-merge-from-source-badge")}</span>
                    </Show>
                    <Show when={item.duplicate}>
                      <span class="similar-merge-dup-badge">{t("similar-merge-duplicate-badge")}</span>
                    </Show>
                    <Show when={item.block.raw.trim()} fallback={<span class="similar-compare-absent">—</span>}>
                      <span class="similar-compare-text">{item.block.raw}</span>
                    </Show>
                  </div>
                )}
              </For>
              <Show when={hiddenBlocks() > 0}>
                <button
                  type="button"
                  class="similar-merge-show-more"
                  data-merge-load-more
                  onClick={() => setBlockLimit((limit) => limit + MERGE_PREVIEW_STEP)}
                >{t("similar-merge-show-more-blocks", { count: String(Math.min(MERGE_PREVIEW_STEP, hiddenBlocks())) })}</button>
              </Show>
            </div>
            <p class="similar-overview-hint">{t("similar-merge-preview-hint")}</p>
            <Show when={props.progress}>
              {(progress) => (
                <p class="similar-merge-progress" role="status">
                  {t("similar-merge-all-progress", {
                    current: progress().current,
                    done: String(progress().done),
                    total: String(progress().total),
                  })}
                </p>
              )}
            </Show>
            <Show when={props.error}>
              <p class="similar-merge-error" role="alert">{props.error}</p>
            </Show>
            <div class="similar-merge-actions">
              <Show when={props.onConfirmAll && props.candidates.length > 2}>
                <button
                  type="button"
                  class="similar-merge-confirm-all"
                  data-merge-all
                  disabled={!preview() || props.confirming}
                  title={t("similar-merge-all-title", { keep: props.choice.keep.name })}
                  onClick={() => props.onConfirmAll?.()}
                >
                  {t("similar-merge-all", { count: String(props.candidates.length - 1) })}
                </button>
              </Show>
              <button
                type="button"
                class="similar-merge-confirm"
                disabled={!preview() || props.confirming}
                onClick={confirm}
              >
                {props.confirming ? t("similar-merge-confirming") : t("similar-merge-confirm")}
              </button>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}