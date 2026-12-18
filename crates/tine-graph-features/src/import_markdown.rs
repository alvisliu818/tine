//! Import a folder of Markdown files into the open graph.
//!
//! Every `.md` / `.markdown` file under the chosen folder becomes a page named
//! by its path relative to that folder (`notes/daily/2026-12-18.md` → page
//! `notes/daily/2026-12-18`), so folder structure is kept as page namespaces
//! and same-named files in different folders do not collide. Existing pages
//! are never overwritten: a name already in the graph is skipped.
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

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use tine_store::{Area, Content, FileId, Input, PageHost, Resolved, Store, Why};

const MAX_PAGE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 64 * 1024 * 1024;
const WARNING_LIMIT: usize = 20;

const IMAGE_EXTENSIONS: [&str; 8] = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];

/// Summary of one Markdown folder import.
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
    let graph = fs::canonicalize(graph_root).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("cannot resolve the current graph folder: {error}"),
        )
    })?;
    if source == graph || source.starts_with(&graph) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "choose a folder outside the current graph",
        ));
    }

    let scanned = scan_source(&source, &graph)?;
    let mut result = ImportMarkdownResult::default();
    if scanned.markdown.is_empty() {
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
    };

    for (relative, path) in &scanned.markdown {
        // Strip the Markdown extension case-insensitively (`.md`, `.MD`, `.markdown`).
        let stem_path = Path::new(relative).with_extension("");
        let page_name = stem_path.to_string_lossy().replace('\\', "/");
        let page_name = page_name.trim();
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
            continue;
        }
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
            &source,
            &scanned.images,
            &mut assets,
            id.as_str(),
        );
        result.images_missing += missing;
        match create_page_if_absent(store, host, &id, rewritten.into_bytes()) {
            Ok(CreateOutcome::Created) => {
                result.pages_imported += 1;
                created.insert(key);
            }
            Ok(CreateOutcome::Exists) => result.pages_skipped += 1,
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
        "importing a Markdown folder",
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
            return accept_image(candidate, source_root);
        }
        if let Some(found) = accept_image(&note_dir.join(candidate), source_root) {
            return Some(found);
        }
        if let Some(found) = accept_image(&source_root.join(candidate), source_root) {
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
            if extension == "md" || extension == "markdown" {
                markdown.push((relative, path));
            } else if IMAGE_EXTENSIONS.contains(&extension.as_str()) {
                image_files.push((relative, path));
            }
        }
    }
    markdown.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(ScannedSource {
        markdown,
        images: ImageIndex::build(image_files),
    })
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

fn accept_image(candidate: &Path, source_root: &Path) -> Option<PathBuf> {
    let resolved = fs::canonicalize(candidate).ok()?;
    if !resolved.starts_with(source_root) || !is_image_path(&resolved) {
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
}

impl AssetImporter<'_> {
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
        // Re-use an identical asset already in the graph (repeat imports do
        // not pile up duplicate copies of the same picture).
        if let Ok(id) = self.store.file_id(Area::Assets, &name) {
            if let Ok((existing, _)) = self.store.read(&id, Some(MAX_IMAGE_BYTES)) {
                if existing == bytes {
                    self.reused += 1;
                    self.by_source.insert(source.to_path_buf(), name.clone());
                    return Ok(name);
                }
            }
        }
        let stored = crate::assets::save_asset(self.store, &name, &bytes)?;
        self.imported += 1;
        self.by_source.insert(source.to_path_buf(), stored.clone());
        Ok(stored)
    }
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
) -> TargetOutcome {
    let trimmed = raw.trim();
    if trimmed.is_empty() || is_remote_target(trimmed) {
        return TargetOutcome::Ignored;
    }
    let Some(path) = images.resolve(trimmed, note_dir, source_root, wiki) else {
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
                match rewrite_target(raw, false, note_dir, source_root, images, assets, page_id) {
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
                    match rewrite_target(raw, false, note_dir, source_root, images, assets, page_id)
                    {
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

        let result =
            import_markdown_folder(&fixture.store, &fixture.host, &fixture.graph_root, &source)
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
        assert_eq!(page_text(&fixture, "root"), "# Root\n");
        assert_eq!(page_text(&fixture, "daily/2026-12-18"), "hello\n");
        // The source folder is never modified.
        assert!(source.join("notes/img/My Shot.png").is_file());
        assert!(!source.join("assets").exists());

        // A second import skips every existing page and reuses the asset.
        let again =
            import_markdown_folder(&fixture.store, &fixture.host, &fixture.graph_root, &source)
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

        let result =
            import_markdown_folder(&fixture.store, &fixture.host, &fixture.graph_root, &source)
                .unwrap();
        assert_eq!(result.pages_imported, 4, "{result:?}");
        assert_eq!(result.pages_skipped, 1);
        assert_eq!(result.assets_imported, 1);
        assert_eq!(result.images_missing, 1);
        assert_eq!(page_text(&fixture, "Wiki"), "![](../assets/photo.jpg)\n");
        assert_eq!(
            page_text(&fixture, "html"),
            "<img src=\"../assets/photo.jpg\" alt=\"x\">\n"
        );
        assert_eq!(
            page_text(&fixture, "Code"),
            "```\n![x](pics/photo.jpg)\n```\n`![](pics/photo.jpg)`\n"
        );
        assert_eq!(
            page_text(&fixture, "Remote"),
            "![x](https://example.com/a.png)\n![y](missing.png)\n"
        );
        assert_eq!(page_text(&fixture, "Existing"), "keep me\n");
    }

    #[test]
    fn refuses_a_source_folder_inside_the_graph() {
        let fixture = fixture();
        let inner = fixture.graph_root.join("pages");
        let error =
            import_markdown_folder(&fixture.store, &fixture.host, &fixture.graph_root, &inner)
                .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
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
