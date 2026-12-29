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

use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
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

#[derive(Clone, Debug)]
struct BlockInfo {
    path: Vec<usize>,
    own: String,
    children: Vec<String>,
    ancestors: Vec<String>,
    before: Vec<String>,
    after: Vec<String>,
}

struct BlockSnapshot {
    doc: tine_core::Document,
    context: OnceLock<(Vec<BlockInfo>, HashMap<String, usize>)>,
}

fn block_path_cache_key(path: &[usize]) -> String {
    path.iter()
        .map(usize::to_string)
        .collect::<Vec<_>>()
        .join(".")
}

fn normalize_block_label(text: &str) -> String {
    let mut out = String::new();
    let mut pending_space = false;
    let mut chars = 0usize;
    for ch in text.chars() {
        if chars >= 400 {
            break;
        }
        if ch.is_whitespace() {
            pending_space = true;
            continue;
        }
        if pending_space && !out.is_empty() {
            out.push(' ');
            chars += 1;
            if chars >= 400 {
                break;
            }
        }
        pending_space = false;
        for lower in ch.to_lowercase() {
            out.push(lower);
            chars += 1;
            if chars >= 400 {
                break;
            }
        }
    }
    out
}

fn block_label(block: &DocBlock) -> String {
    let visible = normalize_block_label(block.visible_text());
    if !visible.is_empty() {
        return visible;
    }
    normalize_block_label(block.raw())
}

fn collect_block_infos(
    blocks: &[DocBlock],
    path: &mut Vec<usize>,
    ancestors: &mut Vec<String>,
    infos: &mut Vec<BlockInfo>,
) {
    let labels: Vec<String> = blocks.iter().map(block_label).collect();
    for (index, block) in blocks.iter().enumerate() {
        path.push(index);
        let before = labels[..index].iter().rev().take(2).cloned().collect();
        let after = labels[index + 1..].iter().take(2).cloned().collect();
        let children = block.children.iter().take(8).map(block_label).collect();
        infos.push(BlockInfo {
            path: path.clone(),
            own: labels[index].clone(),
            children,
            ancestors: ancestors.clone(),
            before,
            after,
        });
        ancestors.push(labels[index].clone());
        collect_block_infos(&block.children, path, ancestors, infos);
        ancestors.pop();
        path.pop();
    }
}

impl BlockSnapshot {
    fn parse(path: &str, text: &str) -> Self {
        Self {
            doc: parse_page_document(path, text),
            context: OnceLock::new(),
        }
    }

    fn context(&self) -> &(Vec<BlockInfo>, HashMap<String, usize>) {
        self.context.get_or_init(|| {
            let mut infos = Vec::new();
            collect_block_infos(
                &self.doc.roots,
                &mut Vec::new(),
                &mut Vec::new(),
                &mut infos,
            );
            let info_index = infos
                .iter()
                .enumerate()
                .map(|(index, info)| (block_path_cache_key(&info.path), index))
                .collect();
            (infos, info_index)
        })
    }

    fn info(&self, path: &[usize]) -> Option<&BlockInfo> {
        let (infos, info_index) = self.context();
        info_index
            .get(&block_path_cache_key(path))
            .and_then(|&index| infos.get(index))
    }

    fn infos(&self) -> &[BlockInfo] {
        &self.context().0
    }

    fn serialized(&self, path: &[usize]) -> Option<String> {
        find_block_at_path(&self.doc.roots, path)
            .map(|block| serialize_block_subtree(block, self.doc.org))
    }
}

/// Dice similarity over character bigrams; short labels fall back to exact
/// equality (already handled by the caller before assigning partial credit).
fn text_similarity(a: &str, b: &str) -> f32 {
    if a == b {
        return 1.0;
    }
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let a_chars: Vec<char> = a.chars().take(240).collect();
    let b_chars: Vec<char> = b.chars().take(240).collect();
    if a_chars.len() < 2 || b_chars.len() < 2 {
        return 0.0;
    }
    let mut b_counts: HashMap<(char, char), i32> = HashMap::new();
    for pair in b_chars.windows(2) {
        *b_counts.entry((pair[0], pair[1])).or_insert(0) += 1;
    }
    let mut intersection = 0i32;
    for pair in a_chars.windows(2) {
        if let Some(count) = b_counts.get_mut(&(pair[0], pair[1])) {
            if *count > 0 {
                *count -= 1;
                intersection += 1;
            }
        }
    }
    let total = (a_chars.len().saturating_sub(1) + b_chars.len().saturating_sub(1)) as f32;
    if total <= 0.0 {
        0.0
    } else {
        (2.0 * intersection as f32 / total).min(1.0)
    }
}

fn children_similarity(a: &[String], b: &[String]) -> f32 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    if a == b {
        return 1.0;
    }
    let a_short = a.iter().take(8).collect::<Vec<_>>();
    let b_short = b.iter().take(12).collect::<Vec<_>>();
    let mut used = vec![false; b_short.len()];
    let mut exact = 0usize;
    for label in &a_short {
        if let Some(index) = b_short
            .iter()
            .enumerate()
            .find(|(i, candidate)| !used[*i] && *candidate == label)
            .map(|(i, _)| i)
        {
            used[index] = true;
            exact += 1;
        }
    }
    let multiset = 2.0 * exact as f32 / (a_short.len() + b_short.len()) as f32;
    let paired = a_short.len().min(b_short.len());
    let positional = if paired == 0 {
        0.0
    } else {
        let sum: f32 = a_short
            .iter()
            .zip(b_short.iter())
            .take(paired)
            .map(|(x, y)| text_similarity(x, y))
            .sum();
        sum / paired as f32
    };
    multiset.max(positional)
}

fn neighbor_score(a: &[String], b: &[String]) -> f32 {
    let weights = [2.0f32, 1.0f32];
    let mut score = 0.0;
    for (index, weight) in weights.iter().enumerate() {
        if let (Some(x), Some(y)) = (a.get(index), b.get(index)) {
            if !x.is_empty() && x == y {
                score += weight;
            } else if !x.is_empty() && !y.is_empty() {
                score += text_similarity(x, y) * weight * 0.5;
            }
        }
    }
    score
}

/// Whether the block sits in the same immediate-neighbour slot (same presence
/// on both sides, with any present neighbour unchanged). This is the safety
/// net for a completely rewritten block and rejects neighbouring blocks when
/// the tracked block was actually deleted.
fn immediate_context_exact(src: &BlockInfo, cand: &BlockInfo) -> bool {
    if src.before.is_empty() != cand.before.is_empty()
        || src.after.is_empty() != cand.after.is_empty()
    {
        return false;
    }
    let before_ok = match (src.before.first(), cand.before.first()) {
        (Some(a), Some(b)) => !a.is_empty() && a == b,
        (None, None) => true,
        _ => false,
    };
    let after_ok = match (src.after.first(), cand.after.first()) {
        (Some(a), Some(b)) => !a.is_empty() && a == b,
        (None, None) => true,
        _ => false,
    };
    before_ok && after_ok
}

const BLOCK_MATCH_THRESHOLD: f32 = 4.0;

fn block_match_score(src: &BlockInfo, cand: &BlockInfo) -> f32 {
    // A candidate whose text is exactly one of the target's current siblings
    // is an already-existing neighbour, not a moved/edited copy of the target.
    // Duplicate siblings (same text as the target) stay eligible.
    if !src.own.is_empty()
        && cand.own != src.own
        && src
            .before
            .iter()
            .chain(src.after.iter())
            .any(|label| !label.is_empty() && *label == cand.own)
    {
        return 0.0;
    }
    let own_sim = text_similarity(&src.own, &cand.own);
    let children_sim = children_similarity(&src.children, &cand.children);
    if own_sim < 0.12 && children_sim < 0.5 && !immediate_context_exact(src, cand) {
        return 0.0;
    }
    let mut score = own_sim * 6.0;
    if !src.own.is_empty() && src.own == cand.own {
        score += 1.0;
    }
    if src.ancestors.is_empty() && cand.ancestors.is_empty() {
        score += 2.0;
    } else if !src.ancestors.is_empty() && !cand.ancestors.is_empty() {
        for (distance, weight) in [(0usize, 3.5f32), (1usize, 1.0f32)] {
            let a = src.ancestors.iter().rev().nth(distance);
            let b = cand.ancestors.iter().rev().nth(distance);
            if let (Some(a), Some(b)) = (a, b) {
                if !a.is_empty() && a == b {
                    score += weight;
                } else if !a.is_empty() && !b.is_empty() {
                    score += text_similarity(a, b) * weight * 0.6;
                }
            }
        }
    }
    score += neighbor_score(&src.before, &cand.before);
    score += neighbor_score(&src.after, &cand.after);
    let both_sole = src.before.is_empty()
        && src.after.is_empty()
        && cand.before.is_empty()
        && cand.after.is_empty()
        && src.ancestors.len() == cand.ancestors.len();
    if both_sole {
        if src.ancestors.is_empty() {
            score += 2.0;
        } else if src.ancestors.last() == cand.ancestors.last() {
            score += 1.5;
        }
    }
    score += children_sim * 3.0;
    if src.path.len() == cand.path.len() {
        if let (Some(&a), Some(&b)) = (src.path.last(), cand.path.last()) {
            let difference = a.abs_diff(b) as f32;
            score += 0.25 / (1.0 + difference);
        }
    }
    score.max(0.0)
}

fn align_block_info(source: &BlockInfo, target: &BlockSnapshot) -> Option<Vec<usize>> {
    let mut best_score = 0.0f32;
    let mut best_path = None;
    for candidate in target.infos() {
        let score = block_match_score(source, candidate);
        if score > best_score + 1e-6 {
            best_score = score;
            best_path = Some(candidate.path.clone());
        }
    }
    if best_score >= BLOCK_MATCH_THRESHOLD {
        best_path
    } else {
        None
    }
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
    let document = parse_page_document(path, text);
    let block = locator.find(&document.roots)?;
    Some(serialize_block_subtree(block, document.org))
}

fn parse_page_document(path: &str, text: &str) -> tine_core::Document {
    if path.to_ascii_lowercase().ends_with(".org") {
        tine_core::org::parse_org(text)
    } else {
        tine_core::doc::parse(text)
    }
}

fn serialize_block_subtree(block: &DocBlock, org: bool) -> String {
    let only = tine_core::Document {
        pre_block: None,
        roots: vec![block.clone()],
        org,
    };
    if org {
        tine_core::org::serialize_org(&only)
    } else {
        tine_core::doc::serialize(&only)
    }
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
    match locator {
        BlockLocator::Id(_) => block_history_located(root, path, &locator, limit),
        BlockLocator::Path(block_path) => {
            block_path_history(root, path, &block_path, limit).map(|(history, _)| history)
        }
    }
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
    match locator {
        BlockLocator::Id(_) => block_version_located(root, path, &locator, rev),
        BlockLocator::Path(block_path) => block_version_path(root, path, &block_path, rev),
    }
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

type PathBlockMapping = HashMap<String, Option<Vec<usize>>>;

fn path_lineage_cache() -> &'static Mutex<HashMap<String, PathBlockMapping>> {
    static CACHE: OnceLock<Mutex<HashMap<String, PathBlockMapping>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn worktree_page_text(root: &Path, relative: &Path) -> Result<Option<String>, String> {
    if !worktree_file_exists(root, relative)? {
        return Ok(None);
    }
    let bytes = std::fs::read(root.join(relative)).map_err(|error| error.to_string())?;
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| "page content is not valid UTF-8".to_string())
}

fn worktree_fingerprint(text: Option<&str>) -> String {
    match text {
        Some(text) => {
            let mut hasher = DefaultHasher::new();
            text.hash(&mut hasher);
            format!("{:016x}", hasher.finish())
        }
        None => "missing".to_string(),
    }
}

fn path_lineage_base_key(
    root: &Path,
    path: &str,
    path_key: &str,
    head: Oid,
    fingerprint: &str,
) -> String {
    format!(
        "{}\0{}\0{}\0{}\0{}",
        root.display(),
        path,
        path_key,
        head,
        fingerprint
    )
}

fn load_blob_snapshot(
    repo: &Repository,
    blob: Option<Oid>,
    path: &str,
) -> Result<Option<BlockSnapshot>, String> {
    let Some(oid) = blob else {
        return Ok(None);
    };
    let blob = repo
        .find_blob(oid)
        .map_err(|error| error.message().to_string())?;
    let text = std::str::from_utf8(blob.content())
        .map_err(|_| "page content is not valid UTF-8".to_string())?;
    Ok(Some(BlockSnapshot::parse(path, text)))
}

fn store_path_history_cache(
    history_key: String,
    lineage_key: String,
    history: &PageGitHistory,
    mapping: &PathBlockMapping,
) {
    if let Ok(mut cache) = page_history_cache().lock() {
        if cache.len() >= HISTORY_CACHE_LIMIT {
            cache.clear();
        }
        cache.insert(history_key, history.clone());
    }
    if let Ok(mut cache) = path_lineage_cache().lock() {
        if !cache.contains_key(&lineage_key) && cache.len() >= HISTORY_CACHE_LIMIT {
            cache.clear();
        }
        match cache.get_mut(&lineage_key) {
            Some(existing) => {
                for (rev, path) in mapping {
                    existing.entry(rev.clone()).or_insert_with(|| path.clone());
                }
            }
            None => {
                cache.insert(lineage_key, mapping.clone());
            }
        }
    }
}

struct PathWalkState {
    path: Option<Vec<usize>>,
    info: Option<BlockInfo>,
    snapshot: Option<BlockSnapshot>,
}

/// Resolve an id-less block across page versions by matching the block's own
/// text/subtree against its parent, sibling and child context in each older
/// snapshot. The returned mapping holds `commit rev -> subtree path in that
/// commit` for every history version that is returned to the UI.
fn block_path_history(
    root: &Path,
    path: &str,
    block_path: &[usize],
    limit: Option<u32>,
) -> Result<(PageGitHistory, PathBlockMapping), String> {
    let relative = relative_page_path(path)?;
    let limit = limit
        .map(|value| value as usize)
        .unwrap_or(DEFAULT_LIMIT)
        .clamp(1, MAX_LIMIT);
    let worktree_text = worktree_page_text(root, &relative)?;
    let fingerprint = worktree_fingerprint(worktree_text.as_deref());
    let path_key = block_path_cache_key(block_path);

    let Some((repo, prefix)) = open_graph(root)? else {
        return Ok((
            PageGitHistory {
                available: false,
                reason: Some("not-repository".into()),
                versions: Vec::new(),
                truncated: false,
            },
            PathBlockMapping::new(),
        ));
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

    let history_key = format!(
        "block-path\0{}\0{}\0{}\0{}\0{}\0{}",
        root.display(),
        path,
        path_key,
        head.map(|oid| oid.to_string()).unwrap_or_default(),
        limit,
        fingerprint
    );
    let Some(head) = head else {
        let success = worktree_text
            .as_deref()
            .map(|text| BlockSnapshot::parse(path, text))
            .map(|snapshot| snapshot.serialized(block_path).is_some())
            .unwrap_or(false);
        return Ok((
            PageGitHistory {
                available: true,
                reason: None,
                versions: if success {
                    vec![GitHistoryVersion {
                        rev: None,
                        short_rev: None,
                        time: None,
                        author: None,
                        summary: None,
                        exists: true,
                    }]
                } else {
                    Vec::new()
                },
                truncated: false,
            },
            PathBlockMapping::new(),
        ));
    };
    let lineage_key = path_lineage_base_key(root, path, &path_key, head, &fingerprint);
    if let Ok(cache) = page_history_cache().lock() {
        if let Some(cached) = cache.get(&history_key) {
            if let Ok(lineages) = path_lineage_cache().lock() {
                if let Some(mapping) = lineages.get(&lineage_key) {
                    return Ok((cached.clone(), mapping.clone()));
                }
            }
        }
    }

    let worktree_snapshot = worktree_text
        .as_deref()
        .map(|text| BlockSnapshot::parse(path, text));
    let worktree_has_block = worktree_snapshot
        .as_ref()
        .and_then(|snapshot| snapshot.serialized(block_path))
        .is_some();
    let mut versions = Vec::new();
    if worktree_has_block {
        versions.push(GitHistoryVersion {
            rev: None,
            short_rev: None,
            time: None,
            author: None,
            summary: None,
            exists: true,
        });
    }

    let mut tree_blobs: HashMap<Oid, Option<Oid>> = HashMap::new();
    let head_commit = repo
        .find_commit(head)
        .map_err(|error| error.message().to_string())?;
    let head_blob = cached_commit_blob(&head_commit, &repo_path, &mut tree_blobs)?;
    let head_snapshot = load_blob_snapshot(&repo, head_blob, path)?;

    let mut mapping = PathBlockMapping::new();
    let Some(head_snapshot) = head_snapshot else {
        let history = PageGitHistory {
            available: true,
            reason: None,
            versions,
            truncated: false,
        };
        store_path_history_cache(history_key, lineage_key, &history, &mapping);
        return Ok((history, mapping));
    };
    let (current_path, current_info, current_snapshot) = if worktree_has_block {
        let anchor = worktree_snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.info(block_path))
            .cloned();
        let Some(anchor) = anchor else {
            let history = PageGitHistory {
                available: true,
                reason: None,
                versions,
                truncated: false,
            };
            store_path_history_cache(history_key, lineage_key, &history, &mapping);
            return Ok((history, mapping));
        };
        let Some(head_path) = align_block_info(&anchor, &head_snapshot) else {
            let history = PageGitHistory {
                available: true,
                reason: None,
                versions,
                truncated: false,
            };
            store_path_history_cache(history_key, lineage_key, &history, &mapping);
            return Ok((history, mapping));
        };
        let info = head_snapshot.info(&head_path).cloned().unwrap_or(anchor);
        (Some(head_path), Some(info), Some(head_snapshot))
    } else {
        let info = head_snapshot.info(block_path).cloned();
        match info {
            Some(info) => (Some(block_path.to_vec()), Some(info), Some(head_snapshot)),
            None => {
                let history = PageGitHistory {
                    available: true,
                    reason: None,
                    versions,
                    truncated: false,
                };
                store_path_history_cache(history_key, lineage_key, &history, &mapping);
                return Ok((history, mapping));
            }
        }
    };

    let mut walk = repo
        .revwalk()
        .map_err(|error| error.message().to_string())?;
    walk.push(head)
        .map_err(|error| error.message().to_string())?;
    walk.set_sorting(Sort::TOPOLOGICAL | Sort::TIME)
        .map_err(|error| error.message().to_string())?;
    let mut states: HashMap<Oid, PathWalkState> = HashMap::new();
    states.insert(
        head,
        PathWalkState {
            path: current_path,
            info: current_info,
            snapshot: current_snapshot,
        },
    );

    let mut visited = 0usize;
    let mut touches = 0usize;
    let mut truncated = false;
    for next in walk {
        if visited >= WALK_LIMIT {
            truncated = true;
            break;
        }
        let commit_oid = next.map_err(|error| error.message().to_string())?;
        visited += 1;
        let Some(mut state) = states.remove(&commit_oid) else {
            continue;
        };
        let commit = repo
            .find_commit(commit_oid)
            .map_err(|error| error.message().to_string())?;
        if let (Some(current_path), Some(snapshot)) = (state.path.as_ref(), state.snapshot.as_ref())
        {
            if let Some(info) = snapshot.info(current_path) {
                state.info = Some(info.clone());
            }
        }
        let child_text = match (state.path.as_ref(), state.snapshot.as_ref()) {
            (Some(current_path), Some(snapshot)) => snapshot.serialized(current_path),
            _ => None,
        };
        let blob = cached_commit_blob(&commit, &repo_path, &mut tree_blobs)?;

        let mut parent_blobs = Vec::with_capacity(commit.parent_count());
        for parent_index in 0..commit.parent_count() {
            let parent_oid = commit
                .parent_id(parent_index)
                .map_err(|error| error.message().to_string())?;
            let parent = repo
                .find_commit(parent_oid)
                .map_err(|error| error.message().to_string())?;
            let parent_blob = cached_commit_blob(&parent, &repo_path, &mut tree_blobs)?;
            parent_blobs.push((parent_oid, parent_blob));
        }
        if parent_blobs.len() == 1 && parent_blobs[0].1 == blob {
            states.insert(parent_blobs[0].0, state);
            continue;
        }

        let mut parent0_text: Option<String> = None;
        for (parent_index, (parent_oid, parent_blob)) in parent_blobs.into_iter().enumerate() {
            let parent_snapshot = load_blob_snapshot(&repo, parent_blob, path)?;
            let parent_match = if let Some(current_path) = state.path.as_ref() {
                let same_path_text = parent_snapshot
                    .as_ref()
                    .and_then(|snapshot| snapshot.serialized(current_path));
                if child_text.is_some() && same_path_text == child_text {
                    Some(current_path.clone())
                } else {
                    parent_snapshot.as_ref().and_then(|snapshot| {
                        state
                            .info
                            .as_ref()
                            .and_then(|info| align_block_info(info, snapshot))
                    })
                }
            } else {
                parent_snapshot.as_ref().and_then(|snapshot| {
                    state
                        .info
                        .as_ref()
                        .and_then(|info| align_block_info(info, snapshot))
                })
            };
            let parent_text = match (parent_match.as_ref(), parent_snapshot.as_ref()) {
                (Some(matched), Some(snapshot)) => snapshot.serialized(matched),
                _ => None,
            };
            if parent_index == 0 {
                parent0_text = parent_text;
            }
            let parent_info = match (parent_match.as_ref(), parent_snapshot.as_ref()) {
                (Some(matched), Some(snapshot)) => snapshot
                    .info(matched)
                    .cloned()
                    .or_else(|| state.info.clone()),
                _ => state.info.clone(),
            };
            let parent_state = PathWalkState {
                path: parent_match,
                info: parent_info,
                snapshot: parent_snapshot,
            };
            let should_replace = match states.get(&parent_oid) {
                None => true,
                Some(existing) => existing.path.is_none() && parent_state.path.is_some(),
            };
            if should_replace {
                states.insert(parent_oid, parent_state);
            }
        }

        if child_text != parent0_text {
            if touches >= limit {
                truncated = true;
                break;
            }
            touches += 1;
            let full = commit_oid.to_string();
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
                exists: child_text.is_some(),
            });
            mapping.insert(full, state.path.clone());
        }
    }

    let history = PageGitHistory {
        available: true,
        reason: None,
        versions,
        truncated,
    };
    store_path_history_cache(history_key, lineage_key, &history, &mapping);
    Ok((history, mapping))
}

fn cached_path_lineage(
    root: &Path,
    path: &str,
    block_path: &[usize],
) -> Result<Option<PathBlockMapping>, String> {
    let relative = relative_page_path(path)?;
    let worktree_text = worktree_page_text(root, &relative)?;
    let fingerprint = worktree_fingerprint(worktree_text.as_deref());
    let path_key = block_path_cache_key(block_path);
    let Some((repo, _prefix)) = open_graph(root)? else {
        return Ok(None);
    };
    let head = match repo.head() {
        Ok(head) => Some(
            head.peel_to_commit()
                .map(|commit| commit.id())
                .map_err(|error| error.message().to_string())?,
        ),
        Err(error) if matches!(error.code(), ErrorCode::UnbornBranch | ErrorCode::NotFound) => None,
        Err(error) => return Err(error.message().to_string()),
    };
    let Some(head) = head else {
        return Ok(None);
    };
    let lineage_key = path_lineage_base_key(root, path, &path_key, head, &fingerprint);
    let cached = path_lineage_cache()
        .lock()
        .ok()
        .and_then(|cache| cache.get(&lineage_key).cloned());
    Ok(cached)
}

fn block_version_path(
    root: &Path,
    path: &str,
    block_path: &[usize],
    rev: Option<&str>,
) -> Result<PageGitFileContent, String> {
    let _ = relative_page_path(path)?;
    let locator_key = BlockLocator::Path(block_path.to_vec()).cache_key();
    if let Some(rev) = rev {
        let mapping = match cached_path_lineage(root, path, block_path)? {
            Some(mapping) => mapping,
            None => block_path_history(root, path, block_path, None)?.1,
        };
        let Some(Some(resolved_path)) = mapping.get(rev) else {
            return Ok(PageGitFileContent {
                exists: false,
                text: String::new(),
            });
        };
        let cache_key = format!(
            "lineage\0{}\0{}\0{}\0{}\0{}",
            root.display(),
            path,
            locator_key,
            rev,
            block_path_cache_key(resolved_path)
        );
        if let Ok(cache) = block_version_cache().lock() {
            if let Some(cached) = cache.get(&cache_key) {
                return Ok(cached.clone());
            }
        }
        let content = page_version(root, path, Some(rev))?;
        let result = if !content.exists {
            PageGitFileContent {
                exists: false,
                text: String::new(),
            }
        } else {
            match extract_block_text(
                path,
                &content.text,
                &BlockLocator::Path(resolved_path.clone()),
            ) {
                Some(text) => PageGitFileContent { exists: true, text },
                None => PageGitFileContent {
                    exists: false,
                    text: String::new(),
                },
            }
        };
        if let Ok(mut cache) = block_version_cache().lock() {
            if cache.len() >= VERSION_CACHE_LIMIT {
                cache.clear();
            }
            cache.insert(cache_key, result.clone());
        }
        return Ok(result);
    }

    let content = page_version(root, path, None)?;
    if !content.exists {
        return Ok(PageGitFileContent {
            exists: false,
            text: String::new(),
        });
    }
    match extract_block_text(
        path,
        &content.text,
        &BlockLocator::Path(block_path.to_vec()),
    ) {
        Some(text) => Ok(PageGitFileContent { exists: true, text }),
        None => Ok(PageGitFileContent {
            exists: false,
            text: String::new(),
        }),
    }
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
