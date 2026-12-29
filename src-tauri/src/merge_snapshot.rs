//! Pre-batch rollback snapshots for merging duplicate pages and assets.
//!
//! A batch merge changes many files through guarded paths (appending blocks,
//! rewriting links, trashing copies). Before the batch starts the frontend asks
//! for one snapshot of every page/journal file plus the assets it may move;
//! if the batch aborts, restoring that snapshot puts the graph back.

use crate::state::{slot_for_context, GraphContext};
use serde::{Deserialize, Serialize};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SnapshotEntry {
    relative: String,
    existed: bool,
}

static SNAPSHOT_COUNTER: AtomicU64 = AtomicU64::new(1);

fn snapshot_root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("merge-snapshots"))
        .map_err(|error| format!("no cache dir: {error}"))
}

fn safe_relative(path: &str) -> Option<PathBuf> {
    if path.is_empty() || path.contains('\\') {
        return None;
    }
    let mut out = PathBuf::new();
    for part in path.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return None;
        }
        out.push(part);
    }
    out.components().all(|c| matches!(c, Component::Normal(_))).then_some(out)
}

fn normalize_asset_name(name: &str) -> Option<String> {
    if name.starts_with('/') || name.contains('\\') {
        return None;
    }
    let parts: Vec<&str> = name.split('/').collect();
    if parts.iter().any(|p| p.is_empty() || *p == "." || *p == "..") {
        return None;
    }
    if parts.first() == Some(&"assets") {
        Some(parts.join("/"))
    } else {
        Some(format!("assets/{name}"))
    }
}

fn collect_files(root: &Path, dir: &str, out: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(root.join(dir)) else {
        return;
    };
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        let relative = format!("{dir}/{name}");
        let path = entry.path();
        if path.is_dir() {
            collect_files(root, &relative, out);
        } else if path.is_file() {
            out.push(relative);
        }
    }
}

/// Snapshot one file. Guarded saves replace files by temp+rename, so a hard
/// link keeps the pre-merge inode intact while avoiding a full copy; fall back
/// to copying across volumes or on filesystems without hard links.
fn snapshot_file(source: &Path, target: &Path) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if std::fs::hard_link(source, target).is_ok() {
        return Ok(());
    }
    std::fs::copy(source, target).map_err(|e| e.to_string())?;
    Ok(())
}

fn copy_atomic(source: &Path, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let temp = dest.with_file_name(format!(
        ".{}.merge-restore-{}",
        dest.file_name().and_then(|n| n.to_str()).unwrap_or("file"),
        std::process::id()
    ));
    let bytes = std::fs::read(source).map_err(|e| format!("{}: {e}", source.display()))?;
    {
        use std::io::Write;
        let mut file = std::fs::File::create(&temp).map_err(|e| e.to_string())?;
        file.write_all(&bytes).map_err(|e| e.to_string())?;
        file.sync_all().ok();
    }
    if let Err(error) = std::fs::rename(&temp, dest) {
        let _ = std::fs::remove_file(dest);
        std::fs::rename(&temp, dest).map_err(|e| format!("{error}; {e}"))?;
    }
    Ok(())
}

/// Snapshot all page/journal files and the listed asset files before a batch
/// merge. Returns the snapshot id to pass to restore or discard.
#[tauri::command]
pub(crate) fn create_merge_snapshot(
    asset_names: Vec<String>,
    app: AppHandle,
    state: GraphContext<'_>,
) -> Result<String, String> {
    let slot = slot_for_context(&state)?;
    let root = slot.root_key.clone();
    let base = snapshot_root(&app)?;
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let id = format!(
        "{}-{}-{}",
        nonce,
        std::process::id(),
        SNAPSHOT_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    let dir = base.join(&id);
    let files_dir = dir.join("files");
    std::fs::create_dir_all(&files_dir).map_err(|e| e.to_string())?;

    let mut relatives = Vec::new();
    collect_files(&root, "pages", &mut relatives);
    collect_files(&root, "journals", &mut relatives);
    for name in asset_names {
        let Some(relative) = normalize_asset_name(&name) else {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(format!("bad asset name: {name}"));
        };
        if !relatives.contains(&relative) {
            relatives.push(relative);
        }
    }
    relatives.sort();
    relatives.dedup();

    let mut entries = Vec::with_capacity(relatives.len());
    for relative in relatives {
        let Some(rel_path) = safe_relative(&relative) else {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(format!("bad snapshot path: {relative}"));
        };
        let source = root.join(&rel_path);
        let existed = source.is_file();
        if existed {
            let target = files_dir.join(&rel_path);
            snapshot_file(&source, &target).map_err(|e| format!("{relative}: {e}"))?;
        }
        entries.push(SnapshotEntry { relative, existed });
    }
    let manifest = serde_json::to_vec(&entries).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("manifest.json"), manifest).map_err(|e| e.to_string())?;
    Ok(id)
}

fn checked_snapshot_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("bad snapshot id".into());
    }
    Ok(snapshot_root(app)?.join(id))
}

/// Put every snapshotted file back and remove page/journal files created after
/// the snapshot was taken, then drop the snapshot.
#[tauri::command]
pub(crate) fn restore_merge_snapshot(
    id: String,
    app: AppHandle,
    state: GraphContext<'_>,
) -> Result<(), String> {
    let slot = slot_for_context(&state)?;
    let root = slot.root_key.clone();
    let dir = checked_snapshot_dir(&app, &id)?;
    let manifest = std::fs::read(dir.join("manifest.json"))
        .map_err(|e| format!("snapshot {id}: {e}"))?;
    let entries: Vec<SnapshotEntry> =
        serde_json::from_slice(&manifest).map_err(|e| format!("snapshot {id}: {e}"))?;
    let files_dir = dir.join("files");
    let mut expected = std::collections::HashSet::new();
    for entry in &entries {
        let Some(relative) = safe_relative(&entry.relative) else {
            return Err(format!("bad snapshot entry: {}", entry.relative));
        };
        let dest = root.join(&relative);
        if entry.existed {
            copy_atomic(&files_dir.join(&relative), &dest)?;
            expected.insert(entry.relative.clone());
        } else if dest.is_file() {
            std::fs::remove_file(&dest).map_err(|e| format!("{}: {e}", entry.relative))?;
        }
    }
    for dir_name in ["pages", "journals"] {
        let mut current = Vec::new();
        collect_files(&root, dir_name, &mut current);
        for relative in current {
            if !expected.contains(&relative) {
                let _ = std::fs::remove_file(root.join(&relative));
            }
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
    Ok(())
}

/// Drop a snapshot after a batch commits, or when a restore is no longer wanted.
#[tauri::command]
pub(crate) fn discard_merge_snapshot(id: String, app: AppHandle) -> Result<(), String> {
    let dir = checked_snapshot_dir(&app, &id)?;
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}