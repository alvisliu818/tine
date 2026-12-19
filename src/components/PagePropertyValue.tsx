import { createEffect, createMemo, createSignal, For, Show, useContext, onCleanup, onMount, type JSX } from "solid-js";
import type { Format } from "../render/ast";
import {
  isLinkablePropertyKey,
  isQuotedPagePropertyValue,
  propertyKeyNorm,
} from "../render/block";
import { graphMeta } from "../graphSession";
import { InlineText, PageRef } from "../render/inline";
import { backend } from "../backend";
import { linkable_property_names } from "../render/wasm/lsdoc_wasm.js";
import { PAGE_ICON_PROPERTIES } from "../pageIconImage";
import { QueryLocationContext, queryBlockLocation, queryPageLocation } from "../render/queryLocation";
import { flushPage, setPageProperty } from "../document";
import { exitEditAutoSave, manualSave } from "../manualSave";
import { decodeYamlKeyAlias } from "../yamlKeyAlias";
import { pagePropertiesReadOnly } from "../pagePropertiesReadOnly";
import { formatValueSummary, parseNestedProperty } from "../nestedProperties";
import { NestedPropertyModal, type NestedEditorState } from "./NestedPropertyModal";
import { rawYamlCarrier, validateRawYaml, validateRawYamlWithHost } from "./yamlPropertyValidation";

/** The raw-YAML editor open in the page-properties rows. It lives outside the
 *  row component so a background page reload (the save that follows any edit)
 *  remounts the row without closing the editor mid-keystroke. */
const [rawEditor, setRawEditor] = createSignal<{
  page: string;
  key: string;
  draft: string;
  error?: string;
} | null>(null);

/** The nested tree editor's draft. Kept here for the same reason as the raw
 *  editor: a page save must not unmount an in-progress edit. */
const [nestedEditor, setNestedEditor] = createSignal<NestedEditorState | null>(null);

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
      setPageProperty(pageName, props.propertyKey, JSON.stringify({ yaml: open.draft }));
      // A header edit alone only marks the page dirty; ask the host to save it
      // now when exiting edit auto-save is on (or in ordinary autosave mode).
      if (!manualSave() || exitEditAutoSave()) {
        void flushPage(pageName).catch(() => undefined);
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
        <span class="yaml-property-badge">YAML</span>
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
              <button class="yaml-property-save" onClick={commit}>保存</button>
              <button class="yaml-property-cancel" onClick={(event) => { event.stopPropagation(); setRawEditor(null); }}>取消</button>
            </span>
            <Show when={rawEditor()?.error}>
              {(error) => <span class="yaml-property-error">{error()}</span>}
            </Show>
          </span>
        }>
          <button class="yaml-property-summary" title="展开嵌套属性" onClick={beginNestedEdit}>
            <code>{yamlSummary()}</code>
          </button>
          <button
            class="yaml-property-edit"
            title={pagePropertiesReadOnly() ? "查看嵌套属性" : "树形编辑嵌套属性"}
            onClick={beginNestedEdit}
          >{pagePropertiesReadOnly() ? "查看" : "编辑"}</button>
          <Show when={!pagePropertiesReadOnly()}>
            <button class="yaml-property-edit" title="编辑这段原始 YAML" onClick={beginRawEdit}>原文</button>
          </Show>
        </Show>
      </span>
    </Show>
    <Show when={nested()}>{state =>
      <NestedPropertyModal
        state={state()}
        onChange={(value) => setNestedEditor((open) => open ? { ...open, value } : open)}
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
        const hit = raw.find((entry) => String(entry?.locator ?? "") === locator) ?? raw[index];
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
    window.addEventListener("focus", refresh);
    // 文件系统变化不会穿过 iframe 送进来，低频轮询保证红点能自己出现。
    const timer = window.setInterval(refresh, 4_000);
    onCleanup(() => {
      window.removeEventListener("focus", refresh);
      window.clearInterval(timer);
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
        const label = () => missing() ? "文件已不存在" : item.exists === true ? "文件存在" : "正在检查文件";
        return (
          <span class="block-link-path-row" classList={{ "is-missing": missing() }}>
            <span class="block-link-path" title={`${item.absolute}\n${label()}`}>{item.absolute}</span>
            <span class="block-link-dots">
              <button
                type="button"
                class="block-link-dot is-explorer"
                classList={{ "is-missing": missing() }}
                title={missing() ? "文件已不存在，在资源管理器中打开所在文件夹" : "在资源管理器中打开并选中该文件"}
                aria-label="在资源管理器中打开"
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
                title={missing() ? "文件已不存在，在虚拟文档树中定位所在文件夹" : "在虚拟文档树中定位该文件"}
                aria-label="在虚拟文档树中定位"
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
