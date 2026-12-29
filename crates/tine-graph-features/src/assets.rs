//! Asset imports, reads, orphan discovery, and recoverable trash. Read/open
//! requests take an `assets/`-relative name, including nested paths, and use
//! Store containment checks; callers need not resolve symlinks or graph paths.
//! Bad names, escaped paths, absent files, and I/O failures are errors. Reads
//! cost O(path components + file bytes); open validation/handoff costs O(path
//! components). Orphan discovery costs O(entries + referenced blocks); writes
//! use transactions. Imports take a plain file name and store it under
//! `assets/<lowercase extension>/` (for example `pdf/report.pdf`), or under
//! `assets/other/` when the name has no usable extension; explicit trash
//! accepts nested assets-relative names.

use std::collections::{HashMap, HashSet};
use std::io::{self, Read};
use std::time::UNIX_EPOCH;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tine_core::model::{AssetInfo, AssetReferrer, TrashStats};
use tine_store::{
    Area, Content, FileId, FileRev, Input, PageHost, PageId, Refusal, StepResult, Store,
    StoreError, TrashIf, TrashKind, TxOutcome, Why,
};

use crate::{is_conflict, retry_on_conflict, store_error, tx_error};

const COMPOUND_EXTS: &[&str] = &[".drawio.svg", ".excalidraw.svg", ".excalidraw.png"];

/// Keep the legacy trash error display path while the store owns its layout.
/// Cost O(error text); the original I/O failure remains visible.
pub fn error_for_user(store: &Store, error: io::Error) -> String {
    error.to_string().replace(
        "logseq/.tine-trash/assets",
        &store.config().asset_trash_location.display().to_string(),
    )
}

/// How a [`trash_asset`] that did not fail ended (GH #623). `Referenced` is a
/// normal outcome, not an error: the published graph still uses the file, so
/// it was kept. Callers match this value, never message text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrashOutcome {
    /// The file moved to the recoverable trash.
    Trashed,
    /// Another page still references the file; it was left in `assets/`.
    Referenced,
}

/// Typed source of the `io::Error` that the store refusal becomes inside the
/// transaction mapping; `trash_asset` turns it into [`TrashOutcome::Referenced`].
#[derive(Debug)]
pub(crate) struct AssetReferenced;
impl std::fmt::Display for AssetReferenced {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("asset is still referenced")
    }
}
impl std::error::Error for AssetReferenced {}

fn split_name(name: &str) -> (&str, &str) {
    let lower = name.to_ascii_lowercase();
    for ext in COMPOUND_EXTS {
        if lower.ends_with(ext) {
            return name.split_at(name.len() - ext.len());
        }
    }
    match name.rfind('.') {
        Some(index) => name.split_at(index),
        None => (name, ""),
    }
}

fn validate_name(name: &str) -> io::Result<()> {
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "bad asset name",
        ))
    } else {
        Ok(())
    }
}

fn validate_read_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('/')
        && !name.contains('\\')
        && !(name.as_bytes().len() >= 2
            && name.as_bytes()[0].is_ascii_alphabetic()
            && name.as_bytes()[1] == b':')
        && !name
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
        && std::path::Path::new(name)
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_)))
}

/// An asset request failed before or during store access.
#[derive(Debug)]
pub enum AssetAccessError {
    BadName,
    Store(StoreError),
    StreamSymlink,
}

fn named_asset(store: &Store, name: &str) -> Result<tine_store::FileId, AssetAccessError> {
    if !validate_read_name(name) {
        return Err(AssetAccessError::BadName);
    }
    store
        .file_id(Area::Assets, name)
        .map_err(AssetAccessError::Store)
}

/// Read one asset into bytes, bounded by the required `max_bytes`. An in-area
/// final symlink may resolve; an escape is refused. Cost O(path components + bytes).
pub fn read_asset(store: &Store, name: &str, max_bytes: u64) -> Result<Vec<u8>, AssetAccessError> {
    let id = named_asset(store, name)?;
    store
        .read(&id, Some(max_bytes))
        .map(|(bytes, _)| bytes)
        .map_err(AssetAccessError::Store)
}

/// Open/validate an asset for range-aware media without reading its bytes.
/// Refuses a final symlink even inside assets. Cost O(path components).
pub fn validate_stream_asset(store: &Store, name: &str) -> Result<(), AssetAccessError> {
    let id = named_asset(store, name)?;
    store
        .open_read(&id)
        .map(|_| ())
        .map_err(|error| match error {
            StoreError::StreamSymlink(_) => AssetAccessError::StreamSymlink,
            other => AssetAccessError::Store(other),
        })
}

/// Return the canonical path of an existing regular asset for an OS opener.
/// An in-area symlink may resolve. Cost O(path components).
pub fn path_for_os_handoff(
    store: &Store,
    name: &str,
) -> Result<std::path::PathBuf, AssetAccessError> {
    let id = named_asset(store, name)?;
    store
        .path_for_os_handoff(&id, true)
        .map_err(AssetAccessError::Store)
}

/// Probe child used to locate the assets root through the Store's containment
/// gate; it need not (and normally does not) exist.
const ASSETS_ROOT_PROBE: &str = ".tine-assets-root-probe";

/// Return the canonical path of an existing asset file OR directory for an OS
/// opener; the empty name is the assets root (GH #367, OG's `[p](./assets/)`).
/// Same name validation and Store containment as `path_for_os_handoff` (the
/// live `assets/` must be the approved root; the resolved target may not
/// escape it through a symlink), which keeps its regular-file gate for edit
/// handoffs. Refuses a name that exists as neither file nor directory
/// (deleted or replaced by sync or an external editor after the click; I-8 row
/// "`tine-store::store` read, scan and handoff"). Cost O(path components).
pub fn path_for_os_open(store: &Store, name: &str) -> Result<std::path::PathBuf, AssetAccessError> {
    let root = name.is_empty();
    let id = named_asset(store, if root { ASSETS_ROOT_PROBE } else { name })?;
    let path = store
        .path_for_os_handoff(&id, false)
        .map_err(AssetAccessError::Store)?;
    let target = if root {
        path.parent()
            .map(std::path::Path::to_path_buf)
            .unwrap_or(path)
    } else {
        path
    };
    if target.is_file() || target.is_dir() {
        Ok(target)
    } else {
        Err(AssetAccessError::Store(StoreError::InvalidTarget(format!(
            "assets/{name}"
        ))))
    }
}

/// A device import failed during filename selection or streaming.
/// Choose and validate an import name from an explicit name or the device
/// source's final component. No path is opened. Cost O(name bytes).
pub fn choose_import_name(
    source_filename: Option<&str>,
    name: Option<&str>,
) -> Result<String, String> {
    let chosen = name
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .or_else(|| source_filename.map(str::to_owned))
        .ok_or_else(|| "bad source filename".to_string())?;
    validate_name(&chosen).map_err(|_| "bad asset name".to_string())?;
    Ok(chosen)
}

/// Summarize all recoverable trash categories. Cost O(trash entries).
pub fn asset_trash_stats(store: &Store) -> Result<TrashStats, StoreError> {
    let mut stats = TrashStats::default();
    for (kind, count, bytes) in store.trash_stats()? {
        match kind {
            TrashKind::Asset => {
                stats.count = count;
                stats.bytes = bytes;
            }
            TrashKind::Page => stats.pages = count,
            TrashKind::Journal => stats.journals = count,
            TrashKind::Conflict => stats.conflicts = count,
            TrashKind::Legacy => stats.other = count,
        }
    }
    Ok(stats)
}

/// Folder under `assets/` for a newly saved file, derived from its final
/// extension (`PDF` → `pdf`, `flow.drawio.svg` → `svg`). Extensionless names
/// and extensions with unsafe characters fall back to `other` so every new
/// asset lives in a type folder and no unsafe directory name is invented.
fn asset_type_folder(name: &str) -> String {
    let (_, ext) = split_name(name);
    let kind = ext.rsplit('.').next().unwrap_or("");
    if kind.is_empty()
        || !kind
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_'))
    {
        return "other".to_owned();
    }
    kind.to_ascii_lowercase()
}

fn create_unique(store: &Store, name: &str, content: Content) -> io::Result<String> {
    validate_name(name)?;
    let (stem, ext) = split_name(name);
    let stem = format!("{}/{stem}", asset_type_folder(name));
    let mut tx = store.transaction(None);
    tx.create_unique(Area::Assets, &stem, ext, content);
    let steps = tx_error(tx.commit())?;
    match &steps[0] {
        StepResult::Written { file, .. } => Ok(file
            .as_str()
            .strip_prefix("assets/")
            .unwrap_or(file.as_str())
            .to_owned()),
        _ => unreachable!("create_unique result"),
    }
}

/// Save bytes under a unique asset name. Cost O(bytes + collision candidates).
pub fn save_asset(store: &Store, name: &str, bytes: &[u8]) -> io::Result<String> {
    create_unique(store, name, Content::Bytes(bytes.to_vec()))
}

/// Import an already opened source stream under a unique name. The caller may
/// pass `u64::MAX` for the v0.6.5 unlimited import. Cost O(source bytes +
/// collision candidates); failures leave no committed asset.
pub fn import_asset(store: &Store, name: &str, source: Content) -> io::Result<String> {
    create_unique(store, name, source)
}

/// Native capture import with a caller-supplied byte cap. Cost O(source bytes +
/// collision candidates); the stream is rewound by the transaction.
pub fn import_asset_file(store: &Store, name: &str, source: Content) -> io::Result<String> {
    create_unique(store, name, source)
}

/// List unreferenced media in `assets/`, including nested media folders. A
/// failed inventory or graph read is an error, including unreadable entries: a
/// partial scan cannot establish absence (disk/permission failure). Hidden
/// entries and `.edn` sidecars are not media. PDF area-image stores live under a
/// folder named for their PDF's sidecar key; files under such a folder stay
/// protected with the sidecar. Includes set-aside duplicate-day page files.
/// Cost O(asset entries + P + B + set-aside file bytes); no writes.
pub fn orphan_assets(store: &Store) -> io::Result<Vec<AssetInfo>> {
    let listing = store.scan_area(Area::Assets, None).map_err(store_error)?;
    if let Some((name, error)) = listing.unreadable.into_iter().next() {
        return Err(io::Error::new(
            error.kind,
            format!("assets/{name}: {}", error.message),
        ));
    }
    let pdf_area_folders: HashSet<String> = listing
        .files
        .iter()
        .filter_map(|entry| {
            tine_core::pdf::sidecar_key(&entry.rel)
                .map(tine_core::asset_refs::live_key)
                .filter(|key| !key.is_empty())
        })
        .collect();
    let referenced = store.referenced_assets()?;
    Ok(listing
        .files
        .into_iter()
        .filter_map(|entry| {
            let name = entry.rel;
            if name.starts_with('.')
                || name.ends_with(".edn")
                || name.split_once('/').is_some_and(|(folder, _)| {
                    pdf_area_folders.contains(&tine_core::asset_refs::live_key(folder))
                })
                || tine_core::asset_refs::is_live(&name, |name| referenced.contains(name))
            {
                return None;
            }
            let meta = entry.meta?;
            Some(AssetInfo {
                name,
                size: meta.len,
                modified: meta
                    .mtime
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs()),
            })
        })
        .collect())
}

/// One file belonging to a content-identical asset group.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DuplicateAssetCopy {
    pub name: String,
    pub size: u64,
    pub modified: Option<u64>,
    /// Whether any published page or set-aside page file still uses it.
    pub referenced: bool,
    /// Openable pages that reference it (set-aside files have no page entry).
    pub referenced_by: Vec<AssetReferrer>,
}

/// A group of two or more `assets/` files with identical bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DuplicateAssetGroup {
    /// SHA-256 of the shared file bytes.
    pub hash: String,
    pub size: u64,
    /// Bytes recoverable by keeping one copy and trashing every redundant one.
    pub wasted_bytes: u64,
    pub copies: Vec<DuplicateAssetCopy>,
}

fn sha256_file(file: &mut impl Read, name: &str, expected_len: u64) -> io::Result<String> {
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 256 * 1024];
    let mut total = 0u64;
    loop {
        let read = file
            .read(&mut buf)
            .map_err(|error| io::Error::new(error.kind(), format!("assets/{name}: {error}")))?;
        if read == 0 {
            break;
        }
        total += read as u64;
        hasher.update(&buf[..read]);
    }
    if total != expected_len {
        return Err(io::Error::other(format!(
            "assets/{name}: file changed while scanning duplicates"
        )));
    }
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    const HEX: &[u8; 16] = b"0123456789abcdef";
    for byte in digest {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    Ok(out)
}

/// Cached SHA-256 of one asset, valid while its size and full-precision mtime
/// stay unchanged. Persisted by the desktop app so repeated duplicate scans do
/// not re-read unchanged large media.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssetHashCacheEntry {
    size: u64,
    mtime_secs: u64,
    mtime_nanos: u32,
    hash: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct AssetHashCacheFile {
    version: u32,
    entries: HashMap<String, AssetHashCacheEntry>,
}

/// Persistent asset-content hash cache keyed by assets-relative name.
#[derive(Debug, Clone, Default)]
pub struct AssetHashCache {
    entries: HashMap<String, AssetHashCacheEntry>,
}

const ASSET_HASH_CACHE_VERSION: u32 = 1;

pub fn decode_asset_hash_cache(bytes: &[u8]) -> Option<AssetHashCache> {
    let file: AssetHashCacheFile = serde_json::from_slice(bytes).ok()?;
    (file.version == ASSET_HASH_CACHE_VERSION).then_some(AssetHashCache { entries: file.entries })
}

pub fn encode_asset_hash_cache(cache: &AssetHashCache) -> Option<Vec<u8>> {
    serde_json::to_vec(&AssetHashCacheFile {
        version: ASSET_HASH_CACHE_VERSION,
        entries: cache.entries.clone(),
    })
    .ok()
}

/// Like [`duplicate_assets`], optionally limiting the result to groups that
/// contain at least one of `names` (bare `assets/`-relative names). Used right
/// after pasting resources: only target-size files are hashed, while returned
/// groups still list every identical copy so a keeper can be chosen safely.
pub fn duplicate_assets_filtered(
    store: &Store,
    names: Option<&[String]>,
) -> io::Result<Vec<DuplicateAssetGroup>> {
    let mut cache = AssetHashCache::default();
    duplicate_assets_filtered_with_cache(store, names, &mut cache).map(|(groups, _)| groups)
}

/// Find content-identical media in `assets/` (SHA-256). Hidden entries,
/// `.edn` sidecars, and PDF area-image folders stay out, like the orphan
/// inventory; empty files are ignored. Copies carry their current reference
/// state and openable referring pages so cleanup can prefer a referenced copy
/// and never offer one. Any failed inventory, graph read, or file open fails
/// the scan instead of returning a partial duplicate list. No writes.
/// Cost O(asset bytes + P + scanned text bytes), or O(metadata + P) when a
/// warm hash cache covers the size-colliding assets.
pub fn duplicate_assets(store: &Store) -> io::Result<Vec<DuplicateAssetGroup>> {
    duplicate_assets_filtered(store, None)
}

/// Cached variant of [`duplicate_assets_filtered`]. Returns the groups and
/// whether the cache gained or refreshed entries. Unchanged files reuse their
/// cached hash and are not opened at all.
pub fn duplicate_assets_filtered_with_cache(
    store: &Store,
    names: Option<&[String]>,
    cache: &mut AssetHashCache,
) -> io::Result<(Vec<DuplicateAssetGroup>, bool)> {
    let targets: Option<HashSet<String>> = names.map(|names| {
        names
            .iter()
            .map(|name| name.trim().trim_start_matches("assets/").to_owned())
            .filter(|name| !name.is_empty())
            .collect()
    });
    if targets.as_ref().is_some_and(HashSet::is_empty) {
        return Ok((Vec::new(), false));
    }
    let listing = store.scan_area(Area::Assets, None).map_err(store_error)?;
    if let Some((name, error)) = listing.unreadable.into_iter().next() {
        return Err(io::Error::new(
            error.kind,
            format!("assets/{name}: {}", error.message),
        ));
    }
    let mut pdf_area_folders: HashSet<String> = HashSet::new();
    let mut target_sizes: Option<HashSet<u64>> = targets.as_ref().map(|_| HashSet::new());
    for entry in &listing.files {
        if let Some(key) = tine_core::pdf::sidecar_key(&entry.rel)
            .map(tine_core::asset_refs::live_key)
            .filter(|key| !key.is_empty())
        {
            pdf_area_folders.insert(key);
        }
        if let (Some(targets), Some(sizes)) = (&targets, target_sizes.as_mut()) {
            if targets.contains(&entry.rel) && !entry.rel.starts_with('.') {
                if let Some(size) = entry.meta.as_ref().map(|meta| meta.len).filter(|size| *size > 0) {
                    sizes.insert(size);
                }
            }
        }
    }
    if target_sizes.as_ref().is_some_and(HashSet::is_empty) {
        return Ok((Vec::new(), false));
    }
    let mut by_size: HashMap<u64, Vec<(String, u64, Option<u64>, Option<(u64, u32)>)>> =
        HashMap::with_capacity(listing.files.len());
    let mut folder_live_matches: HashMap<String, bool> = HashMap::new();
    for entry in listing.files {
        let name = entry.rel;
        let pdf_sidecar_file = if pdf_area_folders.is_empty() {
            false
        } else {
            name.split_once('/')
                .map(|(folder, _)| match folder_live_matches.get(folder).copied() {
                    Some(matches) => matches,
                    None => {
                        let matches = pdf_area_folders
                            .contains(&tine_core::asset_refs::live_key(folder));
                        folder_live_matches.insert(folder.to_string(), matches);
                        matches
                    }
                })
                .unwrap_or(false)
        };
        if name.starts_with('.')
            || name.ends_with(".edn")
            || pdf_sidecar_file
        {
            continue;
        }
        let Some(meta) = entry.meta else { continue };
        if meta.len == 0 || target_sizes.as_ref().is_some_and(|sizes| !sizes.contains(&meta.len)) {
            continue;
        }
        let stamp = meta
            .mtime
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok());
        let modified = stamp.map(|duration| duration.as_secs());
        let stamp = stamp.map(|duration| (duration.as_secs(), duration.subsec_nanos()));
        by_size
            .entry(meta.len)
            .or_default()
            .push((name, meta.len, modified, stamp));
    }
    let candidate_count: usize = by_size
        .values()
        .filter(|files| files.len() >= 2)
        .map(Vec::len)
        .sum();
    let mut by_hash: HashMap<(u64, String), Vec<DuplicateAssetCopy>> =
        HashMap::with_capacity(candidate_count);
    let mut cache_dirty = false;
    for (_, files) in by_size {
        if files.len() < 2 {
            continue;
        }
        for (name, size, modified, stamp) in files {
            let cached = stamp.and_then(|(secs, nanos)| {
                cache
                    .entries
                    .get(&name)
                    .filter(|entry| {
                        entry.size == size
                            && entry.mtime_secs == secs
                            && entry.mtime_nanos == nanos
                    })
                    .map(|entry| entry.hash.clone())
            });
            let hash = match cached {
                Some(hash) => hash,
                None => {
                    let id = store.file_id(Area::Assets, &name).map_err(store_error)?;
                    let (mut file, len) = store.open_read(&id).map_err(store_error)?;
                    if len != size {
                        return Err(io::Error::other(format!(
                            "assets/{name}: file changed while scanning duplicates"
                        )));
                    }
                    let hash = sha256_file(&mut file, &name, size)?;
                    if let Some((mtime_secs, mtime_nanos)) = stamp {
                        cache.entries.insert(
                            name.clone(),
                            AssetHashCacheEntry {
                                size,
                                mtime_secs,
                                mtime_nanos,
                                hash: hash.clone(),
                            },
                        );
                        cache_dirty = true;
                    }
                    hash
                }
            };
            by_hash
                .entry((size, hash))
                .or_default()
                .push(DuplicateAssetCopy {
                    name,
                    size,
                    modified,
                    referenced: false,
                    referenced_by: Vec::new(),
                });
        }
    }
    let mut groups: Vec<DuplicateAssetGroup> = by_hash
        .into_iter()
        .filter_map(|((size, hash), mut copies)| {
            if copies.len() < 2 {
                return None;
            }
            if let Some(targets) = &targets {
                if !copies.iter().any(|copy| targets.contains(&copy.name)) {
                    return None;
                }
            }
            copies.sort_by(|left, right| left.name.cmp(&right.name));
            let wasted_bytes = size.saturating_mul(copies.len().saturating_sub(1) as u64);
            Some(DuplicateAssetGroup {
                hash,
                size,
                wasted_bytes,
                copies,
            })
        })
        .collect();
    // Reference lookup walks every page; only pay for it once a duplicate
    // group survived the size/hash/target filters (most targeted asset checks
    // find no duplicate at all).
    if !groups.is_empty() {
        let referenced = store.referenced_assets()?;
        let referrers = store.asset_referrers()?;
        for group in &mut groups {
            for copy in &mut group.copies {
                let key = tine_core::asset_refs::live_key(&copy.name);
                let lookup = if key.is_empty() { copy.name.clone() } else { key };
                copy.referenced = referenced.contains(&copy.name) || referenced.contains(&lookup);
                copy.referenced_by = referrers.get(&lookup).cloned().unwrap_or_default();
            }
        }
    }
    groups.sort_by(|left, right| {
        right
            .wasted_bytes
            .cmp(&left.wasted_bytes)
            .then_with(|| left.copies[0].name.cmp(&right.copies[0].name))
            .then_with(|| left.hash.cmp(&right.hash))
    });
    Ok((groups, cache_dirty))
}

/// Commit one already-revised trash attempt. `Ok(None)` is a writer conflict
/// that should retry with a fresh revision; `Ok(Some(_))` finished (a still
/// referenced asset is kept, not an error).
fn commit_asset_trash(
    store: &Store,
    id: &FileId,
    rev: FileRev,
) -> io::Result<Option<TrashOutcome>> {
    let mut tx = store.transaction(None);
    tx.trash(id, rev, TrashIf::UnreferencedAsset);
    let outcome = tx.commit();
    if is_conflict(&outcome) {
        return Ok(None);
    }
    match tx_error(outcome) {
        Ok(_) => Ok(Some(TrashOutcome::Trashed)),
        Err(error)
            if error
                .get_ref()
                .is_some_and(|source| source.is::<AssetReferenced>()) =>
        {
            Ok(Some(TrashOutcome::Referenced))
        }
        Err(error) => Err(error),
    }
}

/// Move one asset into recoverable trash, accepting a top-level or nested
/// `assets/`-relative name. Reads its current revision and retries a concurrent
/// external write at most four times. The transaction rechecks the latest
/// published asset references under its writer lock: an asset the graph still
/// references stays put and reports [`TrashOutcome::Referenced`]. Set-aside
/// duplicate-day files also count. Unreadable graph entries refuse trash; an
/// external arrival not yet published can still race. Cost O(P + B + set-aside
/// bytes + file bytes) per attempt; a missing asset reports the v0.6.5 `no such
/// asset` error.
pub fn trash_asset(store: &Store, name: &str) -> io::Result<TrashOutcome> {
    if !validate_read_name(name) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "bad asset name",
        ));
    }
    let id = store.file_id(Area::Assets, name).map_err(store_error)?;
    retry_on_conflict("asset changed repeatedly during trash", || {
        // Stream the revision instead of loading the whole file: a large video
        // only needs its bytes hashed, not held in memory.
        let rev = match store.file_rev(&id) {
            Ok((rev, _)) => rev,
            Err(StoreError::NotFound(_)) => {
                return Err(io::Error::new(io::ErrorKind::NotFound, "no such asset"))
            }
            Err(error) => return Err(store_error(error)),
        };
        commit_asset_trash(store, &id, rev)
    })
}

/// Result of merging content-identical asset copies into one keeper.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeDuplicateAssetsResult {
    /// The copy whose file name stays in `assets/`.
    pub keeper: String,
    /// Pages whose raw text was rewritten (each written through guarded host saves).
    pub rewritten_pages: usize,
    /// Asset references rewritten from a source copy name to `keeper`.
    pub rewritten_links: usize,
    /// Source copies moved to the recoverable trash.
    pub trashed: Vec<String>,
    /// Source copies still referenced after the rewrite, left in `assets/`.
    pub kept: Vec<String>,
    /// Source copies whose trash attempt failed; left in `assets/` to retry.
    pub failed: Vec<String>,
}

fn asset_digest(store: &Store, name: &str) -> io::Result<(u64, String)> {
    let id = store.file_id(Area::Assets, name).map_err(store_error)?;
    let (mut file, len) = store.open_read(&id).map_err(store_error)?;
    let hash = sha256_file(&mut file, name, len)?;
    Ok((len, hash))
}

fn rewrite_page_asset_links(
    store: &Store,
    host: &PageHost,
    page: &PageId,
    sources: &[String],
    keeper: &str,
) -> io::Result<Option<usize>> {
    let mut planned = None;
    crate::retained::operation(
        host,
        Input::Flush,
        std::slice::from_ref(page),
        "rewriting asset links",
        "a page kept changing while rewriting asset links",
        crate::retained::unsaved,
        || {
            planned = None;
            let (bytes, rev) = match store.read(&page.file(), None) {
                Ok(read) => read,
                Err(StoreError::NotFound(_)) => return Ok(None),
                Err(error) => return Err(store_error(error)),
            };
            let text = std::str::from_utf8(&bytes).map_err(|_| {
                io::Error::new(io::ErrorKind::InvalidData, "page is not valid UTF-8")
            })?;
            let (next, links) = tine_core::asset_refs::rewrite_asset_links(text, sources, keeper);
            if links == 0 || next == text {
                return Ok(None);
            }
            let mut tx = store.page_plan(Some(tine_store::EditKind::ReplacePage));
            tx.replace_page_bytes(page, rev, next.into_bytes());
            let op = crate::retained::plan(tx)?;
            planned = Some(links);
            Ok(Some(op))
        },
    )?;
    Ok(planned)
}

/// Merge content-identical copies into `keeper`: rewrite every reference to a
/// source copy in openable pages to `keeper` through guarded host saves (pages
/// are flushed first, raw bytes are preserved except the asset paths), then
/// move each source copy to the recoverable trash. Only copies whose bytes
/// still hash identically to `keeper` are merged. A source still referenced
/// after the rewrite (for example by a set-aside duplicate-day file) stays in
/// `assets/` and is reported in `kept`; a failed trash attempt is reported in
/// `failed`. A page rewrite failure returns an error before any source is
/// trashed; pages already rewritten still point at the existing keeper, so a
/// retry is safe. Cost O(keeper/source bytes + referring pages + file bytes).
pub fn merge_duplicate_assets(
    store: &Store,
    host: &PageHost,
    keeper: &str,
    duplicates: &[String],
) -> io::Result<MergeDuplicateAssetsResult> {
    if !validate_read_name(keeper) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "bad asset name",
        ));
    }
    let mergeable = |name: &str| {
        !name.is_empty()
            && !name.ends_with(".edn")
            && !name.split('/').any(|part| part.starts_with('.'))
    };
    if !mergeable(keeper) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "asset cannot be merged",
        ));
    }
    let mut sources: Vec<String> = Vec::new();
    for name in duplicates {
        if !validate_read_name(name) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "bad asset name",
            ));
        }
        if !mergeable(name) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "asset cannot be merged",
            ));
        }
        if name != keeper && !sources.iter().any(|seen| seen == name) {
            sources.push(name.clone());
        }
    }
    if sources.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "no duplicate assets selected",
        ));
    }
    let keeper_digest = asset_digest(store, keeper)?;
    if keeper_digest.0 == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "empty assets are not merged",
        ));
    }
    for source in &sources {
        let digest = asset_digest(store, source)?;
        if digest.0 == 0 || digest != keeper_digest {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("assets/{source} is no longer identical to assets/{keeper}"),
            ));
        }
    }
    let referrers = store.asset_referrers()?;
    let mut pages: Vec<PageId> = Vec::new();
    let mut seen: HashSet<PageId> = HashSet::new();
    for source in &sources {
        let key = tine_core::asset_refs::live_key(source);
        let lookup = if key.is_empty() {
            source.as_str()
        } else {
            key.as_str()
        };
        if let Some(list) = referrers.get(lookup) {
            for referrer in list {
                if let Some(read) = store
                    .page_named(&referrer.name, referrer.kind)
                    .map_err(store_error)?
                {
                    if seen.insert(read.id.clone()) {
                        pages.push(read.id);
                    }
                }
            }
        }
    }
    let mut result = MergeDuplicateAssetsResult {
        keeper: keeper.to_owned(),
        rewritten_pages: 0,
        rewritten_links: 0,
        trashed: Vec::new(),
        kept: Vec::new(),
        failed: Vec::new(),
    };
    for page in &pages {
        if let Some(links) = rewrite_page_asset_links(store, host, page, &sources, keeper)? {
            result.rewritten_pages += 1;
            result.rewritten_links += links;
        }
    }
    for source in &sources {
        match trash_asset(store, source) {
            Ok(TrashOutcome::Trashed) => result.trashed.push(source.clone()),
            Ok(TrashOutcome::Referenced) => result.kept.push(source.clone()),
            Err(_) => result.failed.push(source.clone()),
        }
    }
    Ok(result)
}

/// Counters after one finished item of [`trash_assets`], for progress events.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BatchTrashProgress {
    /// Items finished so far (moved + kept + failed).
    pub processed: usize,
    /// Items submitted to the run.
    pub total: usize,
    /// Items moved to the recoverable trash.
    pub moved: u64,
    /// Items kept because a page references them now.
    pub kept: u64,
    /// Items that failed (missing, bad name, I/O failure or a stopped transaction).
    pub failed: u64,
}

/// Totals of one [`trash_assets`] run. `processed` is `moved + kept + failed`;
/// it is below the submitted count when the run stopped early (store closed or
/// `should_stop` true) and the rest was left in `assets/`.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct BatchTrashSummary {
    /// Items moved to the recoverable trash.
    pub moved: u64,
    /// Items kept because a page references them now.
    pub kept: u64,
    /// Items that failed; a failure never stops later items.
    pub failed: u64,
    /// Items finished so far.
    pub processed: usize,
}

/// Files per multi-step trash transaction, and the sum of their bytes. Small
/// images share one transaction (one writer lock, one publication, one change
/// event); a larger file travels alone so prior bytes held through commit stay
/// bounded.
const BATCH_MAX_FILES: usize = 16;
const BATCH_MAX_BYTES: u64 = 8 * 1024 * 1024;

struct BatchItem {
    name: String,
    id: FileId,
    rev: FileRev,
}

fn report_progress(
    summary: &BatchTrashSummary,
    total: usize,
    on_progress: &mut dyn FnMut(&BatchTrashProgress),
) {
    on_progress(&BatchTrashProgress {
        processed: summary.processed,
        total,
        moved: summary.moved,
        kept: summary.kept,
        failed: summary.failed,
    });
}

fn finish_item(
    summary: &mut BatchTrashSummary,
    outcome: Result<TrashOutcome, ()>,
    total: usize,
    on_progress: &mut dyn FnMut(&BatchTrashProgress),
) {
    match outcome {
        Ok(TrashOutcome::Trashed) => summary.moved += 1,
        Ok(TrashOutcome::Referenced) => summary.kept += 1,
        Err(()) => summary.failed += 1,
    }
    summary.processed += 1;
    report_progress(summary, total, on_progress);
}

/// Run one prepared batch in a single transaction. Returns false when the job
/// must stop: an incomplete rollback/publication leaves disk state to inspect,
/// so nothing further is attempted.
fn commit_batch(
    store: &Store,
    batch: Vec<BatchItem>,
    total: usize,
    should_stop: &dyn Fn() -> bool,
    summary: &mut BatchTrashSummary,
    on_progress: &mut dyn FnMut(&BatchTrashProgress),
) -> bool {
    if should_stop() || store.is_closed() {
        return false;
    }
    let mut tx = store.transaction(None);
    for item in &batch {
        tx.trash(&item.id, item.rev.clone(), TrashIf::UnreferencedAsset);
    }
    match tx.commit() {
        TxOutcome::Committed { steps, .. } => {
            for step in &steps {
                let outcome = if matches!(step, StepResult::Trashed { .. }) {
                    Ok(TrashOutcome::Trashed)
                } else {
                    Err(())
                };
                finish_item(summary, outcome, total, on_progress);
            }
            true
        }
        TxOutcome::NotCommitted {
            step,
            why,
            rollback,
            ..
        } if matches!(why, Why::Refused(Refusal::AssetReferenced))
            && rollback.undo_failed.is_empty()
            && rollback.kept_external.is_empty()
            && step < batch.len() =>
        {
            // The referenced item stays in assets/; everything before it was
            // rolled back to the source, so retry all the other items.
            finish_item(summary, Ok(TrashOutcome::Referenced), total, on_progress);
            if should_stop() || store.is_closed() {
                return false;
            }
            let rest: Vec<BatchItem> = batch
                .into_iter()
                .enumerate()
                .filter(|(index, _)| *index != step)
                .map(|(_, item)| item)
                .collect();
            rest.is_empty() || commit_batch(store, rest, total, should_stop, summary, on_progress)
        }
        TxOutcome::NotCommitted {
            why: _,
            rollback,
            publication_errors,
            ..
        } if rollback.undo_failed.is_empty()
            && rollback.kept_external.is_empty()
            && publication_errors.is_empty() =>
        {
            // A duplicate/malformed name or an external write raced the batch;
            // the transaction rolled back cleanly. Use the single-asset path,
            // which retries conflicts and reports a newly referenced file.
            for item in batch {
                if should_stop() || store.is_closed() {
                    return false;
                }
                match trash_asset(store, &item.name) {
                    Ok(outcome) => finish_item(summary, Ok(outcome), total, on_progress),
                    Err(_) => finish_item(summary, Err(()), total, on_progress),
                }
            }
            true
        }
        _ => {
            // A failed/incomplete rollback or publication leaves disk state to
            // inspect; stop rather than build on it, and count this batch failed.
            for _ in &batch {
                finish_item(summary, Err(()), total, on_progress);
            }
            false
        }
    }
}

/// Move many named assets into the recoverable trash as one background job.
/// Each item is validated and revised like [`trash_asset`]; small items share
/// one transaction (so one writer lock, one publication and one change event
/// per batch), larger items or raced batches fall back to the single-asset
/// path. A still-referenced asset is kept and reported in `kept`; a missing,
/// bad or failed item does not stop the others. Stops between items when
/// `should_stop` is true or the store closes, leaving the rest in `assets/`.
/// Cost O(file bytes + references) per asset, plus one transaction per batch.
pub fn trash_assets(
    store: &Store,
    names: &[String],
    should_stop: &dyn Fn() -> bool,
    on_progress: &mut dyn FnMut(&BatchTrashProgress),
) -> BatchTrashSummary {
    let total = names.len();
    let mut summary = BatchTrashSummary::default();
    let mut cursor = 0usize;
    'outer: while cursor < total {
        if should_stop() || store.is_closed() {
            break;
        }
        let mut batch: Vec<BatchItem> = Vec::new();
        let mut batch_bytes = 0u64;
        while cursor < total && batch.len() < BATCH_MAX_FILES {
            if should_stop() || store.is_closed() {
                break 'outer;
            }
            let name = &names[cursor];
            if !validate_read_name(name) {
                cursor += 1;
                finish_item(&mut summary, Err(()), total, on_progress);
                continue;
            }
            let id = match store.file_id(Area::Assets, name) {
                Ok(id) => id,
                Err(_) => {
                    cursor += 1;
                    finish_item(&mut summary, Err(()), total, on_progress);
                    continue;
                }
            };
            let (rev, bytes) = match store.file_rev(&id) {
                Ok(pair) => pair,
                Err(StoreError::Closed) => break 'outer,
                Err(_) => {
                    cursor += 1;
                    finish_item(&mut summary, Err(()), total, on_progress);
                    continue;
                }
            };
            if bytes > BATCH_MAX_BYTES {
                if !batch.is_empty() {
                    break;
                }
                cursor += 1;
                // Reuse the revision just streamed instead of hashing a large
                // file twice; a writer conflict falls back to the single-asset
                // path, which re-reads the revision and retries.
                let outcome = match commit_asset_trash(store, &id, rev) {
                    Ok(Some(outcome)) => Ok(outcome),
                    Ok(None) => trash_asset(store, name).map_err(|_| ()),
                    Err(_) => Err(()),
                };
                finish_item(&mut summary, outcome, total, on_progress);
                continue;
            }
            if !batch.is_empty() && batch_bytes + bytes > BATCH_MAX_BYTES {
                break;
            }
            batch.push(BatchItem {
                name: name.clone(),
                id,
                rev,
            });
            batch_bytes += bytes;
            cursor += 1;
        }
        if batch.is_empty() {
            continue;
        }
        if !commit_batch(store, batch, total, should_stop, &mut summary, on_progress) {
            break;
        }
    }
    summary
}

#[cfg(test)]
#[path = "assets_tests.rs"]
mod tests;
