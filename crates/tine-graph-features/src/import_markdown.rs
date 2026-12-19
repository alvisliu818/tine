//! Import a folder or a single Markdown file into the open graph.
//!
//! Every `.md` / `.markdown` file under a chosen folder becomes a page named
//! by its path relative to that folder (`notes/daily/2026-12-18.md` → page
//! `notes/daily/2026-12-18`), so folder structure is kept as page namespaces
//! and same-named files in different folders do not collide. A single chosen
//! file becomes a page named by its file stem. Existing pages are never
//! overwritten: a name already in the graph is skipped.
//!
//! Local images referenced by the Markdown are copied into the graph's
//! `assets/` directory and the references are rewritten to the stored asset
//! path relative to the imported page. Supported reference forms:
//! `![alt](path)`, Obsidian `![[file.png]]` / `![[file.png|alias]]`, and HTML
//! `<img src="path">`. Fenced code blocks, inline code and escaped syntax are
//! left untouched; remote URLs and unresolved references stay as written.
//!
//! Pages are written through the page host's guarded operation (the same
//! path as the Guide copy), one page per operation; assets use the store's
//! guarded asset transaction. Nothing is written to the source folder.
//!
//! A caller that passes the graph's new-page template (`:default-templates
//! {:pages …}`, its variables already expanded) has it appended below each
//! imported page's content, as the outline a new page starts with. The two
//! import record properties stay in the page header above the content.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};

use tine_core::model::BlockDto;
use tine_store::{Area, Content, FileId, Input, PageHost, Resolved, Store, Why};

const MAX_PAGE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 64 * 1024 * 1024;
const WARNING_LIMIT: usize = 20;

const IMAGE_EXTENSIONS: [&str; 8] = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];

/// Summary of one Markdown import.
#[derive(Debug, Clone, Default, serde::Serialize, PartialEq, Eq)]
pub struct ImportMarkdownResult {
    /// Pages created in the graph.
    pub pages_imported: usize,
    /// Markdown files skipped because their page name already exists.
    pub pages_skipped: usize,
    /// Markdown files that could not be read or created.
    pub pages_failed: usize,
    /// Images newly copied into the graph's assets.
    pub assets_imported: usize,
    /// Image references that reused an identical asset already present.
    pub assets_reused: usize,
    /// Local image references that could not be resolved or copied.
    pub images_missing: usize,
    /// Bounded human-readable notes about skipped/failed inputs.
    pub warnings: Vec<String>,
    /// Files skipped because their proposed page name already exists in the
    /// graph (or earlier in this import), listed for a rename-and-import UI.
    pub conflicts: Vec<MarkdownImportConflict>,
}

/// One skipped duplicate: the source file's path relative to the imported
/// folder (or file name for a single-file import) and its proposed page name.
#[derive(Debug, Clone, Default, serde::Serialize, PartialEq, Eq)]
pub struct MarkdownImportConflict {
    pub relative: String,
    pub page_name: String,
}

struct MarkdownCandidate {
    /// Path shown in warnings and (for folder imports) used for the page name.
    relative: String,
    path: PathBuf,
    page_name: String,
}

/// Import every Markdown file below `source_root` into the graph behind
/// `store`. `graph_root` is the canonical graph root (used to refuse importing
/// a folder inside the graph and to skip the graph when it sits inside the
/// source folder). `source_root` is read-only.
pub fn import_markdown_folder(
    store: &Store,
    host: &PageHost,
    graph_root: &Path,
    source_root: &Path,
    template_blocks: Option<&[BlockDto]>,
) -> io::Result<ImportMarkdownResult> {
    let source = fs::canonicalize(source_root).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("cannot open the Markdown folder: {error}"),
        )
    })?;
    if !source.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the Markdown source is not a folder",
        ));
    }
    let graph = canonical_graph(graph_root)?;
    if source == graph || source.starts_with(&graph) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "choose a folder outside the current graph",
        ));
    }

    let scanned = scan_source(&source, &graph)?;
    let candidates: Vec<MarkdownCandidate> = scanned
        .markdown
        .into_iter()
        .map(|(relative, path)| {
            // Strip the Markdown extension case-insensitively (.md, .MD, .markdown).
            let stem = Path::new(&relative).with_extension("");
            let page_name = stem.to_string_lossy().replace('\\', "/").trim().to_owned();
            MarkdownCandidate {
                relative,
                path,
                page_name,
            }
        })
        .collect();
    import_candidates(
        store,
        host,
        &source,
        true,
        candidates,
        scanned.images,
        template_blocks,
    )
}

/// Import one file from a previously scanned folder under a renamed page name
/// (the duplicate-name result dialog). The page name is taken verbatim from
/// `page_name`; image resolution stays scoped to `source_root` exactly like a
/// folder import.
pub fn import_markdown_folder_entry(
    store: &Store,
    host: &PageHost,
    graph_root: &Path,
    source_root: &Path,
    relative: &str,
    page_name: &str,
    template_blocks: Option<&[BlockDto]>,
) -> io::Result<ImportMarkdownResult> {
    let source = fs::canonicalize(source_root).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("cannot open the Markdown folder: {error}"),
        )
    })?;
    if !source.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the Markdown source is not a folder",
        ));
    }
    let graph = canonical_graph(graph_root)?;
    if source == graph || source.starts_with(&graph) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "choose a folder outside the current graph",
        ));
    }
    let relative_path = Path::new(relative);
    if relative.is_empty()
        || relative_path.is_absolute()
        || relative_path
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid Markdown source path",
        ));
    }
    let path = fs::canonicalize(source.join(relative_path)).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("cannot open the Markdown file: {error}"),
        )
    })?;
    if !path.starts_with(&source) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "choose a file inside the imported folder",
        ));
    }
    let metadata = fs::metadata(&path)?;
    if !metadata.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the Markdown source is not a file",
        ));
    }
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if extension != "md" && extension != "markdown" {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the chosen file is not a Markdown file",
        ));
    }
    let page_name = page_name.trim();
    if page_name.is_empty() || page_name.chars().any(char::is_control) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the page name is empty or invalid",
        ));
    }
    let images = scan_images(&source, &graph)?;
    let candidates = vec![MarkdownCandidate {
        relative: relative.replace('\\', "/"),
        path,
        page_name: page_name.to_owned(),
    }];
    import_candidates(
        store,
        host,
        &source,
        true,
        candidates,
        images,
        template_blocks,
    )
}

/// Import one Markdown file into the graph behind `store`, named by its file
/// stem. Referenced local images are copied into `assets/`; relative image
/// paths resolve from the file's directory and also search the nearest
/// vault/Logseq root (a parent with `.obsidian/` or `logseq/config.edn`) so
/// Obsidian wiki embeds and vault-root links resolve.
pub fn import_markdown_file(
    store: &Store,
    host: &PageHost,
    graph_root: &Path,
    source_file: &Path,
    template_blocks: Option<&[BlockDto]>,
) -> io::Result<ImportMarkdownResult> {
    import_markdown_file_as(store, host, graph_root, source_file, None, template_blocks)
}

/// Like [`import_markdown_file`], with an optional custom page name (used when
/// the file's stem already names an existing page and the user renames it).
pub fn import_markdown_file_as(
    store: &Store,
    host: &PageHost,
    graph_root: &Path,
    source_file: &Path,
    page_name_override: Option<&str>,
    template_blocks: Option<&[BlockDto]>,
) -> io::Result<ImportMarkdownResult> {
    let file = fs::canonicalize(source_file).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("cannot open the Markdown file: {error}"),
        )
    })?;
    let metadata = fs::metadata(&file)?;
    if !metadata.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the Markdown source is not a file",
        ));
    }
    let extension = file
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if extension != "md" && extension != "markdown" {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the chosen file is not a Markdown file",
        ));
    }
    let graph = canonical_graph(graph_root)?;
    if file.starts_with(&graph) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "choose a file outside the current graph",
        ));
    }
    let page_name = match page_name_override {
        Some(name) => name.trim().to_owned(),
        None => file
            .file_stem()
            .map(|stem| stem.to_string_lossy().trim().to_owned())
            .unwrap_or_default(),
    };
    if page_name.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the Markdown file has no page name",
        ));
    }
    if page_name.chars().any(char::is_control) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the page name contains control characters",
        ));
    }
    let relative = file
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| page_name.clone());
    let vault_root = vault_root_for(&file);
    let source_root = fs::canonicalize(&vault_root).unwrap_or(vault_root);
    let images = scan_images(&source_root, &graph)?;
    let candidates = vec![MarkdownCandidate {
        relative,
        path: file,
        page_name,
    }];
    // A single chosen file may reference "../sibling.png"; allow images outside
    // its own folder while still requiring real local image files.
    import_candidates(
        store,
        host,
        &source_root,
        false,
        candidates,
        images,
        template_blocks,
    )
}

fn canonical_graph(graph_root: &Path) -> io::Result<PathBuf> {
    fs::canonicalize(graph_root).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("cannot resolve the current graph folder: {error}"),
        )
    })
}

/// The nearest ancestor folder that looks like an Obsidian vault or a Logseq
/// graph, else the file's own folder. Used only to widen image lookup for a
/// single imported file (never for page naming).
fn vault_root_for(file: &Path) -> PathBuf {
    let Some(parent) = file.parent() else {
        return PathBuf::new();
    };
    let mut current = Some(parent);
    while let Some(dir) = current {
        if dir.join(".obsidian").is_dir()
            || (dir.join("logseq").is_dir() && dir.join("logseq").join("config.edn").is_file())
        {
            return dir.to_path_buf();
        }
        current = dir.parent();
    }
    parent.to_path_buf()
}

fn import_candidates(
    store: &Store,
    host: &PageHost,
    source_root: &Path,
    contained: bool,
    candidates: Vec<MarkdownCandidate>,
    images: ImageIndex,
    template_blocks: Option<&[BlockDto]>,
) -> io::Result<ImportMarkdownResult> {
    let mut result = ImportMarkdownResult::default();
    if candidates.is_empty() {
        return Ok(result);
    }

    // Existing names from one snapshot; names created during the import are
    // tracked here, and the page host still refuses any concurrent claim.
    store
        .refresh(tine_store::Depth::Stamps)
        .map_err(|error| io::Error::other(format!("{error:?}")))?;
    let view = store
        .whole_graph()
        .map_err(|error| io::Error::other(format!("{error:?}")))?;
    let config = store.config();
    let name_format = config.config.file_name_format;
    let mut created: HashSet<String> = HashSet::new();
    let mut assets = AssetImporter {
        store,
        by_source: HashMap::new(),
        imported: 0,
        reused: 0,
        known_assets: None,
    };
    let imported_at = import_timestamp();

    for candidate in &candidates {
        let relative = &candidate.relative;
        let page_name = candidate.page_name.as_str();
        if page_name.is_empty() {
            result.pages_failed += 1;
            push_warning(&mut result, format!("{relative}: empty page name"));
            continue;
        }
        let key = tine_core::refs::page_key(page_name);
        if created.contains(&key)
            || !matches!(view.resolve(page_name, false), Resolved::Absent { .. })
        {
            result.pages_skipped += 1;
            result.conflicts.push(MarkdownImportConflict {
                relative: relative.clone(),
                page_name: page_name.to_owned(),
            });
            continue;
        }
        let path = &candidate.path;
        let metadata = match fs::metadata(path) {
            Ok(metadata) => metadata,
            Err(error) => {
                result.pages_failed += 1;
                push_warning(&mut result, format!("{relative}: {error}"));
                continue;
            }
        };
        if !metadata.is_file() {
            result.pages_failed += 1;
            push_warning(&mut result, format!("{relative}: not a regular file"));
            continue;
        }
        if metadata.len() > MAX_PAGE_BYTES {
            result.pages_failed += 1;
            push_warning(
                &mut result,
                format!("{relative}: file exceeds the 64 MiB page limit"),
            );
            continue;
        }
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) => {
                result.pages_failed += 1;
                push_warning(&mut result, format!("{relative}: {error}"));
                continue;
            }
        };
        let text = match String::from_utf8(bytes) {
            Ok(text) => text,
            Err(_) => {
                result.pages_failed += 1;
                push_warning(&mut result, format!("{relative}: not UTF-8 text"));
                continue;
            }
        };
        let encoded = format!(
            "{}.md",
            tine_core::model::encode_page_name(page_name, name_format)
        );
        let id = match store.file_id(Area::Pages, &encoded) {
            Ok(id) => id,
            Err(error) => {
                result.pages_failed += 1;
                push_warning(&mut result, format!("{relative}: {error:?}"));
                continue;
            }
        };
        let (rewritten, missing) = rewrite_markdown(
            &text,
            path,
            source_root,
            &images,
            &mut assets,
            id.as_str(),
            contained,
        );
        result.images_missing += missing;
        let source_path = absolute_source_path(path);
        let content = add_import_properties(&rewritten, &imported_at, &source_path);
        let content = append_page_template(&content, template_blocks, page_name);
        match create_page_if_absent(store, host, &id, content.into_bytes()) {
            Ok(CreateOutcome::Created) => {
                result.pages_imported += 1;
                created.insert(key);
            }
            Ok(CreateOutcome::Exists) => {
                result.pages_skipped += 1;
                result.conflicts.push(MarkdownImportConflict {
                    relative: relative.clone(),
                    page_name: page_name.to_owned(),
                });
            }
            Err(error) => {
                result.pages_failed += 1;
                push_warning(&mut result, format!("{relative}: {error}"));
            }
        }
    }

    result.assets_imported = assets.imported;
    result.assets_reused = assets.reused;
    Ok(result)
}

/// Page property recording when this import ran (local wall-clock time,
/// `yyyy-MM-ddTHH:mm:ss`, without a timezone suffix).
const IMPORTED_AT_KEY: &str = "imported-at";
/// Page property recording the source Markdown file's absolute path.
const IMPORTED_FROM_KEY: &str = "imported-from";

fn format_wall_time(moment: time::OffsetDateTime) -> String {
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",
        moment.year(),
        u8::from(moment.month()),
        moment.day(),
        moment.hour(),
        moment.minute(),
        moment.second()
    )
}

fn import_timestamp() -> String {
    #[cfg(not(target_arch = "wasm32"))]
    {
        let (offset_minutes, millis) = tine_core::date::JournalDate::local_utc_offset_now();
        if let Ok(offset) = time::UtcOffset::from_whole_seconds(offset_minutes * 60) {
            if let Ok(moment) = time::OffsetDateTime::from_unix_timestamp(millis.div_euclid(1000)) {
                return format_wall_time(moment.to_offset(offset));
            }
        }
    }
    let seconds = tine_core::clock::system_now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0);
    time::OffsetDateTime::from_unix_timestamp(seconds)
        .map(format_wall_time)
        .unwrap_or_default()
}

/// The source path as shown to the user: absolute, without Windows `\\?\`.
fn absolute_source_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    tine_core::graph_paths::normalize_graph_path(&text)
}

fn yaml_scalar(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

/// Split one `split_inclusive('\n')` line into its content and its line ending
/// (`\r\n`, `\n`, or `""` for a final line without a newline).
fn split_line_ending(line: &str) -> (&str, &str) {
    if let Some(content) = line.strip_suffix("\r\n") {
        (content, "\r\n")
    } else if let Some(content) = line.strip_suffix('\n') {
        (content, "\n")
    } else {
        (line, "")
    }
}

fn yaml_line_has_key(content: &str, key: &str) -> bool {
    let Some(rest) = content.strip_prefix(key) else {
        return false;
    };
    rest.trim_start().starts_with(':')
}

/// The property key of a Logseq `key:: value` preamble line at column zero.
fn logseq_property_key(content: &str) -> Option<&str> {
    let first = content.chars().next()?;
    if first.is_whitespace() || first == '#' || first == ':' {
        return None;
    }
    let at = content.find("::")?;
    let key = content[..at].trim();
    if key.is_empty() || key.contains(':') {
        return None;
    }
    Some(key)
}

/// Add the import record as page properties in the Markdown's own property
/// style: an existing Obsidian YAML frontmatter keeps its format, an existing
/// Logseq `key::` preamble keeps its format, and other Markdown gets a YAML
/// frontmatter (Tine's default Obsidian-compatible format). Existing values of
/// the two keys are updated in place; other content and line endings survive.
fn add_import_properties(markdown: &str, imported_at: &str, source_path: &str) -> String {
    let eol = if markdown.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let lines: Vec<&str> = markdown.split_inclusive('\n').collect();
    let at_yaml = format!("{IMPORTED_AT_KEY}: {}", yaml_scalar(imported_at));
    let from_yaml = format!("{IMPORTED_FROM_KEY}: {}", yaml_scalar(source_path));

    // Existing Obsidian YAML frontmatter at the very top.
    if let Some(first) = lines.first() {
        let (first_content, _) = split_line_ending(first);
        if first_content.trim_end_matches([' ', '\t']) == "---" {
            if let Some(close) = (1..lines.len()).find(|&index| {
                let (content, _) = split_line_ending(lines[index]);
                content.trim_end_matches([' ', '\t']) == "---"
            }) {
                let mut out = String::with_capacity(markdown.len() + 96);
                let mut seen_at = false;
                let mut seen_from = false;
                for (index, line) in lines.iter().enumerate() {
                    let (content, ending) = split_line_ending(line);
                    if index == close {
                        if !seen_at {
                            out.push_str(&at_yaml);
                            out.push_str(eol);
                        }
                        if !seen_from {
                            out.push_str(&from_yaml);
                            out.push_str(eol);
                        }
                        out.push_str(line);
                    } else if index > 0 && index < close {
                        if yaml_line_has_key(content, IMPORTED_AT_KEY) {
                            seen_at = true;
                            out.push_str(&at_yaml);
                            out.push_str(ending);
                        } else if yaml_line_has_key(content, IMPORTED_FROM_KEY) {
                            seen_from = true;
                            out.push_str(&from_yaml);
                            out.push_str(ending);
                        } else {
                            out.push_str(line);
                        }
                    } else {
                        out.push_str(line);
                    }
                }
                return out;
            }
        }
    }

    // Existing Logseq `key:: value` preamble at the very top.
    let preamble_len = lines
        .iter()
        .take_while(|line| logseq_property_key(split_line_ending(line).0).is_some())
        .count();
    if preamble_len > 0 {
        let at_logseq = format!("{IMPORTED_AT_KEY}:: {imported_at}");
        let from_logseq = format!("{IMPORTED_FROM_KEY}:: {source_path}");
        let mut out = String::with_capacity(markdown.len() + 96);
        let mut seen_at = false;
        let mut seen_from = false;
        for line in &lines[..preamble_len] {
            let (content, ending) = split_line_ending(line);
            match logseq_property_key(content) {
                Some(key) if key == IMPORTED_AT_KEY => {
                    seen_at = true;
                    out.push_str(&at_logseq);
                    out.push_str(ending);
                }
                Some(key) if key == IMPORTED_FROM_KEY => {
                    seen_from = true;
                    out.push_str(&from_logseq);
                    out.push_str(ending);
                }
                _ => out.push_str(line),
            }
        }
        if !seen_at || !seen_from {
            if !out.ends_with('\n') {
                out.push_str(eol);
            }
            if !seen_at {
                out.push_str(&at_logseq);
                out.push_str(eol);
            }
            if !seen_from {
                out.push_str(&from_logseq);
                out.push_str(eol);
            }
        }
        for line in &lines[preamble_len..] {
            out.push_str(line);
        }
        return out;
    }

    // Plain Markdown: prepend Obsidian-compatible YAML frontmatter.
    format!("---{eol}{at_yaml}{eol}{from_yaml}{eol}---{eol}{eol}{markdown}")
}

/// Stands in for the page a template was expanded for while that page's name
/// was not known yet: the frontend leaves `[[` + this + `]]` wherever the
/// template said `<% current page %>`, and each imported page gets its own
/// name here. The same string is `IMPORT_PAGE_SENTINEL` in
/// `src/importMarkdown.ts`.
const IMPORT_PAGE_SENTINEL: &str = "\0tine-import-page\0";

/// Append the new-page template below the imported content, as the outline a
/// new page's file holds it in: one bullet per block in the store's own shape
/// (`tine_core::doc` `emit_block`), indented the way the imported file is.
/// A link to [`IMPORT_PAGE_SENTINEL`] names the imported page. The content
/// keeps its line endings and ends in a newline only if it did. Nothing
/// changes without a template.
fn append_page_template(content: &str, template: Option<&[BlockDto]>, page_name: &str) -> String {
    let Some(template) = template.filter(|blocks| !blocks.is_empty()) else {
        return content.to_owned();
    };
    let eol = if content.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let indent = tine_core::doc::SerializeOpts::detect(Some(content)).indent;
    let mut lines = Vec::new();
    for block in template {
        emit_template_block(block, 0, &indent, &mut lines);
    }
    let outline = lines
        .join("\n")
        .replace(IMPORT_PAGE_SENTINEL, page_name)
        .replace('\n', eol);
    let mut out = String::with_capacity(
        content.trim_end_matches(['\r', '\n']).len() + 2 * eol.len() + outline.len() + eol.len(),
    );
    // One blank line between the content and the outline, whatever blank lines
    // ended the content.
    out.push_str(content.trim_end_matches(['\r', '\n']));
    out.push_str(eol);
    out.push_str(eol);
    out.push_str(&outline);
    if content.ends_with('\n') {
        out.push_str(eol);
    }
    out
}

/// The lines of one template block and its children at `level`, as the store
/// writes a block: `- ` before the first line (`-` alone when it is empty),
/// two spaces more before each further line (an empty one stays empty).
fn emit_template_block(block: &BlockDto, level: usize, unit: &str, out: &mut Vec<String>) {
    let ind = unit.repeat(level);
    let mut lines = block.raw.split('\n');
    let first = lines.next().unwrap_or("");
    if first.is_empty() {
        out.push(format!("{ind}-"));
    } else {
        out.push(format!("{ind}- {first}"));
    }
    for line in lines {
        if line.is_empty() {
            out.push(String::new());
        } else {
            out.push(format!("{ind}  {line}"));
        }
    }
    for child in &block.children {
        emit_template_block(child, level + 1, unit, out);
    }
}

fn push_warning(result: &mut ImportMarkdownResult, warning: String) {
    if result.warnings.len() < WARNING_LIMIT {
        result.warnings.push(warning);
    }
}

enum CreateOutcome {
    Created,
    Exists,
}

/// One page-create operation on the page host, never overwriting an existing
/// page or an unsaved fileless draft. Mirrors the Guide copy's guarded shape.
fn create_page_if_absent(
    store: &Store,
    host: &PageHost,
    id: &FileId,
    bytes: Vec<u8>,
) -> io::Result<CreateOutcome> {
    let Some(page) = store.as_page(id) else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "not a page path",
        ));
    };
    let mut created = false;
    let plan = || {
        let mut tx = store.page_plan(Some(tine_store::EditKind::ReplacePage));
        tx.create(id, Content::Bytes(bytes.clone()));
        match tx.plan() {
            Ok(op) => {
                created = true;
                Ok(Some(op))
            }
            Err(Why::Conflict { .. } | Why::Refused(tine_store::Refusal::Twin { .. })) => {
                created = false;
                Ok(None)
            }
            Err(Why::Failed(error)) if error.kind == io::ErrorKind::IsADirectory => {
                created = false;
                Ok(None)
            }
            Err(why) => Err(crate::why_error(why)),
        }
    };
    crate::retained::operation(
        host,
        Input::Flush,
        std::slice::from_ref(&page),
        "importing Markdown",
        "a page changed repeatedly during the import",
        crate::retained::unsaved,
        plan,
    )?;
    Ok(if created {
        CreateOutcome::Created
    } else {
        CreateOutcome::Exists
    })
}

// ---------------------------------------------------------------- source scan

struct ScannedSource {
    markdown: Vec<(String, PathBuf)>,
    images: ImageIndex,
}

#[derive(Default)]
struct ImageIndex {
    by_rel: HashMap<String, PathBuf>,
    by_name: HashMap<String, PathBuf>,
}

impl ImageIndex {
    fn build(mut files: Vec<(String, PathBuf)>) -> Self {
        files.sort_by(|a, b| a.0.cmp(&b.0));
        let mut index = ImageIndex::default();
        for (relative, path) in files {
            let rel_key = relative.to_lowercase();
            index.by_rel.entry(rel_key).or_insert_with(|| path.clone());
            if let Some(name) = path.file_name().and_then(|name| name.to_str()) {
                index
                    .by_name
                    .entry(name.to_lowercase())
                    .or_insert_with(|| path.clone());
            }
        }
        index
    }

    /// Resolve an image reference. `wiki` adds Obsidian's vault-relative and
    /// unique-basename fallbacks; Markdown links resolve relative to the note
    /// first and then the selected folder root.
    fn resolve(
        &self,
        raw: &str,
        note_dir: &Path,
        source_root: &Path,
        wiki: bool,
        contained: bool,
    ) -> Option<PathBuf> {
        let raw = raw.trim();
        let raw = raw
            .strip_prefix('<')
            .and_then(|rest| rest.strip_suffix('>'))
            .unwrap_or(raw);
        if raw.is_empty() || is_remote_target(raw) {
            return None;
        }
        let decoded = percent_decode(raw).replace('\\', "/");
        let path_part = decoded.split(['?', '#']).next().unwrap_or(&decoded).trim();
        if path_part.is_empty() {
            return None;
        }
        let candidate = Path::new(path_part);
        if candidate.is_absolute() {
            return accept_image(candidate, source_root, contained);
        }
        if let Some(found) = accept_image(&note_dir.join(candidate), source_root, contained) {
            return Some(found);
        }
        if let Some(found) = accept_image(&source_root.join(candidate), source_root, contained) {
            return Some(found);
        }
        if wiki {
            let rel_key = path_part.trim_start_matches("./").to_lowercase();
            if let Some(found) = self.by_rel.get(&rel_key) {
                return Some(found.clone());
            }
            if let Some(name) = candidate.file_name().and_then(|name| name.to_str()) {
                if let Some(found) = self.by_name.get(&name.to_lowercase()) {
                    return Some(found.clone());
                }
            }
        }
        None
    }
}

fn scan_source(root: &Path, graph_root: &Path) -> io::Result<ScannedSource> {
    let (markdown, image_files) = walk_source(root, graph_root, true)?;
    Ok(ScannedSource {
        markdown,
        images: ImageIndex::build(image_files),
    })
}

fn scan_images(root: &Path, graph_root: &Path) -> io::Result<ImageIndex> {
    let (_, image_files) = walk_source(root, graph_root, false)?;
    Ok(ImageIndex::build(image_files))
}

fn walk_source(
    root: &Path,
    graph_root: &Path,
    collect_markdown: bool,
) -> io::Result<(Vec<(String, PathBuf)>, Vec<(String, PathBuf)>)> {
    let mut markdown = Vec::new();
    let mut image_files = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = fs::read_dir(&dir)?;
        for entry in entries {
            let entry = entry?;
            let file_type = entry.file_type()?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                continue;
            };
            // Hidden directories/files (.obsidian, .git, .trash…) and symlinks
            // are never imported or followed.
            if name.starts_with('.') || file_type.is_symlink() {
                continue;
            }
            let path = entry.path();
            if file_type.is_dir() {
                if name.eq_ignore_ascii_case("node_modules") {
                    continue;
                }
                if fs::canonicalize(&path).is_ok_and(|resolved| resolved == graph_root) {
                    continue;
                }
                stack.push(path);
                continue;
            }
            if !file_type.is_file() {
                continue;
            }
            let extension = path
                .extension()
                .and_then(|extension| extension.to_str())
                .map(str::to_ascii_lowercase)
                .unwrap_or_default();
            let relative = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            if collect_markdown && (extension == "md" || extension == "markdown") {
                markdown.push((relative, path));
            } else if IMAGE_EXTENSIONS.contains(&extension.as_str()) {
                image_files.push((relative, path));
            }
        }
    }
    markdown.sort_by(|a, b| a.0.cmp(&b.0));
    Ok((markdown, image_files))
}

fn is_image_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| {
            let lower = extension.to_ascii_lowercase();
            IMAGE_EXTENSIONS.contains(&lower.as_str())
        })
        .unwrap_or(false)
}

fn accept_image(candidate: &Path, source_root: &Path, contained: bool) -> Option<PathBuf> {
    let resolved = fs::canonicalize(candidate).ok()?;
    if (contained && !resolved.starts_with(source_root)) || !is_image_path(&resolved) {
        return None;
    }
    fs::metadata(&resolved).ok().filter(|m| m.is_file())?;
    Some(resolved)
}

fn is_remote_target(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.starts_with("//") || lower.starts_with('#') {
        return true;
    }
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("mailto:")
        || lower.starts_with("tel:")
    {
        return true;
    }
    // Any other scheme (but not a Windows drive letter like C:\ or C:/).
    let bytes = lower.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return !matches!(bytes.get(2), Some(b'/') | Some(b'\\'));
    }
    if let Some(colon) = lower.find(':') {
        let scheme = &lower[..colon];
        return !scheme.is_empty()
            && scheme
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'));
    }
    false
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_value(bytes[i + 1]), hex_value(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

// ------------------------------------------------------------------- assets

struct AssetImporter<'a> {
    store: &'a Store,
    by_source: HashMap<PathBuf, String>,
    imported: usize,
    reused: usize,
    /// Existing top-level asset names (folded to lowercase) mapped to their
    /// actual on-disk spelling, loaded once when the first image is imported.
    known_assets: Option<HashMap<String, String>>,
}

impl AssetImporter<'_> {
    fn ensure_known_assets(&mut self) {
        if self.known_assets.is_some() {
            return;
        }
        let names = match self.store.scan_area(Area::Assets, None) {
            Ok(listing) => listing
                .files
                .into_iter()
                .map(|entry| (entry.rel.to_lowercase(), entry.rel))
                .collect(),
            Err(_) => HashMap::new(),
        };
        self.known_assets = Some(names);
    }

    fn asset_for(&mut self, source: &Path) -> io::Result<String> {
        if let Some(name) = self.by_source.get(source) {
            return Ok(name.clone());
        }
        let metadata = fs::metadata(source)?;
        if !metadata.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "image is not a regular file",
            ));
        }
        if metadata.len() > MAX_IMAGE_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "image exceeds the 64 MiB import limit",
            ));
        }
        let bytes = fs::read(source)?;
        let name = sanitized_asset_name(source);
        let (stem, ext) = split_asset_name(&name);
        // Re-use an identical asset already in the graph, including a suffixed
        // one from an earlier collision (base.png occupied by other content,
        // earlier import stored base_1.png). This keeps repeat imports from
        // piling up base_2.png, base_3.png copies of the same picture.
        let mut index = 0usize;
        loop {
            let candidate = if index == 0 {
                name.clone()
            } else {
                format!("{stem}_{index}{ext}")
            };
            self.ensure_known_assets();
            let actual = self
                .known_assets
                .as_ref()
                .and_then(|names| names.get(&candidate.to_lowercase()).cloned());
            let Some(actual) = actual else {
                break;
            };
            if let Ok(id) = self.store.file_id(Area::Assets, &actual) {
                // Different sizes can never be byte-identical: check the length
                // first so a mismatched candidate is not read into memory.
                if let Ok((mut file, len)) = self.store.open_read(&id) {
                    if len == bytes.len() as u64
                        && asset_bytes_equal(&mut file, &bytes).unwrap_or(false)
                    {
                        self.reused += 1;
                        self.by_source.insert(source.to_path_buf(), actual.clone());
                        return Ok(actual);
                    }
                }
            }
            index += 1;
            if index > 100_000 {
                break;
            }
        }
        let stored = crate::assets::save_asset(self.store, &name, &bytes)?;
        self.imported += 1;
        if let Some(names) = self.known_assets.as_mut() {
            names.insert(stored.to_lowercase(), stored.clone());
        }
        self.by_source.insert(source.to_path_buf(), stored.clone());
        Ok(stored)
    }
}

/// Split an asset filename the way the store's unique naming does (compound
/// extensions such as `.drawio.svg` stay in the extension).
fn split_asset_name(name: &str) -> (&str, &str) {
    let lower = name.to_ascii_lowercase();
    for ext in [".drawio.svg", ".excalidraw.svg", ".excalidraw.png"] {
        if lower.ends_with(ext) {
            return name.split_at(name.len() - ext.len());
        }
    }
    match name.rfind('.') {
        Some(index) => name.split_at(index),
        None => (name, ""),
    }
}

/// How many leading bytes are compared before the rest of a candidate asset is
/// read: different magic bytes or image dimensions fail here after a small
/// read instead of loading a same-size candidate in full.
const ASSET_PROBE_BYTES: usize = 64 * 1024;

fn read_some(file: &mut fs::File, buffer: &mut [u8]) -> io::Result<usize> {
    loop {
        match file.read(buffer) {
            Ok(count) => return Ok(count),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
}

/// Byte-for-byte comparison that stops as soon as the candidate differs within
/// the first `ASSET_PROBE_BYTES` (format signature, dimensions, header data, or
/// any other early difference). Only a matching prefix reads the remaining
/// bytes, in bounded chunks; no full copy of the candidate is held in memory.
fn asset_bytes_equal(file: &mut fs::File, source: &[u8]) -> io::Result<bool> {
    let mut buffer = [0u8; 64 * 1024];
    let mut offset = 0usize;
    while offset < source.len() {
        let limit = if offset == 0 {
            ASSET_PROBE_BYTES.min(buffer.len()).min(source.len())
        } else {
            buffer.len().min(source.len() - offset)
        };
        let count = read_some(file, &mut buffer[..limit])?;
        if count == 0 {
            return Ok(false);
        }
        if buffer[..count] != source[offset..offset + count] {
            return Ok(false);
        }
        offset += count;
    }
    Ok(read_some(file, &mut buffer[..1])? == 0)
}

fn sanitized_asset_name(path: &Path) -> String {
    let raw_stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("image");
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let mut stem = String::new();
    let mut last_underscore = false;
    for ch in raw_stem.chars() {
        let replaced = ch.is_control()
            || ch.is_ascii_whitespace()
            || matches!(
                ch,
                '%' | '/'
                    | '\\'
                    | '<'
                    | '>'
                    | ':'
                    | '"'
                    | '|'
                    | '?'
                    | '*'
                    | '#'
                    | '['
                    | ']'
                    | '('
                    | ')'
            );
        if replaced {
            if !last_underscore {
                stem.push('_');
                last_underscore = true;
            }
        } else {
            stem.push(ch);
            last_underscore = false;
        }
    }
    let stem = stem.trim_matches('_');
    let stem = if stem.is_empty() { "image" } else { stem };
    format!("{stem}.{extension}")
}

/// The Markdown target of `assets/<asset>` as seen from a page at `page_id`.
/// Mirrors the frontend's `assetRelativeTarget`: a page file's parent depth
/// determines how many `../` climb back to the graph root.
fn asset_target(page_id: &str, asset_name: &str) -> String {
    let depth = page_id.matches('/').count();
    format!("{}assets/{asset_name}", "../".repeat(depth))
}

// ---------------------------------------------------------- markdown rewrite

enum TargetOutcome {
    Rewritten(String),
    Missing,
    Ignored,
}

#[allow(clippy::too_many_arguments)]
fn rewrite_target(
    raw: &str,
    wiki: bool,
    note_dir: &Path,
    source_root: &Path,
    images: &ImageIndex,
    assets: &mut AssetImporter<'_>,
    page_id: &str,
    contained: bool,
) -> TargetOutcome {
    let trimmed = raw.trim();
    if trimmed.is_empty() || is_remote_target(trimmed) {
        return TargetOutcome::Ignored;
    }
    let Some(path) = images.resolve(trimmed, note_dir, source_root, wiki, contained) else {
        return if looks_like_image_target(trimmed) {
            TargetOutcome::Missing
        } else {
            TargetOutcome::Ignored
        };
    };
    match assets.asset_for(&path) {
        Ok(name) => TargetOutcome::Rewritten(asset_target(page_id, &name)),
        Err(_) => TargetOutcome::Missing,
    }
}

fn looks_like_image_target(raw: &str) -> bool {
    let path_part = raw
        .strip_prefix('<')
        .and_then(|rest| rest.strip_suffix('>'))
        .unwrap_or(raw);
    let path_part = path_part.split(['?', '#']).next().unwrap_or(path_part);
    Path::new(path_part)
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| IMAGE_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// Rewrite image references in one Markdown document. Returns the new text
/// and how many local image references could not be resolved.
fn rewrite_markdown(
    markdown: &str,
    note_path: &Path,
    source_root: &Path,
    images: &ImageIndex,
    assets: &mut AssetImporter<'_>,
    page_id: &str,
    contained: bool,
) -> (String, usize) {
    let note_dir = note_path.parent().unwrap_or(source_root);
    let bytes = markdown.as_bytes();
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    let mut missing = 0usize;
    let mut fence: Option<(u8, usize)> = None;
    let mut line_start = true;
    let mut i = 0usize;

    while i < bytes.len() {
        if line_start {
            line_start = false;
            let line_end = markdown[i..]
                .find('\n')
                .map(|offset| i + offset)
                .unwrap_or(bytes.len());
            let line = &markdown[i..line_end];
            let trimmed = line.trim_start_matches(' ');
            let indent = line.len() - trimmed.len();
            if indent <= 3 {
                let first = trimmed.as_bytes().first().copied();
                if let Some(ch) = first.filter(|ch| matches!(ch, b'`' | b'~')) {
                    let run = trimmed.bytes().take_while(|byte| *byte == ch).count();
                    if run >= 3 {
                        match fence {
                            Some((open_ch, open_len))
                                if open_ch == ch
                                    && run >= open_len
                                    && trimmed[run..].trim().is_empty() =>
                            {
                                fence = None;
                                i = (line_end + 1).min(bytes.len());
                                line_start = true;
                                continue;
                            }
                            None => {
                                fence = Some((ch, run));
                                i = (line_end + 1).min(bytes.len());
                                line_start = true;
                                continue;
                            }
                            _ => {}
                        }
                    }
                }
            }
            if fence.is_some() {
                i = (line_end + 1).min(bytes.len());
                line_start = true;
                continue;
            }
        }

        let byte = bytes[i];
        if byte == b'\n' {
            line_start = true;
            i += 1;
            continue;
        }
        if byte == b'\\' {
            let step = markdown[i + 1..]
                .chars()
                .next()
                .map(char::len_utf8)
                .unwrap_or(1);
            i = (i + 1 + step).min(bytes.len());
            continue;
        }
        if byte == b'`' {
            let run = bytes[i..].iter().take_while(|byte| **byte == b'`').count();
            if let Some(end) = find_backtick_close(markdown, i + run, run) {
                i = end;
            } else {
                i += run;
            }
            continue;
        }
        if byte == b'!' && bytes.get(i + 1) == Some(&b'[') {
            if markdown[i..].starts_with("![[") {
                if let Some((end, content_start, content_end)) = find_wiki_end(markdown, i) {
                    let content = &markdown[content_start..content_end];
                    let target = content
                        .split_once('|')
                        .map(|(t, _)| t)
                        .unwrap_or(content)
                        .trim();
                    let target_path = target.split(['?', '#']).next().unwrap_or(target);
                    let looks_image = Path::new(target_path)
                        .extension()
                        .and_then(|extension| extension.to_str())
                        .map(|extension| {
                            IMAGE_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())
                        })
                        .unwrap_or(false);
                    if looks_image {
                        match rewrite_target(
                            target,
                            true,
                            note_dir,
                            source_root,
                            images,
                            assets,
                            page_id,
                            contained,
                        ) {
                            TargetOutcome::Rewritten(new_target) => {
                                edits.push((i, end, format!("![]({new_target})")));
                            }
                            TargetOutcome::Missing => missing += 1,
                            TargetOutcome::Ignored => {}
                        }
                    }
                    i = end;
                    line_start = i > 0 && bytes[i - 1] == b'\n';
                    continue;
                }
            } else if let Some(parsed) = parse_markdown_image(markdown, i) {
                let raw = &markdown[parsed.dest_start..parsed.dest_end];
                match rewrite_target(
                    raw,
                    false,
                    note_dir,
                    source_root,
                    images,
                    assets,
                    page_id,
                    contained,
                ) {
                    TargetOutcome::Rewritten(new_target) => {
                        edits.push((parsed.dest_start, parsed.dest_end, new_target));
                    }
                    TargetOutcome::Missing => missing += 1,
                    TargetOutcome::Ignored => {}
                }
                i = parsed.end;
                line_start = i > 0 && bytes[i - 1] == b'\n';
                continue;
            }
        }
        if byte == b'<' && starts_img_tag(markdown, i) {
            if let Some(tag) = parse_img_tag(markdown, i) {
                if let Some((value_start, value_end)) = tag.src {
                    let raw = &markdown[value_start..value_end];
                    match rewrite_target(
                        raw,
                        false,
                        note_dir,
                        source_root,
                        images,
                        assets,
                        page_id,
                        contained,
                    ) {
                        TargetOutcome::Rewritten(new_target) => {
                            edits.push((value_start, value_end, new_target));
                        }
                        TargetOutcome::Missing => missing += 1,
                        TargetOutcome::Ignored => {}
                    }
                }
                i = tag.end;
                line_start = i > 0 && bytes[i - 1] == b'\n';
                continue;
            }
        }
        let step = markdown[i..]
            .chars()
            .next()
            .map(char::len_utf8)
            .unwrap_or(1);
        i += step;
    }

    if edits.is_empty() {
        return (markdown.to_owned(), missing);
    }
    let mut out = String::with_capacity(markdown.len() + 32);
    let mut last = 0usize;
    for (start, end, replacement) in edits {
        if start < last || end > markdown.len() {
            continue;
        }
        out.push_str(&markdown[last..start]);
        out.push_str(&replacement);
        last = end;
    }
    out.push_str(&markdown[last..]);
    (out, missing)
}

fn find_backtick_close(markdown: &str, from: usize, run: usize) -> Option<usize> {
    let bytes = markdown.as_bytes();
    let mut i = from;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let mut count = 0;
            while i + count < bytes.len() && bytes[i + count] == b'`' {
                count += 1;
            }
            if count == run {
                return Some(i + count);
            }
            i += count;
        } else {
            i += 1;
        }
    }
    None
}

struct ParsedImage {
    end: usize,
    dest_start: usize,
    dest_end: usize,
}

/// Parse a Markdown inline image `![alt](destination "title")` starting at
/// `start`. Returns the byte spans of the destination and the end after `)`.
fn parse_markdown_image(markdown: &str, start: usize) -> Option<ParsedImage> {
    let bytes = markdown.as_bytes();
    if !markdown[start..].starts_with("![") || markdown[start..].starts_with("![[") {
        return None;
    }
    let mut i = start + 2;
    let mut depth = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                i += 2;
                continue;
            }
            b'[' => depth += 1,
            b']' => {
                if depth == 0 {
                    break;
                }
                depth -= 1;
            }
            b'\n' if depth == 0 => return None,
            _ => {}
        }
        i += 1;
    }
    if bytes.get(i) != Some(&b']') || bytes.get(i + 1) != Some(&b'(') {
        return None;
    }
    i += 2;
    while i < bytes.len() && matches!(bytes[i], b' ' | b'\t' | b'\n' | b'\r') {
        i += 1;
    }
    if i >= bytes.len() {
        return None;
    }
    if bytes[i] == b'<' {
        let dest_start = i + 1;
        i = dest_start;
        while i < bytes.len() && bytes[i] != b'>' {
            if bytes[i] == b'\\' {
                i += 2;
                continue;
            }
            if bytes[i] == b'\n' {
                return None;
            }
            i += 1;
        }
        if i >= bytes.len() {
            return None;
        }
        let dest_end = i;
        let end = finish_image_dest(markdown, i + 1)?;
        return Some(ParsedImage {
            end,
            dest_start,
            dest_end,
        });
    }
    let dest_start = i;
    let mut parens = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                i += 2;
                continue;
            }
            b'(' => parens += 1,
            b')' if parens == 0 => break,
            b')' => parens -= 1,
            b' ' | b'\t' | b'\n' | b'\r' => break,
            _ => {}
        }
        i += 1;
    }
    let dest_end = i;
    if dest_end == dest_start {
        return None;
    }
    let end = finish_image_dest(markdown, i)?;
    Some(ParsedImage {
        end,
        dest_start,
        dest_end,
    })
}

fn finish_image_dest(markdown: &str, mut i: usize) -> Option<usize> {
    let bytes = markdown.as_bytes();
    while i < bytes.len() && matches!(bytes[i], b' ' | b'\t' | b'\n' | b'\r') {
        i += 1;
    }
    if i >= bytes.len() {
        return None;
    }
    if bytes[i] == b')' {
        return Some(i + 1);
    }
    if bytes[i] == b'"' || bytes[i] == b'\'' {
        let quote = bytes[i];
        i += 1;
        while i < bytes.len() {
            if bytes[i] == b'\\' {
                i += 2;
                continue;
            }
            if bytes[i] == quote {
                i += 1;
                break;
            }
            i += 1;
        }
        while i < bytes.len() && matches!(bytes[i], b' ' | b'\t' | b'\n' | b'\r') {
            i += 1;
        }
        if bytes.get(i) == Some(&b')') {
            return Some(i + 1);
        }
    }
    None
}

fn find_wiki_end(markdown: &str, start: usize) -> Option<(usize, usize, usize)> {
    let content_start = start + 3;
    let rest = markdown.get(content_start..)?;
    let close = rest.find("]]")?;
    if rest[..close].contains('\n') {
        return None;
    }
    let content_end = content_start + close;
    Some((content_end + 2, content_start, content_end))
}

fn starts_img_tag(markdown: &str, i: usize) -> bool {
    let rest = match markdown.get(i..) {
        Some(rest) => rest,
        None => return false,
    };
    if !rest.starts_with('<') || rest.len() < 4 {
        return false;
    }
    if !rest[1..4].eq_ignore_ascii_case("img") {
        return false;
    }
    matches!(rest.as_bytes().get(4), Some(b) if b.is_ascii_whitespace() || *b == b'/' || *b == b'>')
}

struct ParsedImgTag {
    end: usize,
    src: Option<(usize, usize)>,
}

fn parse_img_tag(markdown: &str, start: usize) -> Option<ParsedImgTag> {
    let bytes = markdown.as_bytes();
    let mut quote: Option<u8> = None;
    let mut tag_end = None;
    let mut i = start + 4;
    while i < bytes.len() {
        let byte = bytes[i];
        if let Some(active) = quote {
            if byte == active {
                quote = None;
            }
        } else if byte == b'"' || byte == b'\'' {
            quote = Some(byte);
        } else if byte == b'>' {
            tag_end = Some(i);
            break;
        }
        i += 1;
    }
    let tag_end = tag_end?;
    let mut src = None;
    let mut p = start + 4;
    while p < tag_end {
        while p < tag_end && (bytes[p].is_ascii_whitespace() || bytes[p] == b'/') {
            p += 1;
        }
        let name_start = p;
        while p < tag_end
            && !bytes[p].is_ascii_whitespace()
            && !matches!(bytes[p], b'=' | b'>' | b'/')
        {
            p += 1;
        }
        if p == name_start {
            p += 1;
            continue;
        }
        let name = &markdown[name_start..p];
        while p < tag_end && bytes[p].is_ascii_whitespace() {
            p += 1;
        }
        if p >= tag_end || bytes[p] != b'=' {
            continue;
        }
        p += 1;
        while p < tag_end && bytes[p].is_ascii_whitespace() {
            p += 1;
        }
        if p >= tag_end {
            break;
        }
        let (value_start, value_end) = if bytes[p] == b'"' || bytes[p] == b'\'' {
            let active = bytes[p];
            p += 1;
            let value_start = p;
            while p < tag_end && bytes[p] != active {
                p += 1;
            }
            let value_end = p;
            if p < tag_end {
                p += 1;
            }
            (value_start, value_end)
        } else {
            let value_start = p;
            while p < tag_end && !bytes[p].is_ascii_whitespace() {
                p += 1;
            }
            (value_start, p)
        };
        if name.eq_ignore_ascii_case("src") && src.is_none() {
            src = Some((value_start, value_end));
        }
    }
    Some(ParsedImgTag {
        end: tag_end + 1,
        src,
    })
}

// ------------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use tine_store::{PageHost, Store};

    const CONFIG: &str = "{:file/name-format :triple-lowbar}\n";

    struct Fixture {
        _dir: tempfile::TempDir,
        graph_root: PathBuf,
        store: Arc<Store>,
        host: PageHost,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let graph_root = dir.path().join("graph");
        for area in ["pages", "journals", "logseq", "assets"] {
            fs::create_dir_all(graph_root.join(area)).unwrap();
        }
        fs::write(graph_root.join("logseq/config.edn"), CONFIG).unwrap();
        let store = Arc::new(Store::open(&graph_root, Default::default()).unwrap().0);
        store.whole_graph().unwrap();
        let host = PageHost::start_for_tests(&store, &dir.path().join("app")).unwrap();
        Fixture {
            _dir: dir,
            graph_root,
            store,
            host,
        }
    }

    fn page_text(fixture: &Fixture, page: &str) -> String {
        let format = tine_core::config::Config::parse(CONFIG).file_name_format;
        let rel = format!(
            "pages/{}.md",
            tine_core::model::encode_page_name(page, format)
        );
        fs::read_to_string(fixture.graph_root.join(rel)).unwrap()
    }

    fn asset_names(fixture: &Fixture) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(fixture.graph_root.join("assets"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn imports_nested_markdown_and_referenced_images() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(source.join("notes/img")).unwrap();
        fs::create_dir_all(source.join("daily")).unwrap();
        fs::create_dir_all(source.join(".obsidian")).unwrap();
        fs::write(source.join("root.md"), "# Root\n").unwrap();
        fs::write(
            source.join("notes/alpha.md"),
            "---\ntitle: Alpha\n---\n![shot](img/My%20Shot.png)\n",
        )
        .unwrap();
        fs::write(
            source.join("notes/img/My Shot.png"),
            b"\x89PNG\r\n\x1a\nfirst",
        )
        .unwrap();
        fs::write(source.join("daily/2026-12-18.md"), "hello\n").unwrap();
        fs::write(source.join(".obsidian/hidden.md"), "secret\n").unwrap();

        let result = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(result.pages_imported, 3, "{result:?}");
        assert_eq!(result.pages_skipped, 0);
        assert_eq!(result.pages_failed, 0);
        assert_eq!(result.assets_imported, 1);
        assert_eq!(result.images_missing, 0);
        assert_eq!(asset_names(&fixture), ["My_Shot.png"]);
        let alpha = page_text(&fixture, "notes/alpha");
        assert!(alpha.contains("![shot](../assets/My_Shot.png)"), "{alpha}");
        assert!(alpha.contains("title: Alpha"), "{alpha}");
        assert!(alpha.contains("imported-at: '"), "{alpha}");
        assert!(alpha.contains("imported-from: '"), "{alpha}");
        assert!(alpha.contains("alpha.md'"), "{alpha}");
        let root = page_text(&fixture, "root");
        assert!(root.contains("# Root\n"), "{root}");
        assert!(root.contains("imported-at: '"), "{root}");
        assert!(root.contains("imported-from: '"), "{root}");
        assert!(root.contains("root.md'"), "{root}");
        let daily = page_text(&fixture, "daily/2026-12-18");
        assert!(daily.contains("hello\n"), "{daily}");
        assert!(daily.contains("imported-from: '"), "{daily}");
        assert!(daily.contains("2026-12-18.md'"), "{daily}");
        // The source folder is never modified.
        assert!(source.join("notes/img/My Shot.png").is_file());
        assert!(!source.join("assets").exists());

        // A second import skips every existing page and reuses the asset.
        let again = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(again.pages_imported, 0);
        assert_eq!(again.pages_skipped, 3);
        assert_eq!(again.assets_imported, 0);
        assert_eq!(asset_names(&fixture), ["My_Shot.png"]);
    }

    #[test]
    fn skips_existing_pages_and_rewrites_wiki_and_html_images() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(source.join("pics")).unwrap();
        fs::write(source.join("pics/photo.jpg"), b"jpeg-bytes").unwrap();
        fs::write(source.join("Wiki.md"), "![[photo.jpg|300]]\n").unwrap();
        fs::write(
            source.join("html.md"),
            "<img src=\"pics/photo.jpg\" alt=\"x\">\n",
        )
        .unwrap();
        fs::write(
            source.join("Code.md"),
            "```\n![x](pics/photo.jpg)\n```\n`![](pics/photo.jpg)`\n",
        )
        .unwrap();
        fs::write(
            source.join("Remote.md"),
            "![x](https://example.com/a.png)\n![y](missing.png)\n",
        )
        .unwrap();
        fs::write(source.join("Existing.md"), "not replaced\n").unwrap();
        // Existing graph page must never be overwritten.
        let format = tine_core::config::Config::parse(CONFIG).file_name_format;
        fs::write(
            fixture.graph_root.join(format!(
                "pages/{}.md",
                tine_core::model::encode_page_name("Existing", format)
            )),
            "keep me\n",
        )
        .unwrap();

        let result = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(result.pages_imported, 4, "{result:?}");
        assert_eq!(result.pages_skipped, 1);
        assert_eq!(result.assets_imported, 1);
        assert_eq!(result.images_missing, 1);
        assert_eq!(
            result.conflicts,
            [MarkdownImportConflict {
                relative: "Existing.md".into(),
                page_name: "Existing".into(),
            }]
        );
        let wiki = page_text(&fixture, "Wiki");
        assert!(wiki.contains("![](../assets/photo.jpg)\n"), "{wiki}");
        assert!(wiki.contains("imported-from: '"), "{wiki}");
        assert!(wiki.contains("Wiki.md'"), "{wiki}");
        let html = page_text(&fixture, "html");
        assert!(
            html.contains("<img src=\"../assets/photo.jpg\" alt=\"x\">\n"),
            "{html}"
        );
        let code = page_text(&fixture, "Code");
        assert!(
            code.contains("```\n![x](pics/photo.jpg)\n```\n`![](pics/photo.jpg)`\n"),
            "{code}"
        );
        assert!(code.contains("imported-from: '"), "{code}");
        let remote = page_text(&fixture, "Remote");
        assert!(
            remote.contains("![x](https://example.com/a.png)\n![y](missing.png)\n"),
            "{remote}"
        );
        assert_eq!(page_text(&fixture, "Existing"), "keep me\n");

        // A skipped duplicate can be imported afterwards from the result
        // dialog under a renamed page; the existing page stays untouched.
        let renamed = import_markdown_folder_entry(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            "Existing.md",
            "Existing Renamed",
            None,
        )
        .unwrap();
        assert_eq!(renamed.pages_imported, 1, "{renamed:?}");
        let page = page_text(&fixture, "Existing Renamed");
        assert!(page.contains("not replaced\n"), "{page}");
        assert!(page.contains("imported-from: '"), "{page}");
        assert!(page.contains("Existing.md'"), "{page}");
        assert_eq!(page_text(&fixture, "Existing"), "keep me\n");
        let bad = import_markdown_folder_entry(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            "../outside.md",
            "Whatever",
            None,
        )
        .unwrap_err();
        assert_eq!(bad.kind(), io::ErrorKind::InvalidInput);
    }

    #[test]
    fn imports_one_markdown_file_with_relative_vault_and_parent_images() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let vault = dir.path().join("vault");
        fs::create_dir_all(vault.join(".obsidian")).unwrap();
        fs::create_dir_all(vault.join("notes")).unwrap();
        fs::create_dir_all(vault.join("attachments")).unwrap();
        fs::write(vault.join("notes/pic.png"), b"png-sibling").unwrap();
        fs::write(vault.join("attachments/shared.png"), b"png-shared").unwrap();
        let note = vault.join("notes/Note.md");
        fs::write(
            &note,
            "# Note\n![sibling](pic.png)\n![[shared.png|200]]\n![up](../attachments/shared.png)\n",
        )
        .unwrap();

        let result = import_markdown_file(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &note,
            None,
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        assert_eq!(result.pages_skipped, 0);
        assert_eq!(result.pages_failed, 0);
        assert_eq!(result.assets_imported, 2, "{result:?}");
        assert_eq!(result.images_missing, 0);
        assert_eq!(asset_names(&fixture), ["pic.png", "shared.png"]);
        let page = page_text(&fixture, "Note");
        assert!(page.contains("![sibling](../assets/pic.png)"), "{page}");
        assert!(page.contains("![](../assets/shared.png)"), "{page}");
        assert!(page.contains("![up](../assets/shared.png)"), "{page}");
        assert!(page.contains("imported-at: '"), "{page}");
        assert!(page.contains("imported-from: '"), "{page}");
        assert!(page.contains("Note.md'"), "{page}");

        let again = import_markdown_file(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &note,
            None,
        )
        .unwrap();
        assert_eq!(again.pages_imported, 0);
        assert_eq!(again.pages_skipped, 1);
        assert_eq!(asset_names(&fixture), ["pic.png", "shared.png"]);
    }

    #[test]
    fn imports_a_single_file_under_a_renamed_page() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("Note.md");
        fs::write(&source, "# Same content\n").unwrap();
        let result = import_markdown_file_as(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some("Renamed Note"),
            None,
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "Renamed Note");
        assert!(page.contains("# Same content\n"), "{page}");
        assert!(page.contains("imported-from: '"), "{page}");
        assert!(page.contains("Note.md'"), "{page}");
        assert!(!fixture
            .graph_root
            .join(format!("pages/{}.md", "Note"))
            .exists());
        let error = import_markdown_file_as(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some("  "),
            None,
        )
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
    }

    #[test]
    fn reimport_reuses_a_suffixed_asset_when_the_base_name_holds_other_bytes() {
        let fixture = fixture();
        fs::write(fixture.graph_root.join("assets/image.png"), b"existing").unwrap();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("image.png"), b"new-bytes").unwrap();
        fs::write(source.join("one.md"), "![x](image.png)\n").unwrap();

        let first = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(first.pages_imported, 1, "{first:?}");
        assert_eq!(first.assets_imported, 1);
        assert_eq!(asset_names(&fixture), ["image.png", "image_1.png"]);
        assert!(page_text(&fixture, "one").contains("../assets/image_1.png"));

        // A later import of another page with the same source picture reuses
        // image_1.png instead of creating image_2.png.
        fs::write(source.join("two.md"), "![y](image.png)\n").unwrap();
        let second = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(second.pages_imported, 1, "{second:?}");
        assert_eq!(second.pages_skipped, 1);
        assert_eq!(second.assets_imported, 0, "{second:?}");
        assert_eq!(second.assets_reused, 1, "{second:?}");
        assert_eq!(asset_names(&fixture), ["image.png", "image_1.png"]);
        assert!(page_text(&fixture, "two").contains("../assets/image_1.png"));
        assert_eq!(
            fs::read(fixture.graph_root.join("assets/image.png")).unwrap(),
            b"existing"
        );
    }

    /// A template block as the frontend hands it over: `raw` with every
    /// template variable expanded, `<% current page %>` a link to the sentinel.
    fn template_block(raw: &str, children: Vec<BlockDto>) -> BlockDto {
        BlockDto {
            raw: raw.to_owned(),
            children,
            ..Default::default()
        }
    }

    /// The page as the store reads it back from disk.
    fn read_back(fixture: &Fixture, page: &str) -> tine_core::model::PageDto {
        let format = tine_core::config::Config::parse(CONFIG).file_name_format;
        let id = fixture
            .store
            .file_id(
                Area::Pages,
                &format!("{}.md", tine_core::model::encode_page_name(page, format)),
            )
            .unwrap();
        let page = fixture.store.as_page(&id).unwrap();
        fixture.store.page(&page).unwrap().doc
    }

    /// A block tree as each block's text and its children's.
    fn shape(blocks: &[BlockDto]) -> Vec<(String, Vec<String>)> {
        blocks
            .iter()
            .map(|block| {
                (
                    block.raw.clone(),
                    block
                        .children
                        .iter()
                        .map(|child| child.raw.clone())
                        .collect(),
                )
            })
            .collect()
    }

    #[test]
    fn applies_the_new_page_template_and_keeps_the_import_properties() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("one.md"), "body\n").unwrap();
        // The usual template: the `template::` block itself, with no text of
        // its own, and its outline beneath it.
        let template = [template_block(
            "",
            vec![
                template_block("type:: note", vec![]),
                template_block("## 要点", vec![template_block("子项", vec![])]),
                template_block(&format!("创建于 [[{IMPORT_PAGE_SENTINEL}]]"), vec![]),
            ],
        )];
        let result = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some(&template),
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "one");
        // The import record is still the page header, and nothing else is.
        let header = page.split("\n\n").next().unwrap();
        assert!(header.starts_with("---\nimported-at: '"), "{page}");
        assert!(header.contains("\nimported-from: '"), "{page}");
        assert!(header.ends_with("one.md'\n---"), "{page}");
        assert!(
            page.ends_with(
                "\n\nbody\n\n-\n\t- type:: note\n\t- ## 要点\n\t\t- 子项\n\t- 创建于 [[one]]\n"
            ),
            "{page}"
        );
        // Read back, both import record properties are the page's properties
        // (the YAML header reads as `key:: value`) and the template's outline
        // is the page's, as on a new page.
        let read = read_back(&fixture, "one");
        let pre_block = read.pre_block.as_deref().unwrap_or_default();
        assert!(pre_block.contains("imported-at:: "), "{pre_block}");
        assert!(pre_block.contains("imported-from:: "), "{pre_block}");
        assert_eq!(
            shape(&read.blocks),
            [(
                String::new(),
                vec![
                    String::from("type:: note"),
                    String::from("## 要点"),
                    String::from("创建于 [[one]]"),
                ],
            )]
        );

        // No template: the page is the import record and the content alone.
        fs::write(source.join("two.md"), "body2\n").unwrap();
        let plain = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(plain.pages_imported, 1, "{plain:?}");
        let two = page_text(&fixture, "two");
        let mut lines = two.lines();
        assert_eq!(lines.next(), Some("---"), "{two}");
        let at = lines.next().unwrap();
        assert!(
            at.starts_with("imported-at: '") && at.ends_with('\''),
            "{two}"
        );
        let from = lines.next().unwrap();
        assert!(
            from.starts_with("imported-from: '") && from.ends_with("two.md'"),
            "{two}"
        );
        assert_eq!(lines.next(), Some("---"), "{two}");
        assert_eq!(lines.collect::<Vec<_>>(), ["", "body2"], "{two}");
    }

    #[test]
    fn template_follows_the_imported_files_line_endings_and_indent() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.md");
        fs::write(&file, "# Title\r\n\r\n- item\r\n  - nested\r\n").unwrap();
        let template = [
            template_block("## 概述", vec![template_block("子项", vec![])]),
            template_block("多行\n第二行", vec![]),
        ];
        let result = import_markdown_file_as(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &file,
            Some("Renamed"),
            Some(&template),
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "Renamed");
        assert!(
            page.ends_with(
                "# Title\r\n\r\n- item\r\n  - nested\r\n\r\n- ## 概述\r\n  - 子项\r\n- 多行\r\n  第二行\r\n"
            ),
            "{page}"
        );
        assert!(page.starts_with("---\r\nimported-at: '"), "{page}");
        let read = read_back(&fixture, "Renamed");
        assert!(
            read.pre_block
                .as_deref()
                .is_some_and(|pre| pre.contains("imported-from:: ")),
            "{:?}",
            read.pre_block
        );
        let blocks = shape(&read.blocks);
        assert!(
            blocks.contains(&(String::from("## 概述"), vec![String::from("子项")])),
            "{blocks:?}"
        );
        assert!(
            blocks.contains(&(String::from("多行\n第二行"), vec![])),
            "{blocks:?}"
        );
    }

    #[test]
    fn appended_template_is_separated_by_exactly_one_blank_line() {
        let template = [template_block("a", vec![])];
        // Nothing to append leaves the content as it is.
        assert_eq!(append_page_template("body\n", None, "p"), "body\n");
        assert_eq!(append_page_template("body\n", Some(&[]), "p"), "body\n");
        // A file that did not end in a newline still does not.
        assert_eq!(
            append_page_template("body", Some(&template), "p"),
            "body\n\n- a"
        );
        // Blank lines that ended the content fold into the one separator.
        assert_eq!(
            append_page_template("body\n\n\n", Some(&template), "p"),
            "body\n\n- a\n"
        );
        assert_eq!(
            append_page_template("body\r\n\r\n", Some(&template), "p"),
            "body\r\n\r\n- a\r\n"
        );
    }

    #[test]
    fn same_size_but_different_asset_bytes_are_not_reused() {
        let fixture = fixture();
        fs::write(fixture.graph_root.join("assets/photo.png"), b"AAAAAAAA").unwrap();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("photo.png"), b"BBBBBBBB").unwrap();
        fs::write(source.join("pic.md"), "![p](photo.png)\n").unwrap();
        let result = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(result.assets_imported, 1, "{result:?}");
        assert_eq!(result.assets_reused, 0);
        assert_eq!(asset_names(&fixture), ["photo.png", "photo_1.png"]);
        assert!(page_text(&fixture, "pic").contains("../assets/photo_1.png"));
        assert_eq!(
            fs::read(fixture.graph_root.join("assets/photo.png")).unwrap(),
            b"AAAAAAAA"
        );
    }

    #[test]
    fn refuses_a_non_markdown_single_file() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.txt");
        fs::write(&file, "text").unwrap();
        let error = import_markdown_file(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &file,
            None,
        )
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
    }

    #[test]
    fn refuses_a_source_folder_inside_the_graph() {
        let fixture = fixture();
        let inner = fixture.graph_root.join("pages");
        let error = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &inner,
            None,
        )
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
    }

    #[test]
    fn adds_import_properties_in_each_markdown_property_style() {
        let at = "2026-12-18T21:52:09";
        let from = r"E:\vault\notes\a.md";

        // Existing Obsidian YAML frontmatter keeps its other keys; values are
        // single-quoted so Windows backslashes stay literal.
        let yaml = "---\ntitle: A\ntags: [x]\n---\n\n- body\n";
        assert_eq!(
            add_import_properties(yaml, at, from),
            "---\ntitle: A\ntags: [x]\nimported-at: '2026-12-18T21:52:09'\nimported-from: 'E:\\vault\\notes\\a.md'\n---\n\n- body\n"
        );

        // Existing values update in place, including a single quote in the path.
        let existing = "---\nimported-at: 'old'\nimported-from: 'old'\n---\nbody\n";
        assert_eq!(
            add_import_properties(existing, at, r"E:\it's.md"),
            "---\nimported-at: '2026-12-18T21:52:09'\nimported-from: 'E:\\it''s.md'\n---\nbody\n"
        );

        // CRLF frontmatter keeps CRLF for the new lines.
        let crlf = "---\r\ntitle: A\r\n---\r\nbody\r\n";
        let out = add_import_properties(crlf, at, from);
        assert!(
            out.contains("title: A\r\nimported-at: '2026-12-18T21:52:09'\r\nimported-from: 'E:\\vault\\notes\\a.md'\r\n---\r\nbody\r\n"),
            "{out:?}"
        );

        // A Logseq `key::` preamble keeps its style.
        let logseq = "title:: A\ntags:: x\n\n- body\n";
        assert_eq!(
            add_import_properties(logseq, at, from),
            "title:: A\ntags:: x\nimported-at:: 2026-12-18T21:52:09\nimported-from:: E:\\vault\\notes\\a.md\n\n- body\n"
        );

        // Plain Markdown gets Obsidian-compatible YAML frontmatter.
        let plain = "# Heading\n\nbody\n";
        assert_eq!(
            add_import_properties(plain, at, from),
            "---\nimported-at: '2026-12-18T21:52:09'\nimported-from: 'E:\\vault\\notes\\a.md'\n---\n\n# Heading\n\nbody\n"
        );
    }

    #[test]
    fn import_timestamp_is_local_wall_time_without_offset() {
        let now = import_timestamp();
        assert_eq!(now.len(), 19, "{now}");
        let bytes = now.as_bytes();
        assert_eq!(bytes[4], b'-', "{now}");
        assert_eq!(bytes[7], b'-', "{now}");
        assert_eq!(bytes[10], b'T', "{now}");
        assert_eq!(bytes[13], b':', "{now}");
        assert_eq!(bytes[16], b':', "{now}");
        assert!(!now.ends_with('Z') && !now.contains('+'), "{now}");
    }

    #[test]
    fn percent_decoding_and_remote_targets() {
        assert_eq!(percent_decode("a%20b%2Fc.png"), "a b/c.png");
        assert_eq!(percent_decode("100%.png"), "100%.png");
        assert!(is_remote_target("https://example.com/x.png"));
        assert!(is_remote_target("//cdn.example.com/x.png"));
        assert!(!is_remote_target("C:\\pics\\x.png"));
        assert!(!is_remote_target("pics/1.png"));
    }
}
