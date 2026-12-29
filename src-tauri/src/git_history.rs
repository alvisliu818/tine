//! Read-only Git history for one page file (page right-click → Git history).
//!
//! Every command here only reads the repository: it never commits, stages,
//! checks out or locks anything. A page's version list is its current working
//! tree file (when it exists) followed by each commit reachable from HEAD whose
//! blob at that path differs from its first parent's. That is the history a
//! user expects from `git log -- <page>` on Tine's linear autocommit history,
//! and it also surfaces merges that change the page. `git_page_version` reads
//! the UTF-8 contents of one listed version on demand so the UI can diff any
//! two versions without transferring the whole history at once.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use git2::{ErrorCode, Oid, Repository, Sort};
use serde::Serialize;

use tine_core::DocBlock;

const DEFAULT_LIMIT: usize = 200;
const MAX_LIMIT: usize = 500;
/// Bound the repository walk so a very large, unrelated history cannot make
/// opening one page's history unbounded work; hitting it reports `truncated`.
const WALK_LIMIT: usize = 20_000;
const EXTRACTED_BLOCK_CACHE_LIMIT: usize = 8;
const EXTRACTED_BLOCK_CACHE_MAX_TEXT: usize = 512 * 1024;
const HISTORY_CACHE_LIMIT: usize = 64;
const VERSION_CACHE_LIMIT: usize = 128;

/// In-process cache of historical page file contents keyed by repository root,
/// graph path and commit id. Committed blobs are immutable, so cached entries
/// never need invalidation.
fn version_cache() -> &'static Mutex<HashMap<String, PageGitFileContent>> {
    static CACHE: OnceLock<Mutex<HashMap<String, PageGitFileContent>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn block_version_cache() -> &'static Mutex<HashMap<String, PageGitFileContent>> {
    static CACHE: OnceLock<Mutex<HashMap<String, PageGitFileContent>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// In-process cache of page history walks keyed by repository root, page path,
/// HEAD commit, limit and working-tree presence. Any new commit changes HEAD
/// and naturally bypasses old entries; page content changes without commits do
/// not alter the commit list.
fn page_history_cache() -> &'static Mutex<HashMap<String, PageGitHistory>> {
    static CACHE: OnceLock<Mutex<HashMap<String, PageGitHistory>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct GitHistoryVersion {
    /// `None` is the current working tree file; `Some(oid)` is a commit.
    pub rev: Option<String>,
    pub short_rev: Option<String>,
    /// Commit time in Unix seconds.
    pub time: Option<i64>,
    pub author: Option<String>,
    pub summary: Option<String>,
    /// Whether the page exists as a regular file at this version.
    pub exists: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct PageGitHistory {
    pub available: bool,
    pub reason: Option<String>,
    pub versions: Vec<GitHistoryVersion>,
    /// There are older touching commits (or the walk bound was hit) that are
    /// not listed.
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct PageGitFileContent {
    pub exists: bool,
    pub text: String,
}

fn relative_page_path(path: &str) -> Result<PathBuf, String> {
    if path.is_empty() || path.contains('\\') || path.contains('\0') {
        return Err("Git history needs a graph-relative page path".into());
    }
    let candidate = Path::new(path);
    if !candidate
        .components()
        .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err("Git history needs a graph-relative page path".into());
    }
    Ok(candidate.to_path_buf())
}

/// `Ok(None)` means "this graph has no usable work tree history to show";
/// unexpected repository failures stay errors.
fn open_graph(root: &Path) -> Result<Option<(Repository, PathBuf)>, String> {
    let repo = match crate::owner::git_run::discover(root) {
        Ok(repo) => repo,
        Err(error) if error.code() == ErrorCode::NotFound => return Ok(None),
        Err(error) => return Err(error.message().to_string()),
    };
    if repo.workdir().is_none() {
        return Ok(None);
    }
    let prefix = crate::owner::git_run::graph_prefix(&repo, root)?;
    Ok(Some((repo, prefix)))
}

fn tree_blob(tree: &git2::Tree, repo_path: &Path) -> Result<Option<Oid>, String> {
    match tree.get_path(repo_path) {
        Ok(entry) if entry.kind() == Some(git2::ObjectType::Blob) => Ok(Some(entry.id())),
        Ok(_) => Err("page path is not a regular file in git".into()),
        Err(error) if error.code() == ErrorCode::NotFound => Ok(None),
        Err(error) => Err(error.message().to_string()),
    }
}

fn cached_commit_blob(
    commit: &git2::Commit<'_>,
    repo_path: &Path,
    cache: &mut HashMap<Oid, Option<Oid>>,
) -> Result<Option<Oid>, String> {
    if let Some(blob) = cache.get(&commit.id()) {
        return Ok(*blob);
    }
    let tree = commit.tree().map_err(|error| error.message().to_string())?;
    let blob = tree_blob(&tree, repo_path)?;
    cache.insert(commit.id(), blob);
    Ok(blob)
}

fn worktree_file_exists(root: &Path, relative: &Path) -> Result<bool, String> {
    match std::fs::metadata(root.join(relative)) {
        Ok(metadata) if metadata.is_file() => Ok(true),
        Ok(_) => Err("page path is not a regular file in the working tree".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

pub(crate) fn page_history(
    root: &Path,
    path: &str,
    limit: Option<u32>,
) -> Result<PageGitHistory, String> {
    let relative = relative_page_path(path)?;
    let limit = limit
        .map(|value| value as usize)
        .unwrap_or(DEFAULT_LIMIT)
        .clamp(1, MAX_LIMIT);
    let Some((repo, prefix)) = open_graph(root)? else {
        return Ok(PageGitHistory {
            available: false,
            reason: Some("not-repository".into()),
            versions: Vec::new(),
            truncated: false,
        });
    };
    let repo_path = prefix.join(&relative);
    let head = match repo.head() {
        Ok(head) => Some(
            head.peel_to_commit()
                .map(|commit| commit.id())
                .map_err(|error| error.message().to_string())?,
        ),
        Err(error) if matches!(error.code(), ErrorCode::UnbornBranch | ErrorCode::NotFound) => None,
        Err(error) => return Err(error.message().to_string()),
    };
    if let Some(head) = head {
        for worktree_exists in [false, true] {
            let cache_key = format!(
                "{}\0{}\0{}\0{}\0{}",
                root.display(),
                path,
                head,
                limit,
                worktree_exists
            );
            if let Ok(cache) = page_history_cache().lock() {
                if let Some(cached) = cache.get(&cache_key) {
                    return Ok(cached.clone());
                }
            }
        }
    }
    let mut versions = Vec::new();
    let worktree_exists = worktree_file_exists(root, &relative)?;
    if worktree_exists {
        versions.push(GitHistoryVersion {
            rev: None,
            short_rev: None,
            time: None,
            author: None,
            summary: None,
            exists: true,
        });
    }

    let Some(head) = head else {
        return Ok(PageGitHistory {
            available: true,
            reason: None,
            versions,
            truncated: false,
        });
    };
    let cache_key = format!(
        "{}\0{}\0{}\0{}\0{}",
        root.display(),
        path,
        head,
        limit,
        worktree_exists
    );
    if let Ok(cache) = page_history_cache().lock() {
        if let Some(cached) = cache.get(&cache_key) {
            return Ok(cached.clone());
        }
    }
    let mut walk = repo
        .revwalk()
        .map_err(|error| error.message().to_string())?;
    walk.push(head)
        .map_err(|error| error.message().to_string())?;
    walk.set_sorting(Sort::TOPOLOGICAL | Sort::TIME)
        .map_err(|error| error.message().to_string())?;

    let mut tree_blobs: HashMap<Oid, Option<Oid>> = HashMap::new();
    let mut visited = 0usize;
    let mut touches = 0usize;
    let mut truncated = false;
    for next in walk {
        let oid = next.map_err(|error| error.message().to_string())?;
        if visited >= WALK_LIMIT {
            truncated = true;
            break;
        }
        visited += 1;
        let commit = repo
            .find_commit(oid)
            .map_err(|error| error.message().to_string())?;
        let blob = cached_commit_blob(&commit, &repo_path, &mut tree_blobs)?;
        let parent_blob = if commit.parent_count() > 0 {
            let parent = commit
                .parent(0)
                .map_err(|error| error.message().to_string())?;
            cached_commit_blob(&parent, &repo_path, &mut tree_blobs)?
        } else {
            None
        };
        if blob == parent_blob {
            continue;
        }
        if touches >= limit {
            truncated = true;
            break;
        }
        touches += 1;
        let full = oid.to_string();
        versions.push(GitHistoryVersion {
            rev: Some(full.clone()),
            short_rev: Some(full[..7].to_string()),
            time: Some(commit.time().seconds()),
            author: commit.author().name().ok().map(str::to_string),
            summary: commit
                .summary()
                .ok()
                .flatten()
                .map(str::to_string)
                .filter(|summary| !summary.is_empty()),
            exists: blob.is_some(),
        });
    }
    let result = PageGitHistory {
        available: true,
        reason: None,
        versions,
        truncated,
    };
    if let Ok(mut cache) = page_history_cache().lock() {
        if cache.len() >= HISTORY_CACHE_LIMIT {
            cache.clear();
        }
        cache.insert(cache_key, result.clone());
    }
    Ok(result)
}

pub(crate) fn page_version(
    root: &Path,
    path: &str,
    rev: Option<&str>,
) -> Result<PageGitFileContent, String> {
    let relative = relative_page_path(path)?;
    let version_cache_key = rev.map(|rev| format!("{}\0{}\0{}", root.display(), path, rev));
    if let Some(key) = &version_cache_key {
        if let Ok(cache) = version_cache().lock() {
            if let Some(cached) = cache.get(key) {
                return Ok(cached.clone());
            }
        }
    }
    let Some((repo, prefix)) = open_graph(root)? else {
        return Err("The graph is not in a git repository.".into());
    };
    let repo_path = prefix.join(&relative);
    let bytes = match rev {
        None => {
            let full = root.join(&relative);
            match std::fs::metadata(&full) {
                Ok(metadata) if metadata.is_file() => {
                    std::fs::read(&full).map_err(|error| error.to_string())?
                }
                Ok(_) => return Err("page path is not a regular file in the working tree".into()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    return Ok(PageGitFileContent {
                        exists: false,
                        text: String::new(),
                    });
                }
                Err(error) => return Err(error.to_string()),
            }
        }
        Some(rev) => {
            let oid = Oid::from_str(rev).map_err(|_| "invalid commit id".to_string())?;
            let commit = repo
                .find_commit(oid)
                .map_err(|error| error.message().to_string())?;
            let tree = commit.tree().map_err(|error| error.message().to_string())?;
            match tree.get_path(&repo_path) {
                Ok(entry) if entry.kind() == Some(git2::ObjectType::Blob) => {
                    let blob = repo
                        .find_blob(entry.id())
                        .map_err(|error| error.message().to_string())?;
                    blob.content().to_vec()
                }
                Ok(_) => return Err("page path is not a regular file in git".into()),
                Err(error) if error.code() == ErrorCode::NotFound => {
                    return Ok(PageGitFileContent {
                        exists: false,
                        text: String::new(),
                    });
                }
                Err(error) => return Err(error.message().to_string()),
            }
        }
    };
    let text =
        String::from_utf8(bytes).map_err(|_| "page content is not valid UTF-8".to_string())?;
    let content = PageGitFileContent { exists: true, text };
    if let Some(key) = version_cache_key {
        if let Ok(mut cache) = version_cache().lock() {
            if cache.len() >= VERSION_CACHE_LIMIT {
                cache.clear();
            }
            cache.insert(key, content.clone());
        }
    }
    Ok(content)
}

fn normalize_block_id(block_id: &str) -> Result<&str, String> {
    let block_id = block_id.trim();
    if block_id.is_empty() || block_id.len() > 512 || block_id.contains(['\0', '\r', '\n']) {
        return Err("Git block history needs a non-empty block id".into());
    }
    Ok(block_id)
}

/// How a block is located inside each parsed page snapshot: by its persisted
/// `id::` when present, otherwise by its sibling-index path from the page
/// roots (a fallback for ordinary Markdown blocks that have no durable id).
#[derive(Clone, Debug)]
enum BlockLocator {
    Id(String),
    Path(Vec<usize>),
}

impl BlockLocator {
    fn new(block_id: &str, block_path: Option<Vec<usize>>) -> Result<Self, String> {
        if let Some(path) = block_path {
            if !path.is_empty() {
                if path.len() > 128 || path.iter().any(|&index| index > 1_000_000) {
                    return Err("Git block history received an invalid block path".into());
                }
                return Ok(Self::Path(path));
            }
        }
        Ok(Self::Id(normalize_block_id(block_id)?.to_string()))
    }

    fn cache_key(&self) -> String {
        match self {
            Self::Id(id) => format!("id:{id}"),
            Self::Path(path) => {
                let joined = path
                    .iter()
                    .map(usize::to_string)
                    .collect::<Vec<_>>()
                    .join(".");
                format!("path:{joined}")
            }
        }
    }

    fn find<'a>(&self, blocks: &'a [DocBlock]) -> Option<&'a DocBlock> {
        match self {
            Self::Id(id) => find_block(blocks, id),
            Self::Path(path) => find_block_at_path(blocks, path),
        }
    }
}

fn find_block_at_path<'a>(blocks: &'a [DocBlock], path: &[usize]) -> Option<&'a DocBlock> {
    let (&first, rest) = path.split_first()?;
    let mut block = blocks.get(first)?;
    for &index in rest {
        block = block.children.get(index)?;
    }
    Some(block)
}

fn find_block<'a>(blocks: &'a [DocBlock], block_id: &str) -> Option<&'a DocBlock> {
    for block in blocks {
        // Avoid materializing every block's property projection just to see
        // whether it carries the requested id: the raw text must mention it.
        if block.raw().contains(block_id)
            && block
                .property("id")
                .is_some_and(|value| value.trim() == block_id)
        {
            return Some(block);
        }
        if let Some(found) = find_block(&block.children, block_id) {
            return Some(found);
        }
    }
    None
}

/// Parse one historical page snapshot and serialize the block subtree that
/// carries `block_id` (including its children and persisted properties).
struct ExtractedBlockCacheEntry {
    text: String,
    result: Option<String>,
}

fn extracted_block_cache() -> &'static Mutex<HashMap<String, ExtractedBlockCacheEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<String, ExtractedBlockCacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn extract_block_text(path: &str, text: &str, locator: &BlockLocator) -> Option<String> {
    // Repeated views of the same worktree page (opening block history/version
    // again after edits nearby) can reuse the parsed subtree for identical
    // page text; committed versions also hit this before their rev cache cold.
    let cache_key = format!("{}\0{}", path, locator.cache_key());
    if let Ok(cache) = extracted_block_cache().lock() {
        if let Some(entry) = cache.get(&cache_key) {
            if entry.text == text {
                return entry.result.clone();
            }
        }
    }
    let result = extract_block_text_uncached(path, text, locator);
    if text.len() <= EXTRACTED_BLOCK_CACHE_MAX_TEXT {
        if let Ok(mut cache) = extracted_block_cache().lock() {
            if cache.len() >= EXTRACTED_BLOCK_CACHE_LIMIT && !cache.contains_key(&cache_key) {
                cache.clear();
            }
            cache.insert(
                cache_key,
                ExtractedBlockCacheEntry {
                    text: text.to_string(),
                    result: result.clone(),
                },
            );
        }
    }
    result
}

fn extract_block_text_uncached(path: &str, text: &str, locator: &BlockLocator) -> Option<String> {
    // Most page commits never mention the inspected block id; skip Markdown/
    // Org parsing (and subtree serialization) entirely for those snapshots.
    if let BlockLocator::Id(block_id) = locator {
        if !text.contains(block_id) {
            return None;
        }
    }
    let document = if path.to_ascii_lowercase().ends_with(".org") {
        tine_core::org::parse_org(text)
    } else {
        tine_core::doc::parse(text)
    };
    let block = locator.find(&document.roots)?;
    let only = tine_core::Document {
        pre_block: None,
        roots: vec![block.clone()],
        org: document.org,
    };
    Some(if document.org {
        tine_core::org::serialize_org(&only)
    } else {
        tine_core::doc::serialize(&only)
    })
}

fn blob_block_text(
    repo: &Repository,
    blob: Option<Oid>,
    path: &str,
    locator: &BlockLocator,
    cache: &mut HashMap<Option<Oid>, Option<String>>,
) -> Result<Option<String>, String> {
    if let Some(cached) = cache.get(&blob) {
        return Ok(cached.clone());
    }
    let extracted = match blob {
        None => None,
        Some(oid) => {
            let blob = repo
                .find_blob(oid)
                .map_err(|error| error.message().to_string())?;
            let text = std::str::from_utf8(blob.content())
                .map_err(|_| "page content is not valid UTF-8".to_string())?;
            extract_block_text(path, text, locator)
        }
    };
    cache.insert(blob, extracted.clone());
    Ok(extracted)
}

pub(crate) fn block_history(
    root: &Path,
    path: &str,
    block_id: &str,
    limit: Option<u32>,
) -> Result<PageGitHistory, String> {
    let locator = BlockLocator::new(block_id, None)?;
    block_history_located(root, path, &locator, limit)
}

pub(crate) fn block_history_at(
    root: &Path,
    path: &str,
    block_id: &str,
    block_path: Option<Vec<usize>>,
    limit: Option<u32>,
) -> Result<PageGitHistory, String> {
    let locator = BlockLocator::new(block_id, block_path)?;
    block_history_located(root, path, &locator, limit)
}

fn block_history_located(
    root: &Path,
    path: &str,
    locator: &BlockLocator,
    limit: Option<u32>,
) -> Result<PageGitHistory, String> {
    let relative = relative_page_path(path)?;
    let locator_key = locator.cache_key();
    let limit = limit
        .map(|value| value as usize)
        .unwrap_or(DEFAULT_LIMIT)
        .clamp(1, MAX_LIMIT);
    let Some((repo, prefix)) = open_graph(root)? else {
        return Ok(PageGitHistory {
            available: false,
            reason: Some("not-repository".into()),
            versions: Vec::new(),
            truncated: false,
        });
    };
    let repo_path = prefix.join(&relative);
    let head = match repo.head() {
        Ok(head) => Some(
            head.peel_to_commit()
                .map(|commit| commit.id())
                .map_err(|error| error.message().to_string())?,
        ),
        Err(error) if matches!(error.code(), ErrorCode::UnbornBranch | ErrorCode::NotFound) => None,
        Err(error) => return Err(error.message().to_string()),
    };
    if let Some(head) = head {
        for worktree_has_block in [false, true] {
            let cache_key = format!(
                "block\0{}\0{}\0{}\0{}\0{}\0{}",
                root.display(),
                path,
                locator_key,
                head,
                limit,
                worktree_has_block
            );
            if let Ok(cache) = page_history_cache().lock() {
                if let Some(cached) = cache.get(&cache_key) {
                    return Ok(cached.clone());
                }
            }
        }
    }
    let mut versions = Vec::new();
    let mut worktree_has_block = false;

    if worktree_file_exists(root, &relative)? {
        let bytes = std::fs::read(root.join(&relative)).map_err(|error| error.to_string())?;
        let text =
            String::from_utf8(bytes).map_err(|_| "page content is not valid UTF-8".to_string())?;
        if extract_block_text(path, &text, locator).is_some() {
            worktree_has_block = true;
            versions.push(GitHistoryVersion {
                rev: None,
                short_rev: None,
                time: None,
                author: None,
                summary: None,
                exists: true,
            });
        }
    }

    let Some(head) = head else {
        return Ok(PageGitHistory {
            available: true,
            reason: None,
            versions,
            truncated: false,
        });
    };
    let cache_key = format!(
        "block\0{}\0{}\0{}\0{}\0{}\0{}",
        root.display(),
        path,
        locator_key,
        head,
        limit,
        worktree_has_block
    );
    if let Ok(cache) = page_history_cache().lock() {
        if let Some(cached) = cache.get(&cache_key) {
            return Ok(cached.clone());
        }
    }
    let mut walk = repo
        .revwalk()
        .map_err(|error| error.message().to_string())?;
    walk.push(head)
        .map_err(|error| error.message().to_string())?;
    walk.set_sorting(Sort::TOPOLOGICAL | Sort::TIME)
        .map_err(|error| error.message().to_string())?;

    let mut block_cache: HashMap<Option<Oid>, Option<String>> = HashMap::new();
    let mut tree_blobs: HashMap<Oid, Option<Oid>> = HashMap::new();
    let mut visited = 0usize;
    let mut touches = 0usize;
    let mut truncated = false;
    for next in walk {
        let oid = next.map_err(|error| error.message().to_string())?;
        if visited >= WALK_LIMIT {
            truncated = true;
            break;
        }
        visited += 1;
        let commit = repo
            .find_commit(oid)
            .map_err(|error| error.message().to_string())?;
        let blob = cached_commit_blob(&commit, &repo_path, &mut tree_blobs)?;
        let parent_blob = if commit.parent_count() > 0 {
            let parent = commit
                .parent(0)
                .map_err(|error| error.message().to_string())?;
            cached_commit_blob(&parent, &repo_path, &mut tree_blobs)?
        } else {
            None
        };
        if blob == parent_blob {
            continue;
        }
        let block = blob_block_text(&repo, blob, path, locator, &mut block_cache)?;
        let parent_block = blob_block_text(&repo, parent_blob, path, locator, &mut block_cache)?;
        if block == parent_block {
            continue;
        }
        if touches >= limit {
            truncated = true;
            break;
        }
        touches += 1;
        let full = oid.to_string();
        versions.push(GitHistoryVersion {
            rev: Some(full.clone()),
            short_rev: Some(full[..7].to_string()),
            time: Some(commit.time().seconds()),
            author: commit.author().name().ok().map(str::to_string),
            summary: commit
                .summary()
                .ok()
                .flatten()
                .map(str::to_string)
                .filter(|summary| !summary.is_empty()),
            exists: block.is_some(),
        });
    }
    let result = PageGitHistory {
        available: true,
        reason: None,
        versions,
        truncated,
    };
    if let Ok(mut cache) = page_history_cache().lock() {
        if cache.len() >= HISTORY_CACHE_LIMIT {
            cache.clear();
        }
        cache.insert(cache_key, result.clone());
    }
    Ok(result)
}

pub(crate) fn block_version(
    root: &Path,
    path: &str,
    block_id: &str,
    rev: Option<&str>,
) -> Result<PageGitFileContent, String> {
    let locator = BlockLocator::new(block_id, None)?;
    block_version_located(root, path, &locator, rev)
}

pub(crate) fn block_version_at(
    root: &Path,
    path: &str,
    block_id: &str,
    block_path: Option<Vec<usize>>,
    rev: Option<&str>,
) -> Result<PageGitFileContent, String> {
    let locator = BlockLocator::new(block_id, block_path)?;
    block_version_located(root, path, &locator, rev)
}

fn block_version_located(
    root: &Path,
    path: &str,
    locator: &BlockLocator,
    rev: Option<&str>,
) -> Result<PageGitFileContent, String> {
    let _ = relative_page_path(path)?;
    let locator_key = locator.cache_key();
    let cache_key =
        rev.map(|rev| format!("{}\0{}\0{}\0{}", root.display(), path, locator_key, rev));
    if let Some(key) = &cache_key {
        if let Ok(cache) = block_version_cache().lock() {
            if let Some(cached) = cache.get(key) {
                return Ok(cached.clone());
            }
        }
    }
    let content = page_version(root, path, rev)?;
    let result = if !content.exists {
        PageGitFileContent {
            exists: false,
            text: String::new(),
        }
    } else {
        match extract_block_text(path, &content.text, locator) {
            Some(text) => PageGitFileContent { exists: true, text },
            None => PageGitFileContent {
                exists: false,
                text: String::new(),
            },
        }
    };
    if let Some(key) = cache_key {
        if let Ok(mut cache) = block_version_cache().lock() {
            if cache.len() >= VERSION_CACHE_LIMIT {
                cache.clear();
            }
            cache.insert(key, result.clone());
        }
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn git_page_history(
    path: String,
    limit: Option<u32>,
    state: crate::state::GraphContext<'_>,
) -> Result<PageGitHistory, String> {
    let slot = crate::state::slot_for_context(&state)?;
    crate::state::off_ui(move || page_history(&slot.root_key, &path, limit)).await
}

#[tauri::command]
pub(crate) async fn git_page_version(
    path: String,
    rev: Option<String>,
    state: crate::state::GraphContext<'_>,
) -> Result<PageGitFileContent, String> {
    let slot = crate::state::slot_for_context(&state)?;
    crate::state::off_ui(move || page_version(&slot.root_key, &path, rev.as_deref())).await
}

#[tauri::command]
pub(crate) async fn git_block_history(
    path: String,
    block_id: String,
    limit: Option<u32>,
    block_path: Option<Vec<usize>>,
    state: crate::state::GraphContext<'_>,
) -> Result<PageGitHistory, String> {
    let slot = crate::state::slot_for_context(&state)?;
    crate::state::off_ui(move || {
        block_history_at(&slot.root_key, &path, &block_id, block_path, limit)
    })
    .await
}

#[tauri::command]
pub(crate) async fn git_block_version(
    path: String,
    block_id: String,
    rev: Option<String>,
    block_path: Option<Vec<usize>>,
    state: crate::state::GraphContext<'_>,
) -> Result<PageGitFileContent, String> {
    let slot = crate::state::slot_for_context(&state)?;
    crate::state::off_ui(move || {
        block_version_at(&slot.root_key, &path, &block_id, block_path, rev.as_deref())
    })
    .await
}

#[cfg(test)]
#[path = "git_history_tests.rs"]
mod tests;
