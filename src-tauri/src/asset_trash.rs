//! Settings → Files → "Trash all" orphaned media: moves a list of scanned
//! unreferenced assets to the recoverable trash as one background job.
//!
//! Each item still rechecks the latest published asset references under the
//! writer (`tine_graph_features::assets::trash_assets`); small files share one
//! transaction. Progress events carry the operation id and are emitted at most
//! every 50 ms plus the final item. The job stops between items when the
//! window's graph binding is replaced.

use crate::state::{slot_for_context, GraphContext};
use serde::Serialize;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::Emitter;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AssetTrashProgress {
    operation_id: String,
    processed: usize,
    total: usize,
    moved: u64,
    kept: u64,
    failed: u64,
}

/// Totals of [`trash_orphan_assets`]; `processed` is below the submitted count
/// when the job stopped early (binding retired or store closed).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrashOrphanAssetsWire {
    moved: u64,
    kept: u64,
    failed: u64,
    processed: usize,
}

/// Move the named unreferenced assets to the recoverable trash in one
/// background job. A file the published graph references now stays in
/// `assets/` and counts as `kept`; a missing, invalid or failed item counts as
/// `failed` and does not stop the rest. Emits `asset-trash-progress`.
#[tauri::command]
pub(crate) async fn trash_orphan_assets(
    names: Vec<String>,
    operation_id: String,
    state: GraphContext<'_>,
) -> Result<TrashOrphanAssetsWire, String> {
    if operation_id.is_empty() || operation_id.len() > 128 {
        return Err("invalid asset trash operation id".to_owned());
    }
    let slot = slot_for_context(&state)?;
    let window = state.window.clone();
    drop(state);
    tauri::async_runtime::spawn_blocking(move || {
        let mut last = Instant::now() - Duration::from_secs(1);
        let summary = tine_graph_features::assets::trash_assets(
            &slot.store,
            &names,
            &|| slot.background_cancelled.load(Ordering::Acquire),
            &mut |progress| {
                if progress.processed != progress.total
                    && last.elapsed() < Duration::from_millis(50)
                {
                    return;
                }
                last = Instant::now();
                let _ = window.emit(
                    "asset-trash-progress",
                    AssetTrashProgress {
                        operation_id: operation_id.clone(),
                        processed: progress.processed,
                        total: progress.total,
                        moved: progress.moved,
                        kept: progress.kept,
                        failed: progress.failed,
                    },
                );
            },
        );
        TrashOrphanAssetsWire {
            moved: summary.moved,
            kept: summary.kept,
            failed: summary.failed,
            processed: summary.processed,
        }
    })
    .await
    .map_err(|error| error.to_string())
}
