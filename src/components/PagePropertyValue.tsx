import { createEffect, createMemo, createSignal, For, Show, useContext, onCleanup, onMount, type JSX } from "solid-js";
import type { Format } from "../render/ast";
import {
  isLinkablePropertyKey,
  isQuotedPagePropertyValue,
  propertyKeyNorm,
} from "../render/block";
import { graphMeta } from "../graphSession";
import { InlineText, PageRef } from "../render/inline";
import { fileUrlTitle } from "../render/relativeFileLink";
import { backend } from "../backend";
import { graphOwner, readOwned } from "../owned";
import { isPublishedExport } from "../publishedBackend";
import { canRevealInFileManager } from "../nativeChrome";
import { pushToast } from "../toasts";
import { linkable_property_names } from "../render/wasm/lsdoc_wasm.js";
import { PAGE_ICON_PROPERTIES } from "../pageIconImage";
import { QueryLocationContext, queryBlockLocation, queryPageLocation } from "../render/queryLocation";
import { flushPage, setPageProperty } from "../document";
import { exitEditAutoSave, manualSave } from "../manualSave";
import { decodeYamlKeyAlias } from "../yamlKeyAlias";
import { pagePropertiesReadOnly } from "../pagePropertiesReadOnly";
import { formatValueSummary, parseNestedProperty } from "../nestedProperties";
import { graphScopedSignal, refuseStaleWrite } from "../binding";
import { listen, useOwnerWindow } from "../windowRealm";
import { msg, t } from "../i18n";
import { NestedPropertyModal, type NestedEditorState } from "./NestedPropertyModal";
import { rawYamlCarrier, validateRawYaml, validateRawYamlWithHost } from "./yamlPropertyValidation";

/** The raw-YAML editor open in the page-properties rows. It lives outside the
 *  row component so a background page reload (the save that follows any edit)
 *  remounts the row without closing the editor mid-keystroke. Graph-scoped: a
 *  graph switch closes it, and `commit` writes only while it is still the open
 *  draft. */
const [rawEditor, setRawEditor] = graphScopedSignal<{
  page: string;
  key: string;
  draft: string;
  error?: string;
}>();

/** The nested tree editor's draft. Kept here for the same reason as the raw
 *  editor: a page save must not unmount an in-progress edit. Graph-scoped like
 *  `rawEditor`. */
const [nestedEditor, setNestedEditor] = graphScopedSignal<NestedEditorState>();

/** A failed save here is reported by the page host's own sticky error toast
 *  (host/wiring.ts); the row only needed the save started, and the page stays
 *  dirty for Ctrl/Cmd+S. */
function ignoreExitFlushFailure(_error: unknown): void {}

/** A host answer's field as text; a missing field reads as the empty string. */
const asText = (value: unknown): string => String(value ?? "");

/** The nested editor's save: written only while this draft is still the open
 *  one. A graph switch closed the editor while the host validated the entry. */
async function saveNestedDraft(draft: NestedEditorState, serialized: string): Promise<boolean> {
  if (nestedEditor() !== draft) { refuseStaleWrite(draft.key); return false; }
  setPageProperty(draft.page, draft.key, JSON.stringify({ yaml: serialized }));
  await flushPage(draft.page).catch(ignoreExitFlushFailure);
  return true;
}

/** OG's linkable properties (alias/tags and every `:property/separated-by-commas`
 * key) display their parsed reference set, each comma item a page link.
 * Tokenization and plain-member extraction are shared with native property
 * atomization; the stored text stays untouched. Other properties retain their
 * inline text. */
export function PagePropertyValue(props: {
  propertyKey: string;
  value: string;
  format: Format;
  blockId?: string;
  page?: { kind?: string; name?: string };
  macroExpansion?: boolean;
}): JSX.Element {
  // `tine-link-paths` 的正常显示是每个路径一行，下面两个圆点：
  // 资源管理器 / 虚拟文档树。值可能是旧的相对路径，宿主会先绝对化。
  if (props.propertyKey.trim().toLowerCase() === "tine-link-paths") {
    return <BlockLinkPathList value={props.value} />;
  }
  // `imported-from` is a file link (new imports) or a plain path (older ones):
  // a link opens the source file and offers the file-manager dot; a plain path
  // keeps the ordinary text rendering.
  const importedFrom = props.propertyKey.trim().toLowerCase() === "imported-from" && !rawYamlCarrier(props.value)
    ? importedFromPath(props.value)
    : null;
  if (importedFrom !== null) {
    return <ImportedFromValue value={props.value} path={importedFrom} format={props.format} blockId={props.blockId} />;
  }
  const parent = useContext(QueryLocationContext);
  const location = () => {
    const host = parent ?? (props.blockId ? queryBlockLocation(props.blockId)
      : props.page ? queryPageLocation(props.page.kind, props.page.name) : undefined);
    return host && `${host}/property/${JSON.stringify(propertyKeyNorm(props.propertyKey))}`;
  };
  const names = createMemo(() =>
    isLinkablePropertyKey(props.propertyKey, graphMeta()?.linkable_property_keys) && !isQuotedPagePropertyValue(props.value)
      ? linkable_property_names(props.value, props.format === "org")
      : [],
  );
  // A value the Obsidian bridge cannot put on one property line is carried as
  // {"yaml":"<the entry's own YAML lines>"}. Show it as the YAML it is instead
  // of letting markdown turn `__yaml__` into bold and `\n` into a stray `n`.
  const rawYaml = createMemo(() => rawYamlCarrier(props.value));
  const pageName = props.page?.name ?? "";
  const editing = () => rawEditor()?.page === pageName && rawEditor()?.key === props.propertyKey;
  const parsedYaml = createMemo(() => {
    const raw = rawYaml();
    if (!raw) return null;
    return parseNestedProperty(raw, decodeYamlKeyAlias(props.propertyKey) ?? props.propertyKey);
  });
  const yamlSummary = () => {
    const parsed = parsedYaml();
    return parsed?.ok ? formatValueSummary(parsed.value) : rawYaml() ?? "";
  };
  const nested = () => {
    const open = nestedEditor();
    return open?.page === pageName && open.key === props.propertyKey ? open : null;
  };
  createEffect(() => {
    if (pagePropertiesReadOnly()) setRawEditor(null);
  });
  const draft = () => {
    const open = rawEditor();
    return open?.page === pageName && open.key === props.propertyKey ? open.draft : "";
  };
  const beginRawEdit = (event: MouseEvent) => {
    event.stopPropagation();
    if (pagePropertiesReadOnly()) return;
    setNestedEditor(null);
    setRawEditor({ page: pageName, key: props.propertyKey, draft: rawYaml() ?? "" });
  };
  const beginNestedEdit = (event: MouseEvent) => {
    event.stopPropagation();
    const raw = rawYaml();
    if (!raw) return;
    setRawEditor(null);
    const parsed = parsedYaml();
    if (!parsed?.ok) {
      if (!pagePropertiesReadOnly()) setRawEditor({ page: pageName, key: props.propertyKey, draft: raw });
      return;
    }
    setNestedEditor({ page: pageName, key: props.propertyKey, raw, value: parsed.value });
  };
  const commit = async (event: MouseEvent) => {
    event.stopPropagation();
    if (pagePropertiesReadOnly()) return;
    const open = rawEditor();
    if (open?.page === pageName && open.key === props.propertyKey && pageName) {
      const error = validateRawYaml(props.propertyKey, open.draft)
        ?? await validateRawYamlWithHost(open.draft);
      if (error) {
        setRawEditor({ ...open, error });
        return;
      }
      // The host check took a moment: a graph switch closed the editor meanwhile.
      if (rawEditor() !== open) { refuseStaleWrite(props.propertyKey); return; }
      setPageProperty(pageName, props.propertyKey, JSON.stringify({ yaml: open.draft }));
      // A header edit alone only marks the page dirty; ask the host to save it
      // now when exiting edit auto-save is on (or in ordinary autosave mode).
      if (!manualSave() || exitEditAutoSave()) {
        void flushPage(pageName).catch(ignoreExitFlushFailure);
      }
    }
    setRawEditor(null);
  };
  return (
    <>
    <Show when={rawYaml()} fallback={
      <Show when={names().length > 0}
        fallback={<Show when={!PAGE_ICON_PROPERTIES.includes(props.propertyKey.toLowerCase()) && !isQuotedPagePropertyValue(props.value)} fallback={props.value}>
          <QueryLocationContext.Provider value={location()}>
            <InlineText text={props.value} format={props.format} blockId={props.blockId} macroExpansion={props.macroExpansion} />
          </QueryLocationContext.Provider>
        </Show>}>
        <For each={names()}>
          {(name, index) => <>{index() > 0 ? ", " : ""}<PageRef name={name} alias={name} blockId={props.blockId} /></>}
        </For>
      </Show>
    }>
      <span class="yaml-property-value">
        <span class="yaml-property-badge">{t("yaml-property-badge")}</span>
        <Show when={!editing()} fallback={
          <span class="yaml-property-editor" onClick={(event) => event.stopPropagation()}>
            <textarea
              class="yaml-property-input"
              data-draft={draft()}
              value={draft()}
              spellcheck={false}
              onInput={(event) => setRawEditor({ page: pageName, key: props.propertyKey, draft: event.currentTarget.value })}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Escape") setRawEditor(null);
              }}
            />
            <span class="yaml-property-actions">
              <button class="yaml-property-save" onClick={commit}>{t("yaml-property-save")}</button>
              <button class="yaml-property-cancel" onClick={(event) => { event.stopPropagation(); setRawEditor(null); }}>{t("yaml-property-cancel")}</button>
            </span>
            <Show when={rawEditor()?.error}>
              {(error) => <span class="yaml-property-error">{error()}</span>}
            </Show>
          </span>
        }>
          <button class="yaml-property-summary" title={t("page-property-edit-nested")} onClick={beginNestedEdit}>
            <code>{yamlSummary()}</code>
          </button>
          <button
            class="yaml-property-edit"
            title={t(pagePropertiesReadOnly() ? "page-property-nested-view-title" : "page-property-nested-edit-title")}
            onClick={beginNestedEdit}
          >{t(pagePropertiesReadOnly() ? "page-property-view" : "page-property-edit")}</button>
          <Show when={!pagePropertiesReadOnly()}>
            <button class="yaml-property-edit" title={t("yaml-property-edit-raw-title")} onClick={beginRawEdit}>{t("yaml-property-raw")}</button>
          </Show>
        </Show>
      </span>
    </Show>
    <Show when={nested()}>{state =>
      <NestedPropertyModal
        state={state()}
        onChange={(value) => { const open = nestedEditor(); if (open) setNestedEditor({ ...open, value }); }}
        onSave={(serialized) => saveNestedDraft(state(), serialized)}
        onClose={() => setNestedEditor(null)}
      />
    }</Show>
    </>
  );
}

interface BlockLinkPathRow {
  locator: string;
  absolute: string;
  exists: boolean | null;
}

interface BlockLinkHost {
  blockLinkState?: (paths: string[]) => Promise<unknown>;
  blockLinkReveal?: (path: string) => Promise<boolean>;
  blockLinkLocate?: (path: string) => Promise<boolean>;
}

/** Tine 的属性行把列表折成一行（`a, b`）；这里只按行/逗号拆，不做路径语义。 */
function splitBlockLinkPaths(value: string): string[] {
  return String(value ?? "")
    .split(/\r?\n|,\s+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function blockLinkHost(): BlockLinkHost {
  return backend() as unknown as BlockLinkHost;
}

/**
 * `tine-link-paths` 的页面内展示：绝对路径 + 路径下方的两个圆点。
 * 文件不存在时圆点变红；资源管理器仍打开所在目录，虚拟树定位父目录。
 */
function BlockLinkPathList(props: { value: string }): JSX.Element {
  const [rows, setRows] = createSignal<BlockLinkPathRow[]>([]);
  let sequence = 0;
  const owner = useOwnerWindow();

  const paths = createMemo(() => splitBlockLinkPaths(props.value));
  const load = async (): Promise<void> => {
    const list = paths();
    const current = ++sequence;
    const host = blockLinkHost();
    if (!list.length) {
      setRows([]);
      return;
    }
    if (typeof host.blockLinkState !== "function") {
      setRows(list.map((locator) => ({ locator, absolute: locator, exists: null })));
      return;
    }
    try {
      const reply = await host.blockLinkState(list);
      if (current !== sequence) return;
      const raw = Array.isArray(reply) ? reply as Array<Record<string, unknown>> : [];
      setRows(list.map((locator, index) => {
        const hit = raw.find((entry) => asText(entry?.locator) === locator) ?? raw[index];
        const absolute = String(hit?.absolute ?? "") || locator;
        const exists = typeof hit?.exists === "boolean" ? hit.exists : null;
        return { locator, absolute, exists };
      }));
    } catch {
      if (current === sequence) {
        setRows(list.map((locator) => ({ locator, absolute: locator, exists: null })));
      }
    }
  };

  createEffect(() => {
    paths();
    void load();
  });
  onMount(() => {
    // 文件可能在窗口失焦期间被删除/恢复；回到窗口时重查一次。
    const refresh = () => void load();
    const unlisten = listen(owner, "focus", refresh);
    // 文件系统变化不会穿过 iframe 送进来，低频轮询保证红点能自己出现。
    const timer = owner.setInterval(refresh, 4_000);
    onCleanup(() => {
      unlisten();
      owner.clearInterval(timer);
    });
  });
  onCleanup(() => { sequence += 1; });

  const items = createMemo(() => {
    const known = new Map(rows().map((row) => [row.locator, row]));
    return paths().map((locator) => known.get(locator)
      ?? { locator, absolute: locator, exists: null as boolean | null });
  });

  const run = async (action: "blockLinkReveal" | "blockLinkLocate", path: string): Promise<void> => {
    const fn = blockLinkHost()[action];
    if (typeof fn !== "function") return;
    try {
      await fn(path);
    } catch {
      // 宿主已在用户面前说明失败原因（Notice），这里不再叠一条。
    }
  };

  return (
    <span class="block-link-paths">
      <For each={items()}>{(item) => {
        const missing = () => item.exists === false;
        const label = () => missing() ? t("block-link-file-missing") : item.exists === true ? t("block-link-file-exists") : t("block-link-file-checking");
        return (
          <span class="block-link-path-row" classList={{ "is-missing": missing() }}>
            <span class="block-link-path" title={`${item.absolute}\n${label()}`}>{item.absolute}</span>
            <span class="block-link-dots">
              <button
                type="button"
                class="block-link-dot is-explorer"
                classList={{ "is-missing": missing() }}
                title={missing() ? t("block-link-reveal-missing-title") : t("block-link-reveal-title")}
                aria-label={t("block-link-reveal")}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void run("blockLinkReveal", item.absolute);
                }}
              ><span class="block-link-dot-core" /></button>
              <button
                type="button"
                class="block-link-dot is-tree"
                classList={{ "is-missing": missing() }}
                title={missing() ? t("block-link-locate-missing-title") : t("block-link-locate-title")}
                aria-label={t("block-link-locate")}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void run("blockLinkLocate", item.absolute);
                }}
              ><span class="block-link-dot-core" /></button>
            </span>
          </span>
        );
      }}</For>
    </span>
  );
}

/** The source path a Markdown import recorded as `[<path>](file:///…)`. The
 *  destination may be angle-bracketed when it contains spaces. An older import
 *  stored a plain path; that keeps its ordinary text rendering. */
function importedFromPath(value: string): string | null {
  const trimmed = value.trim();
  const match = trimmed.match(/^\[[\s\S]*\]\(<([^>]+)>\)$/i)
    ?? trimmed.match(/^\[[\s\S]*\]\((file:[^)\s]+)\)$/i);
  if (!match) return null;
  const dest = match[1].trim();
  if (!/^file:/i.test(dest)) return null;
  const path = fileUrlTitle(dest);
  return path && !path.startsWith("file:") ? path : null;
}

/** `imported-from` as a link that opens the source file. The dot beside it
 *  reveals the same path in the OS file manager (desktop, published graphs
 *  excluded); opening the file itself stays the link's `file:` consent path. */
function ImportedFromValue(props: { value: string; path: string; format: Format; blockId?: string }): JSX.Element {
  const reveal = async (): Promise<void> => {
    try {
      await readOwned(graphOwner(), backend().revealExport(props.path));
    } catch (error) {
      pushToast(msg("imported-from-reveal-failed", { error: String(error) }), "error");
    }
  };
  return (
    <span class="imported-from-value">
      <InlineText text={props.value} format={props.format} blockId={props.blockId} />
      <Show when={!isPublishedExport() && canRevealInFileManager()}>
        <span class="block-link-dots">
          <button
            type="button"
            class="block-link-dot is-explorer"
            title={t("block-link-reveal-title")}
            aria-label={t("block-link-reveal")}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              void reveal();
            }}
          ><span class="block-link-dot-core" /></button>
        </span>
      </Show>
    </span>
  );
}
