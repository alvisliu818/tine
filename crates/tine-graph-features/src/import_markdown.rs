//! Import a folder or a single Markdown file into the open graph.
//!
//! Every `.md` / `.markdown` file under a chosen folder becomes a page named
//! by its path relative to that folder (`notes/daily/2026-12-18.md` → page
//! `notes/daily/2026-12-18`), so folder structure is kept as page namespaces
//! and same-named files in different folders do not collide. A single chosen
//! file becomes a page named by its file stem. A file whose own name matches
//! the graph's journal filename format (`2026_12_18.md` or its equivalent in
//! `:journal/file-name-format`) is imported as that day's journal in the
//! graph's journals directory instead (at its canonical journal filename),
//! whether it was chosen alone, at the top of a folder, or inside a subfolder.
//! Existing pages are never overwritten: by default a name already in the
//! graph is skipped, and with [`MarkdownImportOptions::auto_number`] the file
//! is imported under the first free numbered name (`Name 2`, `Name 3`, …)
//! instead.
//!
//! Local images referenced by the Markdown are copied into the graph's
//! `assets/` directory and the references are rewritten to the stored asset
//! path relative to the imported page. Supported reference forms:
//! `![alt](path)`, Obsidian `![[file.png]]` / `![[file.png|alias]]`, and HTML
//! `<img src="path">` (the tag and its attributes are kept; only `src` is
//! rewritten). Fenced code blocks, inline code and escaped syntax are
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
use std::sync::atomic::{AtomicBool, Ordering};

use tine_core::date::JournalFormat;
use tine_core::model::BlockDto;
use tine_store::{Area, Content, FileId, Input, PageHost, PageId, Resolved, Store, StoreError, Why};

mod rewrite;
use rewrite::rewrite_markdown;
mod trim;
use trim::trim_imported_content;

const MAX_PAGE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 64 * 1024 * 1024;
const WARNING_LIMIT: usize = 20;

const IMAGE_EXTENSIONS: [&str; 8] = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];

/// Summary of one Markdown import.
#[derive(Debug, Clone, Default, serde::Serialize, PartialEq, Eq)]
pub struct ImportMarkdownResult {
    /// Pages created in the graph.
    pub pages_imported: usize,
    /// Same-day journal files merged into an existing journal page.
    pub pages_merged: usize,
    /// Markdown files skipped because their page name already exists or a
    /// same-day journal already has the same content.
    pub pages_skipped: usize,
    /// Markdown files that could not be read or created.
    pub pages_failed: usize,
    /// Images newly copied into the graph's assets.
    pub assets_imported: usize,
    /// Image references that reused an identical asset already present.
    pub assets_reused: usize,
    /// Bare `assets/`-relative names read, reused or copied during this import,
    /// sorted and deduplicated. The post-import duplicate-resource check scans
    /// only groups containing these names instead of hashing the whole graph.
    pub assets_touched: Vec<String>,
    /// Local image references that could not be resolved or copied.
    pub images_missing: usize,
    /// Bounded human-readable notes about skipped/failed inputs.
    pub warnings: Vec<String>,
    /// Files skipped because their proposed page name already exists in the
    /// graph (or earlier in this import), listed for a rename-and-import UI.
    pub conflicts: Vec<MarkdownImportConflict>,
    /// Pages created by this import, in import order. A result panel needs the
    /// names to link them; the counts alone cannot name a page.
    pub pages: Vec<MarkdownImportedPage>,
    /// True when a folder import stopped early because the user cancelled.
    /// Already-imported pages stay in the graph; remaining files were not read.
    pub cancelled: bool,
}

/// One page this import created: its source path and the page name it got.
#[derive(Debug, Clone, Default, serde::Serialize, PartialEq, Eq)]
pub struct MarkdownImportedPage {
    pub relative: String,
    pub page_name: String,
}

/// One skipped duplicate: the source file's path relative to the imported
/// folder (or file name for a single-file import) and its proposed page name.
#[derive(Debug, Clone, Default, serde::Serialize, PartialEq, Eq)]
pub struct MarkdownImportConflict {
    pub relative: String,
    pub page_name: String,
}

/// Where one candidate stands during an import. Serialized lower-case so the
/// frontend can switch on it directly.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportMarkdownStatus {
    /// The page is being read, rewritten and written now.
    Importing,
    /// The page was created.
    Imported,
    /// The file was merged into the existing same-day journal page.
    Merged,
    /// The page name already exists (the file is a rename-and-import conflict).
    Skipped,
    /// The same-day journal already contains this content.
    Duplicate,
    /// The file could not be imported; `warning` says why.
    Failed,
}

/// One candidate's progress, reported by `import_markdown_folder_with_progress`
/// and the single-file variant so a host can show a per-page panel.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ImportMarkdownProgress {
    /// 1-based position among the files this import will try.
    pub index: usize,
    /// How many files this import will try in total.
    pub total: usize,
    pub relative: String,
    pub page_name: String,
    pub status: ImportMarkdownStatus,
    /// The warning a failed page carries; `None` otherwise.
    pub warning: Option<String>,
}

/// Which block-text trims an import applies (Settings → Editor, both off by
/// default). Blank edge lines and edge spaces of each line are dropped from
/// every imported block; with either on, the imported body is written as an
/// outline rather than as the file's own bytes. [`ImportTrimOptions::default`]
/// keeps the file's bytes except Markdown headings and lists, which still
/// become nested outline blocks.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportTrimOptions {
    pub blank_lines: bool,
    pub line_spaces: bool,
}

impl ImportTrimOptions {
    fn any(&self) -> bool {
        self.blank_lines || self.line_spaces
    }
}

/// Behavior switches for one Markdown import. Defaults preserve the original
/// behavior: a page name already in the graph is skipped and listed as a
/// rename-and-import conflict.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MarkdownImportOptions {
    /// Import a duplicate page name under the first free numbered variant
    /// (`Name 2`, `Name 3`, …) instead of skipping it.
    pub auto_number: bool,
}

/// A host's progress sink. The page host remains the only writer; the callback
/// reports one page at a time and cannot change the import.
pub type ImportProgressCallback<'a> = &'a mut dyn FnMut(ImportMarkdownProgress);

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
    import_markdown_folder_with_progress(
        store,
        host,
        graph_root,
        source_root,
        template_blocks,
        ImportTrimOptions::default(),
        &mut |_| {},
    )
}

/// [`import_markdown_folder`], reporting one page at a time to `progress` (the
/// folder scan itself is not reported; `total` arrives with the first page).
pub fn import_markdown_folder_with_progress(
    store: &Store,
    host: &PageHost,
    graph_root: &Path,
    source_root: &Path,
    template_blocks: Option<&[BlockDto]>,
    trim: ImportTrimOptions,
    progress: ImportProgressCallback<'_>,
) -> io::Result<ImportMarkdownResult> {
    import_markdown_folder_with_progress_options(
        store,
        host,
        graph_root,
        source_root,
        template_blocks,
        trim,
        MarkdownImportOptions::default(),
        progress,
    )
}

/// [`import_markdown_folder_with_progress`] with explicit behavior options
/// (for example auto-numbering same-name pages).
#[allow(clippy::too_many_arguments)]
pub fn import_markdown_folder_with_progress_options(
    store: &Store,
    host: &PageHost,
    graph_root: &Path,
    source_root: &Path,
    template_blocks: Option<&[BlockDto]>,
    trim: ImportTrimOptions,
    options: MarkdownImportOptions,
    progress: ImportProgressCallback<'_>,
) -> io::Result<ImportMarkdownResult> {
    import_markdown_folder_with_progress_options_cancellable(
        store,
        host,
        graph_root,
        source_root,
        template_blocks,
        trim,
        options,
        progress,
        None,
    )
}

/// [`import_markdown_folder_with_progress_options`] plus cooperative
/// cancellation: after each completed file, `cancel` is checked and a true
/// flag stops the loop, returning the partial summary with `cancelled = true`.
#[allow(clippy::too_many_arguments)]
pub fn import_markdown_folder_with_progress_options_cancellable(
    store: &Store,
    host: &PageHost,
    graph_root: &Path,
    source_root: &Path,
    template_blocks: Option<&[BlockDto]>,
    trim: ImportTrimOptions,
    options: MarkdownImportOptions,
    progress: ImportProgressCallback<'_>,
    cancel: Option<&AtomicBool>,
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

    let Some(scanned) = scan_source_with_cancel(&source, &graph, cancel)? else {
        let mut cancelled = ImportMarkdownResult::default();
        cancelled.cancelled = true;
        return Ok(cancelled);
    };
    let journal_format = store.config().journal_format();
    let graph_layout = is_logseq_graph_root(&source);
    let candidates: Vec<MarkdownCandidate> = scanned
        .markdown
        .into_iter()
        .map(|(relative, path)| {
            // Strip the Markdown extension case-insensitively (.md, .MD, .markdown).
            let name_relative = graph_layout_page_relative(&relative, graph_layout);
            let page_name = markdown_candidate_page_name(&name_relative, &journal_format);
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
        trim,
        options,
        progress,
        cancel,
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
    trim: ImportTrimOptions,
) -> io::Result<ImportMarkdownResult> {
    import_markdown_folder_entry_options(
        store,
        host,
        graph_root,
        source_root,
        relative,
        page_name,
        template_blocks,
        trim,
        MarkdownImportOptions::default(),
    )
}

/// [`import_markdown_folder_entry`] with explicit behavior options.
#[allow(clippy::too_many_arguments)]
pub fn import_markdown_folder_entry_options(
    store: &Store,
    host: &PageHost,
    graph_root: &Path,
    source_root: &Path,
    relative: &str,
    page_name: &str,
    template_blocks: Option<&[BlockDto]>,
    trim: ImportTrimOptions,
    options: MarkdownImportOptions,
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
        trim,
        options,
        &mut |_| {},
        None,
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
    import_markdown_file_as_with_progress(
        store,
        host,
        graph_root,
        source_file,
        page_name_override,
        template_blocks,
        ImportTrimOptions::default(),
        &mut |_| {},
    )
}

/// [`import_markdown_file_as`], reporting its one page to `progress`.
pub fn import_markdown_file_as_with_progress(
    store: &Store,
    host: &PageHost,
    graph_root: &Path,
    source_file: &Path,
    page_name_override: Option<&str>,
    template_blocks: Option<&[BlockDto]>,
    trim: ImportTrimOptions,
    progress: ImportProgressCallback<'_>,
) -> io::Result<ImportMarkdownResult> {
    import_markdown_file_as_with_progress_options(
        store,
        host,
        graph_root,
        source_file,
        page_name_override,
        template_blocks,
        trim,
        MarkdownImportOptions::default(),
        progress,
    )
}

/// [`import_markdown_file_as_with_progress`] with explicit behavior options
/// (for example auto-numbering a same-name page).
#[allow(clippy::too_many_arguments)]
pub fn import_markdown_file_as_with_progress_options(
    store: &Store,
    host: &PageHost,
    graph_root: &Path,
    source_file: &Path,
    page_name_override: Option<&str>,
    template_blocks: Option<&[BlockDto]>,
    trim: ImportTrimOptions,
    options: MarkdownImportOptions,
    progress: ImportProgressCallback<'_>,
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
        trim,
        options,
        progress,
        None,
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

/// Whether `root` is a Logseq/Tine graph folder (as opposed to a generic
/// Markdown vault). Pointing the folder importer at a graph root must not turn
/// its `pages/` and `journals/` folders into page-name spaces of their own.
fn is_logseq_graph_root(root: &Path) -> bool {
    let logseq = root.join("logseq");
    logseq.is_dir()
        && (logseq.join("config.edn").is_file()
            || root.join("pages").is_dir()
            || root.join("journals").is_dir())
}

/// The path a folder-import candidate contributes to its page name. Inside a
/// graph root the reserved `pages/` and `journals/` container folders are not
/// part of the name: `pages/Alpha.md` is page `Alpha`, not `pages/Alpha`.
fn graph_layout_page_relative(relative: &str, graph_layout: bool) -> String {
    if graph_layout {
        if let Some((first, rest)) = relative.split_once('/') {
            if first.eq_ignore_ascii_case("pages") || first.eq_ignore_ascii_case("journals") {
                return rest.to_owned();
            }
        }
    }
    relative.to_owned()
}

/// Markdown files under attachment trees are assets, not pages, even when a
/// graph folder is imported wholesale.
fn is_graph_attachment_relative(relative: &str) -> bool {
    relative.split('/').next().is_some_and(|first| {
        first.eq_ignore_ascii_case("assets") || first.eq_ignore_ascii_case("storages")
    })
}

/// A folder-import candidate's proposed page name. A file whose own stem is a
/// journal date is named by that stem alone (dropping its folder path, since a
/// day has one journal identity); any other file keeps its relative path as a
/// page namespace.
fn markdown_candidate_page_name(relative: &str, journal_format: &JournalFormat) -> String {
    let path = Path::new(relative);
    let file_stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .map(str::trim)
        .unwrap_or("");
    if !file_stem.is_empty() && journal_format.parse(file_stem).is_some() {
        return file_stem.to_owned();
    }
    let stem = path.with_extension("");
    stem.to_string_lossy().replace('\\', "/").trim().to_owned()
}

/// The identity a candidate's page name claims in `view` and `created`: a
/// journal date normalizes to its display title, an ordinary name to itself.
fn import_identity_key(name: &str, journal_format: &JournalFormat) -> String {
    match journal_format.parse(name) {
        Some(day) => tine_core::refs::page_key(&journal_format.title(day)),
        None => tine_core::refs::page_key(name),
    }
}

/// What one candidate did, before the caller counts and reports it.
enum CandidateOutcome {
    Imported,
    Merged,
    /// A same-day journal already held the same content; no rename conflict.
    Duplicate,
    Skipped,
    Failed(String),
}

fn import_candidates(
    store: &Store,
    host: &PageHost,
    source_root: &Path,
    contained: bool,
    candidates: Vec<MarkdownCandidate>,
    images: ImageIndex,
    template_blocks: Option<&[BlockDto]>,
    trim: ImportTrimOptions,
    options: MarkdownImportOptions,
    progress: ImportProgressCallback<'_>,
    cancel: Option<&AtomicBool>,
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
    let journal_format = config.journal_format();
    let mut created: HashSet<String> = HashSet::new();
    // Journals created earlier in this import are not in the `view` snapshot;
    // track their actual page ids so a second spelling of the same day can
    // still deduplicate or merge into that journal.
    let mut created_journals: HashMap<String, PageId> = HashMap::new();
    let mut assets = AssetImporter {
        store,
        by_source: HashMap::new(),
        imported: 0,
        reused: 0,
        touched: HashSet::new(),
        known_assets: None,
        known_by_size: None,
    };
    let imported_at = import_timestamp();
    let total = candidates.len();

    for (position, candidate) in candidates.iter().enumerate() {
        if cancel.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
            result.cancelled = true;
            break;
        }
        // With auto-numbering on, a taken page name gets the first free
        // numbered variant (`Name 2`, `Name 3`, …); existing pages stay
        // untouched. Off, the candidate keeps its name and is skipped below.
        // A date-named file is a journal candidate: an existing same-day
        // journal is deduplicated/merged instead, never auto-numbered into a
        // second ordinary page.
        let journal_candidate = journal_format.parse(&candidate.page_name).is_some();
        let page_name = if options.auto_number
            && !journal_candidate
            && !candidate.page_name.is_empty()
        {
            free_import_page_name(&candidate.page_name, &view, &created, &journal_format)
        } else {
            candidate.page_name.clone()
        };
        let report = |page_name: &str, status, warning| ImportMarkdownProgress {
            index: position + 1,
            total,
            relative: candidate.relative.clone(),
            page_name: page_name.to_owned(),
            status,
            warning,
        };
        progress(report(&page_name, ImportMarkdownStatus::Importing, None));
        let (outcome, missing_images) = import_candidate(
            store,
            host,
            source_root,
            contained,
            candidate,
            &page_name,
            &view,
            &images,
            &mut assets,
            &mut created,
            &mut created_journals,
            &imported_at,
            name_format,
            &journal_format,
            template_blocks,
            trim,
        );
        result.images_missing += missing_images;
        let (status, warning) = match outcome {
            CandidateOutcome::Imported => {
                result.pages_imported += 1;
                result.pages.push(MarkdownImportedPage {
                    relative: candidate.relative.clone(),
                    page_name: page_name.clone(),
                });
                (ImportMarkdownStatus::Imported, None)
            }
            CandidateOutcome::Merged => {
                result.pages_merged += 1;
                (ImportMarkdownStatus::Merged, None)
            }
            CandidateOutcome::Duplicate => {
                result.pages_skipped += 1;
                (ImportMarkdownStatus::Duplicate, None)
            }
            CandidateOutcome::Skipped => {
                result.pages_skipped += 1;
                result.conflicts.push(MarkdownImportConflict {
                    relative: candidate.relative.clone(),
                    page_name: page_name.clone(),
                });
                (ImportMarkdownStatus::Skipped, None)
            }
            CandidateOutcome::Failed(warning) => {
                result.pages_failed += 1;
                push_warning(&mut result, warning.clone());
                (ImportMarkdownStatus::Failed, Some(warning))
            }
        };
        progress(report(&page_name, status, warning));
    }

    result.assets_imported = assets.imported;
    result.assets_reused = assets.reused;
    result.assets_touched = assets.touched.into_iter().collect();
    result.assets_touched.sort();
    Ok(result)
}

/// The page name a candidate is imported under when auto-numbering is on:
/// `base` when no page or alias claims it, otherwise the first free numbered
/// variant `Name 2`, `Name 3`, … (the app's duplicate-name convention).
/// `view` is the import snapshot and `created` the names this import already
/// created.
fn free_import_page_name(
    base: &str,
    view: &tine_store::WholeGraph,
    created: &HashSet<String>,
    journal_format: &JournalFormat,
) -> String {
    let free = |name: &str| {
        !created.contains(&import_identity_key(name, journal_format))
            && matches!(view.resolve(name, false), Resolved::Absent { .. })
    };
    if free(base) {
        return base.to_owned();
    }
    let mut suffix = 2usize;
    loop {
        let candidate = format!("{base} {suffix}");
        if free(&candidate) {
            return candidate;
        }
        suffix += 1;
    }
}

/// Read, rewrite and create one candidate's page. Never reports progress and
/// never mutates the summary: the caller counts the outcome.
#[allow(clippy::too_many_arguments)]
fn import_candidate(
    store: &Store,
    host: &PageHost,
    source_root: &Path,
    contained: bool,
    candidate: &MarkdownCandidate,
    page_name: &str,
    view: &tine_store::WholeGraph,
    images: &ImageIndex,
    assets: &mut AssetImporter<'_>,
    created: &mut HashSet<String>,
    created_journals: &mut HashMap<String, PageId>,
    imported_at: &str,
    name_format: tine_core::config::FileNameFormat,
    journal_format: &JournalFormat,
    template_blocks: Option<&[BlockDto]>,
    trim: ImportTrimOptions,
) -> (CandidateOutcome, usize) {
    let relative = &candidate.relative;
    if page_name.is_empty() {
        return (
            CandidateOutcome::Failed(format!("{relative}: empty page name")),
            0,
        );
    }
    let key = import_identity_key(page_name, journal_format);
    let journal_day = journal_format.parse(page_name);
    let existing_journal = if journal_day.is_some() {
        created_journals.get(&key).cloned().or_else(|| {
            match view.resolve(page_name, false) {
                Resolved::Existing { id, .. } => Some(id),
                _ => None,
            }
        })
    } else {
        None
    };
    if journal_day.is_none()
        && (created.contains(&key) || !matches!(view.resolve(page_name, false), Resolved::Absent { .. }))
    {
        return (CandidateOutcome::Skipped, 0);
    }
    let path = &candidate.path;
    let text = match read_candidate_markdown(candidate) {
        Ok(text) => text,
        Err(outcome) => return (outcome, 0),
    };
    if let Some(existing) = existing_journal {
        let (bytes, _) = match store.read(&existing.file(), None) {
            Ok(read) => read,
            Err(error) => {
                return (
                    CandidateOutcome::Failed(format!("{relative}: {error:?}")),
                    0,
                )
            }
        };
        let existing_text = match String::from_utf8(bytes) {
            Ok(text) => text,
            Err(_) => {
                return (
                    CandidateOutcome::Failed(format!(
                        "{relative}: existing journal {} is not UTF-8",
                        existing.as_str()
                    )),
                    0,
                )
            }
        };
        // Compare the source as written first: equivalent image/link spelling
        // and outline bullets must not turn an unchanged day into a merge.
        if journal_content_equal(&existing_text, &text) {
            return (CandidateOutcome::Duplicate, 0);
        }
        let (rewritten, _missing) = rewrite_markdown(
            &text,
            path,
            source_root,
            images,
            assets,
            existing.as_str(),
            contained,
        );
        let (_, body) = split_import_header(&rewritten);
        let body = normalize_graph_asset_links(body, existing.as_str());
        assets.record_graph_asset_references(&body);
        let outcome = match merge_journal_page(store, host, &existing, &body) {
            Ok(JournalMergeOutcome::Duplicate) => CandidateOutcome::Duplicate,
            Ok(JournalMergeOutcome::Merged) => CandidateOutcome::Merged,
            Err(error) => CandidateOutcome::Failed(format!("{relative}: {error}")),
        };
        return (outcome, 0);
    }
    let (area, encoded) = match journal_day {
        Some(day) => (
            Area::Journals,
            format!("{}.md", journal_format.file_stem(day)),
        ),
        None => (
            Area::Pages,
            format!(
                "{}.md",
                tine_core::model::encode_page_name(page_name, name_format)
            ),
        ),
    };
    let id = match store.file_id(area, &encoded) {
        Ok(id) => id,
        Err(error) => {
            return (
                CandidateOutcome::Failed(format!("{relative}: {error:?}")),
                0,
            )
        }
    };
    let (rewritten, missing) = rewrite_markdown(
        &text,
        path,
        source_root,
        images,
        assets,
        id.as_str(),
        contained,
    );
    let source_path = absolute_source_path(path);
    let content = add_import_properties(&rewritten, imported_at, &source_path);
    // Either trim switch on rewrites the body as a trimmed outline; with both
    // off the file keeps its own bytes unless Markdown headings or lists
    // build an outline parent-child structure.
    let content = if trim.any() || has_markdown_outline_markers(split_import_header(&content).1) {
        trim_imported_content(&content, trim)
    } else {
        content
    };
    let content = apply_page_template(&content, template_blocks, page_name);
    assets.record_graph_asset_references(&content);
    let outcome = match create_page_if_absent(store, host, &id, content.into_bytes()) {
        Ok(CreateOutcome::Created) => {
            if journal_day.is_some() {
                if let Some(page) = store.as_page(&id) {
                    created_journals.insert(key.clone(), page);
                }
            }
            created.insert(key);
            CandidateOutcome::Imported
        }
        Ok(CreateOutcome::Exists) => CandidateOutcome::Skipped,
        Err(error) => CandidateOutcome::Failed(format!("{relative}: {error}")),
    };
    (outcome, missing)
}

enum JournalMergeOutcome {
    Duplicate,
    Merged,
}

fn read_candidate_markdown(candidate: &MarkdownCandidate) -> Result<String, CandidateOutcome> {
    let relative = &candidate.relative;
    let metadata = fs::metadata(&candidate.path)
        .map_err(|error| CandidateOutcome::Failed(format!("{relative}: {error}")))?;
    if !metadata.is_file() {
        return Err(CandidateOutcome::Failed(format!(
            "{relative}: not a regular file"
        )));
    }
    if metadata.len() > MAX_PAGE_BYTES {
        return Err(CandidateOutcome::Failed(format!(
            "{relative}: file exceeds the 64 MiB page limit"
        )));
    }
    let bytes = fs::read(&candidate.path)
        .map_err(|error| CandidateOutcome::Failed(format!("{relative}: {error}")))?;
    String::from_utf8(bytes)
        .map_err(|_| CandidateOutcome::Failed(format!("{relative}: not UTF-8 text")))
}

/// Same-day journal content comparison: canonical lines ignore outline
/// markers, block metadata, image directory depth/link spelling and equivalent
/// local page links, so migrated Logseq/Obsidian versions of one day count as
/// the same content before any asset rewriting is attempted.
fn journal_content_equal(existing: &str, source: &str) -> bool {
    let mut left = journal_canonical_lines(existing);
    let mut right = journal_canonical_lines(source);
    left.sort();
    right.sort();
    left == right
}

fn journal_canonical_lines(content: &str) -> Vec<String> {
    let (_, body) = split_import_header(content);
    body.lines().filter_map(journal_canonical_line).collect()
}

fn journal_canonical_line(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed == "---" || is_journal_metadata_line(trimmed) {
        return None;
    }
    let content = strip_journal_list_marker(trimmed).unwrap_or(trimmed).trim();
    if content.is_empty() || content == "---" || is_journal_metadata_line(content) {
        return None;
    }
    let normalized = normalize_journal_links(content).trim().to_owned();
    if normalized.is_empty() {
        None
    } else {
        Some(normalized)
    }
}

/// Logseq block metadata and stray YAML frontmatter keys left in a body after
/// a malformed or repeated Obsidian frontmatter block. They are page/block
/// properties, not content, and should not force a merge.
fn is_journal_metadata_line(line: &str) -> bool {
    if is_logseq_block_metadata(line) {
        return true;
    }
    let trimmed = line.trim();
    let Some(colon) = trimmed.find(':') else {
        return false;
    };
    let key = trimmed[..colon].trim();
    matches!(
        key,
        "created" | "updated" | "tags" | "cssclass" | "source" | "parent" | "aliases"
    )
}

fn strip_journal_list_marker(text: &str) -> Option<&str> {
    let first = text.chars().next()?;
    if matches!(first, '-' | '+' | '*') {
        let rest = &text[first.len_utf8()..];
        if rest.is_empty() {
            return Some("");
        }
        if rest.starts_with([' ', '\t']) {
            return Some(rest.trim_start());
        }
        return None;
    }
    if first.is_ascii_digit() {
        let digits = text.bytes().take_while(u8::is_ascii_digit).count();
        let rest = &text[digits..];
        if let Some(delimiter) = rest.chars().next().filter(|c| matches!(c, '.' | ')')) {
            let after = &rest[delimiter.len_utf8()..];
            if after.is_empty() {
                return Some("");
            }
            if after.starts_with([' ', '\t']) {
                return Some(after.trim_start());
            }
        }
    }
    None
}

fn normalize_journal_links(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut at = 0usize;
    while at < chars.len() {
        if chars[at] == '!' && at + 2 < chars.len() && chars[at + 1] == '[' && chars[at + 2] == '[' {
            if let Some(end) = find_chars(&chars, at + 3, &[']', ']']) {
                let inner: String = chars[at + 3..end].iter().collect();
                let target = inner.split('|').next().unwrap_or(&inner);
                if !is_remote_journal_target(target) {
                    out.push_str("![img](assets/");
                    out.push_str(&journal_target_basename(target, false));
                    out.push(')');
                    at = end + 2;
                    continue;
                }
            }
        }
        if chars[at] == '!' && at + 1 < chars.len() && chars[at + 1] == '[' {
            if let Some(bracket) = find_chars(&chars, at + 2, &[']', '(']) {
                if let Some(end) = find_chars(&chars, bracket + 2, &[')']) {
                    let target: String = chars[bracket + 2..end].iter().collect();
                    let target = journal_link_destination(&target);
                    if !target.is_empty() && !is_remote_journal_target(&target) {
                        out.push_str("![img](assets/");
                        out.push_str(&journal_target_basename(&target, false));
                        out.push(')');
                        at = end + 1;
                        continue;
                    }
                }
            }
        }
        if chars[at] == '[' && at + 1 < chars.len() && chars[at + 1] == '[' {
            if let Some(end) = find_chars(&chars, at + 2, &[']', ']']) {
                let inner: String = chars[at + 2..end].iter().collect();
                let target = inner.split('|').next().unwrap_or(&inner);
                if !is_remote_journal_target(target) {
                    out.push_str("[[L:");
                    out.push_str(&journal_target_basename(target, true));
                    out.push_str("]]");
                    at = end + 2;
                    continue;
                }
            }
        }
        if chars[at] == '[' && at + 1 < chars.len() && chars[at + 1] != '[' {
            if let Some(bracket) = find_chars(&chars, at + 1, &[']', '(']) {
                if let Some(end) = find_chars(&chars, bracket + 2, &[')']) {
                    let target: String = chars[bracket + 2..end].iter().collect();
                    let target = journal_link_destination(&target);
                    if !target.is_empty() && !is_remote_journal_target(&target) {
                        out.push_str("[[L:");
                        out.push_str(&journal_target_basename(&target, true));
                        out.push_str("]]");
                        at = end + 1;
                        continue;
                    }
                }
            }
        }
        out.push(chars[at]);
        at += 1;
    }
    out
}

fn find_chars(chars: &[char], from: usize, pattern: &[char]) -> Option<usize> {
    if pattern.is_empty() || chars.len() < pattern.len() {
        return None;
    }
    (from..=chars.len() - pattern.len())
        .find(|&index| chars[index..index + pattern.len()] == *pattern)
}

fn journal_link_destination(raw: &str) -> String {
    let trimmed = raw.trim();
    let trimmed = trimmed
        .strip_prefix('<')
        .and_then(|rest| rest.strip_suffix('>'))
        .unwrap_or(trimmed);
    match trimmed.find(char::is_whitespace) {
        Some(at) => {
            let rest = trimmed[at..].trim();
            // `path "optional title"` drops the title; an unescaped space in a
            // bare local file name stays part of the path.
            if rest.starts_with('"') || rest.starts_with('\'') || rest.starts_with('(') {
                trimmed[..at].trim().to_owned()
            } else {
                trimmed.to_owned()
            }
        }
        None => trimmed.to_owned(),
    }
}

fn is_remote_journal_target(raw: &str) -> bool {
    let target = raw.trim().trim_end_matches('\\');
    target.is_empty()
        || target.starts_with('#')
        || target.starts_with('/')
        || target.starts_with("http://")
        || target.starts_with("https://")
        || target.starts_with("mailto:")
        || target.starts_with("data:")
        || target.starts_with("file:")
}

fn journal_target_basename(raw: &str, strip_markdown_extension: bool) -> String {
    let target = raw
        .trim()
        .trim_end_matches('\\')
        .trim_matches('"')
        .split(['#', '?'])
        .next()
        .unwrap_or("");
    let decoded = percent_decode(target).replace('\\', "/");
    let mut base = decoded.trim_end_matches('/').rsplit('/').next().unwrap_or("");
    if strip_markdown_extension {
        if let Some(stripped) = base
            .strip_suffix(".md")
            .or_else(|| base.strip_suffix(".markdown"))
            .or_else(|| base.strip_suffix(".MD"))
        {
            base = stripped;
        }
    }
    base.to_owned()
}

fn looks_like_asset_target(target: &str) -> bool {
    let base = journal_target_basename(target, false).to_ascii_lowercase();
    let Some((_, extension)) = base.rsplit_once('.') else {
        return false;
    };
    matches!(
        extension,
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "svg"
            | "bmp"
            | "avif"
            | "ico"
            | "mp4"
            | "webm"
            | "mov"
            | "m4v"
            | "mp3"
            | "wav"
            | "m4a"
            | "ogg"
            | "flac"
            | "pdf"
    )
}

/// Preserve an already graph-relative nested asset target (`../assets/png/a.png`)
/// for this journal page. Source-vault paths such as `assets/day/a.png` still
/// fall back to a flattened basename as before; imported files have already
/// been rewritten to their final graph path before this normalization runs.
fn journal_graph_asset_rel(raw: &str, page: &str) -> Option<String> {
    let depth = page.matches('/').count();
    let prefix = format!("{}assets/", "../".repeat(depth));
    let cleaned = raw
        .trim()
        .trim_end_matches('\\')
        .trim_matches('"')
        .split(['#', '?'])
        .next()
        .unwrap_or("")
        .replace('\\', "/");
    let rel = cleaned.strip_prefix(&prefix)?;
    if rel.is_empty()
        || rel
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return None;
    }
    Some(rel.to_owned())
}

/// Journal imports merge into an existing page in `<graph>/journals`. Raw
/// Markdown/Logseq asset paths from a source folder (for example
/// `assets/2024-01-02/foo.png` or `![[foo.png]]`) are not valid from that
/// location, so normalize every local media reference to the graph's
/// `<graph>/assets/<basename>` layout. This keeps appended blocks renderable
/// even when the source asset file was already missing during import.
fn normalize_graph_asset_links(text: &str, page: &str) -> String {
    let depth = page.matches('/').count();
    let prefix = format!("{}assets/", "../".repeat(depth));
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut at = 0usize;
    while at < chars.len() {
        if chars[at] == '!' && at + 2 < chars.len() && chars[at + 1] == '[' && chars[at + 2] == '[' {
            if let Some(end) = find_chars(&chars, at + 3, &[']', ']']) {
                let inner: String = chars[at + 3..end].iter().collect();
                let target = inner.split('|').next().unwrap_or(&inner);
                if !is_remote_journal_target(target) && looks_like_asset_target(target) {
                    let asset_rel = journal_graph_asset_rel(target, page)
                        .unwrap_or_else(|| journal_target_basename(target, false));
                    if !asset_rel.is_empty() {
                        let alt = inner
                            .split_once('|')
                            .map(|(_, alt)| alt.trim())
                            .filter(|alt| !alt.is_empty() && !alt.chars().all(|c| c.is_ascii_digit()))
                            .unwrap_or(&asset_rel);
                        out.push_str("![");
                        out.push_str(alt);
                        out.push_str("](");
                        out.push_str(&prefix);
                        out.push_str(&asset_rel);
                        out.push(')');
                        at = end + 2;
                        continue;
                    }
                }
            }
        }
        if chars[at] == '!' && at + 1 < chars.len() && chars[at + 1] == '[' {
            if let Some(bracket) = find_chars(&chars, at + 2, &[']', '(']) {
                if let Some(end) = find_chars(&chars, bracket + 2, &[')']) {
                    let alt: String = chars[at + 2..bracket].iter().collect();
                    let raw: String = chars[bracket + 2..end].iter().collect();
                    let target = journal_link_destination(&raw);
                    if !target.is_empty() && !is_remote_journal_target(&target) {
                        let asset_rel = journal_graph_asset_rel(&target, page)
                            .unwrap_or_else(|| journal_target_basename(&target, false));
                        if !asset_rel.is_empty() {
                            out.push_str("![");
                            out.push_str(&alt);
                            out.push_str("](");
                            out.push_str(&prefix);
                            out.push_str(&asset_rel);
                            out.push(')');
                            at = end + 1;
                            continue;
                        }
                    }
                }
            }
        }
        out.push(chars[at]);
        at += 1;
    }
    out
}

fn merged_journal_text(existing: &str, source_body: &str) -> Option<String> {
    let existing_lines = journal_canonical_lines(existing);
    let existing_set: HashSet<String> = existing_lines.into_iter().collect();
    let source_lines = journal_canonical_lines(source_body);
    if !source_lines
        .iter()
        .any(|line| !existing_set.contains(line))
    {
        return None;
    }
    let appended = if has_markdown_outline_markers(source_body) {
        let indent = tine_core::doc::SerializeOpts::detect(Some(existing)).indent;
        let blocks = import_body_blocks(source_body);
        let mut seen = existing_set;
        let mut lines = Vec::new();
        collect_missing_journal_blocks(&blocks, &mut seen, &indent, &mut lines);
        if lines.is_empty() {
            return None;
        }
        lines.join("\n")
    } else {
        let mut seen = existing_set;
        let mut lines = Vec::new();
        for raw in source_body.lines() {
            if let Some(canonical) = journal_canonical_line(raw) {
                if seen.insert(canonical) {
                    lines.push(raw.trim_end().to_owned());
                }
            }
        }
        if lines.is_empty() {
            return None;
        }
        lines.join("\n")
    };
    let eol = if existing.contains("\r\n") { "\r\n" } else { "\n" };
    let mut next = existing.trim_end_matches(['\r', '\n']).to_owned();
    if !next.is_empty() {
        next.push_str(eol);
        next.push_str(eol);
    }
    next.push_str(&appended.replace('\n', eol));
    next.push_str(eol);
    Some(next)
}

fn collect_missing_journal_blocks(
    blocks: &[BlockDto],
    seen: &mut HashSet<String>,
    indent: &str,
    out: &mut Vec<String>,
) {
    for block in blocks {
        let own = journal_canonical_lines(&block.raw);
        if own.iter().any(|line| !seen.contains(line)) {
            let clean = clean_journal_block(block);
            let mut emitted = Vec::new();
            emit_template_block(&clean, 0, indent, &mut emitted);
            if !emitted.is_empty() {
                out.extend(emitted);
            }
            mark_journal_block_lines(block, seen);
        } else {
            collect_missing_journal_blocks(&block.children, seen, indent, out);
        }
    }
}

fn mark_journal_block_lines(block: &BlockDto, seen: &mut HashSet<String>) {
    for line in journal_canonical_lines(&block.raw) {
        seen.insert(line);
    }
    for child in &block.children {
        mark_journal_block_lines(child, seen);
    }
}

fn clean_journal_block(block: &BlockDto) -> BlockDto {
    let raw = block
        .raw
        .lines()
        .filter(|line| !line.trim().is_empty() && !is_journal_metadata_line(line))
        .collect::<Vec<_>>()
        .join("\n");
    BlockDto {
        raw,
        children: block.children.iter().map(clean_journal_block).collect(),
        ..block.clone()
    }
}

fn merge_journal_page(
    store: &Store,
    host: &PageHost,
    page: &PageId,
    source_body: &str,
) -> io::Result<JournalMergeOutcome> {
    let mut outcome = JournalMergeOutcome::Merged;
    crate::retained::operation(
        host,
        Input::Flush,
        std::slice::from_ref(page),
        "merging a journal import",
        "the journal changed repeatedly during the import",
        crate::retained::unsaved,
        || {
            outcome = JournalMergeOutcome::Merged;
            let (bytes, rev) = match store.read(&page.file(), None) {
                Ok(read) => read,
                Err(StoreError::NotFound(_)) => {
                    outcome = JournalMergeOutcome::Duplicate;
                    return Ok(None);
                }
                Err(error) => return Err(crate::store_error(error)),
            };
            let existing = std::str::from_utf8(&bytes).map_err(|_| {
                io::Error::new(io::ErrorKind::InvalidData, "journal page is not valid UTF-8")
            })?;
            if journal_content_equal(existing, source_body) {
                outcome = JournalMergeOutcome::Duplicate;
                return Ok(None);
            }
            let Some(next) = merged_journal_text(existing, source_body) else {
                outcome = JournalMergeOutcome::Duplicate;
                return Ok(None);
            };
            let mut tx = store.page_plan(Some(tine_store::EditKind::ReplacePage));
            tx.replace_page_bytes(page, rev, next.into_bytes());
            let op = crate::retained::plan(tx)?;
            Ok(Some(op))
        },
    )?;
    Ok(outcome)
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

/// The `imported-at` value as written into the page: its day becomes a journal
/// page link (`[[2026-12-18]]`) so the import record is a reference to that
/// day, while the wall-clock time stays text.
fn linked_import_time(imported_at: &str) -> String {
    let (Some(day), Some(time)) = (imported_at.get(..10), imported_at.get(11..)) else {
        return imported_at.to_owned();
    };
    let bytes = day.as_bytes();
    let shaped = imported_at.as_bytes().get(10) == Some(&b'T')
        && bytes.get(4) == Some(&b'-')
        && bytes.get(7) == Some(&b'-');
    if shaped {
        format!("[[{day}]] {time}")
    } else {
        imported_at.to_owned()
    }
}

/// The `imported-from` value: the source path as a Markdown link whose label is
/// the whole path (the value it replaces) and whose destination is a `file:`
/// URL, so a click opens the source and its title shows where it came from.
/// The destination stays readable (no percent-encoding) and is angle-bracketed
/// only when a space or parenthesis would otherwise end it early.
fn import_source_link(source_path: &str) -> String {
    let dest = file_url(source_path);
    let dest = if dest.contains(|ch: char| ch.is_whitespace() || ch == '(' || ch == ')') {
        format!("<{dest}>")
    } else {
        dest
    };
    format!("[{}]({dest})", escape_link_label(source_path))
}

/// A path label keeps its spelling; only the characters that would end the
/// Markdown label are escaped.
fn escape_link_label(label: &str) -> String {
    let mut out = String::with_capacity(label.len());
    for ch in label.chars() {
        if ch == '[' || ch == ']' {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

/// A local path as the `file:` URL the renderer's native gate parses: Windows
/// drives (`C:/x`), UNC shares (`//server/share/x`) and POSIX roots keep their
/// shape, and the path stays readable (only `%`, `<` and `>` are escaped,
/// because those would change how the URL itself is parsed).
fn file_url(path: &str) -> String {
    let slash = path.replace('\\', "/");
    let (prefix, body) = match slash.strip_prefix("//") {
        Some(unc) => ("file://", unc),
        None => ("file:///", slash.strip_prefix('/').unwrap_or(&slash)),
    };
    let escaped = body
        .replace('%', "%25")
        .replace('<', "%3C")
        .replace('>', "%3E");
    format!("{prefix}{escaped}")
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
    let at_value = linked_import_time(imported_at);
    let from_value = import_source_link(source_path);
    let at_yaml = format!("{IMPORTED_AT_KEY}: {}", yaml_scalar(&at_value));
    let from_yaml = format!("{IMPORTED_FROM_KEY}: {}", yaml_scalar(&from_value));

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
        let at_logseq = format!("{IMPORTED_AT_KEY}:: {at_value}");
        let from_logseq = format!("{IMPORTED_FROM_KEY}:: {from_value}");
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
    emit_block_lines(block, level, unit, out);
    for child in &block.children {
        emit_template_block(child, level + 1, unit, out);
    }
}

/// A template block's own lines, without its children.
fn emit_block_lines(block: &BlockDto, level: usize, unit: &str, out: &mut Vec<String>) {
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
}

/// A template block whose whole text is this marker is replaced by the
/// imported content, expanded into outline blocks at the marker's level.
const IMPORT_CONTENT_PLACEHOLDER: &str = "<% imported content %>";

fn is_import_placeholder(block: &BlockDto) -> bool {
    block.raw.trim() == IMPORT_CONTENT_PLACEHOLDER
}

fn has_import_placeholder(blocks: &[BlockDto]) -> bool {
    blocks
        .iter()
        .any(|block| is_import_placeholder(block) || has_import_placeholder(&block.children))
}

/// Place the page template around the imported content. Without a placeholder
/// the outline is appended below the content, as before. With one, the import
/// properties stay in the page header and the content is expanded into outline
/// blocks at the placeholder's level, between that block's template siblings.
fn apply_page_template(content: &str, template: Option<&[BlockDto]>, page_name: &str) -> String {
    let Some(template) = template.filter(|blocks| !blocks.is_empty()) else {
        return content.to_owned();
    };
    if !has_import_placeholder(template) {
        return append_page_template(content, Some(template), page_name);
    }
    let (header, body) = split_import_header(content);
    let eol = if content.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let indent = tine_core::doc::SerializeOpts::detect(Some(content)).indent;
    let body_blocks = import_body_blocks(body);
    let mut lines = Vec::new();
    let mut placed = false;
    for block in template {
        emit_template_with_import(block, 0, &indent, &mut lines, &body_blocks, &mut placed);
    }
    while lines.last().is_some_and(|line| line.is_empty()) {
        lines.pop();
    }
    let outline = lines
        .join("\n")
        .replace(IMPORT_PAGE_SENTINEL, page_name)
        .replace('\n', eol);
    let mut out = String::with_capacity(header.len() + outline.len() + 4 * eol.len());
    let header = header.trim_end_matches(['\r', '\n']);
    if !header.is_empty() {
        out.push_str(header);
        out.push_str(eol);
        out.push_str(eol);
    }
    out.push_str(&outline);
    out.push_str(eol);
    out
}

/// One template block, expanding the first import placeholder it meets into
/// `body` at that block's level. Later placeholders are removed so the marker
/// never reaches the page text.
fn emit_template_with_import(
    block: &BlockDto,
    level: usize,
    unit: &str,
    out: &mut Vec<String>,
    body: &[BlockDto],
    placed: &mut bool,
) {
    if is_import_placeholder(block) {
        if *placed {
            return;
        }
        *placed = true;
        if !out.is_empty() {
            out.push(String::new());
        }
        for imported in body {
            emit_template_block(imported, level, unit, out);
        }
        out.push(String::new());
        return;
    }
    emit_block_lines(block, level, unit, out);
    for child in &block.children {
        emit_template_with_import(child, level + 1, unit, out, body, placed);
    }
}

/// The import properties stay at the top of the page; the rest is the body a
/// template placeholder receives.
fn split_import_header(content: &str) -> (&str, &str) {
    let mut lines = content.split_inclusive('\n');
    let Some(first) = lines.next() else {
        return ("", content);
    };
    let mut offset = first.len();
    if split_line_ending(first).0.trim_end_matches([' ', '\t']) == "---" {
        for line in lines {
            offset += line.len();
            if split_line_ending(line).0.trim_end_matches([' ', '\t']) == "---" {
                return content.split_at(offset);
            }
        }
        return ("", content);
    }
    offset = 0;
    for line in content.split_inclusive('\n') {
        if logseq_property_key(split_line_ending(line).0).is_some() {
            offset += line.len();
        } else {
            break;
        }
    }
    if offset > 0 {
        content.split_at(offset)
    } else {
        ("", content)
    }
}

/// The imported body as page blocks: headings, paragraphs and lists parsed by
/// the page reader, each emitted later as one outline block at the placeholder.
/// Markdown ATX headings build an outline parent-child tree: content until the
/// next heading of the same or higher level becomes the heading block's child.
/// Markdown lists build outline parent-child blocks too: an item owns the
/// indented content after it as child blocks, and ordered items carry
/// `logseq.order-list-type:: number`.
fn import_body_blocks(body: &str) -> Vec<BlockDto> {
    let items = markdown_outline_items(body);
    let structured = items.iter().any(|item| {
        matches!(
            item,
            OutlineItem::Heading { .. } | OutlineItem::Indented { .. }
        )
    });
    if !structured {
        return import_body_blocks_raw(body);
    }
    let mut at = 0;
    let mut blocks = build_outline_items(&items, &mut at, 0);
    nest_compact_numbered(&mut blocks);
    absorb_between_ordered(&mut blocks);
    blocks
}

/// A bullet whose text starts with a compact numbered marker (`- 1.内容`)
/// becomes an ordered block with the marker stripped when nested.
fn compact_ordered_content(raw: &str) -> Option<String> {
    let first_end = raw.find('\n').unwrap_or(raw.len());
    let first = &raw[..first_end];
    let digits = first.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    let rest = &first[digits..];
    let delimiter = rest.chars().next()?;
    if !matches!(delimiter, '.' | ')') {
        return None;
    }
    let after = &rest[delimiter.len_utf8()..];
    let next = after.chars().next()?;
    if next.is_ascii_digit() || next.is_whitespace() {
        return None;
    }
    let mut content = after.to_owned();
    if first_end < raw.len() {
        content.push_str(&raw[first_end..]);
    }
    Some(ordered_block_raw(&content))
}

/// Bullet-wrapped compact numbered items (`- 1.内容`) directly following a
/// numbered item are its nested ordered list.
fn nest_compact_numbered(blocks: &mut Vec<BlockDto>) {
    for block in blocks.iter_mut() {
        nest_compact_numbered(&mut block.children);
    }
    let mut out: Vec<BlockDto> = Vec::with_capacity(blocks.len());
    for mut block in std::mem::take(blocks) {
        if let Some(raw) = compact_ordered_content(&block.raw) {
            if let Some(parent) = out
                .last_mut()
                .filter(|parent| is_numbered_import_block(parent))
            {
                block.raw = raw;
                parent.children.push(block);
                continue;
            }
        }
        out.push(block);
    }
    *blocks = out;
}

fn is_numbered_import_block(block: &BlockDto) -> bool {
    block.raw.lines().any(|line| {
        matches!(
            line.trim(),
            "logseq.order-list-type:: number" | ":logseq.order-list-type: number"
        )
    })
}

fn is_heading_import_block(block: &BlockDto) -> bool {
    let trimmed = block.raw.trim_start();
    let hashes = trimmed.bytes().take_while(|byte| *byte == b'#').count();
    (1..=6).contains(&hashes) && trimmed[hashes..].starts_with([' ', '\t'])
}

/// A numbered block's index counts consecutive numbered siblings. A top-level
/// block between two Markdown ordered items (fenced code, table, paragraph)
/// would break that run and restart the next item at 1; fold it under the
/// preceding item as a child so the items stay adjacent.
fn absorb_between_ordered(blocks: &mut Vec<BlockDto>) {
    for block in blocks.iter_mut() {
        absorb_between_ordered(&mut block.children);
    }
    let mut out: Vec<BlockDto> = Vec::with_capacity(blocks.len());
    let mut gap: Vec<BlockDto> = Vec::new();
    let mut after_ordered = false;
    for block in std::mem::take(blocks) {
        if is_numbered_import_block(&block) {
            if after_ordered
                && !gap.is_empty()
                && gap.iter().all(|item| !is_heading_import_block(item))
            {
                if let Some(parent) = out.last_mut() {
                    parent.children.append(&mut gap);
                }
            } else {
                out.append(&mut gap);
            }
            gap.clear();
            out.push(block);
            after_ordered = true;
        } else if !after_ordered {
            out.push(block);
        } else if is_heading_import_block(&block) {
            out.append(&mut gap);
            out.push(block);
            gap = Vec::new();
            after_ordered = false;
        } else {
            gap.push(block);
        }
    }
    out.append(&mut gap);
    *blocks = out;
}

fn import_body_blocks_raw(body: &str) -> Vec<BlockDto> {
    let text = body.trim_matches(['\r', '\n']);
    if is_blank_line(text) {
        return Vec::new();
    }
    let document = tine_core::doc::parse(text);
    let mut blocks: Vec<BlockDto> = document.roots.iter().map(doc_block_to_template).collect();
    if let Some(pre) = document
        .pre_block
        .as_deref()
        .filter(|pre| !pre.trim().is_empty())
    {
        blocks.insert(
            0,
            BlockDto {
                raw: pre.trim_end().to_owned(),
                ..Default::default()
            },
        );
    }
    blocks
}

enum OutlineItem {
    Heading { level: u8, raw: String },
    Block(BlockDto),
    Indented { indent: usize, block: BlockDto },
}

fn outline_item_indent(item: &OutlineItem) -> Option<usize> {
    match item {
        OutlineItem::Block(_) => Some(0),
        OutlineItem::Indented { indent, .. } => Some(*indent),
        OutlineItem::Heading { .. } => None,
    }
}

fn push_outline_block(items: &mut Vec<OutlineItem>, indent: usize, block: BlockDto) {
    if indent == 0 {
        items.push(OutlineItem::Block(block));
    } else {
        items.push(OutlineItem::Indented { indent, block });
    }
}

fn build_outline_items(items: &[OutlineItem], at: &mut usize, parent_level: u8) -> Vec<BlockDto> {
    let mut out = Vec::new();
    while *at < items.len() {
        match &items[*at] {
            OutlineItem::Heading { level, .. } if *level <= parent_level => break,
            OutlineItem::Heading { level, raw } => {
                let level = *level;
                let raw = raw.clone();
                *at += 1;
                let children = build_outline_items(items, at, level);
                out.push(BlockDto {
                    raw,
                    children,
                    ..Default::default()
                });
            }
            OutlineItem::Block(_) | OutlineItem::Indented { .. } => {
                out.extend(take_indented_items(items, at, 0));
            }
        }
    }
    out
}

fn take_indented_items(items: &[OutlineItem], at: &mut usize, min_indent: usize) -> Vec<BlockDto> {
    let mut out = Vec::new();
    while let Some(indent) = items.get(*at).and_then(outline_item_indent) {
        if indent < min_indent {
            break;
        }
        let base = indent;
        let mut node = match &items[*at] {
            OutlineItem::Block(block) | OutlineItem::Indented { block, .. } => block.clone(),
            OutlineItem::Heading { .. } => unreachable!(),
        };
        *at += 1;
        if let Some(next) = items.get(*at).and_then(outline_item_indent) {
            if next > base {
                node.children = take_indented_items(items, at, base + 1);
            }
        }
        out.push(node);
    }
    out
}

/// Drop leading blank lines (header separator) before markdown parsing.
fn without_leading_blank_lines(body: &str) -> &str {
    let mut rest = body;
    while let Some((line, tail)) = rest.split_once('\n') {
        if !is_blank_line(line) {
            break;
        }
        rest = tail;
    }
    if is_blank_line(rest) {
        ""
    } else {
        rest
    }
}

/// Parser literal containers that this importer trusts: Markdown fenced code is
/// parsed explicitly (lsdoc's document ranges can be out of phase around fences
/// indented under list items), so only the remaining container kinds are kept.
fn document_containers(body: &str) -> Vec<(usize, usize)> {
    fn allowed(text: &str) -> bool {
        let trimmed = strip_leading_ws(text, usize::MAX).trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            return false;
        }
        trimmed.starts_with('<')
            || trimmed.starts_with("$$")
            || trimmed.starts_with('\\')
            || trimmed.starts_with("#+")
    }
    trim::literal_containers(body)
        .into_iter()
        .filter(|(from, to)| {
            let text = body.get(*from..*to).unwrap_or("");
            if allowed(text) {
                return true;
            }
            // A list item may open the container on its own line (`- <details>`).
            markdown_list_marker(text.trim_start())
                .is_some_and(|(_, _, content, _)| allowed(content))
        })
        .collect()
}

fn has_markdown_outline_markers(body: &str) -> bool {
    let body = without_leading_blank_lines(body);
    let containers = document_containers(body);
    let mut lines: Vec<(usize, &str)> = Vec::new();
    let mut offset = 0usize;
    for line in body.split_inclusive('\n') {
        let start = offset;
        offset += line.len();
        lines.push((start, line.trim_end_matches(['\r', '\n'])));
    }
    let mut indents: Vec<usize> = Vec::new();
    let mut li = 0usize;
    while li < lines.len() {
        let (start, text) = lines[li];
        if let Some(&(from, to)) = containers
            .iter()
            .find(|(from, to)| *from <= start && start < *to)
        {
            let first_line = li == 0 || {
                let previous_start = lines[li - 1].0;
                previous_start < from || previous_start >= to
            };
            if first_line {
                if markdown_list_marker(text).is_some() {
                    return true;
                }
                if !is_blank_line(text) {
                    indents.push(leading_ws_len(text));
                }
            }
            li += 1;
            continue;
        }
        if let Some((fence_char, fence_len)) = markdown_fence_opener(text) {
            indents.push(leading_ws_len(text));
            li += 1;
            while li < lines.len() {
                let closes = markdown_fence_closer(lines[li].1, fence_char, fence_len);
                li += 1;
                if closes {
                    break;
                }
            }
            continue;
        }
        if is_blank_line(text) {
            li += 1;
            continue;
        }
        if markdown_heading_level(text).is_some() || markdown_list_marker(text).is_some() {
            return true;
        }
        indents.push(leading_ws_len(text));
        li += 1;
    }
    indents
        .first()
        .is_some_and(|first| indents.iter().any(|indent| indent != first))
}

#[derive(Clone, Copy)]
struct ListFrame {
    col: usize,
    content_start: usize,
    index: usize,
}

/// Drop parser literal ranges whose start falls inside `[start, next-line)` after
/// this loop consumed those lines itself (lsdoc can leave out-of-phase fence
/// ranges around indented list fences; a stale range must not swallow later text).
fn drop_consumed_containers(
    containers: &mut Vec<(usize, usize)>,
    start: usize,
    next: usize,
    lines: &[(usize, &str)],
) {
    let consumed_until = lines.get(next).map_or(usize::MAX, |(offset, _)| *offset);
    containers.retain(|(from, _)| *from < start || *from >= consumed_until);
}

fn markdown_outline_items(body: &str) -> Vec<OutlineItem> {
    // The page header separator leaves a leading blank line; lsdoc's document
    // regions misread a list starting after it, so parse from the first content
    // line just as a body without a header would be read.
    let body = without_leading_blank_lines(body);
    let mut containers = document_containers(body);
    let mut lines: Vec<(usize, &str)> = Vec::new();
    let mut offset = 0usize;
    for line in body.split_inclusive('\n') {
        let start = offset;
        offset += line.len();
        lines.push((start, line.trim_end_matches(['\r', '\n'])));
    }
    let mut items = Vec::new();
    let mut paragraph = String::new();
    let mut list_stack: Vec<ListFrame> = Vec::new();
    let mut li = 0usize;
    while li < lines.len() {
        let (start, text) = lines[li];
        let indent = leading_ws_len(text);
        let mut item_container_end: Option<usize> = None;
        if let Some((from, range_end)) = containers
            .iter()
            .find(|(from, to)| *from <= start && start < *to)
            .copied()
        {
            // A list item line whose own content opens a literal container
            // (fence, HTML block such as `<details>`) is handled by the
            // list-item branch below, stripping the marker.
            let literal_item = from == start && markdown_list_marker(text).is_some();
            if literal_item {
                item_container_end = Some(range_end);
            } else {
                let mut next = li + 1;
                while next < lines.len() && lines[next].0 < range_end {
                    next += 1;
                }
                let raw = lines[li..next]
                    .iter()
                    .map(|(_, text)| *text)
                    .collect::<Vec<_>>()
                    .join("\n");
                while list_stack.last().is_some_and(|frame| frame.col >= indent) {
                    list_stack.pop();
                }
                if let Some(frame) = list_stack
                    .last()
                    .copied()
                    .filter(|frame| indent > frame.col)
                {
                    flush_outline_paragraph(&mut paragraph, &mut items);
                    push_outline_block(
                        &mut items,
                        indent,
                        BlockDto {
                            raw: dedent_lines(&raw, frame.content_start),
                            ..Default::default()
                        },
                    );
                    li = next;
                    continue;
                }
                flush_outline_paragraph(&mut paragraph, &mut items);
                list_stack.clear();
                let raw = if indent > 0 {
                    dedent_lines(&raw, indent)
                } else {
                    raw
                };
                push_outline_block(
                    &mut items,
                    indent,
                    BlockDto {
                        raw,
                        ..Default::default()
                    },
                );
                li = next;
                continue;
            }
        }
        if is_blank_line(text) {
            flush_outline_paragraph(&mut paragraph, &mut items);
            li += 1;
            continue;
        }
        while list_stack.last().is_some_and(|frame| frame.col >= indent) {
            list_stack.pop();
        }
        if let Some((col, content_start, content, ordered)) = markdown_list_marker(text) {
            flush_outline_paragraph(&mut paragraph, &mut items);
            let task_content = markdown_task_content(content);
            let content = task_content.as_deref().unwrap_or(content);
            // A fenced code block or table may start on the list item's own
            // line (`- ```python`, `- | a | b |`); keep it in that one block.
            let mut next = li + 1;
            let raw = if let Some((fence_char, fence_len)) = markdown_fence_opener(content) {
                let mut code_lines = vec![content.trim_end().to_owned()];
                while next < lines.len() {
                    let line = lines[next].1;
                    code_lines.push(strip_leading_ws(line, content_start).to_owned());
                    next += 1;
                    if markdown_fence_closer(line, fence_char, fence_len) {
                        break;
                    }
                }
                let code = code_lines.join("\n");
                if ordered {
                    ordered_block_raw(&code)
                } else {
                    code
                }
            } else if markdown_table_row(content)
                && next < lines.len()
                && markdown_table_delimiter(lines[next].1)
            {
                let mut rows = vec![content.trim().to_owned()];
                while next < lines.len()
                    && markdown_table_row(lines[next].1)
                    && markdown_list_marker(lines[next].1).is_none()
                {
                    rows.push(trimmed_line(lines[next].1).to_owned());
                    next += 1;
                }
                let table = rows.join("\n");
                if ordered {
                    ordered_block_raw(&table)
                } else {
                    table
                }
            } else if content.trim_start().starts_with('>') {
                // A Logseq outline block holding a quote is written `- > first`
                // with the following quote lines indented to the bullet's content
                // column. They belong to that one block, not to child blocks.
                let mut quote_lines = vec![content.trim_end().to_owned()];
                while next < lines.len() {
                    let line = lines[next].1;
                    if leading_ws_len(line) < content_start {
                        break;
                    }
                    let rest = strip_leading_ws(line, content_start);
                    if !rest.trim_start().starts_with('>') {
                        break;
                    }
                    quote_lines.push(rest.trim_end().to_owned());
                    next += 1;
                }
                let quote = quote_lines.join("\n");
                if ordered {
                    ordered_block_raw(&quote)
                } else {
                    quote
                }
            } else if let Some(range_end) = item_container_end {
                let mut container_lines = vec![content.trim_end().to_owned()];
                while next < lines.len() && lines[next].0 < range_end {
                    container_lines.push(strip_leading_ws(lines[next].1, content_start).to_owned());
                    next += 1;
                }
                let container = container_lines.join("\n");
                if ordered {
                    ordered_block_raw(&container)
                } else {
                    container
                }
            } else if ordered {
                ordered_block_raw(content)
            } else {
                content.to_owned()
            };
            let index = items.len();
            items.push(OutlineItem::Indented {
                indent: col,
                block: BlockDto {
                    raw,
                    ..Default::default()
                },
            });
            list_stack.push(ListFrame {
                col,
                content_start,
                index,
            });
            if next > li + 1 {
                let consumed_until = lines.get(next).map_or(usize::MAX, |(offset, _)| *offset);
                containers.retain(|(from, _)| *from < start || *from >= consumed_until);
            }
            li = next;
            continue;
        }
        if let Some(frame) = list_stack.last().copied() {
            let stripped = strip_leading_ws(text, frame.content_start);
            if is_logseq_block_metadata(stripped) {
                flush_outline_paragraph(&mut paragraph, &mut items);
                if let OutlineItem::Indented { block, .. } | OutlineItem::Block(block) =
                    &mut items[frame.index]
                {
                    block.raw.push('\n');
                    block.raw.push_str(stripped.trim());
                }
                li += 1;
                continue;
            }
            if markdown_table_row(text)
                && li + 1 < lines.len()
                && markdown_table_delimiter(lines[li + 1].1)
            {
                let mut next = li + 1;
                let mut rows = vec![stripped.trim().to_owned()];
                while next < lines.len()
                    && markdown_table_row(lines[next].1)
                    && markdown_list_marker(lines[next].1).is_none()
                {
                    rows.push(
                        strip_leading_ws(lines[next].1, frame.content_start)
                            .trim()
                            .to_owned(),
                    );
                    next += 1;
                }
                push_outline_block(
                    &mut items,
                    indent,
                    BlockDto {
                        raw: rows.join("\n"),
                        ..Default::default()
                    },
                );
                li = next;
                continue;
            }
            if let Some((fence_char, fence_len)) = markdown_fence_opener(stripped) {
                // A fenced code block indented under a list item is one child
                // block, not one child per code line. Dedent only the fence's
                // outer level; code indentation inside the fence is preserved.
                let mut code_lines = vec![text.trim_end().to_owned()];
                let mut next = li + 1;
                while next < lines.len() {
                    let line = lines[next].1;
                    code_lines.push(line.to_owned());
                    let closes = markdown_fence_closer(line, fence_char, fence_len);
                    next += 1;
                    if closes {
                        break;
                    }
                }
                while next < lines.len() && is_blank_line(lines[next].1) {
                    code_lines.push(String::new());
                    next += 1;
                }
                drop_consumed_containers(&mut containers, start, next, &lines);
                push_outline_block(
                    &mut items,
                    indent,
                    BlockDto {
                        raw: dedent_lines(&code_lines.join("\n"), indent),
                        ..Default::default()
                    },
                );
                li = next;
                continue;
            }
            if stripped.trim_start().starts_with('>') {
                let mut rows = vec![stripped.trim().to_owned()];
                let mut next = li + 1;
                while next < lines.len() && leading_ws_len(lines[next].1) > frame.col {
                    let rest = strip_leading_ws(lines[next].1, frame.content_start);
                    if !rest.trim_start().starts_with('>') {
                        break;
                    }
                    rows.push(rest.trim().to_owned());
                    next += 1;
                }
                push_outline_block(
                    &mut items,
                    indent,
                    BlockDto {
                        raw: rows.join("\n"),
                        ..Default::default()
                    },
                );
                li = next;
                continue;
            }
            push_outline_block(
                &mut items,
                indent,
                BlockDto {
                    raw: stripped.trim().to_owned(),
                    ..Default::default()
                },
            );
            li += 1;
            continue;
        }
        if let Some((fence_char, fence_len)) = markdown_fence_opener(text) {
            flush_outline_paragraph(&mut paragraph, &mut items);
            let mut code_lines = vec![text.trim_end().to_owned()];
            let mut next = li + 1;
            while next < lines.len() {
                let line = lines[next].1;
                code_lines.push(line.to_owned());
                let closes = markdown_fence_closer(line, fence_char, fence_len);
                next += 1;
                if closes {
                    break;
                }
            }
            while next < lines.len() && is_blank_line(lines[next].1) {
                code_lines.push(lines[next].1.to_owned());
                next += 1;
            }
            drop_consumed_containers(&mut containers, start, next, &lines);
            let raw = if indent > 0 {
                dedent_lines(&code_lines.join("\n"), indent)
            } else {
                code_lines.join("\n")
            };
            push_outline_block(
                &mut items,
                indent,
                BlockDto {
                    raw,
                    ..Default::default()
                },
            );
            li = next;
            continue;
        }
        if markdown_table_row(text)
            && li + 1 < lines.len()
            && markdown_table_delimiter(lines[li + 1].1)
        {
            flush_outline_paragraph(&mut paragraph, &mut items);
            let mut next = li + 1;
            let mut rows = vec![trimmed_line(text).to_owned()];
            while next < lines.len()
                && markdown_table_row(lines[next].1)
                && markdown_list_marker(lines[next].1).is_none()
            {
                rows.push(trimmed_line(lines[next].1).to_owned());
                next += 1;
            }
            push_outline_block(
                &mut items,
                indent,
                BlockDto {
                    raw: rows.join("\n"),
                    ..Default::default()
                },
            );
            li = next;
            continue;
        }
        if let Some(level) = markdown_heading_level(text) {
            flush_outline_paragraph(&mut paragraph, &mut items);
            items.push(OutlineItem::Heading {
                level,
                raw: trimmed_line(text).to_owned(),
            });
            li += 1;
            continue;
        }
        if strip_leading_ws(text, usize::MAX).starts_with('>') {
            flush_outline_paragraph(&mut paragraph, &mut items);
            let mut next = li + 1;
            let mut rows = vec![trimmed_line(text).to_owned()];
            while next < lines.len()
                && !is_blank_line(lines[next].1)
                && strip_leading_ws(lines[next].1, usize::MAX).starts_with('>')
            {
                rows.push(trimmed_line(lines[next].1).to_owned());
                next += 1;
            }
            push_outline_block(
                &mut items,
                indent,
                BlockDto {
                    raw: rows.join("\n"),
                    ..Default::default()
                },
            );
            li = next;
            continue;
        }
        if indent > 0 {
            flush_outline_paragraph(&mut paragraph, &mut items);
            push_outline_block(
                &mut items,
                indent,
                BlockDto {
                    raw: trimmed_line(text).to_owned(),
                    ..Default::default()
                },
            );
            li += 1;
            continue;
        }
        if !paragraph.is_empty() {
            paragraph.push('\n');
        }
        paragraph.push_str(strip_leading_ws(text, 0));
        li += 1;
    }
    flush_outline_paragraph(&mut paragraph, &mut items);
    items
}

fn flush_outline_paragraph(paragraph: &mut String, items: &mut Vec<OutlineItem>) {
    if is_blank_line(paragraph) {
        paragraph.clear();
        return;
    }
    let raw = std::mem::take(paragraph);
    items.push(OutlineItem::Block(BlockDto {
        raw,
        ..Default::default()
    }));
}

/// Property, drawer and planning lines that belong to a block's own raw text
/// instead of becoming an indented child block.
fn is_logseq_block_metadata(line: &str) -> bool {
    let trimmed = strip_leading_ws(line, usize::MAX);
    if logseq_property_key(trimmed).is_some() {
        return true;
    }
    [
        ":LOGBOOK:",
        ":PROPERTIES:",
        ":END:",
        "CLOCK:",
        "SCHEDULED:",
        "DEADLINE:",
        "CLOSED:",
    ]
    .iter()
    .any(|marker| trimmed.starts_with(marker))
}

fn markdown_fence_opener(line: &str) -> Option<(char, usize)> {
    let trimmed = strip_leading_ws(line, usize::MAX).trim_start();
    let ch = trimmed.chars().next()?;
    if !matches!(ch, '`' | '~') {
        return None;
    }
    let len = trimmed.chars().take_while(|c| *c == ch).count();
    if len < 3 {
        return None;
    }
    if ch == '`' && trimmed[len..].contains('`') {
        return None;
    }
    Some((ch, len))
}

fn markdown_fence_closer(line: &str, ch: char, len: usize) -> bool {
    let trimmed = trimmed_line(line);
    trimmed.chars().count() >= len && trimmed.chars().all(|c| c == ch)
}

fn markdown_table_row(line: &str) -> bool {
    let trimmed = trimmed_line(line);
    trimmed.len() > 1 && trimmed.contains('|')
}

fn markdown_table_delimiter(line: &str) -> bool {
    let trimmed = trimmed_line(line);
    let cells: Vec<&str> = trimmed
        .trim_start_matches('|')
        .trim_end_matches('|')
        .split('|')
        .collect();
    cells.len() >= 2
        && cells.iter().all(|cell| {
            let cell = cell.trim().trim_start_matches(':').trim_end_matches(':');
            cell.len() >= 3 && cell.chars().all(|c| c == '-')
        })
}

/// GFM task list items (`- [ ]` / `- [x]`) become Logseq task blocks: the
/// outline bullet renders the leading TODO/DONE marker as a checkbox, while a
/// bare `[ ]` at the start of raw text stays literal.
fn markdown_task_content(content: &str) -> Option<String> {
    let rest = content.strip_prefix('[')?;
    let state = rest.chars().next()?;
    if !matches!(state, ' ' | 'x' | 'X') || !rest[state.len_utf8()..].starts_with(']') {
        return None;
    }
    let after = &rest[state.len_utf8() + 1..];
    if !after.is_empty() && !after.starts_with([' ', '\t']) {
        return None;
    }
    let body = after.trim_start_matches([' ', '\t']);
    let marker = if state == ' ' { "TODO" } else { "DONE" };
    Some(if body.is_empty() {
        marker.to_owned()
    } else {
        format!("{marker} {body}")
    })
}

fn ordered_block_raw(content: &str) -> String {
    let visible = content.trim_end();
    if visible.trim().is_empty() {
        "logseq.order-list-type:: number".to_owned()
    } else {
        format!("{visible}\nlogseq.order-list-type:: number")
    }
}

fn dedent_lines(raw: &str, limit: usize) -> String {
    raw.split('\n')
        .map(|line| strip_leading_ws(line, limit))
        .collect::<Vec<_>>()
        .join("\n")
}

fn is_invisible_indent(ch: char) -> bool {
    matches!(ch, '\u{200B}'..='\u{200D}' | '\u{2060}' | '\u{FEFF}')
}

fn leading_ws_len(text: &str) -> usize {
    let mut cols = 0usize;
    for ch in text.chars() {
        if is_invisible_indent(ch) {
            continue;
        }
        if matches!(ch, ' ' | '\t') {
            cols += 1;
        } else {
            break;
        }
    }
    cols
}

fn leading_content_offset(text: &str) -> usize {
    let mut at = 0usize;
    for (offset, ch) in text.char_indices() {
        if is_invisible_indent(ch) || matches!(ch, ' ' | '\t') {
            at = offset + ch.len_utf8();
        } else {
            break;
        }
    }
    at
}

fn strip_leading_ws(text: &str, limit: usize) -> &str {
    let mut count = 0usize;
    let mut at = 0usize;
    for (offset, ch) in text.char_indices() {
        if is_invisible_indent(ch) {
            at = offset + ch.len_utf8();
            continue;
        }
        if count >= limit || !matches!(ch, ' ' | '\t') {
            break;
        }
        count += 1;
        at = offset + ch.len_utf8();
    }
    &text[at..]
}

fn trimmed_line(text: &str) -> &str {
    strip_leading_ws(text, usize::MAX).trim()
}

fn is_blank_line(text: &str) -> bool {
    text.chars()
        .all(|ch| ch.is_whitespace() || is_invisible_indent(ch))
}

fn markdown_list_marker(line: &str) -> Option<(usize, usize, &str, bool)> {
    let col = leading_ws_len(line);
    let rest = &line[leading_content_offset(line)..];
    if let Some(marker) = rest.chars().next().filter(|c| matches!(c, '-' | '*' | '+')) {
        let after = &rest[marker.len_utf8()..];
        if after.is_empty() {
            return Some((col, col + marker.len_utf8(), "", false));
        }
        if !after.starts_with([' ', '\t']) {
            return None;
        }
        let ws = leading_ws_len(after);
        return Some((
            col,
            col + marker.len_utf8() + ws,
            &after[leading_content_offset(after)..],
            false,
        ));
    }
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    let after_digits = &rest[digits..];
    let delimiter = after_digits.chars().next()?;
    if !matches!(delimiter, '.' | ')') {
        return None;
    }
    let after = &after_digits[delimiter.len_utf8()..];
    if after.is_empty() {
        return Some((col, col + digits + delimiter.len_utf8(), "", true));
    }
    if after.starts_with([' ', '\t']) {
        let ws = leading_ws_len(after);
        return Some((
            col,
            col + digits + delimiter.len_utf8() + ws,
            &after[leading_content_offset(after)..],
            true,
        ));
    }
    // Chinese-style compact numbered markers (`1.内容`): the delimiter is
    // followed by text, not a digit (so `1.5倍` stays prose).
    if !after
        .chars()
        .next()
        .is_some_and(|next| next.is_ascii_digit())
    {
        return Some((col, col + digits + delimiter.len_utf8(), after, true));
    }
    None
}

fn markdown_heading_level(line: &str) -> Option<u8> {
    if leading_ws_len(line) > 3 {
        return None;
    }
    let trimmed = &line[leading_content_offset(line)..];
    let hashes = trimmed.bytes().take_while(|byte| *byte == b'#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = &trimmed[hashes..];
    if rest.is_empty() || rest.starts_with([' ', '\t']) {
        Some(hashes as u8)
    } else {
        None
    }
}

/// One parsed page block as the template emitter's shape. The parsed block has
/// no runtime identity yet; only its text and children are needed here.
fn doc_block_to_template(block: &tine_core::doc::DocBlock) -> BlockDto {
    BlockDto {
        raw: block.raw().to_owned(),
        children: block.children.iter().map(doc_block_to_template).collect(),
        ..Default::default()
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
        // A link often keeps a `../` prefix while the picture sits in the
        // note's own `assets/` folder (a copy between folders, or a vault-root
        // link in a nested note). Retry the same tail beside the note.
        let stripped = strip_leading_parent_steps(path_part);
        if stripped != path_part {
            if let Some(found) = accept_image(&note_dir.join(&stripped), source_root, contained) {
                return Some(found);
            }
            if let Some(found) = accept_image(&source_root.join(&stripped), source_root, contained)
            {
                return Some(found);
            }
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
    let (markdown, image_files) = walk_source(root, graph_root, true, None)?
        .expect("walking without a cancel flag always completes");
    Ok(ScannedSource {
        markdown,
        images: ImageIndex::build(image_files),
    })
}

/// Scan the folder for Markdown files and images, stopping promptly when the
/// cancel flag is set during a large directory walk. `None` means cancelled.
fn scan_source_with_cancel(
    root: &Path,
    graph_root: &Path,
    cancel: Option<&AtomicBool>,
) -> io::Result<Option<ScannedSource>> {
    let Some((markdown, image_files)) = walk_source(root, graph_root, true, cancel)? else {
        return Ok(None);
    };
    Ok(Some(ScannedSource {
        markdown,
        images: ImageIndex::build(image_files),
    }))
}

fn scan_images(root: &Path, graph_root: &Path) -> io::Result<ImageIndex> {
    let (_, image_files) = walk_source(root, graph_root, false, None)?
        .expect("walking without a cancel flag always completes");
    Ok(ImageIndex::build(image_files))
}

fn walk_source(
    root: &Path,
    graph_root: &Path,
    collect_markdown: bool,
    cancel: Option<&AtomicBool>,
) -> io::Result<Option<(Vec<(String, PathBuf)>, Vec<(String, PathBuf)>)>> {
    let cancelled = || cancel.is_some_and(|flag| flag.load(Ordering::Relaxed));
    let mut markdown = Vec::new();
    let mut image_files = Vec::new();
    let graph_layout = is_logseq_graph_root(root);
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if cancelled() {
            return Ok(None);
        }
        let entries = fs::read_dir(&dir)?;
        for entry in entries {
            if cancelled() {
                return Ok(None);
            }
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
                if name.eq_ignore_ascii_case("node_modules")
                    || (graph_layout && name.eq_ignore_ascii_case("logseq"))
                {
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
            if collect_markdown
                && (extension == "md" || extension == "markdown")
                && !(graph_layout && is_graph_attachment_relative(&relative))
            {
                markdown.push((relative, path));
            } else if IMAGE_EXTENSIONS.contains(&extension.as_str()) {
                image_files.push((relative, path));
            }
        }
    }
    markdown.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(Some((markdown, image_files)))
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

/// Drop the leading `./` and `../` steps of a relative image reference so the
/// remaining tail can be retried beside the note.
fn strip_leading_parent_steps(path: &str) -> String {
    let mut rest = path;
    loop {
        if let Some(next) = rest.strip_prefix("./") {
            rest = next;
        } else if let Some(next) = rest.strip_prefix("../") {
            rest = next;
        } else {
            return rest.to_owned();
        }
    }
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
    /// Every asset name an imported page ended up pointing at, including
    /// same-content existing copies reused under another filename.
    touched: HashSet<String>,
    /// Existing top-level asset names (folded to lowercase) mapped to their
    /// actual on-disk spelling, loaded once when the first image is imported.
    known_assets: Option<HashMap<String, String>>,
    /// Existing asset names grouped by byte length (sorted by name), loaded
    /// together with `known_assets` so an imported resource with a different
    /// filename can reuse identical bytes already in the graph.
    known_by_size: Option<HashMap<u64, Vec<String>>>,
}

impl AssetImporter<'_> {
    fn ensure_known_assets(&mut self) {
        if self.known_assets.is_some() {
            return;
        }
        let mut names = HashMap::new();
        let mut by_size: HashMap<u64, Vec<String>> = HashMap::new();
        if let Ok(listing) = self.store.scan_area(Area::Assets, None) {
            for entry in listing.files {
                if let Some(meta) = entry.meta {
                    by_size.entry(meta.len).or_default().push(entry.rel.clone());
                }
                names.insert(entry.rel.to_lowercase(), entry.rel);
            }
        }
        for bucket in by_size.values_mut() {
            bucket.sort_by(|a, b| {
                a.to_lowercase()
                    .cmp(&b.to_lowercase())
                    .then_with(|| a.cmp(b))
            });
        }
        self.known_assets = Some(names);
        self.known_by_size = Some(by_size);
    }

    /// Find any already imported asset with the same byte length whose bytes
    /// match `bytes` exactly. Candidates are visited in name order, and only
    /// assets of the same length are opened.
    fn identical_known_asset(&self, bytes: &[u8]) -> Option<String> {
        let candidates = self.known_by_size.as_ref()?.get(&(bytes.len() as u64))?;
        for actual in candidates {
            let Ok(id) = self.store.file_id(Area::Assets, actual) else {
                continue;
            };
            let Ok((mut file, len)) = self.store.open_read(&id) else {
                continue;
            };
            if len == bytes.len() as u64 && asset_bytes_equal(&mut file, bytes).unwrap_or(false) {
                return Some(actual.clone());
            }
        }
        None
    }

    /// Remember every graph-relative `assets/<name>` path a final page text points
    /// at, even when the source copy was already missing and left as written. The
    /// duplicate-resource check receives this list and filters returned groups by
    /// real page referrers, so names collected from code or dead links are harmless.
    fn record_graph_asset_references(&mut self, markdown: &str) {
        let mut rest = markdown;
        while let Some(start) = rest.find("assets/") {
            let after = &rest[start + "assets/".len()..];
            let end = after
                .find(|ch: char| {
                    ch.is_whitespace()
                        || matches!(ch, ')' | '"' | '\'' | '<' | '>' | '|' | ']' | '#' | '?')
                })
                .unwrap_or(after.len());
            if end > 0 {
                self.touched.insert(after[..end].to_owned());
            }
            rest = &after[end..];
        }
    }

    fn asset_for(&mut self, source: &Path) -> io::Result<String> {
        if let Some(name) = self.by_source.get(source).cloned() {
            self.touched.insert(name.clone());
            return Ok(name);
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
                        self.touched.insert(actual.clone());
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
        // No same-named candidate matched. Before storing a new copy, reuse
        // any existing asset in the graph holding identical bytes under a
        // different filename and point the imported page at it.
        self.ensure_known_assets();
        if let Some(actual) = self.identical_known_asset(&bytes) {
            self.reused += 1;
            self.touched.insert(actual.clone());
            self.by_source.insert(source.to_path_buf(), actual.clone());
            return Ok(actual);
        }
        let stored = crate::assets::save_asset(self.store, &name, &bytes)?;
        self.imported += 1;
        self.touched.insert(stored.clone());
        if let Some(names) = self.known_assets.as_mut() {
            names.insert(stored.to_lowercase(), stored.clone());
        }
        if let Some(sizes) = self.known_by_size.as_mut() {
            sizes
                .entry(bytes.len() as u64)
                .or_default()
                .push(stored.clone());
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
        fixture_with_config(CONFIG)
    }

    fn fixture_with_config(config: &str) -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let graph_root = dir.path().join("graph");
        for area in ["pages", "journals", "logseq", "assets"] {
            fs::create_dir_all(graph_root.join(area)).unwrap();
        }
        fs::write(graph_root.join("logseq/config.edn"), config).unwrap();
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
        fn walk(dir: &std::path::Path, prefix: &str, out: &mut Vec<String>) {
            for entry in fs::read_dir(dir).unwrap() {
                let entry = entry.unwrap();
                let name = entry.file_name().to_string_lossy().into_owned();
                let rel = if prefix.is_empty() {
                    name
                } else {
                    format!("{prefix}/{name}")
                };
                if entry.file_type().unwrap().is_dir() {
                    walk(&entry.path(), &rel, out);
                } else {
                    out.push(rel);
                }
            }
        }
        let mut names = Vec::new();
        walk(&fixture.graph_root.join("assets"), "", &mut names);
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
        assert_eq!(asset_names(&fixture), ["png/My_Shot.png"]);
        let alpha = page_text(&fixture, "notes/alpha");
        assert!(alpha.contains("![shot](../assets/png/My_Shot.png)"), "{alpha}");
        assert!(alpha.contains("title: Alpha"), "{alpha}");
        assert!(alpha.contains("imported-at: '"), "{alpha}");
        assert!(alpha.contains("imported-from: '"), "{alpha}");
        assert!(alpha.contains("alpha.md](file:///"), "{alpha}");
        let root = page_text(&fixture, "root");
        assert!(root.contains("# Root\n"), "{root}");
        assert!(root.contains("imported-at: '"), "{root}");
        assert!(root.contains("imported-from: '"), "{root}");
        assert!(root.contains("root.md](file:///"), "{root}");
        let daily_path = fixture.graph_root.join("journals/2026_12_18.md");
        let daily = fs::read_to_string(&daily_path).unwrap();
        assert!(daily.contains("hello\n"), "{daily}");
        assert!(daily.contains("imported-from: '"), "{daily}");
        assert!(daily.contains("2026-12-18.md](file:///"), "{daily}");
        assert!(!fixture.graph_root.join("pages/daily").exists());
        // The nested date-named file is the day's journal, not a namespaced page.
        let imported_day = result
            .pages
            .iter()
            .find(|page| page.relative == "daily/2026-12-18.md")
            .unwrap();
        assert_eq!(imported_day.page_name, "2026-12-18");
        let view = fixture.store.whole_graph().unwrap();
        let tine_store::Resolved::Existing { id, .. } = view.resolve("2026-12-18", false) else {
            panic!("the imported date is not a journal day");
        };
        assert_eq!(id.as_str(), "journals/2026_12_18.md");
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
        assert_eq!(asset_names(&fixture), ["png/My_Shot.png"]);
        assert_eq!(fs::read_to_string(&daily_path).unwrap(), daily);
    }

    #[test]
    fn imports_a_logseq_graph_root_without_pages_namespace_duplicates() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("graph");
        fs::create_dir_all(source.join("logseq")).unwrap();
        fs::create_dir_all(source.join("pages")).unwrap();
        fs::create_dir_all(source.join("journals")).unwrap();
        fs::create_dir_all(source.join("assets/Alpha")).unwrap();
        fs::write(source.join("logseq/config.edn"), "{}").unwrap();
        fs::write(
            source.join("pages/Alpha.md"),
            "- alpha\n![shot](assets/Alpha/pic.png)\n",
        )
        .unwrap();
        fs::write(source.join("assets/Alpha/pic.png"), b"\x89PNG\r\n\x1a\npic").unwrap();
        fs::write(source.join("assets/notes.md"), "- not a page\n").unwrap();
        fs::write(source.join("journals/2026_12_18.md"), "# Day\n").unwrap();
        fs::write(source.join("root.md"), "# Root\n").unwrap();

        let result = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(result.pages_imported, 3, "{result:?}");
        assert_eq!(result.pages_failed, 0);
        assert_eq!(result.images_missing, 0);
        let alpha = page_text(&fixture, "Alpha");
        assert!(alpha.contains("![shot](../assets/png/pic.png)"), "{alpha}");
        assert!(alpha.contains("imported-from: '"), "{alpha}");
        // The graph's `pages/` container is not a page namespace, and the
        // document lives directly under the graph's own pages area.
        assert!(!fixture.graph_root.join("pages/pages").exists());
        assert!(!fixture.graph_root.join("pages/pages___Alpha.md").exists());
        assert!(!fixture.graph_root.join("pages/pages%2FAlpha.md").exists());
        // Markdown inside `assets/` is an attachment, never an imported page.
        assert!(!fixture.graph_root.join("pages/notes.md").exists());
        assert!(!fixture.graph_root.join("pages/assets").exists());
        assert!(fixture.graph_root.join("journals/2026_12_18.md").is_file());
        assert!(page_text(&fixture, "root").contains("# Root\n"));
        assert!(asset_names(&fixture).iter().any(|name| name == "png/pic.png"));
    }

    #[test]
    fn imports_date_named_files_into_the_journals_folder() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(source.join("daily")).unwrap();
        fs::create_dir_all(source.join("bad")).unwrap();
        fs::write(source.join("2026_12_18.md"), "# Day 18\n").unwrap();
        fs::write(source.join("daily/2026-12-19.md"), "# Day 19\n").unwrap();
        fs::write(source.join("daily/2026-12-19-notes.md"), "# Notes\n").unwrap();
        fs::write(source.join("bad/2026_13_40.md"), "# Invalid date\n").unwrap();
        fs::write(source.join("2026_12_18-extra.md"), "# Extra\n").unwrap();

        let result = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(result.pages_imported, 5, "{result:?}");
        assert_eq!(result.pages_skipped, 0);
        assert_eq!(result.pages_failed, 0);

        let day18 = fs::read_to_string(fixture.graph_root.join("journals/2026_12_18.md")).unwrap();
        assert!(day18.contains("# Day 18\n"), "{day18}");
        assert!(day18.contains("imported-from: '"), "{day18}");
        // A hyphenated date-named file uses the configured (default) journal
        // filename, and a nested date-named file is not a namespaced page.
        let day19 = fs::read_to_string(fixture.graph_root.join("journals/2026_12_19.md")).unwrap();
        assert!(day19.contains("# Day 19\n"), "{day19}");
        assert!(day19.contains("imported-from: '"), "{day19}");
        assert!(!fixture.graph_root.join("pages/2026_12_18.md").exists());
        assert!(!fixture.graph_root.join("pages/daily").exists());

        // Ordinary files and invalid dates keep the existing page behavior.
        assert!(page_text(&fixture, "daily/2026-12-19-notes").contains("# Notes\n"));
        assert!(page_text(&fixture, "bad/2026_13_40").contains("# Invalid date\n"));
        assert!(page_text(&fixture, "2026_12_18-extra").contains("# Extra\n"));

        let view = fixture.store.whole_graph().unwrap();
        let tine_store::Resolved::Existing { id, .. } = view.resolve("2026-12-19", false) else {
            panic!("the hyphenated date is not a journal day");
        };
        assert_eq!(id.as_str(), "journals/2026_12_19.md");
    }

    #[test]
    fn imports_a_single_date_named_file_into_journals_with_the_configured_name() {
        let fixture = fixture_with_config(
            "{:file/name-format :triple-lowbar\n :journal/file-name-format \"dd-MM-yyyy\"}\n",
        );
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("18-12-2026.md");
        fs::write(&source, "# Custom day\n").unwrap();

        let result = import_markdown_file(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        assert_eq!(result.pages[0].page_name, "18-12-2026");
        let day = fs::read_to_string(fixture.graph_root.join("journals/18-12-2026.md")).unwrap();
        assert!(day.contains("# Custom day\n"), "{day}");
        assert!(!fixture.graph_root.join("pages/18-12-2026.md").exists());
        let view = fixture.store.whole_graph().unwrap();
        let tine_store::Resolved::Existing { id, .. } = view.resolve("18-12-2026", false) else {
            panic!("the configured-format date is not a journal day");
        };
        assert_eq!(id.as_str(), "journals/18-12-2026.md");
    }

    #[test]
    fn same_day_journal_duplicate_content_is_skipped_and_different_content_is_merged() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("2026_12_18.md"), "- original\n- new line\n").unwrap();
        let journal = fixture.graph_root.join("journals/2026_12_18.md");
        fs::write(&journal, "- original\n").unwrap();

        let merged = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(merged.pages_imported, 0, "{merged:?}");
        assert_eq!(merged.pages_merged, 1);
        assert_eq!(merged.pages_skipped, 0);
        assert!(merged.conflicts.is_empty());
        let after_merge = fs::read_to_string(&journal).unwrap();
        assert!(after_merge.contains("- original"), "{after_merge}");
        assert!(after_merge.contains("- new line"), "{after_merge}");
        assert!(!fixture.graph_root.join("journals/2026-12-18.md").exists());

        // Re-importing the same source now finds every incoming line already in
        // the journal: skipped as duplicate, never listed as a rename conflict.
        let duplicate = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(duplicate.pages_imported, 0, "{duplicate:?}");
        assert_eq!(duplicate.pages_merged, 0);
        assert_eq!(duplicate.pages_skipped, 1);
        assert!(duplicate.conflicts.is_empty());
        assert_eq!(fs::read_to_string(&journal).unwrap(), after_merge);
    }

    #[test]
    fn merged_journal_normalizes_appended_local_asset_links_to_graph_assets() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        fs::write(
            source.join("2026_12_18.md"),
            "- ![pic](assets/2026-12-18/pic.png)\n- ![[other.png]]\n",
        )
        .unwrap();
        let journal = fixture.graph_root.join("journals/2026_12_18.md");
        fs::write(&journal, "- original\n").unwrap();

        let merged = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(merged.pages_merged, 1, "{merged:?}");
        let text = fs::read_to_string(&journal).unwrap();
        assert!(text.contains("![pic](../assets/pic.png)"), "{text}");
        assert!(text.contains("![other.png](../assets/other.png)"), "{text}");
        assert!(!text.contains("assets/2026-12-18/pic.png"), "{text}");
    }

    #[test]
    fn merged_journal_preserves_typed_asset_folder_for_imported_images() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(source.join("assets/2026-12-18")).unwrap();
        fs::write(source.join("assets/2026-12-18/pic.png"), b"PNG").unwrap();
        fs::write(
            source.join("2026_12_18.md"),
            "- ![pic](assets/2026-12-18/pic.png)\n- new line\n",
        )
        .unwrap();
        let journal = fixture.graph_root.join("journals/2026_12_18.md");
        fs::write(&journal, "- original\n").unwrap();

        let merged = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(merged.pages_merged, 1, "{merged:?}");
        assert_eq!(merged.assets_imported, 1, "{merged:?}");
        let text = fs::read_to_string(&journal).unwrap();
        assert!(text.contains("![pic](../assets/png/pic.png)"), "{text}");
        assert_eq!(asset_names(&fixture), ["png/pic.png"]);
    }

    #[test]
    fn auto_number_does_not_split_an_existing_journal_day_into_a_numbered_page() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("2026_12_18.md"), "# Duplicate day\n").unwrap();
        let journal = fixture.graph_root.join("journals/2026_12_18.md");
        fs::write(&journal, "- original\n").unwrap();

        let merged = import_markdown_folder_with_progress_options(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
            ImportTrimOptions::default(),
            MarkdownImportOptions { auto_number: true },
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(merged.pages_imported, 0, "{merged:?}");
        assert_eq!(merged.pages_merged, 1);
        assert_eq!(merged.pages_skipped, 0);
        assert!(merged.conflicts.is_empty());
        let text = fs::read_to_string(&journal).unwrap();
        assert!(text.contains("original"), "{text}");
        assert!(text.contains("Duplicate day"), "{text}");
        assert!(matches!(
            fixture.store.whole_graph().unwrap().resolve("2026_12_18 2", false),
            Resolved::Absent { .. }
        ));
    }

    #[test]
    fn a_second_spelling_of_the_same_journal_day_is_merged_in_one_import() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(source.join("daily")).unwrap();
        fs::write(source.join("2026_12_18.md"), "# First spelling\n").unwrap();
        fs::write(source.join("daily/2026-12-18.md"), "# Second spelling\n").unwrap();

        let result = import_markdown_folder_with_progress_options(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
            ImportTrimOptions::default(),
            MarkdownImportOptions { auto_number: true },
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        assert_eq!(result.pages_merged, 1, "{result:?}");
        assert_eq!(result.pages_skipped, 0);
        let day = fs::read_to_string(fixture.graph_root.join("journals/2026_12_18.md")).unwrap();
        assert!(day.contains("First spelling"), "{day}");
        assert!(day.contains("Second spelling"), "{day}");
        assert!(!fixture.graph_root.join("journals/2026-12-18.md").exists());
        assert!(matches!(
            fixture.store.whole_graph().unwrap().resolve("2026-12-18 2", false),
            Resolved::Absent { .. }
        ));
    }

    #[test]
    fn reports_one_page_at_a_time_and_reports_a_duplicate_as_skipped() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("Alpha.md"), "# Alpha\n").unwrap();
        fs::write(source.join("Beta.md"), "# Beta\n").unwrap();
        // Beta already names a page: its file is skipped, and still reported.
        fs::write(fixture.graph_root.join("pages/Beta.md"), "- existing\n").unwrap();

        let mut events = Vec::new();
        let result = import_markdown_folder_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
            ImportTrimOptions::default(),
            &mut |progress| events.push(progress),
        )
        .unwrap();

        assert_eq!(result.pages_imported, 1);
        assert_eq!(result.pages_skipped, 1);
        assert_eq!(events.len(), 4, "{events:?}");
        for pair in events.chunks(2) {
            assert_eq!(pair[0].status, ImportMarkdownStatus::Importing);
            assert_eq!(pair[0].index, pair[1].index);
            assert_eq!(pair[0].total, 2);
            assert_eq!(pair[0].page_name, pair[1].page_name);
            assert_ne!(pair[1].status, ImportMarkdownStatus::Importing);
        }
        let imported = events
            .iter()
            .find(|event| event.status == ImportMarkdownStatus::Imported)
            .unwrap();
        assert_eq!(imported.page_name, "Alpha");
        assert_eq!(imported.warning, None);
        let skipped = events
            .iter()
            .find(|event| event.status == ImportMarkdownStatus::Skipped)
            .unwrap();
        assert_eq!(skipped.page_name, "Beta");
        assert_eq!(skipped.warning, None);
    }

    #[test]
    fn folder_import_cancellation_stops_after_current_file_and_keeps_partial_result() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("Alpha.md"), "# Alpha\n").unwrap();
        fs::write(source.join("Beta.md"), "# Beta\n").unwrap();

        let cancel = AtomicBool::new(false);
        let mut events = Vec::new();
        let result = import_markdown_folder_with_progress_options_cancellable(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
            ImportTrimOptions::default(),
            MarkdownImportOptions::default(),
            &mut |progress| {
                let finished = progress.status != ImportMarkdownStatus::Importing;
                events.push(progress);
                if finished {
                    cancel.store(true, Ordering::Relaxed);
                }
            },
            Some(&cancel),
        )
        .unwrap();

        assert!(result.cancelled);
        assert_eq!(result.pages_imported, 1, "{result:?}");
        assert_eq!(result.pages_skipped, 0);
        assert_eq!(events.len(), 2, "{events:?}");
        assert_eq!(events[1].page_name, "Alpha");
        assert_eq!(events[1].status, ImportMarkdownStatus::Imported);
        assert!(fixture.graph_root.join("pages/Alpha.md").is_file());
        assert!(!fixture.graph_root.join("pages/Beta.md").exists());
    }

    #[test]
    fn folder_import_cancelled_during_scan_returns_empty_cancelled_result() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("Alpha.md"), "# Alpha\n").unwrap();
        let cancel = AtomicBool::new(true);
        let mut calls = 0;
        let result = import_markdown_folder_with_progress_options_cancellable(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
            ImportTrimOptions::default(),
            MarkdownImportOptions::default(),
            &mut |_| calls += 1,
            Some(&cancel),
        )
        .unwrap();
        assert!(result.cancelled);
        assert_eq!(result.pages_imported, 0);
        assert_eq!(calls, 0);
        assert!(!fixture.graph_root.join("pages/Alpha.md").exists());
    }

    #[test]
    fn auto_numbers_folder_duplicates_past_existing_and_same_import_pages() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        fs::write(fixture.graph_root.join("pages/Name.md"), "- first\n").unwrap();
        fs::write(fixture.graph_root.join("pages/Name 2.md"), "- second\n").unwrap();
        fs::write(source.join("Name.md"), "# New Name\n").unwrap();
        fs::write(source.join("Note.markdown"), "# First Note\n").unwrap();
        fs::write(source.join("Note.md"), "# Second Note\n").unwrap();
        let template = [template_block(
            "",
            vec![template_block(
                &format!("see [[{IMPORT_PAGE_SENTINEL}]]"),
                vec![],
            )],
        )];

        let mut events = Vec::new();
        let result = import_markdown_folder_with_progress_options(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some(&template),
            ImportTrimOptions::default(),
            MarkdownImportOptions { auto_number: true },
            &mut |progress| events.push(progress),
        )
        .unwrap();
        assert_eq!(result.pages_imported, 3, "{result:?}");
        assert_eq!(result.pages_skipped, 0);
        assert_eq!(result.conflicts, []);
        let mut names: Vec<&str> = result
            .pages
            .iter()
            .map(|page| page.page_name.as_str())
            .collect();
        names.sort();
        assert_eq!(names, ["Name 3", "Note", "Note 2"]);
        assert_eq!(events.len(), 6, "{events:?}");
        for pair in events.chunks(2) {
            assert_eq!(pair[0].status, ImportMarkdownStatus::Importing);
            assert_eq!(pair[0].page_name, pair[1].page_name);
            assert_ne!(pair[1].status, ImportMarkdownStatus::Importing);
            assert_ne!(pair[1].status, ImportMarkdownStatus::Skipped);
        }
        assert!(events.iter().any(|event| {
            event.status == ImportMarkdownStatus::Imported && event.page_name == "Name 3"
        }));
        assert_eq!(page_text(&fixture, "Name"), "- first\n");
        assert_eq!(page_text(&fixture, "Name 2"), "- second\n");
        let numbered = page_text(&fixture, "Name 3");
        assert!(numbered.contains("# New Name\n"), "{numbered}");
        // The template's current-page link uses the final numbered page name.
        assert!(numbered.contains("see [[Name 3]]"), "{numbered}");
        let note = page_text(&fixture, "Note");
        let note2 = page_text(&fixture, "Note 2");
        assert!(note.contains("see [[Note]]"), "{note}");
        assert!(note2.contains("see [[Note 2]]"), "{note2}");
        assert!(
            (note.contains("# First Note\n") && note2.contains("# Second Note\n"))
                || (note.contains("# Second Note\n") && note2.contains("# First Note\n")),
            "{note}\n---\n{note2}"
        );
    }

    #[test]
    fn auto_numbers_a_single_file_duplicate_when_enabled() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        let file = source.join("Note.md");
        fs::write(&file, "# New\n").unwrap();
        fs::write(fixture.graph_root.join("pages/Note.md"), "- first\n").unwrap();
        fs::write(fixture.graph_root.join("pages/Note 2.md"), "- second\n").unwrap();

        let result = import_markdown_file_as_with_progress_options(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &file,
            None,
            None,
            ImportTrimOptions::default(),
            MarkdownImportOptions { auto_number: true },
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        assert_eq!(result.pages_skipped, 0);
        assert_eq!(result.conflicts, []);
        assert_eq!(
            result
                .pages
                .iter()
                .map(|page| page.page_name.as_str())
                .collect::<Vec<_>>(),
            ["Note 3"]
        );
        assert_eq!(page_text(&fixture, "Note"), "- first\n");
        assert_eq!(page_text(&fixture, "Note 2"), "- second\n");
        assert!(page_text(&fixture, "Note 3").contains("# New\n"));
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
        assert!(wiki.contains("![](../assets/jpg/photo.jpg)\n"), "{wiki}");
        assert!(wiki.contains("imported-from: '"), "{wiki}");
        assert!(wiki.contains("Wiki.md](file:///"), "{wiki}");
        let html = page_text(&fixture, "html");
        assert!(
            html.contains("<img src=\"../assets/jpg/photo.jpg\" alt=\"x\">\n"),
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
            ImportTrimOptions::default(),
        )
        .unwrap();
        assert_eq!(renamed.pages_imported, 1, "{renamed:?}");
        let page = page_text(&fixture, "Existing Renamed");
        assert!(page.contains("not replaced\n"), "{page}");
        assert!(page.contains("imported-from: '"), "{page}");
        assert!(page.contains("Existing.md](file:///"), "{page}");
        assert_eq!(page_text(&fixture, "Existing"), "keep me\n");
        let bad = import_markdown_folder_entry(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            "../outside.md",
            "Whatever",
            None,
            ImportTrimOptions::default(),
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
        assert_eq!(asset_names(&fixture), ["png/pic.png", "png/shared.png"]);
        let page = page_text(&fixture, "Note");
        assert!(page.contains("![sibling](../assets/png/pic.png)"), "{page}");
        assert!(page.contains("![](../assets/png/shared.png)"), "{page}");
        assert!(page.contains("![up](../assets/png/shared.png)"), "{page}");
        assert!(page.contains("imported-at: '"), "{page}");
        assert!(page.contains("imported-from: '"), "{page}");
        assert!(page.contains("Note.md](file:///"), "{page}");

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
        assert_eq!(asset_names(&fixture), ["png/pic.png", "png/shared.png"]);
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
        assert!(page.contains("Note.md](file:///"), "{page}");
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
    fn a_trimmed_import_writes_the_body_as_a_trimmed_outline() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("Trimmed.md");
        fs::write(
            &source,
            "\n# Kept heading   \n\n  prose with edges  \n\n```sh\n  code  \n```\n",
        )
        .unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some("Trimmed"),
            None,
            ImportTrimOptions {
                blank_lines: true,
                line_spaces: true,
            },
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "Trimmed");
        // The heading owns the section as child outline blocks; the prose and
        // fence lost their edge spaces, the fence content kept all of its.
        assert!(page.contains("\n- # Kept heading\n"), "{page}");
        assert!(page.contains("\t- prose with edges\n"), "{page}");
        assert!(page.contains("\t- ```sh\n"), "{page}");
        assert!(page.contains("    code  \n"), "{page}");
        assert!(!page.contains("Kept heading   "), "{page}");
        assert!(!page.contains("prose with edges  "), "{page}");
    }

    #[test]
    fn tab_indented_plain_lines_and_mixed_lists_build_one_outline_tree() {
        let blocks = import_body_blocks("Root\n\tChild\n  - listed\n    Listed detail\n\tGrand\n");
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].raw, "Root");
        assert_eq!(blocks[0].children.len(), 2);
        assert_eq!(blocks[0].children[0].raw, "Child");
        assert_eq!(blocks[0].children[0].children[0].raw, "listed");
        assert_eq!(
            blocks[0].children[0].children[0].children[0].raw,
            "Listed detail"
        );
        assert_eq!(blocks[0].children[1].raw, "Grand");
    }

    #[test]
    fn zero_width_prefix_before_indentation_does_not_block_nesting() {
        let source = "\u{200b}Root\n\n\u{200b}\t\ttable_info：表描述信息表\n\n\u{200b}\t\tcolumn_info：字段描述信息表\n\u{200b}\t\t\t嵌套说明\n\u{200b}\t\t\n\u{200b}\t\tmetric_info：指标描述信息表\nNext\n";
        assert!(has_markdown_outline_markers(source));
        let blocks = import_body_blocks(source);
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0].raw, "Root");
        let children: Vec<&str> = blocks[0].children.iter().map(|b| b.raw.as_str()).collect();
        assert_eq!(
            children,
            [
                "table_info：表描述信息表",
                "column_info：字段描述信息表",
                "metric_info：指标描述信息表"
            ]
        );
        assert_eq!(blocks[0].children[1].children[0].raw, "嵌套说明");
        assert_eq!(blocks[1].raw, "Next");
    }

    #[test]
    fn indented_plain_markdown_imports_as_an_outline_hierarchy() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("indent.md");
        fs::write(
            &source,
            "Root\n  Child A\n    Grandchild\n  Child B\nRoot 2\n\nRoot 3\n  ```python\n  a = 1\n      b = 2\n  ```\n  After fence\n",
        )
        .unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some("Indented"),
            None,
            ImportTrimOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "Indented");
        let doc = tine_core::doc::parse(&page);
        let raw = |block: &tine_core::doc::DocBlock| block.raw().to_owned();
        assert_eq!(doc.roots.len(), 3, "{page}");
        assert_eq!(raw(&doc.roots[0]), "Root");
        let root_children: Vec<&str> = doc.roots[0].children.iter().map(|b| b.raw()).collect();
        assert_eq!(root_children, ["Child A", "Child B"]);
        assert_eq!(raw(&doc.roots[0].children[0].children[0]), "Grandchild");
        assert_eq!(raw(&doc.roots[1]), "Root 2");
        let third = &doc.roots[2];
        assert_eq!(raw(third), "Root 3");
        assert_eq!(raw(&third.children[0]), "```python\na = 1\n    b = 2\n```");
        assert_eq!(raw(&third.children[1]), "After fence");
    }

    #[test]
    fn fenced_code_indentation_alone_does_not_rewrite_the_import() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("fence.md");
        let source_body = "```python\n    a = 1\n        b = 2\n```\n";
        fs::write(&source, source_body).unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some("Fence"),
            None,
            ImportTrimOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "Fence");
        assert!(
            page.contains("```python\n    a = 1\n        b = 2\n```"),
            "{page}"
        );
        // Fenced payload indentation is not turned into outline bullets/levels.
        assert!(!page.contains("- ```"), "{page}");
    }

    #[test]
    fn markdown_headings_import_as_a_nested_outline() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("outline.md");
        fs::write(
            &source,
            "preface\n\n# Chapter\n\nIntro paragraph.\n\n## Section\n\n- point one\n- point two\n\n### Detail\n\nDeep text.\n\n## Next\n\nSibling text.\n",
        )
        .unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some("Outline"),
            None,
            ImportTrimOptions {
                blank_lines: true,
                line_spaces: true,
            },
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "Outline");
        let doc = tine_core::doc::parse(&page);
        let raw = |block: &tine_core::doc::DocBlock| block.raw().to_owned();
        assert_eq!(doc.roots.len(), 2, "{page}");
        assert_eq!(raw(&doc.roots[0]), "preface");
        let chapter = &doc.roots[1];
        assert_eq!(raw(chapter), "# Chapter");
        let chapter_children: Vec<&str> = chapter.children.iter().map(|b| b.raw()).collect();
        // `## Next` is a sibling of `## Section` under `# Chapter`, not a
        // child of `### Detail`.
        assert_eq!(
            chapter_children,
            ["Intro paragraph.", "## Section", "## Next"]
        );
        let section = &chapter.children[1];
        let section_children: Vec<&str> = section.children.iter().map(|b| b.raw()).collect();
        assert_eq!(section_children, ["point one", "point two", "### Detail"]);
        let detail = &section.children[2];
        assert_eq!(detail.children.len(), 1, "{page}");
        assert_eq!(raw(&detail.children[0]), "Deep text.");
        let next = &chapter.children[2];
        assert_eq!(next.children.len(), 1, "{page}");
        assert_eq!(raw(&next.children[0]), "Sibling text.");
    }

    #[test]
    fn gfm_task_list_items_import_as_task_blocks_and_quotes_stay_one_block() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("tasks.md");
        fs::write(
            &source,
            "- [ ] **服务边界：**AI 服务为什么只读不写；写操作由谁执行。\n- [x] done item\n- [X] also done\n\n> **S：**用户问“ORDER_001 的快递到哪了”。\n>\n> **T：**我需要保证回复里的业务事实都来自工具结果。\n",
        )
        .unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some("Tasks"),
            None,
            ImportTrimOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "Tasks");
        let doc = tine_core::doc::parse(&page);
        let raw = |block: &tine_core::doc::DocBlock| block.raw().to_owned();
        assert_eq!(doc.roots.len(), 4, "{page}");
        assert_eq!(
            raw(&doc.roots[0]),
            "TODO **服务边界：**AI 服务为什么只读不写；写操作由谁执行。"
        );
        assert_eq!(raw(&doc.roots[1]), "DONE done item");
        assert_eq!(raw(&doc.roots[2]), "DONE also done");
        assert_eq!(
            raw(&doc.roots[3]),
            "> **S：**用户问“ORDER_001 的快递到哪了”。\n>\n> **T：**我需要保证回复里的业务事实都来自工具结果。"
        );
    }

    #[test]
    fn outline_quote_block_import_stays_one_block() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("LogseqQuote.md");
        fs::write(
            &source,
            "- > **S：**用户问“ORDER_001 的快递到哪了”。\n  >\n  > **T：**我需要保证回复里的业务事实都来自工具结果。\n",
        )
        .unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some("LogseqQuote"),
            None,
            ImportTrimOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "LogseqQuote");
        let doc = tine_core::doc::parse(&page);
        let raw = |block: &tine_core::doc::DocBlock| block.raw().to_owned();
        assert_eq!(doc.roots.len(), 1, "{page}");
        assert_eq!(
            raw(&doc.roots[0]),
            "> **S：**用户问“ORDER_001 的快递到哪了”。\n>\n> **T：**我需要保证回复里的业务事实都来自工具结果。"
        );
        assert!(doc.roots[0].children.is_empty(), "{page}");
    }

    #[test]
    fn ordered_markdown_lists_import_as_numbered_outline_blocks_with_children() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("ordered.md");
        fs::write(
            &source,
            "intro\n\n1. **First step**：\n   First detail.\n   Second detail.\n   - sub point\n2. **Second step**：\n   - nested bullet\n\n1. Parent step\n   1. Sub step\n      Sub detail.\n2. Sibling step\n\nafter list\n",
        )
        .unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some("Ordered"),
            None,
            ImportTrimOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "Ordered");
        let doc = tine_core::doc::parse(&page);
        let raw = |block: &tine_core::doc::DocBlock| block.raw().to_owned();
        assert_eq!(doc.roots.len(), 6, "{page}");
        assert_eq!(raw(&doc.roots[0]), "intro");
        let first = &doc.roots[1];
        assert_eq!(
            raw(first),
            "**First step**：\nlogseq.order-list-type:: number"
        );
        let first_children: Vec<&str> = first.children.iter().map(|b| b.raw()).collect();
        assert_eq!(
            first_children,
            ["First detail.", "Second detail.", "sub point"]
        );
        let second = &doc.roots[2];
        assert_eq!(
            raw(second),
            "**Second step**：\nlogseq.order-list-type:: number"
        );
        assert_eq!(raw(&second.children[0]), "nested bullet");
        let parent = &doc.roots[3];
        assert_eq!(raw(parent), "Parent step\nlogseq.order-list-type:: number");
        assert_eq!(parent.children.len(), 1, "{page}");
        let sub = &parent.children[0];
        assert_eq!(raw(sub), "Sub step\nlogseq.order-list-type:: number");
        assert_eq!(raw(&sub.children[0]), "Sub detail.");
        assert_eq!(
            raw(&doc.roots[4]),
            "Sibling step\nlogseq.order-list-type:: number"
        );
        assert_eq!(raw(&doc.roots[5]), "after list");
    }

    #[test]
    fn unordered_markdown_lists_import_as_outline_parents_with_children() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("unordered.md");
        fs::write(
            &source,
            "intro\n\n- **Step one**：\n  Detail line one.\n  Detail line two.\n  - nested bullet\n- **Step two**：\n  * star nested\n    Star detail.\n\n* star parent\n  star child detail\n\n+ plus parent\n  id:: keep-me\n  - plus child\n    Plus child detail.\n\nafter list\n",
        )
        .unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some("Unordered"),
            None,
            ImportTrimOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "Unordered");
        let doc = tine_core::doc::parse(&page);
        let raw = |block: &tine_core::doc::DocBlock| block.raw().to_owned();
        assert_eq!(doc.roots.len(), 6, "{page}");
        assert_eq!(raw(&doc.roots[0]), "intro");
        let first = &doc.roots[1];
        assert_eq!(raw(first), "**Step one**：");
        let first_children: Vec<&str> = first.children.iter().map(|b| b.raw()).collect();
        assert_eq!(
            first_children,
            ["Detail line one.", "Detail line two.", "nested bullet"]
        );
        let second = &doc.roots[2];
        assert_eq!(raw(second), "**Step two**：");
        let second_children: Vec<&str> = second.children.iter().map(|b| b.raw()).collect();
        assert_eq!(second_children, ["star nested"]);
        assert_eq!(raw(&second.children[0].children[0]), "Star detail.");
        let star = &doc.roots[3];
        assert_eq!(raw(star), "star parent");
        assert_eq!(raw(&star.children[0]), "star child detail");
        let plus = &doc.roots[4];
        assert_eq!(raw(plus), "plus parent\nid:: keep-me");
        assert_eq!(raw(&plus.children[0]), "plus child");
        assert_eq!(raw(&plus.children[0].children[0]), "Plus child detail.");
        assert_eq!(raw(&doc.roots[5]), "after list");
    }

    #[test]
    fn a_table_and_a_fenced_code_block_inside_a_list_item_stay_one_child_block() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("nested.md");
        fs::write(
            &source,
            "- item\n  | A | B |\n  | --- | --- |\n  | 1 | 2 |\n  after table\n  ```sh\n  echo hi\n  ```\n  after code\n",
        )
        .unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some("Nested"),
            None,
            ImportTrimOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "Nested");
        let doc = tine_core::doc::parse(&page);
        let raw = |block: &tine_core::doc::DocBlock| block.raw().to_owned();
        assert_eq!(doc.roots.len(), 1, "{page}");
        assert_eq!(raw(&doc.roots[0]), "item");
        let children: Vec<&str> = doc.roots[0].children.iter().map(|b| b.raw()).collect();
        assert_eq!(
            children,
            [
                "| A | B |\n| --- | --- |\n| 1 | 2 |",
                "after table",
                "```sh\necho hi\n```",
                "after code"
            ]
        );
    }

    #[test]
    fn a_fenced_code_block_under_an_ordered_item_stays_one_child_block() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ordered-code.md");
        let text = "2. 写入待推送实时事件：末尾执行唯一一次 commit：\n   ```python\n   self._realtime_service.add_events(\n       message,\n       conversation,\n   )\n   ```\n3. 下一步\n";
        fs::write(&path, text).unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &path,
            Some("OrderedCode"),
            None,
            ImportTrimOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "OrderedCode");
        let doc = tine_core::doc::parse(&page);
        let raw = |block: &tine_core::doc::DocBlock| block.raw().to_owned();
        assert_eq!(doc.roots.len(), 2, "{page}");
        assert_eq!(
            raw(&doc.roots[0]),
            "写入待推送实时事件：末尾执行唯一一次 commit：\nlogseq.order-list-type:: number"
        );
        let children: Vec<String> = doc.roots[0].children.iter().map(&raw).collect();
        assert_eq!(
            children,
            ["```python\nself._realtime_service.add_events(\n    message,\n    conversation,\n)\n```"]
        );
        assert_eq!(
            raw(&doc.roots[1]),
            "下一步\nlogseq.order-list-type:: number"
        );
    }

    #[test]
    fn a_top_level_block_between_numbered_items_stays_under_the_previous_item() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ordered-gap.md");
        let text = "1. 在 `app/dependencies.py` 中补充两个角色依赖：\n\n```python\nStaffDep = Annotated[CurrentUser, Depends(require_staff)]\nAdminDep = Annotated[CurrentUser, Depends(require_admin)]\n```\n\n2. 在 `app/routers/admin.py` 中注册 6 个接口：\n\n| 接口 | 角色 |\n|---|---|\n| GET /handoffs | 客服 |\n";
        fs::write(&path, text).unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &path,
            Some("OrderedGap"),
            None,
            ImportTrimOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "OrderedGap");
        let doc = tine_core::doc::parse(&page);
        let raw = |block: &tine_core::doc::DocBlock| block.raw().to_owned();
        assert_eq!(doc.roots.len(), 3, "{page}");
        assert_eq!(
            raw(&doc.roots[0]),
            "在 `app/dependencies.py` 中补充两个角色依赖：\nlogseq.order-list-type:: number"
        );
        let children: Vec<String> = doc.roots[0].children.iter().map(&raw).collect();
        assert_eq!(
            children,
            ["```python\nStaffDep = Annotated[CurrentUser, Depends(require_staff)]\nAdminDep = Annotated[CurrentUser, Depends(require_admin)]\n```\n"]
        );
        assert_eq!(
            raw(&doc.roots[1]),
            "在 `app/routers/admin.py` 中注册 6 个接口：\nlogseq.order-list-type:: number"
        );
        assert_eq!(
            raw(&doc.roots[2]),
            "| 接口 | 角色 |\n|---|---|\n| GET /handoffs | 客服 |"
        );
    }

    #[test]
    fn fences_after_indented_list_fences_do_not_swallow_later_sections() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("day08-mixed-fences.md");
        let text = "## 2. 装配\n\n1. 第一项：\n   ```python\n   a = 1\n   ```\n2. 第二项：\n   ```python\n   b = 2\n   ```\n\n### 2.4 轨迹模型\n\n正文。\n\n```python\nc = 3\n```\n\n## 3. 构造消息\n\n### 3.1 消息组装\n\n说明。\n\n### 3.2 后台参数\n\n```python\nd = 4\n```\n";
        fs::write(&path, text).unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &path,
            Some("MixedFences"),
            None,
            ImportTrimOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "MixedFences");
        let doc = tine_core::doc::parse(&page);
        let raw = |block: &tine_core::doc::DocBlock| block.raw().to_owned();
        assert_eq!(doc.roots.len(), 2, "{page}");
        assert_eq!(raw(&doc.roots[0]), "## 2. 装配");
        let top: Vec<String> = doc.roots[0].children.iter().map(&raw).collect();
        assert_eq!(
            top,
            [
                "第一项：\nlogseq.order-list-type:: number",
                "第二项：\nlogseq.order-list-type:: number",
                "### 2.4 轨迹模型"
            ]
        );
        assert_eq!(
            doc.roots[0].children[0]
                .children
                .iter()
                .map(&raw)
                .collect::<Vec<_>>(),
            ["```python\na = 1\n```"]
        );
        assert_eq!(
            doc.roots[0].children[1]
                .children
                .iter()
                .map(&raw)
                .collect::<Vec<_>>(),
            ["```python\nb = 2\n```\n"]
        );
        let detail = &doc.roots[0].children[2];
        let detail_children: Vec<String> = detail.children.iter().map(&raw).collect();
        assert_eq!(detail_children, ["正文。", "```python\nc = 3\n```\n"]);
        assert_eq!(raw(&doc.roots[1]), "## 3. 构造消息");
        let chapter_children: Vec<String> = doc.roots[1].children.iter().map(&raw).collect();
        assert_eq!(chapter_children, ["### 3.1 消息组装", "### 3.2 后台参数"]);
        let section = &doc.roots[1].children[0];
        assert_eq!(
            section.children.iter().map(&raw).collect::<Vec<_>>(),
            ["说明。"]
        );
        let backend = &doc.roots[1].children[1];
        assert_eq!(
            backend.children.iter().map(&raw).collect::<Vec<_>>(),
            ["```python\nd = 4\n```"]
        );
    }

    #[test]
    fn compact_numbered_items_under_compact_numbered_items_nest_as_children() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("compact-nested.md");
        let text = "1.数据模型的设计（五张表的字段一定都要记住，轮次表顺便就把防抖设计）\n\n2.转态协同\n\n3.架构设计\n\n- 1.同步(用户发消息接口)+异步（AI Worker）\n- 2.实时推送链路三级架构演变。\n- 3.事务的拆分。\n- 4.并发冲突以及如何解决（加锁）\n\n提升自己的能力。难、价值。\n";
        fs::write(&path, text).unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &path,
            Some("CompactNested"),
            None,
            ImportTrimOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "CompactNested");
        let doc = tine_core::doc::parse(&page);
        let raw = |block: &tine_core::doc::DocBlock| block.raw().to_owned();
        assert_eq!(doc.roots.len(), 4, "{page}");
        assert_eq!(
            raw(&doc.roots[0]),
            "数据模型的设计（五张表的字段一定都要记住，轮次表顺便就把防抖设计）\nlogseq.order-list-type:: number"
        );
        assert_eq!(
            raw(&doc.roots[1]),
            "转态协同\nlogseq.order-list-type:: number"
        );
        assert_eq!(
            raw(&doc.roots[2]),
            "架构设计\nlogseq.order-list-type:: number"
        );
        let children: Vec<String> = doc.roots[2].children.iter().map(&raw).collect();
        assert_eq!(
            children,
            [
                "同步(用户发消息接口)+异步（AI Worker）\nlogseq.order-list-type:: number",
                "实时推送链路三级架构演变。\nlogseq.order-list-type:: number",
                "事务的拆分。\nlogseq.order-list-type:: number",
                "并发冲突以及如何解决（加锁）\nlogseq.order-list-type:: number"
            ]
        );
        assert_eq!(raw(&doc.roots[3]), "提升自己的能力。难、价值。");
    }

    #[test]
    fn a_table_starting_on_a_list_item_line_stays_one_block() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("table-on-item.md");
        fs::write(
            &source,
            "- | 层次 | 负责什么 | 例如 |\n  |---|---|---|\n  | `AgentOutput` | 字段齐不齐 | `reply_type` |\n  | `Validator` | 有没有依据 | 工具结果 |\n",
        )
        .unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some("TableOnItem"),
            None,
            ImportTrimOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "TableOnItem");
        let doc = tine_core::doc::parse(&page);
        let raw = |block: &tine_core::doc::DocBlock| block.raw().to_owned();
        assert_eq!(doc.roots.len(), 1, "{page}");
        assert_eq!(
            raw(&doc.roots[0]),
            "| 层次 | 负责什么 | 例如 |\n|---|---|---|\n| `AgentOutput` | 字段齐不齐 | `reply_type` |\n| `Validator` | 有没有依据 | 工具结果 |"
        );
        assert!(doc.roots[0].children.is_empty(), "{page}");
    }

    #[test]
    fn code_fences_starting_on_list_item_lines_stay_one_block() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("fenced-on-item.md");
        fs::write(
            &source,
            "- ```python\n  stmt = select(AgentToolCall)\n  tool_calls = list((await self._session.scalars(stmt)).all())\n  ```\n- ### 2.4 校验结果\n- 不论哪种回复类型，校验器都通过 `build_result()` 返回同样的五个字段。\n- ```python\n  {\n      \"reply_type\": reply_type,\n  }\n  ```\n",
        )
        .unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            Some("FencedOnItem"),
            None,
            ImportTrimOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let page = page_text(&fixture, "FencedOnItem");
        let doc = tine_core::doc::parse(&page);
        let raw = |block: &tine_core::doc::DocBlock| block.raw().to_owned();
        assert_eq!(doc.roots.len(), 4, "{page}");
        assert_eq!(
            raw(&doc.roots[0]),
            "```python\nstmt = select(AgentToolCall)\ntool_calls = list((await self._session.scalars(stmt)).all())\n```"
        );
        assert_eq!(raw(&doc.roots[1]), "### 2.4 校验结果");
        assert_eq!(
            raw(&doc.roots[2]),
            "不论哪种回复类型，校验器都通过 `build_result()` 返回同样的五个字段。"
        );
        assert_eq!(
            raw(&doc.roots[3]),
            "```python\n{\n    \"reply_type\": reply_type,\n}\n```"
        );
        for root in &doc.roots {
            assert!(root.children.is_empty(), "{page}");
        }
    }

    #[test]
    fn reimport_reuses_a_suffixed_asset_when_the_base_name_holds_other_bytes() {
        let fixture = fixture();
        fs::create_dir_all(fixture.graph_root.join("assets/png")).unwrap();
        fs::write(fixture.graph_root.join("assets/png/image.png"), b"existing").unwrap();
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
        assert_eq!(first.assets_touched, ["png/image_1.png"]);
        assert_eq!(asset_names(&fixture), ["png/image.png", "png/image_1.png"]);
        assert!(page_text(&fixture, "one").contains("../assets/png/image_1.png"));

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
        assert_eq!(second.assets_touched, ["png/image_1.png"]);
        assert_eq!(asset_names(&fixture), ["png/image.png", "png/image_1.png"]);
        assert!(page_text(&fixture, "two").contains("../assets/png/image_1.png"));
        assert_eq!(
            fs::read(fixture.graph_root.join("assets/png/image.png")).unwrap(),
            b"existing"
        );
    }

    #[test]
    fn unmatched_inline_backtick_does_not_hide_images_in_later_paragraphs() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(source.join("pics")).unwrap();
        fs::write(source.join("pics/photo.png"), b"png-bytes").unwrap();
        fs::write(
            source.join("page.md"),
            "说明里有单个`（飘号）字符。\n\n![](pics/photo.png)\n\n下一段还有`（飘号）字符，\n\n![again](pics/photo.png)\n",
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
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let text = page_text(&fixture, "page");
        assert_eq!(
            text.matches("../assets/png/photo.png").count(),
            2,
            "{text}"
        );
        assert!(text.contains("![](../assets/png/photo.png)"), "{text}");
        assert!(text.contains("![again](../assets/png/photo.png)"), "{text}");
        assert!(text.contains("单个`（飘号）字符"), "{text}");
    }

    #[test]
    fn reused_assets_with_spaces_are_written_as_angle_bracket_destinations() {
        let fixture = fixture();
        fs::create_dir_all(fixture.graph_root.join("assets/png")).unwrap();
        fs::create_dir_all(fixture.graph_root.join("assets/pdf")).unwrap();
        fs::write(fixture.graph_root.join("assets/png/slide (2).png"), b"existing-image").unwrap();
        fs::write(fixture.graph_root.join("assets/pdf/sheet (2).pdf"), b"existing-pdf").unwrap();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("pic.png"), b"existing-image").unwrap();
        fs::write(source.join("sheet.pdf"), b"existing-pdf").unwrap();
        fs::write(
            source.join("doc.md"),
            "![x](pic.png)\n\n[raw](sheet.pdf)\n",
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
        assert_eq!(result.pages_imported, 1, "{result:?}");
        let text = page_text(&fixture, "doc");
        assert!(text.contains("![x](<../assets/png/slide (2).png>)"), "{text}");
        assert!(text.contains("[raw](<../assets/pdf/sheet (2).pdf>)"), "{text}");
        assert_eq!(
            asset_names(&fixture),
            ["pdf/sheet (2).pdf", "png/slide (2).png"]
        );
    }

    #[test]
    fn import_reuses_identical_asset_under_a_different_existing_name() {
        let fixture = fixture();
        fs::write(fixture.graph_root.join("assets/logo.png"), b"shared-pixels").unwrap();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("diagram.png"), b"shared-pixels").unwrap();
        fs::write(source.join("note.md"), "![d](diagram.png)\n").unwrap();

        let result = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        assert_eq!(result.assets_imported, 0, "{result:?}");
        assert_eq!(result.assets_reused, 1, "{result:?}");
        assert_eq!(result.assets_touched, ["logo.png"]);
        assert_eq!(asset_names(&fixture), ["logo.png"]);
        let page = page_text(&fixture, "note");
        assert!(page.contains("../assets/logo.png"), "{page}");
        assert!(!page.contains("diagram.png"), "{page}");
    }

    #[test]
    fn import_reports_existing_graph_asset_links_left_in_place() {
        let fixture = fixture();
        fs::write(fixture.graph_root.join("assets/shared.png"), b"graph-image").unwrap();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("note.md"), "![shared](../assets/shared.png)\n").unwrap();

        let result = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        assert_eq!(result.assets_imported, 0, "{result:?}");
        assert_eq!(result.assets_touched, ["shared.png"]);
        assert!(page_text(&fixture, "note").contains("../assets/shared.png"));
    }

    #[test]
    fn different_name_same_size_but_different_asset_bytes_are_not_reused() {
        let fixture = fixture();
        fs::write(fixture.graph_root.join("assets/logo.png"), b"AAAAAAAA").unwrap();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("diagram.png"), b"BBBBBBBB").unwrap();
        fs::write(source.join("note.md"), "![d](diagram.png)\n").unwrap();

        let result = import_markdown_folder(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &source,
            None,
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        assert_eq!(result.assets_imported, 1, "{result:?}");
        assert_eq!(result.assets_reused, 0, "{result:?}");
        assert_eq!(result.assets_touched, ["png/diagram.png"]);
        assert_eq!(asset_names(&fixture), ["logo.png", "png/diagram.png"]);
        let page = page_text(&fixture, "note");
        assert!(page.contains("../assets/png/diagram.png"), "{page}");
        assert_eq!(
            fs::read(fixture.graph_root.join("assets/logo.png")).unwrap(),
            b"AAAAAAAA"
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
        assert!(header.ends_with("one.md)'\n---"), "{page}");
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
            from.starts_with("imported-from: '[")
                && from.contains("](file:///")
                && from.ends_with("two.md)'"),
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
                "- # Title\r\n  - item\r\n    - nested\r\n\r\n- ## 概述\r\n  - 子项\r\n- 多行\r\n  第二行\r\n"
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
    fn template_placeholder_expands_the_body_into_sibling_outline_blocks() {
        let content = "---\nimported-at: 'x'\nimported-from: 'y'\n---\n\n# Heading\n\nbody text\n";
        let template = [
            template_block("{{query @page}}", vec![]),
            template_block(IMPORT_CONTENT_PLACEHOLDER, vec![]),
            template_block("outro", vec![]),
            // A second placeholder never reaches the page text.
            template_block(IMPORT_CONTENT_PLACEHOLDER, vec![]),
        ];
        let out = apply_page_template(content, Some(&template), "Page");
        assert!(out.starts_with("---\nimported-at: 'x'"), "{out}");
        let query = out.find("- {{query @page}}").expect("query block kept");
        let heading = out.find("- # Heading").expect("body expanded as a block");
        let outro = out.find("- outro").expect("outro kept");
        assert!(query < heading && heading < outro, "{out}");
        assert!(out.contains("body text"), "{out}");
        assert!(!out.contains(IMPORT_CONTENT_PLACEHOLDER), "{out}");
        assert_eq!(out.matches("- # Heading").count(), 1, "{out}");
    }

    #[test]
    fn template_placeholder_in_a_child_block_keeps_its_level() {
        let template = [template_block(
            "parent",
            vec![template_block(IMPORT_CONTENT_PLACEHOLDER, vec![])],
        )];
        let out = apply_page_template("body\n", Some(&template), "p");
        let unit = tine_core::doc::SerializeOpts::detect(Some("body\n")).indent;
        assert!(out.contains("- parent"), "{out}");
        assert!(out.contains(&format!("{unit}- body")), "{out}");
        assert!(!out.contains(IMPORT_CONTENT_PLACEHOLDER), "{out}");
    }

    #[test]
    fn linked_local_attachments_are_copied_and_rewritten() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("vault");
        fs::create_dir_all(source.join("notes/assets")).unwrap();
        fs::write(
            source.join("notes/assets/walkthrough.html"),
            b"<html></html>",
        )
        .unwrap();
        fs::write(source.join("notes/paper.pdf"), b"%PDF-1.4").unwrap();
        fs::write(
            source.join("notes/Note.md"),
            "[全链路](assets/walkthrough.html)\n\n![](paper.pdf)\n\n[另一个笔记](Other.md)\n\n[缺失](assets/missing.zip)\n",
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
        assert_eq!(result.pages_imported, 1, "{result:?}");
        assert_eq!(result.assets_imported, 2, "{result:?}");
        let page = page_text(&fixture, "notes/Note");
        // A local attachment (an HTML walkthrough, a PDF) is copied into the
        // graph and the link points at it, so the OS opener can open it.
        assert!(
            page.contains("[全链路](../assets/html/walkthrough.html)"),
            "{page}"
        );
        assert!(page.contains("![](../assets/pdf/paper.pdf)"), "{page}");
        // A note link stays a page link; a missing attachment stays as written.
        assert!(page.contains("[另一个笔记](Other.md)"), "{page}");
        assert!(page.contains("[缺失](assets/missing.zip)"), "{page}");
        assert_eq!(
            asset_names(&fixture),
            ["html/walkthrough.html", "pdf/paper.pdf"],
            "{result:?}"
        );
    }

    #[test]
    fn finds_an_image_beside_the_note_when_the_link_keeps_a_parent_step() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join(".obsidian")).unwrap();
        let note_dir = dir.path().join("sub");
        fs::create_dir_all(note_dir.join("assets")).unwrap();
        fs::write(note_dir.join("assets/pic.png"), b"PNG").unwrap();
        let note = note_dir.join("note.md");
        fs::write(&note, "![](../assets/pic.png)\n").unwrap();
        let result = import_markdown_file(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &note,
            None,
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        assert_eq!(result.assets_imported, 1, "{result:?}");
        assert_eq!(result.images_missing, 0, "{result:?}");
        assert_eq!(asset_names(&fixture), ["png/pic.png"]);
    }

    #[test]
    fn an_html_image_keeps_its_tag_and_attributes() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join(".obsidian")).unwrap();
        let note_dir = dir.path().join("sub");
        fs::create_dir_all(note_dir.join("assets")).unwrap();
        fs::write(note_dir.join("assets/pic.png"), b"PNG").unwrap();
        let note = note_dir.join("note.md");
        fs::write(
            &note,
            "### 1.1 目录分层\n\n<img src=\"../assets/pic.png\" style=\"zoom:50%;\" />\n\n<img src=\"assets/pic.png\" alt=\"图 [一]\" style=\"width: 50%\" />\n\n<img src=\"assets/gone.png\" alt=\"gone\" />\n",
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
        assert_eq!(result.assets_imported, 1, "{result:?}");
        assert_eq!(result.images_missing, 1, "{result:?}");
        let page = page_text(&fixture, "note");
        // A resolvable `<img>` stays an HTML tag with its attributes; only
        // `src` points at the copied graph asset.
        assert!(
            page.contains("<img src=\"../assets/png/pic.png\" style=\"zoom:50%;\" />\n"),
            "{page}"
        );
        assert!(
            page.contains(
                "<img src=\"../assets/png/pic.png\" alt=\"图 [一]\" style=\"width: 50%\" />\n"
            ),
            "{page}"
        );
        assert!(!page.contains("!["), "{page}");
        // Nothing was copied for a missing image, so its tag is left as written.
        assert!(
            page.contains("<img src=\"assets/gone.png\" alt=\"gone\" />\n"),
            "{page}"
        );
    }

    #[test]
    fn angle_bracket_text_with_multibyte_chars_does_not_panic_the_img_scanner() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let note = dir.path().join("day.md");
        fs::write(
            &note,
            "| 状态 | 动作 |\n| --- | --- |\n| 返回「重领 <3（2s 后重领）」 | 异常分支且 `attempts < 3` → `status=COLLECTING`；因为 `attempts` 在领取时 +1，第 3 次失败后不会再回 COLLECTING |\n",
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
        let page = page_text(&fixture, "day");
        assert!(page.contains("<3（2s 后重领）"), "{page}");
    }

    #[test]
    fn a_details_html_block_stays_one_outline_block_with_its_markup() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let note_dir = dir.path().join("vault");
        fs::create_dir_all(note_dir.join("assets")).unwrap();
        fs::write(note_dir.join("assets/groups.jpg"), b"JPG").unwrap();
        let note = note_dir.join("day09.md");
        fs::write(
            &note,
            "<details>\n<summary>点击展开：工具按业务领域分组</summary>\n<img src=\"assets/groups.jpg\" alt=\"工具按业务领域分组\" />\n</details>\n",
        )
        .unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &note,
            Some("day09"),
            None,
            ImportTrimOptions {
                blank_lines: true,
                line_spaces: true,
            },
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        assert_eq!(result.assets_imported, 1, "{result:?}");
        let page = page_text(&fixture, "day09");
        // The whole `<details>` container is one outline block, keeping its
        // original HTML except for the copied image's `src`.
        assert!(
            page.contains(
                "- <details>\n  <summary>点击展开：工具按业务领域分组</summary>\n  <img src=\"../assets/jpg/groups.jpg\" alt=\"工具按业务领域分组\" />\n  </details>\n"
            ),
            "{page}"
        );
        assert!(!page.contains("<img src=\"assets/groups.jpg\""), "{page}");
        // One outline bullet holds the whole container; no line was split out.
        assert_eq!(
            page.lines().filter(|line| line.starts_with("- ")).count(),
            1,
            "{page}"
        );
    }

    #[test]
    fn a_details_container_on_a_list_item_line_stays_one_block() {
        let fixture = fixture();
        let dir = tempfile::tempdir().unwrap();
        let note_dir = dir.path().join("vault");
        fs::create_dir_all(note_dir.join("assets")).unwrap();
        fs::write(note_dir.join("assets/skill.jpg"), b"JPG").unwrap();
        let note = note_dir.join("day09.md");
        fs::write(
            &note,
            "- <details>\n  <summary>点击展开：领域技能包结构</summary>\n  <img src=\"assets/skill.jpg\" alt=\"领域技能包结构\" />\n  </details>\n",
        )
        .unwrap();
        let result = import_markdown_file_as_with_progress(
            &fixture.store,
            &fixture.host,
            &fixture.graph_root,
            &note,
            Some("Day09"),
            None,
            ImportTrimOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(result.pages_imported, 1, "{result:?}");
        assert_eq!(result.assets_imported, 1, "{result:?}");
        let page = page_text(&fixture, "Day09");
        let doc = tine_core::doc::parse(&page);
        assert_eq!(doc.roots.len(), 1, "{page}");
        assert_eq!(
            doc.roots[0].raw(),
            "<details>\n<summary>点击展开：领域技能包结构</summary>\n<img src=\"../assets/jpg/skill.jpg\" alt=\"领域技能包结构\" />\n</details>"
        );
        assert!(doc.roots[0].children.is_empty(), "{page}");
        assert!(!page.contains("- - <details>"), "{page}");
    }

    #[test]
    fn same_size_but_different_asset_bytes_are_not_reused() {
        let fixture = fixture();
        fs::create_dir_all(fixture.graph_root.join("assets/png")).unwrap();
        fs::write(fixture.graph_root.join("assets/png/photo.png"), b"AAAAAAAA").unwrap();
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
        assert_eq!(asset_names(&fixture), ["png/photo.png", "png/photo_1.png"]);
        assert!(page_text(&fixture, "pic").contains("../assets/png/photo_1.png"));
        assert_eq!(
            fs::read(fixture.graph_root.join("assets/png/photo.png")).unwrap(),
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
            "---\ntitle: A\ntags: [x]\nimported-at: '[[2026-12-18]] 21:52:09'\nimported-from: '[E:\\vault\\notes\\a.md](file:///E:/vault/notes/a.md)'\n---\n\n- body\n"
        );

        // Existing values update in place, including a single quote in the path.
        let existing = "---\nimported-at: 'old'\nimported-from: 'old'\n---\nbody\n";
        assert_eq!(
            add_import_properties(existing, at, r"E:\it's.md"),
            "---\nimported-at: '[[2026-12-18]] 21:52:09'\nimported-from: '[E:\\it''s.md](file:///E:/it''s.md)'\n---\nbody\n"
        );

        // CRLF frontmatter keeps CRLF for the new lines.
        let crlf = "---\r\ntitle: A\r\n---\r\nbody\r\n";
        let out = add_import_properties(crlf, at, from);
        assert!(
            out.contains("title: A\r\nimported-at: '[[2026-12-18]] 21:52:09'\r\nimported-from: '[E:\\vault\\notes\\a.md](file:///E:/vault/notes/a.md)'\r\n---\r\nbody\r\n"),
            "{out:?}"
        );

        // A Logseq `key::` preamble keeps its style.
        let logseq = "title:: A\ntags:: x\n\n- body\n";
        assert_eq!(
            add_import_properties(logseq, at, from),
            "title:: A\ntags:: x\nimported-at:: [[2026-12-18]] 21:52:09\nimported-from:: [E:\\vault\\notes\\a.md](file:///E:/vault/notes/a.md)\n\n- body\n"
        );

        // Plain Markdown gets Obsidian-compatible YAML frontmatter.
        let plain = "# Heading\n\nbody\n";
        assert_eq!(
            add_import_properties(plain, at, from),
            "---\nimported-at: '[[2026-12-18]] 21:52:09'\nimported-from: '[E:\\vault\\notes\\a.md](file:///E:/vault/notes/a.md)'\n---\n\n# Heading\n\nbody\n"
        );
    }

    #[test]
    fn import_record_values_link_the_source_path_and_the_day() {
        // The label keeps the path's own spelling; only a bracket that would end
        // the label is escaped. The destination stays readable and is only
        // angle-bracketed where a space or parenthesis would end it early.
        assert_eq!(
            import_source_link(r"E:\我的 笔记\a]b.md"),
            r"[E:\我的 笔记\a\]b.md](<file:///E:/我的 笔记/a]b.md>)"
        );
        // UNC shares and POSIX roots keep their shapes.
        assert_eq!(
            import_source_link(r"\\server\share\a.md"),
            r"[\\server\share\a.md](file://server/share/a.md)"
        );
        assert_eq!(
            import_source_link("/home/u/a b.md"),
            "[/home/u/a b.md](<file:///home/u/a b.md>)"
        );
        // The day is a journal link; the time stays readable text.
        assert_eq!(
            linked_import_time("2026-12-18T21:52:09"),
            "[[2026-12-18]] 21:52:09"
        );
        assert_eq!(linked_import_time("2026-12-18"), "2026-12-18");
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
