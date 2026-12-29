//! Markdown import commands: a folder, one skipped folder entry, and one file.
//! Split out of `commands.rs` to keep that file under the size ratchet.

use crate::state::{slot_for_context, GraphContext};
use std::sync::atomic::Ordering;
use tauri::Emitter;
use tine_graph_features::import_markdown::{ImportTrimOptions, MarkdownImportOptions};

#[tauri::command]
pub(crate) async fn cancel_markdown_import(state: GraphContext<'_>) -> Result<(), String> {
    let slot = slot_for_context(&state)?;
    slot.import_cancelled.store(true, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
pub(crate) async fn import_markdown_folder(
    path: String,
    template_blocks: Option<Vec<tine_core::model::BlockDto>>,
    trim: Option<ImportTrimOptions>,
    auto_number: Option<bool>,
    app: tauri::AppHandle,
    state: GraphContext<'_>,
) -> Result<tine_graph_features::import_markdown::ImportMarkdownResult, String> {
    let slot = slot_for_context(&state)?;
    let options = MarkdownImportOptions {
        auto_number: auto_number.unwrap_or(false),
    };
    tauri::async_runtime::spawn_blocking(move || {
        slot.import_cancelled.store(false, Ordering::Relaxed);
        let host_slot = slot.host_slot()?;
        let host = host_slot.running()?;
        tine_graph_features::import_markdown::import_markdown_folder_with_progress_options_cancellable(
            &slot.store,
            host,
            &slot.root_key,
            std::path::Path::new(&path),
            template_blocks.as_deref(),
            trim.unwrap_or_default(),
            options,
            &mut |progress| {
                let _ = app.emit("import-markdown-progress", progress);
            },
            Some(&slot.import_cancelled),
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
    auto_number: Option<bool>,
    state: GraphContext<'_>,
) -> Result<tine_graph_features::import_markdown::ImportMarkdownResult, String> {
    let slot = slot_for_context(&state)?;
    let options = MarkdownImportOptions {
        auto_number: auto_number.unwrap_or(false),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let host_slot = slot.host_slot()?;
        let host = host_slot.running()?;
        tine_graph_features::import_markdown::import_markdown_folder_entry_options(
            &slot.store,
            host,
            &slot.root_key,
            std::path::Path::new(&source_root),
            &relative,
            &page_name,
            template_blocks.as_deref(),
            trim.unwrap_or_default(),
            options,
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
    auto_number: Option<bool>,
    app: tauri::AppHandle,
    state: GraphContext<'_>,
) -> Result<tine_graph_features::import_markdown::ImportMarkdownResult, String> {
    let slot = slot_for_context(&state)?;
    let options = MarkdownImportOptions {
        auto_number: auto_number.unwrap_or(false),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let host_slot = slot.host_slot()?;
        let host = host_slot.running()?;
        tine_graph_features::import_markdown::import_markdown_file_as_with_progress_options(
            &slot.store,
            host,
            &slot.root_key,
            std::path::Path::new(&path),
            page_name.as_deref(),
            template_blocks.as_deref(),
            trim.unwrap_or_default(),
            options,
            &mut |progress| {
                let _ = app.emit("import-markdown-progress", progress);
            },
        )
        .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}
