//! Markdown import commands: a folder, one skipped folder entry, and one file.
//! Split out of `commands.rs` to keep that file under the size ratchet.

use crate::state::{slot_for_context, GraphContext};
use tauri::Emitter;
use tine_graph_features::import_markdown::ImportTrimOptions;

#[tauri::command]
pub(crate) async fn import_markdown_folder(
    path: String,
    template_blocks: Option<Vec<tine_core::model::BlockDto>>,
    trim: Option<ImportTrimOptions>,
    app: tauri::AppHandle,
    state: GraphContext<'_>,
) -> Result<tine_graph_features::import_markdown::ImportMarkdownResult, String> {
    let slot = slot_for_context(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let host_slot = slot.host_slot()?;
        let host = host_slot.running()?;
        tine_graph_features::import_markdown::import_markdown_folder_with_progress(
            &slot.store,
            host,
            &slot.root_key,
            std::path::Path::new(&path),
            template_blocks.as_deref(),
            trim.unwrap_or_default(),
            &mut |progress| {
                let _ = app.emit("import-markdown-progress", progress);
            },
        )
        .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn import_markdown_folder_entry(
    source_root: String,
    relative: String,
    page_name: String,
    template_blocks: Option<Vec<tine_core::model::BlockDto>>,
    trim: Option<ImportTrimOptions>,
    state: GraphContext<'_>,
) -> Result<tine_graph_features::import_markdown::ImportMarkdownResult, String> {
    let slot = slot_for_context(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let host_slot = slot.host_slot()?;
        let host = host_slot.running()?;
        tine_graph_features::import_markdown::import_markdown_folder_entry(
            &slot.store,
            host,
            &slot.root_key,
            std::path::Path::new(&source_root),
            &relative,
            &page_name,
            template_blocks.as_deref(),
            trim.unwrap_or_default(),
        )
        .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn import_markdown_file(
    path: String,
    page_name: Option<String>,
    template_blocks: Option<Vec<tine_core::model::BlockDto>>,
    trim: Option<ImportTrimOptions>,
    app: tauri::AppHandle,
    state: GraphContext<'_>,
) -> Result<tine_graph_features::import_markdown::ImportMarkdownResult, String> {
    let slot = slot_for_context(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let host_slot = slot.host_slot()?;
        let host = host_slot.running()?;
        tine_graph_features::import_markdown::import_markdown_file_as_with_progress(
            &slot.store,
            host,
            &slot.root_key,
            std::path::Path::new(&path),
            page_name.as_deref(),
            template_blocks.as_deref(),
            trim.unwrap_or_default(),
            &mut |progress| {
                let _ = app.emit("import-markdown-progress", progress);
            },
        )
        .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}
