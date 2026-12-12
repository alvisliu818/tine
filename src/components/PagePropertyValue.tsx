import { createMemo, createSignal, For, Show, useContext, type JSX } from "solid-js";
import type { Format } from "../render/ast";
import {
  isLinkablePropertyKey,
  isQuotedPagePropertyValue,
  propertyKeyNorm,
} from "../render/block";
import { graphMeta } from "../graphSession";
import { InlineText, PageRef } from "../render/inline";
import { linkable_property_names } from "../render/wasm/lsdoc_wasm.js";
import { PAGE_ICON_PROPERTIES } from "../pageIconImage";
import { QueryLocationContext, queryBlockLocation, queryPageLocation } from "../render/queryLocation";
import { flushPage, setPageProperty } from "../document";
import { backend } from "../backend";
import { decodeYamlKeyAlias } from "../yamlKeyAlias";

/** The raw-YAML editor open in the page-properties rows. It lives outside the
 *  row component so a background page reload (the save that follows any edit)
 *  remounts the row without closing the editor mid-keystroke. */
const [rawEditor, setRawEditor] = createSignal<{
  page: string;
  key: string;
  draft: string;
  error?: string;
} | null>(null);

/** Cheap checks for the inline YAML editor: the entry must keep its key,
 *  indentation must stay indentation, and tabs are not YAML indentation. */
function validateRawYaml(key: string, text: string): string | null {
	const yamlKey = decodeYamlKeyAlias(key) ?? key;
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	if (!lines[0]?.trim()) return "第一行不能为空";
	const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const spellings = [
		yamlKey,
		JSON.stringify(yamlKey),
		`'${yamlKey.replace(/'/g, "''")}'`,
	].map(escape);
	if (!new RegExp(`^(?:${spellings.join("|")})[ \\t]*:`).test(lines[0])) {
		return `第一行必须以 “${yamlKey}:” 开头`;
	}
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (/^[ ]*\t/.test(line)) return "YAML 缩进不能用 Tab";
    if (!/^[ \t]/.test(line) && !/^-\s/.test(line) && !line.startsWith("#")) {
      return "嵌套行必须缩进，或写成 “- 项”";
    }
  }
  return null;
}

/** Ask the host's real YAML parser (Obsidian `parseYaml`) before writing a raw
 *  fragment. Tauri has no such method: it keeps the cheap checks above. */
async function validateRawYamlWithHost(text: string): Promise<string | null> {
  const host = backend() as unknown as {
    validateYaml?: (text: string) => Promise<{ ok?: boolean; error?: string }>;
  };
  if (!host.validateYaml) return null;
  try {
    const answer = await host.validateYaml(text);
    return answer?.ok === false ? answer.error ?? "YAML 语法错误" : null;
  } catch (error) {
    return String((error as Error)?.message ?? error);
  }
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
  const rawYaml = createMemo(() => {
    const text = props.value.trim();
    if (!text.startsWith("{") || !text.includes('"yaml"')) return null;
    try {
      const parsed = JSON.parse(text) as { yaml?: unknown };
      return typeof parsed.yaml === "string" ? parsed.yaml : null;
    } catch {
      return null;
    }
  });
  const pageName = props.page?.name ?? "";
  const editing = () => rawEditor()?.page === pageName && rawEditor()?.key === props.propertyKey;
  const draft = () => {
    const open = rawEditor();
    return open?.page === pageName && open.key === props.propertyKey ? open.draft : "";
  };
  const beginEdit = (e: MouseEvent) => {
    e.stopPropagation();
    setRawEditor({ page: pageName, key: props.propertyKey, draft: rawYaml() ?? "" });
  };
  const commit = async (e: MouseEvent) => {
    e.stopPropagation();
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
      // now, the same barrier a closed page-properties panel waits for.
      void flushPage(pageName).catch(() => undefined);
    }
    setRawEditor(null);
  };
  return (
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
          <span class="yaml-property-editor" onClick={(e) => e.stopPropagation()}>
            <textarea
              class="yaml-property-input"
              data-draft={draft()}
              value={draft()}
              spellcheck={false}
              onInput={(e) => setRawEditor({ page: pageName, key: props.propertyKey, draft: e.currentTarget.value })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape") setRawEditor(null);
              }}
            />
            <span class="yaml-property-actions">
              <button class="yaml-property-save" onClick={commit}>保存</button>
              <button class="yaml-property-cancel" onClick={(e) => { e.stopPropagation(); setRawEditor(null); }}>取消</button>
            </span>
            <Show when={rawEditor()?.error}>
              {(error) => <span class="yaml-property-error">{error()}</span>}
            </Show>
          </span>
        }>
          <code>{rawYaml()}</code>
          <Show when={props.page?.name}>
            <button class="yaml-property-edit" title="编辑这段 YAML" onClick={beginEdit}>编辑</button>
          </Show>
        </Show>
      </span>
    </Show>
  );
}
