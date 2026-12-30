// Line-range folding for fenced code cards in the reading view.
//
// Two complementary strategies:
//  - matching (), [] and {} pairs, ignoring strings and comments; and
//  - indentation blocks for YAML and colon-headed Python-style blocks.
//
// The result is a map from a 0-based start line to its inclusive 0-based end
// line. A range always spans at least two lines; a card with no such ranges has
// no fold controls at all.

const C_STYLE_LANGS = new Set([
  "js", "javascript", "jsx", "ts", "typescript", "tsx", "mjs", "cjs",
  "json", "jsonc", "json5", "css", "scss", "sass", "less", "stylus",
  "java", "kotlin", "kt", "kts", "c", "h", "cc", "cpp", "c++", "cxx",
  "hpp", "hh", "cs", "csharp", "go", "golang", "rust", "rs", "swift",
  "scala", "dart", "php", "gradle", "groovy", "sql", "mysql", "postgresql",
  "postgres", "plsql", "proto", "protobuf", "glsl", "hlsl", "wgsl",
  "objective-c", "objc", "objective-c++", "objc++", "m", "mm", "d", "vue",
  "svelte", "astro", "graphql", "gql", "d",
]);

const HASH_INLINE_LANGS = new Set([
  "python", "py", "python3", "py3", "pyw", "yaml", "yml", "ruby", "rb",
  "sh", "bash", "zsh", "fish", "shell", "console", "toml", "r", "perl",
  "pl", "makefile", "make", "dockerfile", "powershell", "ps1", "nix",
  "cmake", "coffee", "coffeescript", "nim", "elixir", "ex", "exs", "php",
]);

const DASH_LANGS = new Set([
  "sql", "mysql", "postgresql", "postgres", "plsql", "lua", "hs", "haskell",
  "elm", "ada", "vhdl",
]);

const PYTHON_LANGS = new Set(["python", "py", "python3", "py3", "pyw"]);
const YAML_LANGS = new Set(["yaml", "yml"]);
const COLON_INDENT_LANGS = new Set([
  "python", "py", "python3", "py3", "pyw", "coffee", "coffeescript", "nim",
]);
const TEMPLATE_LANGS = new Set([
  "js", "javascript", "jsx", "ts", "typescript", "tsx", "mjs", "cjs", "vue",
  "svelte", "astro",
]);
const RUST_LANGS = new Set(["rust", "rs"]);

function normalizeLang(lang: string): string {
  return (lang || "").trim().toLowerCase().split(/\s+/)[0] ?? "";
}

function hashCommentAt(line: string, index: number, inline: boolean): boolean {
  if (inline) return true;
  // Unknown fences are often plain pasted code. Treat `#` as a comment at the
  // start of a line or before whitespace/`!`, so CSS hex colors such as `#fff`
  // do not swallow a following closing brace.
  if (line.slice(0, index).trim() === "") return true;
  return index > 0
    && /\s/.test(line[index - 1] ?? "")
    && (index + 1 >= line.length || /[\s!]/.test(line[index + 1] ?? ""));
}

function indentWidth(line: string): number {
  let width = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === " ") width += 1;
    else if (ch === "\t") width += 4;
    else break;
  }
  return width;
}

export function codeFoldRanges(lines: readonly string[], lang = ""): Map<number, number> {
  const language = normalizeLang(lang);
  const cStyle = C_STYLE_LANGS.has(language);
  const hashInline = HASH_INLINE_LANGS.has(language);
  const dash = DASH_LANGS.has(language);
  const unknown = !cStyle && !hashInline && !dash;
  const useSlash = cStyle || unknown;
  const useBlockComments = cStyle || unknown;
  const useHash = hashInline || unknown;
  const useTriple = PYTHON_LANGS.has(language);
  const useTemplate = TEMPLATE_LANGS.has(language);
  const rustLifetimes = RUST_LANGS.has(language);

  const ranges = new Map<number, number>();
  const add = (start: number, end: number) => {
    if (end <= start) return;
    const prev = ranges.get(start);
    if (prev === undefined || end > prev) ranges.set(start, end);
  };

  const stack: { ch: string; line: number }[] = [];
  const skeletonLines: string[] = [];
  let blockComment = false;
  let triple: string | null = null;
  let template = false;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const rawLine = lines[lineIndex] ?? "";
    let code = "";
    let quote: string | null = null;
    let i = 0;

    while (i < rawLine.length) {
      const ch = rawLine[i]!;

      if (blockComment) {
        const close = rawLine.indexOf("*/", i);
        if (close < 0) break;
        blockComment = false;
        i = close + 2;
        continue;
      }
      if (triple) {
        if (ch === "\\") { i += 2; continue; }
        if (rawLine.startsWith(triple, i)) { triple = null; i += 3; continue; }
        i++;
        continue;
      }
      if (template) {
        if (ch === "\\") { i += 2; continue; }
        if (ch === "`") template = false;
        i++;
        continue;
      }
      if (quote) {
        if (ch === "\\") { i += 2; continue; }
        if (ch === quote) quote = null;
        i++;
        continue;
      }

      if (useTriple && (rawLine.startsWith("'''", i) || rawLine.startsWith('"""', i))) {
        triple = rawLine.slice(i, i + 3);
        i += 3;
        code += " ";
        continue;
      }
      if (useBlockComments && rawLine.startsWith("/*", i)) {
        blockComment = true;
        i += 2;
        continue;
      }
      if (useSlash && rawLine.startsWith("//", i)) break;
      if (dash && rawLine.startsWith("--", i)) break;
      if (useHash && ch === "#" && hashCommentAt(rawLine, i, hashInline)) break;

      if (useTemplate && ch === "`") {
        template = true;
        i++;
        code += " ";
        continue;
      }
      if (ch === '"' || ch === "'") {
        if (ch === "'" && rustLifetimes && !/^'(?:\\.|[^'\\])'/.test(rawLine.slice(i))) {
          i++;
          code += ch;
          continue;
        }
        quote = ch;
        i++;
        code += " ";
        continue;
      }

      if (ch === "{" || ch === "[" || ch === "(") {
        stack.push({ ch, line: lineIndex });
      } else if (ch === "}" || ch === "]" || ch === ")") {
        const target = ch === "}" ? "{" : ch === "]" ? "[" : "(";
        for (let k = stack.length - 1; k >= 0; k--) {
          if (stack[k]!.ch !== target) continue;
          const open = stack[k]!;
          stack.length = k;
          add(open.line, lineIndex);
          break;
        }
      }

      code += ch;
      i++;
    }
    skeletonLines.push(code);
  }

  const yaml = YAML_LANGS.has(language);
  const colonIndent = COLON_INDENT_LANGS.has(language);
  if (yaml || colonIndent) {
    for (let i = 0; i < lines.length; i++) {
      const skeleton = skeletonLines[i] ?? "";
      if (skeleton.trim() === "") continue;
      if (colonIndent && !skeleton.trimEnd().endsWith(":")) continue;
      const base = indentWidth(lines[i] ?? "");
      let last = -1;
      for (let j = i + 1; j < lines.length; j++) {
        if ((skeletonLines[j] ?? "").trim() === "") continue;
        if (indentWidth(lines[j] ?? "") > base) last = j;
        else break;
      }
      if (last > i) add(i, last);
    }
  }

  return ranges;
}

function escapeCodeText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
  return escapeCodeText(value).replace(/"/g, "&quot;");
}

/** Split highlight.js's HTML into one balanced HTML fragment per source line,
 *  reopening any span that crosses a newline. This keeps horizontal/line-wise
 *  visibility toggles from breaking syntax colours on multi-line tokens. */
export function splitHighlightedCodeLines(html: string, lineCount: number): string[] {
  const template = document.createElement("template");
  template.innerHTML = html;
  const out: string[] = [];
  let current = "";
  const stack: { tag: string; open: string }[] = [];

  const closeOpen = () => stack.map(entry => `</${entry.tag}>`).reverse().join("");
  const reopenOpen = () => stack.map(entry => entry.open).join("");
  const emitNewline = () => {
    out.push(current + closeOpen());
    current = reopenOpen();
  };
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const parts = (node.nodeValue ?? "").split("\n");
      for (let p = 0; p < parts.length; p++) {
        current += escapeCodeText(parts[p] ?? "");
        if (p < parts.length - 1) emitNewline();
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    const attrs = Array.from(el.attributes)
      .map(attr => ` ${attr.name}="${escapeAttribute(attr.value)}"`)
      .join("");
    const open = `<${tag}${attrs}>`;
    stack.push({ tag, open });
    current += open;
    for (const child of Array.from(el.childNodes)) visit(child);
    stack.pop();
    current += `</${tag}>`;
  };

  for (const child of Array.from(template.content.childNodes)) visit(child);
  out.push(current);

  const result = out.slice(0, lineCount);
  while (result.length < lineCount) result.push("");
  return result;
}
