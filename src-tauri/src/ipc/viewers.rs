//! The file viewers' backend calls (D472): `crate::viewers` does the work.
use crate::error::{Error, Result};
use crate::viewers::{archives, database, images};
use crate::AppState;
use std::path::PathBuf;
use tauri::ipc::Response;
use tauri::State;

/// A local file in scope; what's on another computer (a remote window's file) isn't read here.
fn local(state: &AppState, path: &str, what: &str) -> Result<PathBuf> {
    if crate::remote::is_remote_path(path) {
        return Err(crate::ipc::fs::not_in_remote_window(what));
    }
    crate::ipc::settings::resolve_path(state, path)
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| Error::Exec(format!("the viewer's work stopped: {e}")))?
}

/// The files an archive holds (ZIP, tar and its compressed forms, gzip, 7z, RAR).
#[tauri::command]
pub async fn viewer_archive_list(
    state: State<'_, AppState>,
    path: String,
) -> Result<archives::Listing> {
    let path = local(&state, &path, "Listing an archive")?;
    blocking(move || archives::list(&path)).await
}

/// A picture the web view can't draw, as one it can: a 4-byte little-endian length, that many
/// bytes of JSON (`{ width, height, note }`: the picture's own size, and what is shown when it
/// isn't the whole file), then a PNG or JPEG.
#[tauri::command]
pub async fn viewer_image_preview(state: State<'_, AppState>, path: String) -> Result<Response> {
    let path = local(&state, &path, "Decoding this picture")?;
    let preview = blocking(move || images::preview(&path)).await?;
    let head = serde_json::to_vec(&serde_json::json!({
        "width": preview.width,
        "height": preview.height,
        "note": preview.note,
    }))?;
    let mut out = Vec::with_capacity(4 + head.len() + preview.bytes.len());
    out.extend((head.len() as u32).to_le_bytes());
    out.extend(head);
    out.extend(preview.bytes);
    Ok(Response::new(out))
}

/// An SQLite file's tables and views with their columns and row counts; `sqlite: false` when the
/// file isn't one.
#[tauri::command]
pub async fn viewer_sqlite_overview(
    state: State<'_, AppState>,
    path: String,
) -> Result<serde_json::Value> {
    let path = local(&state, &path, "Reading a database")?;
    blocking(move || {
        if !database::is_sqlite(&path) {
            return Ok(serde_json::json!({ "sqlite": false }));
        }
        let mut value = serde_json::to_value(database::overview(&path)?)?;
        value["sqlite"] = serde_json::Value::Bool(true);
        Ok(value)
    })
    .await
}

/// A page of a table's rows.
#[tauri::command]
pub async fn viewer_sqlite_rows(
    state: State<'_, AppState>,
    path: String,
    table: String,
    offset: u64,
    limit: u32,
    order_by: Option<String>,
    descending: Option<bool>,
) -> Result<database::Rows> {
    let path = local(&state, &path, "Reading a database")?;
    blocking(move || {
        database::rows(
            &path,
            &table,
            offset,
            limit,
            order_by.as_deref(),
            descending.unwrap_or(false),
        )
    })
    .await
}

/// One read-only statement against the database.
#[tauri::command]
pub async fn viewer_sqlite_query(
    state: State<'_, AppState>,
    path: String,
    sql: String,
    limit: Option<u32>,
) -> Result<database::Rows> {
    let path = local(&state, &path, "Reading a database")?;
    blocking(move || database::query(&path, &sql, limit.unwrap_or(500))).await
}

/// The address a large audio or video file plays from (the desktop app's own scheme).
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn viewer_media_url(state: State<'_, AppState>, path: String) -> Result<String> {
    let resolved = local(&state, &path, "Playing from disk")?;
    crate::viewers::media::url_for(&resolved.to_string_lossy())
}
