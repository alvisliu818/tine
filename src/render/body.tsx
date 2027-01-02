import { t } from "../i18n";
import { codeWrapping } from "../codeDisplay";
import { codeGutterStyle, LineGutter } from "./LineGutter";
import { TableWrap, longCellClass } from "../components/TableWrap";
// Block-body rendering: splits a block's text lines into paragraphs, fenced
// code blocks (syntax-highlighted), and markdown tables.

import { For, Index, Show, createContext, createEffect, createMemo, createResource, createSignal, onCleanup, useContext, type Accessor, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { astText, renderInlines, renderRawHtml, renderSanitizedHtml, MathView, CopyButton } from "./inline";
import { EmojiText } from "./emoji";
import type { Block as AstBlock, Inline as AstInline, ListItem as AstListItem, Span, Format } from "./ast";
import { hiccupToHtml } from "./hiccup";
import { coarseSpanAttrs, rebulletedSourceByteToRawByte, utf8ByteToUtf16Offset, type SpanDomAttrs } from "./spans";
import { evalCalc } from "../editor/calc";
import { toggleListItemAtIndex, formatForBlock, node as docNode } from "../document";
import { PropertyRows } from "./PropertyRows";
import { isPropertyLine } from "./block";
import { TableV2, tableV2Options, type TableV2Options } from "./tableV2";
import { isQuarantined, parserReady } from "./parse";
import { parseBody, renderedProperties, stripPlanningLines, inlineText } from "./facets";
import { createNearBlockMount } from "../createNearBlockMount";
import { BeginQuery } from "../components/BeginQuery";
import { inspectBeginQuery } from "./beginQuery";
import { readOr } from "../resourceRead";
import "./codeBlock.css";
import { QueryMacro } from "../components/Macro";
import { hasQueryMacroCandidate, queryMacroRenderExtents, queryMacroRenderRun } from "./queryMacroRender";
import { PeekContext } from "./PeekPopup";
import { CodeLanguage } from "./CodeLanguage";
import { loadHljs } from "./hljs";
import { codeFoldRanges, splitHighlightedCodeLines } from "./codeFolding";
import { isMermaidLang, mermaidErrorMessage, renderMermaid, type MermaidTheme } from "./mermaid";

function escapeHtml(code: string): string {
  return code.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

// Reading-view fold memory. Code cards are virtualized, and editing swaps the
// card for an editor: keeping collapsed starts here lets a fold survive both
// events for as long as the block's code is unchanged.
const codeFoldMemory = new Map<string, { signature: string; collapsed: number[] }>();

function codeSignature(code: string): string {
  let hash = 2166136261;
  for (let i = 0; i < code.length; i++) {
    hash ^= code.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${code.length}:${hash >>> 0}`;
}

function codeFoldKey(blockId: string | undefined, spanAttrs: SpanDomAttrs | undefined): string {
  if (!blockId) return "";
  return `${blockId}:${spanAttrs?.["data-so"] ?? ""}`;
}

// A fenced code block: renders escaped (plain) immediately, then upgrades to
// syntax-highlighted once highlight.js loads. The highlight result is memoized
// (highlightAuto is expensive) so re-renders don't re-tokenize.
function CodeBlock(props: { code: string; lang: string; spanAttrs?: SpanDomAttrs; blockId?: string }): JSX.Element {
  const editSource = useContext(BodySourceContext)?.codeEditAction;
  const lines = createMemo(() => (props.code.endsWith("\n") ? props.code.slice(0, -1) : props.code).split("\n"));
  const [hljs] = createResource(loadHljs);
  const html = createMemo(() => {
    const h = readOr(hljs, undefined, "highlight.js");
    if (!h) return escapeHtml(props.code);
    try {
      if (props.lang && h.getLanguage(props.lang)) {
        return h.highlight(props.code, { language: props.lang }).value;
      }
      return h.highlightAuto(props.code).value;
    } catch {
      return escapeHtml(props.code);
    }
  });

  const foldKey = () => codeFoldKey(props.blockId, props.spanAttrs);
  const signature = createMemo(() => codeSignature(props.code));
  const [collapsed, setCollapsed] = createSignal<ReadonlySet<number>>((() => {
    const key = foldKey();
    if (!key) return new Set<number>();
    const stored = codeFoldMemory.get(key);
    return stored && stored.signature === signature()
      ? new Set(stored.collapsed)
      : new Set<number>();
  })());

  let lastCode = props.code;
  createEffect(() => {
    if (props.code === lastCode) return;
    lastCode = props.code;
    setCollapsed(new Set<number>());
    const key = foldKey();
    if (key) codeFoldMemory.delete(key);
  });

  const rememberCollapsed = (next: ReadonlySet<number>) => {
    const key = foldKey();
    if (!key) return;
    if (next.size === 0) {
      codeFoldMemory.delete(key);
      return;
    }
    if (codeFoldMemory.size >= 400) {
      const oldest = codeFoldMemory.keys().next().value;
      if (oldest !== undefined) codeFoldMemory.delete(oldest);
    }
    codeFoldMemory.set(key, { signature: signature(), collapsed: [...next] });
  };

  const foldRanges = createMemo(() => codeFoldRanges(lines(), props.lang));
  const activeCollapsed = createMemo<ReadonlySet<number>>(() => {
    const ranges = foldRanges();
    const next = new Set<number>();
    for (const start of collapsed()) if (ranges.has(start)) next.add(start);
    return next;
  });
  const layout = createMemo(() => {
    const ranges = foldRanges();
    const active = activeCollapsed();
    const hidden = new Set<number>();
    const visible: number[] = [];
    const visibleFolds = new Map<number, { end: number; collapsed: boolean }>();
    const badgeStarts = new Set<number>();
    const count = lines().length;
    for (let i = 0; i < count; i++) {
      if (hidden.has(i)) continue;
      visible.push(i);
      const end = ranges.get(i);
      if (end === undefined || end >= count) continue;
      const isCollapsed = active.has(i);
      visibleFolds.set(i, { end, collapsed: isCollapsed });
      if (isCollapsed) {
        badgeStarts.add(i);
        for (let j = i + 1; j <= end; j++) hidden.add(j);
        i = end;
      }
    }
    return { hidden, visible, visibleFolds, badgeStarts };
  });
  const hasCollapsed = () => layout().badgeStarts.size > 0;
  const highlightedLines = createMemo(() => splitHighlightedCodeLines(html(), lines().length));

  const toggleFold = (start: number) => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(start)) next.delete(start);
      else next.add(start);
      rememberCollapsed(next);
      return next;
    });
  };
  const foldTitle = (start: number, end: number, isCollapsed: boolean) =>
    t(isCollapsed ? "render-unfold-code-lines" : "render-fold-code-lines", {
      start: start + 1,
      end: end + 1,
    });

  return (
    <div class="code-block-wrap">
      <pre class="code-block" style={codeGutterStyle(lines().length)} classList={{ "code-wrapping": codeWrapping() }} {...(props.spanAttrs ?? {})}>
        {/* GH #970: the gutter lives inside the code, so its mirror inherits the code's text layout. */}
        <code class="hljs">
          <LineGutter
            lines={lines()}
            code
            visible={layout().visible}
            folds={layout().visibleFolds}
            onToggleFold={toggleFold}
            foldTitle={foldTitle}
          />
          <Show when={hasCollapsed()} fallback={<span class="code-text" innerHTML={html()} />}>
            <span class="code-text">
              <Index each={lines()}>
                {(_line, i) => {
                  const hidden = () => layout().hidden.has(i);
                  const folded = () => layout().badgeStarts.has(i);
                  const rangeEnd = () => foldRanges().get(i);
                  return (
                    <span class="code-line" classList={{ "code-line-folded": hidden() }} aria-hidden={hidden() ? "true" : undefined}>
                      <span innerHTML={highlightedLines()[i] ?? ""} />
                      <Show when={folded() && rangeEnd() !== undefined}>
                        <button
                          type="button"
                          class="code-fold-badge"
                          aria-label={foldTitle(i, rangeEnd() ?? i, true)}
                          title={foldTitle(i, rangeEnd() ?? i, true)}
                          onPointerDown={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleFold(i);
                          }}
                        />
                      </Show>
                      {i < lines().length - 1 || props.code.endsWith("\n") ? "\n" : ""}
                    </span>
                  );
                }}
              </Index>
            </span>
          </Show>
        </code>
      </pre>
      <CodeLanguage lang={props.lang} onEdit={props.spanAttrs && editSource?.() ? () => editSource()?.(Number(props.spanAttrs!["data-so"])) : undefined} />
      <CopyButton text={props.code} title={t("render-copy-code")} class="code-copy" />
    </div>
  );
}

// A ```mermaid fence: draws the diagram with mermaid.js. The library (and each
// diagram type's chunk) loads on first use; until it has drawn, or when the
// source is invalid, the ordinary code card stays visible so nothing is lost.
// Diagrams follow the active document theme and re-draw when it changes.
function documentMermaidTheme(): MermaidTheme {
  return typeof document !== "undefined" && document.documentElement?.getAttribute("data-theme") === "dark"
    ? "dark"
    : "light";
}

function MermaidBlock(props: { code: string; lang: string; spanAttrs?: SpanDomAttrs; blockId?: string }): JSX.Element {
  const editSource = useContext(BodySourceContext)?.codeEditAction;
  const [mode, setMode] = createSignal<MermaidTheme>(documentMermaidTheme());
  const [diagram, setDiagram] = createSignal<{ source: string; svg: string } | null>(null);
  const [error, setError] = createSignal<{ source: string; message: string } | null>(null);

  createEffect(() => {
    if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
    const observer = new MutationObserver(() => setMode(documentMermaidTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    onCleanup(() => observer.disconnect());
  });

  createEffect(() => {
    const source = props.code;
    const theme = mode();
    if (source.trim() === "") {
      setDiagram(null);
      setError(null);
      return;
    }
    let cancelled = false;
    onCleanup(() => { cancelled = true; });
    renderMermaid(source, theme).then(
      (result) => {
        if (cancelled) return;
        setError(null);
        setDiagram({ source, svg: result.svg });
      },
      (reason) => {
        if (cancelled) return;
        setDiagram(null);
        setError({ source, message: mermaidErrorMessage(reason) || t("render-mermaid-error") });
      },
    );
  });

  const shown = () => {
    const drawn = diagram();
    return drawn && drawn.source === props.code ? drawn : null;
  };
  const failure = () => {
    const failed = error();
    return failed && failed.source === props.code ? failed : null;
  };

  return (
    <Show
      when={shown()}
      fallback={
        <>
          <Show when={failure()}>
            {(failed) => (
              <div class="mermaid-error" role="alert">
                <span class="mermaid-error-title">{t("render-mermaid-error")}</span>
                <span class="mermaid-error-detail">{failed().message}</span>
              </div>
            )}
          </Show>
          <CodeBlock code={props.code} lang={props.lang} spanAttrs={props.spanAttrs} blockId={props.blockId} />
        </>
      }
    >
      {(drawn) => (
        <div class="code-block-wrap mermaid-block-wrap" {...(props.spanAttrs ?? {})}>
          <div class="mermaid-block" innerHTML={drawn().svg} />
          <CodeLanguage lang={props.lang} onEdit={props.spanAttrs && editSource?.() ? () => editSource()?.(Number(props.spanAttrs!["data-so"])) : undefined} />
          <CopyButton text={props.code} title={t("render-copy-code")} class="code-copy" />
        </div>
      )}
    </Show>
  );
}

// A ```calc block: each input line on the left, its evaluated result on the
// right (Logseq's calculator). The raw text is unchanged — render-only.
// Exported so the editor can show the SAME live results panel while you type.
export function CalcBlock(props: { src: string; spanAttrs?: SpanDomAttrs }): JSX.Element {
  const lines = createMemo(() => evalCalc(props.src));
  return (
    <div class="calc-block" {...(props.spanAttrs ?? {})}>
      <For each={lines()}>
        {(ln, i) => (
          <>
            <div class="calc-lineno">{i() + 1}</div>
            <div class="calc-in" classList={{ "calc-error": !!ln.error }}>{ln.input || " "}</div>
            <div class="calc-out" classList={{ "calc-error": !!ln.error }}>
              {ln.output ?? ""}
              <Show when={ln.output !== null && !ln.error}>
                <CopyButton text={ln.output!} title={t("render-copy-result")} class="calc-copy" />
              </Show>
            </div>
          </>
        )}
      </For>
    </div>
  );
}

// ===========================================================================
// AST block renderer (lsdoc). Renders a Tine block's parsed `Block[]`. The FIRST
// node is the header (bullet/heading); Block.tsx wraps it with marker/priority/
// heading chrome, so here we just render each block's content.
// See subagent-tasks/notes/ast-render-contract.md.
// ===========================================================================

const CALLOUT_TYPES = ["note", "tip", "important", "caution", "warning", "pinned"];

// OG 6e7afa8eb ui/admonition maps these six types to svg/note, svg/tip,
// svg/important, svg/caution, svg/warning, and svg/pinned respectively
// (og/src/main/frontend/ui.cljs:825-840); block dispatches the same types at
// og/src/main/frontend/components/block.cljs:3286-3302. Use Tine's existing
// Twemoji image renderer while preserving that one-distinct-icon-per-type contract.
const ADMONITION_ICONS: Record<string, string> = {
  note: "📝",
  tip: "💡",
  important: "❗",
  caution: "⚠️",
  warning: "🚨",
  pinned: "📌",
};

function AdmonitionIcon(props: { type: string }): JSX.Element {
  return (
    <span
      class={`admonition-icon admonition-icon-${props.type}`}
      role="img"
      aria-label={t("render-icon", { name: String(props.type) })}
      title={`${props.type[0].toUpperCase()}${props.type.slice(1)}`}
    >
      <EmojiText text={ADMONITION_ICONS[props.type]} />
    </span>
  );
}

function isInlineFlow(b: AstBlock): boolean {
  return b.kind === "paragraph" || b.kind === "bullet" || b.kind === "heading";
}

/** An inline-flow block with NO visible content — empty inlines or only whitespace /
 *  line breaks. An empty block body (`- `) parses to `[empty bullet, paragraph " "]`,
 *  which `renderBlocks` would `<br>`-join into a stray second line box (≈2 lines tall) —
 *  making an empty/spacer bullet ~25px taller than its editor and jump on click (issue
 *  #12). Dropping these renders an empty block as one empty line (min-height keeps it
 *  clickable), matching the editor's height. */
function isEmptyInlineFlow(b: AstBlock): boolean {
  if (b.kind !== "paragraph" && b.kind !== "bullet" && b.kind !== "heading") return false;
  return b.inline.every(
    (i) => (i.k === "plain" && i.text.trim() === "") || i.k === "break" || i.k === "hardbreak"
  );
}

/** Render a Tine block's parsed content (`Block[]`). Consecutive inline-flow
 *  blocks (header + continuation paragraphs) are `<br>`-joined to match the old
 *  line-stacked look; block-level constructs render standalone. */
export function renderBlocks(
  blocks: AstBlock[],
  blockId?: string,
  headingLevel?: number | null,
  macroExpansion = false,
  format: Format = "md",
  tableOptions?: TableV2Options,
): JSX.Element {
  const propertyEntries = renderedProperties(blocks, format);
  const displayBlocks = withQuoteListBlocks(
    withBlockLists(
      blocks.filter(block => block.kind !== "properties" || block.props === propertyEntries),
      format,
    ),
  );
  const content = (
    <For each={displayBlocks}>
      {(b, i) => (
        <>
          <Show when={i() > 0 && isInlineFlow(b) && isInlineFlow(displayBlocks[i() - 1])}>
            <br />
          </Show>
          {/* A `# heading` block's size applies ONLY to the heading's own line (the
              first inline-flow node), NOT to continuation constructs in the same block
              (e.g. a `> quote` under it) — matching OG. The heading level comes from
              the facet cache (facetsOf); we wrap just block 0. */}
          <Show when={i() === 0 && headingLevel && isInlineFlow(b) && b.kind !== "heading"} fallback={renderBlock(b, blockId, macroExpansion, format, tableOptions)}>
            <span class={`heading-text h${headingLevel}`} {...(coarseSpanAttrs(b.span) ?? {})}>{renderBlock(b, blockId, macroExpansion, format, tableOptions)}</span>
          </Show>
        </>
      )}
    </For>
  );
  if (!isQuarantined(blocks)) return content;
  return (
    <span class="parse-quarantine" title={t("render-this-block-couldn-t-be-parsed-and-is-shown-as-raw-text")}>
      {content}
    </span>
  );
}

function renderBlock(b: AstBlock, blockId?: string, macroExpansion = false, format: Format = "md", tableOptions?: TableV2Options): JSX.Element {
  switch (b.kind) {
    case "paragraph":
    case "bullet":
      return renderInlines(b.inline, blockId, true, macroExpansion, format);
    case "heading": {
      // A heading on a CONTINUATION line of a multiline block (i.e. not blocks[0],
      // which renderBlocks styles from the facet cache) must still render at its
      // own ATX size — Heading carries the size in `.size` (`.level` is nesting).
      // Clamp to h1..h6; an out-of-range/absent size renders as plain inline text.
      const sz = b.size;
      return sz != null && sz >= 1 && sz <= 6
        ? <span class={`heading-text h${sz}`} {...(coarseSpanAttrs(b.span) ?? {})}>{renderInlines(b.inline, blockId, true, macroExpansion, format)}</span>
        : renderInlines(b.inline, blockId, true, macroExpansion, format);
    }
    case "src":
      return b.lang === "calc"
        ? <CalcBlock src={b.code} spanAttrs={coarseSpanAttrs(b.span)} />
        : isMermaidLang(b.lang)
          ? <MermaidBlock code={b.code} lang={b.lang} spanAttrs={coarseSpanAttrs(b.span)} blockId={blockId} />
          : <CodeBlock code={b.code} lang={b.lang} spanAttrs={coarseSpanAttrs(b.span)} blockId={blockId} />;
    case "example":
      return <CodeBlock code={b.code} lang="" spanAttrs={coarseSpanAttrs(b.span)} blockId={blockId} />;
    case "quote":
      return renderQuote(b, blockId, macroExpansion, format, tableOptions);
    case "custom":
      return renderCustom(b, blockId, macroExpansion, format, tableOptions);
    case "list":
      return <AstList items={b.items} blockId={blockId} spanAttrs={coarseSpanAttrs(b.span)} macroExpansion={macroExpansion} format={format} tableOptions={tableOptions} />;
    case "table":
      return renderTable(b, blockId, macroExpansion, format, tableOptions);
    case "properties":
      return renderProps(b, blockId, macroExpansion, format);
    case "hr":
      return <hr class="md-hr" {...(coarseSpanAttrs(b.span) ?? {})} />;
    case "displayed_math":
      return <MathView tex={b.text} display={true} spanAttrs={coarseSpanAttrs(b.span)} />;
    case "latex_env":
      return <MathView tex={`\\begin{${b.name}}${b.content}\\end{${b.name}}`} display={true} spanAttrs={coarseSpanAttrs(b.span)} />;
    case "raw_html":
      return renderRawHtml(b.text, coarseSpanAttrs(b.span), blockId);
    case "footnote_def":
      return (
        <div class="footnote-def" {...(coarseSpanAttrs(b.span) ?? {})}>
          <sup class="footnote-ref">{b.name}</sup> {renderInlines(b.inline, blockId, true, macroExpansion, format)}
        </div>
      );
    case "drawer":
    case "directive":
    case "comment":
      return null; // org drawers / `#+KEY:` keywords / `# comment` — not rendered
    case "hiccup":
      // OG 6e7afa8eb inserts direct block Hiccup only after safe-read,
      // serialization, and sanitization
      // (src/main/frontend/components/block.cljs:1554-1562 and
      // src/main/frontend/components/block.cljs:3266-3271). Tine's bounded
      // transcriber is the safe-read equivalent.
      const html = hiccupToHtml(b.v);
      if (html !== null) return renderSanitizedHtml(html, coarseSpanAttrs(b.span), blockId);
      return <span class="ast-hiccup" {...(coarseSpanAttrs(b.span) ?? {})}>{b.v}</span>;
  }
}

// A `> [!NOTE]` callout (GitHub-flavoured) arrives as a `quote` whose first
// paragraph's leading plain text is `[!TYPE] …` — re-detect it. (Org `#+BEGIN_NOTE`
// is a `custom` block, handled in renderCustom.) Otherwise render a blockquote.
// The lead run is returned too: the view draws the title as raw text, and so does the editor.
export function calloutLead(b: Extract<AstBlock, { kind: "quote" }>): { lead: AstInline; match: RegExpExecArray } | null {
  const first = b.children[0];
  const lead = first?.kind === "paragraph" ? first.inline[0] : undefined;
  const match = lead?.k === "plain" ? /^\[!(\w+)\]\s*(.*)$/.exec(lead.text) : null;
  return lead && match ? { lead, match } : null;
}

// mldoc/lsdoc keep `- item` lines inside a `>` quote as paragraph text (bullets
// are suppressed in blockquote bodies). Re-parse quote paragraphs whose first
// line is a list marker into real list blocks so `> - 想` renders as a list.
const QUOTE_LIST_LINE = /^\s*(?:[-*+]|\d+[.)])\s/;
const QUOTE_LIST_ITEM = /^(\s*)([-*+]|(\d+)[.)])\s+(.*)$/;

/** `> - item` lazy lines keep their `>` prefix when lsdoc moves them out of the
 *  quote; strip it per line before matching list markers. */
function stripQuotePrefix(line: string): string {
  const m = /^\s*>\s?(.*)$/.exec(line);
  return m ? m[1] : line;
}

/** Like `inlineText`, but soft/hard breaks contribute newlines (the quote-list
 *  transform splits paragraphs back into source lines). */
function inlineLinesText(inlines: readonly AstInline[]): string {
  let out = "";
  for (const i of inlines) {
    if (i.k === "break" || i.k === "hardbreak") out += "\n";
    else out += inlineText([i]);
  }
  return out;
}

/** Split an inline run into source lines at soft/hard breaks. */
function inlineLines(inlines: readonly AstInline[]): AstInline[][] {
  const lines: AstInline[][] = [[]];
  for (const i of inlines) {
    if (i.k === "break" || i.k === "hardbreak") lines.push([]);
    else lines[lines.length - 1]!.push(i);
  }
  return lines;
}

/** Drop the first `count` plain-text characters of an inline run (the quote
 *  and list-marker prefix), keeping the remaining inline nodes and their spans.
 *  Returns null when non-plain content appears inside the prefix. */
function dropPlainPrefix(inlines: readonly AstInline[], count: number): AstInline[] | null {
  const out: AstInline[] = [];
  let left = count;
  for (let idx = 0; idx < inlines.length; idx++) {
    if (left === 0) {
      out.push(...inlines.slice(idx));
      return out;
    }
    const node = inlines[idx]!;
    if (node.k !== "plain") return null;
    if (node.text.length <= left) {
      left -= node.text.length;
      continue;
    }
    const { span_map: _spanMap, ...rest } = node;
    out.push({
      ...rest,
      text: node.text.slice(left),
      ...(node.span ? { span: [node.span[0] + left, node.span[1]] as [number, number] } : {}),
    });
    out.push(...inlines.slice(idx + 1));
    return out;
  }
  return left === 0 ? out : null;
}

function quoteListItems(inlines: readonly AstInline[]): AstListItem[] | null {
  const items: AstListItem[] = [];
  for (const lineInlines of inlineLines(inlines)) {
    const raw = inlineText(lineInlines);
    const line = stripQuotePrefix(raw);
    // The blank `>` line separating quote blocks stays inside the paragraph
    // lsdoc splits out; it is not a list item.
    if (line.trim().length === 0) continue;
    if (!QUOTE_LIST_LINE.test(line)) return null;
    const m = QUOTE_LIST_ITEM.exec(line);
    if (!m) return null;
    // Strip the quote prefix and list marker from the line's own inline nodes
    // instead of re-parsing plain text, so bold/code/links inside the item stay.
    const quotePrefix = /^\s*>\s?/.exec(raw);
    const prefixLen = (quotePrefix ? quotePrefix[0].length : 0) + (m[0].length - m[4].length);
    const body = dropPlainPrefix(lineInlines, prefixLen);
    if (body === null) return null;
    const ordered = m[3] !== undefined;
    const number = ordered ? Number(m[3]) : undefined;
    items.push({
      ordered,
      ...(number !== undefined ? { number } : {}),
      indent: m[1].length,
      content: [{ kind: "paragraph", inline: body }],
      items: [],
    });
  }
  return items;
}

function quoteChildrenWithLists(b: Extract<AstBlock, { kind: "quote" | "custom" }>): AstBlock[] {
  if (!parserReady()) return b.children;
  return b.children.flatMap((child): AstBlock[] => {
    if (child.kind !== "paragraph") return [child];
    const text = inlineLinesText(child.inline);
    if (!QUOTE_LIST_LINE.test(stripQuotePrefix(text))) return [child];
    const items = quoteListItems(child.inline);
    if (!items?.length) return [child];
    return [{ kind: "list", items }];
  });
}

function isQuoteWrapper(b: AstBlock | undefined): b is Extract<AstBlock, { kind: "quote" | "custom" }> {
  return !!b && (b.kind === "quote" || (b.kind === "custom" && b.name.toLowerCase() === "quote"));
}

function stripPlainPrefix(inlines: AstInline[], chars: number): AstInline[] {
  const first = inlines[0];
  if (!first || first.k !== "plain" || first.text.length < chars) return inlines;
  const text = first.text.slice(chars);
  const { span_map: _spanMap, ...rest } = first;
  const next: AstInline = {
    ...rest,
    text,
    ...(first.span ? { span: [first.span[0] + chars, first.span[1]] as [number, number] } : {}),
  };
  return text ? [next, ...inlines.slice(1)] : inlines.slice(1);
}

interface BlockListMarker {
  ordered: boolean;
  width: number;
  number?: number;
}

function blockListMarker(inline: AstInline[]): BlockListMarker | null {
  const first = inline[0];
  if (!first || first.k !== "plain") return null;
  const unordered = /^[-*+][ \t]+/.exec(first.text);
  if (unordered) return { ordered: false, width: unordered[0].length };
  const ordered = /^(\d+)[.)][ \t]+/.exec(first.text);
  if (ordered) return { ordered: true, width: ordered[0].length, number: Number(ordered[1]) };
  return null;
}

function leadingPlainWhitespace(inline: AstInline[]): number {
  const first = inline[0];
  if (!first || first.k !== "plain") return 0;
  return /^[ \t]*/.exec(first.text)![0].length;
}

function withoutTrailingBreak(inline: AstInline[]): AstInline[] {
  let end = inline.length;
  while (end > 0 && (inline[end - 1]!.k === "break" || inline[end - 1]!.k === "hardbreak")) end--;
  return end === inline.length ? inline : inline.slice(0, end);
}

function stripDashCheckbox(inline: AstInline[]): { inline: AstInline[]; checkbox?: boolean } {
  const first = inline[0];
  if (!first || first.k !== "plain") return { inline };
  const match = /^\[([ xX])\](?:\s+|$)/.exec(first.text);
  if (!match) return { inline };
  return {
    inline: stripPlainPrefix(inline, match[0].length),
    checkbox: match[1]!.toLowerCase() === "x",
  };
}

function isUnorderedList(b: AstBlock): b is Extract<AstBlock, { kind: "list" }> {
  return b.kind === "list" && b.items.length > 0 && b.items.every((item) => !item.ordered);
}

function isOrderedList(b: AstBlock): b is Extract<AstBlock, { kind: "list" }> {
  return b.kind === "list" && b.items.length > 0 && b.items.every((item) => item.ordered);
}

/** Markdown `- item` lines inside one outline block arrive as BulletBlocks
 *  (lsdoc wraps the body as a bullet, so dash lines parse as nested bullets)
 *  while `*`, `+` and ordered lists arrive as ListBlocks. A block that starts
 *  directly with a Markdown list marker keeps that first marker as literal text
 *  in the wrapper bullet, followed by the rest as a ListBlock or bullets. An
 *  ordered first line can also be followed by indented continuation paragraphs
 *  before its `2.` list block arrives. Rebuild runs of these as real Markdown
 *  lists, keeping inline markup/spans, nesting and togglable `[ ]`/`[x]` task
 *  checkboxes. A block's ordinary first line stays a paragraph. */
export function withBlockLists(blocks: AstBlock[], format: Format): AstBlock[] {
  if (format !== "md") return blocks;
  const out: AstBlock[] = [];
  for (let i = 0; i < blocks.length; ) {
    const b = blocks[i]!;
    // A Markdown heading `## 5. Title` arrives as a bullet with `size`; its
    // text may begin with what looks like a list marker, but it is a heading.
    const marker = i === 0 && b.kind === "bullet" && b.size == null ? blockListMarker(b.inline) : null;
    if (b.kind !== "bullet" || b.size != null || (i === 0 && !marker)) {
      out.push(b);
      i++;
      continue;
    }
    const roots: AstListItem[] = [];
    const stack: { indent: number; item: AstListItem }[] = [];
    let spanStart: number | undefined;
    let spanEnd: number | undefined;
    const cover = (block: AstBlock, startOverride?: number) => {
      const span = block.span;
      if (!span) return;
      const start = startOverride ?? span[0];
      spanStart = spanStart === undefined ? start : Math.min(spanStart, start);
      spanEnd = spanEnd === undefined ? span[1] : Math.max(spanEnd, span[1]);
    };
    const add = (item: AstListItem) => {
      while (stack.length && item.indent <= stack[stack.length - 1]!.indent) stack.pop();
      if (stack.length) stack[stack.length - 1]!.item.items.push(item);
      else roots.push(item);
      stack.push({ indent: item.indent, item });
    };
    const addExisting = (list: Extract<AstBlock, { kind: "list" }>) => {
      const visit = (item: AstListItem) => {
        const { items: children, ...rest } = item;
        const copy: AstListItem = { ...rest, items: [] };
        add(copy);
        for (const child of children) visit(child);
      };
      for (const item of list.items) visit(item);
    };
    let j = i;
    if (marker?.ordered) {
      // The wrapper bullet's span starts at the synthetic `- ` prefix; the
      // block body's first line starts two bytes later (preview subtracts 2).
      cover(b, Math.max(2, b.span?.[0] ?? 2));
      const task = stripDashCheckbox(stripPlainPrefix(b.inline, marker.width));
      const firstItem: AstListItem = {
        ordered: true,
        number: marker.number,
        indent: 0,
        content: [{ kind: "paragraph", inline: task.inline }],
        items: [],
        ...(task.checkbox !== undefined ? { checkbox: task.checkbox } : {}),
      };
      add(firstItem);
      j = i + 1;
      // Indented paragraphs before the `2.` ListBlock belong to item 1. lsdoc
      // bundles the same paragraphs inside each later item; dedent them the
      // same way so their first and wrapped lines align under the list content.
      while (j < blocks.length) {
        const cont = blocks[j]!;
        if (cont.kind !== "paragraph") break;
        const ws = leadingPlainWhitespace(cont.inline);
        if (ws === 0) break;
        cover(cont);
        firstItem.content.push({
          kind: "paragraph",
          inline: withoutTrailingBreak(stripPlainPrefix(cont.inline, Math.min(ws, marker.width))),
        });
        j++;
      }
      while (j < blocks.length) {
        const cur = blocks[j]!;
        if (!isOrderedList(cur)) break;
        cover(cur);
        addExisting(cur);
        j++;
      }
      out.push({
        kind: "list",
        items: roots,
        ...(spanStart !== undefined && spanEnd !== undefined ? { span: [spanStart, spanEnd] } : {}),
      });
      i = j;
      continue;
    }
    const firstMarker = marker?.width ?? 0;
    while (j < blocks.length) {
      const cur = blocks[j]!;
      if (cur.kind === "bullet" && cur.size == null) {
        const bullet = cur as Extract<AstBlock, { kind: "bullet" }>;
        // The wrapper bullet's span starts at the synthetic `- ` prefix; the
        // block body's first line starts two bytes later (preview subtracts 2).
        cover(bullet, j === i && firstMarker > 0 ? Math.max(2, bullet.span?.[0] ?? 2) : undefined);
        let inline = bullet.inline;
        if (j === i && firstMarker > 0) inline = stripPlainPrefix(inline, firstMarker);
        const task = stripDashCheckbox(inline);
        inline = task.inline;
        const depth = Math.max(0, Math.floor((bullet.level - 1) / 2));
        add({
          ordered: false,
          indent: depth * 2,
          content: [{ kind: "paragraph", inline }],
          items: [],
          ...(task.checkbox !== undefined ? { checkbox: task.checkbox } : {}),
        });
        j++;
        continue;
      }
      if (isUnorderedList(cur)) {
        cover(cur);
        addExisting(cur);
        j++;
        continue;
      }
      break;
    }
    out.push({
      kind: "list",
      items: roots,
      ...(spanStart !== undefined && spanEnd !== undefined ? { span: [spanStart, spanEnd] } : {}),
    });
    i = j;
  }
  return out;
}

/** Whether `next` continues the same blockquote as `prev`: lsdoc splits one
 *  continuous quote into quote / lazy-list-paragraph / quote pieces whose
 *  source spans meet exactly, while two separate blockquotes always have a
 *  blank line (a span gap) between them. */
function continuesQuote(prev: AstBlock | undefined, next: AstBlock): prev is Extract<AstBlock, { kind: "quote" }> {
  return !!prev && prev.kind === "quote" && next.kind === "quote"
    && prev.span !== undefined && next.span !== undefined && prev.span[1] === next.span[0];
}

/** Merge a split-off quote piece back into the previous quote, else append it. */
function pushQuotePiece(out: AstBlock[], quote: Extract<AstBlock, { kind: "quote" }>): void {
  const prev = out[out.length - 1];
  if (prev && continuesQuote(prev, quote)) {
    out[out.length - 1] = {
      ...prev,
      children: [...prev.children, ...quote.children],
      span: [prev.span![0], quote.span![1]],
    };
    return;
  }
  out.push(quote);
}

/** Quote-list blocks: lsdoc keeps `- item` lines inside `>` quotes as plain
 *  paragraph/bullet text (and splits lazy `> - item` lines out of the quote
 *  with their `>` prefix intact, along with any blank `>` lines). Any
 *  bullet/paragraph whose lines — after stripping `> ` prefixes — are all list
 *  markers renders as a real list. A list promoted right after a quote joins
 *  that same quote, and quote pieces lsdoc split apart rejoin it, so the whole
 *  construct renders inside one continuous blockquote rather than as boxes. */
function withQuoteListBlocks(blocks: AstBlock[]): AstBlock[] {
  const out: AstBlock[] = [];
  for (const b of blocks) {
    if (b.kind === "quote") {
      pushQuotePiece(out, b);
      continue;
    }
    if ((b.kind !== "bullet" && b.kind !== "paragraph") || (b.kind === "bullet" && b.size != null)) {
      out.push(b);
      continue;
    }
    const rawLines = inlineLinesText(b.inline).split("\n");
    const stripped = rawLines.map(stripQuotePrefix);
    const nonblank = stripped.filter((line) => line.trim().length > 0);
    if (nonblank.length === 0 || !nonblank.every((line) => QUOTE_LIST_LINE.test(line))) {
      out.push(b);
      continue;
    }
    const quoted = rawLines.some((line) => /^\s*>/.test(line));
    const prev = out[out.length - 1];
    const afterQuote = isQuoteWrapper(prev);
    if (!quoted && !afterQuote) {
      out.push(b);
      continue;
    }
    const items = quoteListItems(b.inline);
    if (!items?.length) {
      out.push(b);
      continue;
    }
    if (afterQuote) {
      const span = prev.kind === "quote" && prev.span && b.span && prev.span[1] === b.span[0]
        ? [prev.span[0], b.span[1]] as Span
        : undefined;
      out[out.length - 1] = {
        ...prev,
        children: [...prev.children, { kind: "list", items }],
        ...(span ? { span } : {}),
      } as AstBlock;
      continue;
    }
    // The promoted list IS the quote's body: keep the blockquote wrapper so
    // `> - 想` renders quote-styled, not as a bare top-level list.
    out.push({ kind: "quote", children: [{ kind: "list", items }], ...(b.span ? { span: b.span } : {}) });
  }
  return out;
}

function renderQuote(b: Extract<AstBlock, { kind: "quote" }>, blockId?: string, macroExpansion = false, format: Format = "md", tableOptions?: TableV2Options): JSX.Element {
  const first = b.children[0];
  const m = calloutLead(b)?.match;
  if (m && first.kind === "paragraph") {
    const type = m[1].toLowerCase();
    // Split the lead paragraph at the FIRST soft break: the `[!TYPE]` text remainder
    // (`m[2]`) plus the inline markup BEFORE the break is the TITLE; everything after
    // begins the BODY. (lsdoc v0.2.3: `> [!NOTE] Heads **up**` keeps `**up**` in the
    // title, not the body — previously it spilled into the body.)
    const titleText = m[2];
    const afterLead = first.inline.slice(1);
    const brk = afterLead.findIndex((n) => n.k === "break");
    const titleMarkup = brk === -1 ? afterLead : afterLead.slice(0, brk);
    const bodyInlines = brk === -1 ? [] : afterLead.slice(brk + 1);
    const titleEmpty = titleText.trim() === "" && titleMarkup.length === 0;
    const bodyChildren: AstBlock[] = bodyInlines.length
      ? [{ kind: "paragraph", inline: bodyInlines }, ...b.children.slice(1)]
      : b.children.slice(1);
    return (
      <div class={`callout callout-${type}`} {...(coarseSpanAttrs(b.span) ?? {})}>
        <div class="callout-title">
          <Show when={!titleEmpty} fallback={type.toUpperCase()}>
            {titleText}
            {renderInlines(titleMarkup, blockId, true, macroExpansion, format)}
          </Show>
        </div>
        <div class="callout-body">{renderBlocks(bodyChildren, blockId, undefined, macroExpansion, format, tableOptions)}</div>
      </div>
    );
  }
  return <blockquote class="md-quote" {...(coarseSpanAttrs(b.span) ?? {})}>{renderBlocks(quoteChildrenWithLists(b), blockId, undefined, macroExpansion, format, tableOptions)}</blockquote>;
}

function renderCustom(b: Extract<AstBlock, { kind: "custom" }>, blockId?: string, macroExpansion = false, format: Format = "md", tableOptions?: TableV2Options): JSX.Element {
  const type = b.name.toLowerCase();
  if (CALLOUT_TYPES.includes(type)) {
    return (
      <div class={`callout callout-${type}`} {...(coarseSpanAttrs(b.span) ?? {})}>
        <div class="callout-title"><AdmonitionIcon type={type} />{type.toUpperCase()}</div>
        <Show when={b.children.length > 0}>
          <div class="callout-body">{renderBlocks(b.children, blockId, undefined, macroExpansion, format, tableOptions)}</div>
        </Show>
      </div>
    );
  }
  if (type === "quote") return <blockquote class="md-quote" {...(coarseSpanAttrs(b.span) ?? {})}>{renderBlocks(quoteChildrenWithLists(b), blockId, undefined, macroExpansion, format, tableOptions)}</blockquote>;  // OG 6e7afa8eb preserves non-special Custom blocks in a div whose class is
  // the custom name (og/src/main/frontend/components/block.cljs:3309-3313).
  return <div class={type} {...(coarseSpanAttrs(b.span) ?? {})}>{renderBlocks(b.children, blockId, undefined, macroExpansion, format, tableOptions)}</div>;
}

function renderTable(b: Extract<AstBlock, { kind: "table" }>, blockId?: string, macroExpansion = false, format: Format = "md", tableOptions?: TableV2Options): JSX.Element {
  // OG dispatches table v2 only when the resolved component version is 2
  // (`og/src/main/frontend/components/block.cljs:3075-3079`). The
  // block-property resolver is built from the same parsed body that supplies
  // this table.
  if (tableOptions?.version === 2) {
    return (
      <TableV2
        table={b}
        options={tableOptions}
        spanAttrs={coarseSpanAttrs(b.span)}
        renderCell={(cell) => renderInlines(cell, blockId, true, macroExpansion, format)}
      />
    );
  }
  const al = (i: number) => {
    const align = b.aligns[i] ?? null;
    return align ? { "text-align": align } : undefined;
  };
  // One pane-bounded viewport for Markdown and Org tables (I-12).
  return (
    <TableWrap>
      <table class="md-table" {...(coarseSpanAttrs(b.span) ?? {})}>
        <Show when={b.header}>
          <thead>
            <tr>
              <For each={b.header!}>{(cell, i) => <th class={longCellClass(astText(cell))} style={al(i())}>{renderInlines(cell, blockId, true, macroExpansion, format)}</th>}</For>
            </tr>
          </thead>
        </Show>
        <tbody>
          <For each={b.rows}>
            {(row) => (
              <tr>
                <For each={row}>{(cell, i) => <td class={longCellClass(astText(cell))} style={al(i())}>{renderInlines(cell, blockId, true, macroExpansion, format)}</td>}</For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </TableWrap>
  );
}

function renderProps(b: Extract<AstBlock, { kind: "properties" }>, blockId?: string, macroExpansion = false, format: Format = "md"): JSX.Element {
  return <PropertyRows entries={b.props} format={formatForBlock(blockId) ?? format} blockId={blockId} macroExpansion={macroExpansion} />;
}

// This body's parser source and optional live-host code action share one context.
// A checkbox click maps its item to a raw
// line through the item's own lsdoc source span, which is a position in THIS text;
// `toggleAstCheckbox` refuses when it is not the block's current raw (a macro
// expansion, or a render older than the text), so a click never edits a line the
// renderer did not draw. Fragment hosts can provide only the code action,
// leaving checkboxes inert without a matching raw source.
// Only code widgets read editability; prose must not observe page-host revisions.
type CodeEditAction = Accessor<((sourceByte: number) => void) | undefined>;
export const BodySourceContext = createContext<{ raw?: string; codeEditAction?: CodeEditAction }>();

// An in-block list from the AST (`ListItem[]`).
function AstList(props: { items: AstListItem[]; blockId?: string; spanAttrs?: SpanDomAttrs; macroExpansion?: boolean; format?: Format; tableOptions?: TableV2Options }): JSX.Element {
  const sourceRaw = useContext(BodySourceContext)?.raw;
  // A body with no block (the opening text, D-20261119-PG) has no line to
  // tick: its checkbox is drawn, inert, and a click on it is the host's.
  const detached = !props.blockId;
  const ordered = props.items[0]?.ordered ?? false;
  return (
    <Dynamic component={ordered ? "ol" : "ul"} class="md-list" {...(props.spanAttrs ?? {})}>
      <For each={props.items}>
        {(item) => (
          <li
            class="md-list-item"
            value={item.checkbox === undefined ? item.number : undefined}
            classList={{
              "has-checkbox": item.checkbox !== undefined,
              "has-term": !!item.name && item.name.length > 0,
            }}
          >
            <Show when={item.checkbox !== undefined}>
              <span
                class="block-checkbox"
                classList={{ checked: item.checkbox === true }}
                role="checkbox"
                aria-checked={item.checkbox === true}
                aria-disabled={detached || undefined}
                onClick={detached ? undefined : (e) => {
                  e.stopPropagation();
                  if (sourceRaw !== undefined) toggleAstCheckbox(props.blockId!, sourceRaw, item);
                }}
              />{" "}
            </Show>
            {/* Markdown definition-list term (`term\n: def`): the item's label,
                rendered inline before its definition body (lsdoc render contract). */}
            <Show when={item.name && item.name.length > 0}>
              <span class="md-list-term">{renderInlines(item.name!, props.blockId, true, props.macroExpansion ?? false, props.format)}</span>{" "}
            </Show>
            {renderBlocks(item.content, props.blockId, undefined, props.macroExpansion ?? false, props.format, props.tableOptions)}
            <Show when={item.items.length > 0}>
              <AstList items={item.items} blockId={props.blockId} macroExpansion={props.macroExpansion} format={props.format} tableOptions={props.tableOptions} />
            </Show>
          </li>
        )}
      </For>
    </Dynamic>
  );
}

/** The body's render blocks: the WHOLE re-bulleted raw parsed by lsdoc (one parse,
 *  shared with the facet cache), MINUS the nodes whose chrome Block.tsx draws —
 *  `properties` (chips) and standalone SCHEDULED/DEADLINE lines (date badges). The
 *  marker/priority/heading are facet FIELDS on `blocks[0]` (not inline), so the body
 *  renders markerless automatically. The bundle identifies the exact planning
 *  timestamps to hide, leaving any body text in the same inline flow. */
function bodyBlocks(parsed: AstBlock[], raw: string): AstBlock[] {
  if (isQuarantined(parsed)) return parsed;
  // Drop `properties` (chips in chrome), then remove only the parser-confirmed
  // whole-line planning timestamp from its inline flow. A trailing body line can
  // share that Paragraph (#75), so filtering the entire block would eat content.
  return stripPlanningLines(parsed, raw).filter(
    (b) => b.kind !== "properties" && !isEmptyInlineFlow(b)
  );
}

function renderBody(raw: string, format: Format, blockId?: string, headingLevel?: number | null, macroExpansion = false, inPeek = false, codeEditAction?: CodeEditAction, untitled = false): JSX.Element {
  // One parse supplies both the visible body and its property-dependent table
  // presentation. This stays on AstBody's path, so SheetGrid cells inherit it.
  const parsed = parseBody(raw, format, untitled);
  const properties: [string, string][] = [];
  for (const b of parsed) if (b.kind === "properties") properties.push(...b.props);
  const blocks = bodyBlocks(parsed, raw);
  // A hover preview never mounts a live query (GH #735; same rule as inline query macros).
  const beginQuery = inPeek ? null : inspectBeginQuery(raw, format, blocks);
  return beginQuery
    ? <BeginQuery match={beginQuery} currentPage={blockId ? docNode(blockId)?.page : undefined} findHost={blockId} />
    : <BodySourceContext.Provider value={{ raw, codeEditAction }}>
        {renderBlocks(blocks, blockId, headingLevel, macroExpansion, format, tableV2Options(properties))}
      </BodySourceContext.Provider>;
}

/** Render a block's body. Parses the WHOLE block's `raw` (re-bulleted like OG, via
 *  `parseBody`) SYNCHRONOUSLY into lsdoc's AST and renders it (`bodyBlocks` →
 *  `renderBlocks`), skipping the property/planning nodes that Block.tsx renders as
 *  chrome. So lsdoc is the single source for the body AND (via the facet cache) the
 *  header chrome — no `blockView` re-derivation.
 *
 *  The parser is initialized once before first paint (main.tsx / capture.tsx). The
 *  `<Show>` fallback renders the raw text literally and only triggers if the wasm
 *  parser failed to load (degraded mode), so content is never silently blank. */
/** Deferred (off-screen) placeholder text: raw minus property lines (cheap, no
 *  parse) — a good height proxy, replaced by the real render once near. Split out
 *  of `AstBody` so a block ALREADY near (render-once-keep latches every block that
 *  has scrolled in) never computes a placeholder it will not show, and the line
 *  split happens once for the height reserve and the text together. */
function placeholderLines(raw: string): string[] {
  return raw.split("\n").filter((l) => !isPropertyLine(l));
}
function PlaceholderText(props: { raw: string }): JSX.Element {
  return <>{placeholderLines(props.raw).join("\n")}</>;
}

/** `untitled`: `raw` is no block (a page's opening text): nothing on its first
 *  line is lifted as a block header (`parseBlock`). */
export function AstBody(props: { raw: string; blockId?: string; format?: Format; headingLevel?: number | null; macroExpansion?: boolean; codeEditAction?: CodeEditAction; untitled?: boolean }): JSX.Element {
  // P1 block-render virtualization (see docs/adr): defer the synchronous parse +
  // AST→DOM build until the block is near the viewport. Render-once-keep: once a
  // block has rendered (latched by id in `renderedBlocks`) it renders eagerly
  // forever — no second placeholder↔real transition, so zero scroll-height churn.
  const observe = createNearBlockMount(props);
  const insidePeek = useContext(PeekContext);
  // The general AST render rebuilds on raw text edits. Inline query blocks
  // own resources/editor state, so keep their inline slots and pass fresh
  // parser-owned spans as reactive props instead of rebuilding those hosts.
  // Admission stays near-viewport and parser-confirmed; other AST shapes and
  // previews retain their existing renderer.
  const queryRuns = createMemo(() => {
    if (!observe.near() || !parserReady() || insidePeek || props.macroExpansion || !props.raw.includes("{{")) return undefined;
    const format = props.format ?? "md";
    const parsed = parseBody(props.raw, format, props.untitled);
    if (isQuarantined(parsed)) return undefined;
    const blocks = bodyBlocks(parsed, props.raw);
    if (!blocks.every(isInlineFlow)) return undefined;
    const flows = blocks as Extract<AstBlock, { kind: "paragraph" | "bullet" | "heading" }>[];
    const candidates = flows.map(flow => hasQueryMacroCandidate(flow.inline));
    if (!candidates.some(Boolean)) return undefined;
    const extents = queryMacroRenderExtents(props.raw);
    const runs = blocks.map((block, index) => {
      const flow = block as Extract<AstBlock, { kind: "paragraph" | "bullet" | "heading" }>;
      return { entries: candidates[index] ? queryMacroRenderRun(flow.inline, props.raw, format, extents)
        : flow.inline.map(inline => ({ inline, extent: undefined })), span: flow.span,
        heading: flow.kind === "heading" ? flow.size && flow.size >= 1 && flow.size <= 6 ? flow.size : undefined
          : index === 0 ? props.headingLevel : undefined };
    });
    return runs.some(run => run.entries.some(entry => entry.extent)) ? runs : undefined;
  });
  return (
    <Show
      when={observe.near()}
      fallback={
        <span
          class="ast-fallback ast-deferred"
          style={estimateBodyReserve(placeholderLines(props.raw), props.headingLevel ?? null)}
          ref={observe}
        >
          <PlaceholderText raw={props.raw} />
        </span>
      }
    >
      <Show when={parserReady()} fallback={<span class="ast-fallback"><PlaceholderText raw={props.raw} /></span>}>
        <Show when={queryRuns()} fallback={renderBody(props.raw, props.format ?? "md", props.blockId, props.headingLevel, props.macroExpansion ?? false, insidePeek, props.codeEditAction, props.untitled)}>
          <Index each={queryRuns()}>{(run, blockIndex) => {
            const content = <Index each={run().entries}>{entry => <Show when={!!entry().extent}
              fallback={renderInlines([entry().inline], props.blockId, true, false, props.format, props.raw)}>
              <QueryMacro body={`${entry().extent!.name} ${entry().extent!.argument}`} blockId={props.blockId}
                hostRaw={{ raw: props.raw, format: props.format ?? "md" }}
                sourceExtent={entry().extent} sourceRaw={props.raw.slice(entry().extent!.start, entry().extent!.end)} />
            </Show>}</Index>;
            return <><Show when={blockIndex > 0}><br /></Show>
              <Show when={run().heading} fallback={content}>
                <span class={`heading-text h${run().heading}`} {...(coarseSpanAttrs(run().span) ?? {})}>{content}</span>
              </Show>
            </>;
          }}</Index>
        </Show>
      </Show>
    </Show>
  );
}

/** A cheap `min-height` for the deferred (raw-text) placeholder, so the one-time
 *  first render-in doesn't visibly jump for constructs whose raw text is a poor
 *  height proxy. Prose / lists / fenced code / tables: raw line-count ≈ rendered,
 *  so no reserve. Headings render larger than their body-size raw line; display
 *  math (`$$…$$`) and media embeds render much taller than their single raw line.
 *  Pure — NO DOM measurement (a re-measure loop is the content-visibility trap
 *  that was reverted in e2cdfc7). Values are approximate; the goal is to shrink,
 *  not eliminate, the first-view delta. */
export function estimateBodyReserve(lines: string[], headingLevel: number | null): JSX.CSSProperties | undefined {
  if (headingLevel != null) {
    // h1 ≈ 2.1em … h6 ≈ 1.3em, tracking the heading scale in app.css.
    const em = Math.max(1.3, 2.1 - (headingLevel - 1) * 0.15);
    return { "min-height": `${em.toFixed(2)}em` };
  }
  for (const l of lines) {
    const t = l.trim();
    // Display math renders as a centered block ~2.4em tall from one raw `$$` line.
    if (t.startsWith("$$")) return { "min-height": "2.4em" };
    // Image/video/audio embed renders a media box far taller than `![](…)`. The
    // true height is decode-driven (and already reflows on load today), so this is
    // a rough typical to narrow the gap, not an exact reservation.
    if (/!\[[^\]]*\]\([^)]+\)/.test(t)) return { "min-height": "6em" };
  }
  return undefined;
}

/** The first source-positioned inline of a list item's label (depth-first). */
function firstInlineSpanStart(item: AstListItem): number | undefined {
  const inInlines = (xs: AstInline[] | undefined): number | undefined => {
    for (const x of xs ?? []) {
      if (x.span) return x.span[0];
      const nested = "children" in x && Array.isArray(x.children) ? inInlines(x.children as AstInline[]) : undefined;
      if (nested !== undefined) return nested;
    }
    return undefined;
  };
  for (const block of item.content) {
    const at = "inline" in block && Array.isArray(block.inline) ? inInlines(block.inline as AstInline[]) : undefined;
    if (at !== undefined) return at;
  }
  return inInlines(item.name);
}

// Flip the clicked item's own `[ ]`/`[x]`: its label's lsdoc source span (a UTF-8
// offset into the re-bulleted `sourceRaw`) names its raw line, so literal content
// (code/src/example, `$$` math, drawers) and quoted items never mis-target, and two
// items with the same label stay independent. No second recognizer of "which line
// is checkbox N" (I-12). Refuses unless the line's text before the label ends in
// the checkbox, and unless `sourceRaw` is still the block's raw.
function toggleAstCheckbox(blockId: string, sourceRaw: string, item: AstListItem) {
  const node = docNode(blockId);
  if (!node || node.raw !== sourceRaw) return;
  const start = firstInlineSpanStart(item);
  if (start === undefined) return;
  const at = utf8ByteToUtf16Offset(sourceRaw, rebulletedSourceByteToRawByte(sourceRaw, start));
  const lineStart = sourceRaw.lastIndexOf("\n", at - 1) + 1;
  const prefix = sourceRaw.slice(lineStart, at).trimEnd();
  const token = prefix.slice(-3);
  if (token !== "[ ]" && token !== "[x]" && token !== "[X]") return;
  toggleListItemAtIndex(blockId, sourceRaw.slice(0, lineStart).split("\n").length - 1, prefix.length - 3);
}
