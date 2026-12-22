//! Storage (D499): what the IDE keeps on this computer, and clearing what is safe to clear.

use tauri::{Manager, State};

use crate::error::{Error, Result};
use crate::storage::{self, Cleared, Report, WebDirs};
use crate::AppState;

/// The web view's own folders for this app, outside the data folder.
pub fn web_dirs(app: &tauri::AppHandle, data: &std::path::Path) -> WebDirs {
    let paths = app.path();
    WebDirs::new(
        data,
        // This run's own web view folder when it has one (D522).
        crate::store::webview_dir().or_else(|| paths.app_local_data_dir().ok()),
        paths.app_cache_dir().ok(),
    )
}

/// The sizes of the data folder's parts, of the web view's files, and of the package and build
/// folders in the worktrees given (agents' worktrees the window knows).
#[tauri::command]
pub async fn storage_measure(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    worktrees: Vec<String>,
) -> Result<Report> {
    let data = state.dirs.data.clone();
    let web = web_dirs(&app, &data);
    tauri::async_runtime::spawn_blocking(move || storage::measure(&data, &web, &worktrees))
        .await
        .map_err(|e| Error::Invalid(e.to_string()))
}

/// Deletes the package and build folders of the linked worktrees given (a repository's own
/// folder is skipped). Returns what was freed.
#[tauri::command]
pub async fn storage_clear_worktrees(folders: Vec<String>) -> Result<Cleared> {
    tauri::async_runtime::spawn_blocking(move || storage::clear_worktree_packages(&folders))
        .await
        .map_err(|e| Error::Invalid(e.to_string()))
}

/// Marks the web view's caches and old logs to be cleared at the next start and, with
/// `restart`, restarts now. Test runs only leave the mark; returns whether the app restarts.
#[tauri::command]
pub async fn storage_clear_cache(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    restart: bool,
) -> Result<bool> {
    storage::mark_clear(&state.dirs.data)?;
    if !restart || state.cli.test_script.is_some() {
        return Ok(false);
    }
    state
        .session
        .log
        .write("info", "app", "Restarting to clear caches.");
    app.restart();
}
