//! What the IDE keeps on this computer (D499): the sizes of its data folders by part, the
//! packages and build folders in agents' worktrees, and clearing what is safe to clear (those
//! folders, the web view's caches and old logs at the next start). Plain files and folders:
//! nothing here needs a window.
#![cfg_attr(not(feature = "desktop"), allow(dead_code))]

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::error::{Error, Result};

/// The marker a restart leaves for the next start: clear the caches before any window opens.
const CLEAR_MARKER: &str = "clear-cache";
/// How deep a worktree is searched for package and build folders.
const PACKAGE_DEPTH: usize = 4;
/// Folders of a web view's profile that hold only what it can fetch or make again.
const WEB_CACHES: &[&str] = &[
    "Cache",
    "Code Cache",
    "GPUCache",
    "DawnCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "GraphiteDawnCache",
    "GrShaderCache",
    "ShaderCache",
    "CacheStorage",
    "ScriptCache",
];

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Size {
    pub bytes: u64,
    pub files: u64,
}

impl Size {
    fn add(&mut self, other: Size) {
        self.bytes += other.bytes;
        self.files += other.files;
    }
}

/// One part of what is stored, by a stable id the page groups and names (`chats.history`…).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Part {
    pub id: &'static str,
    pub bytes: u64,
    pub files: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeUse {
    pub folder: String,
    /// False when the folder is gone or isn't a linked worktree: nothing is measured or cleared.
    pub worktree: bool,
    /// Its package and build folders together.
    pub bytes: u64,
    /// Those folders, relative to the worktree.
    pub dirs: Vec<String>,
    /// When something at its top level last changed (0 when unknown).
    pub last_used_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// The IDE's data folder (Open folder shows it).
    pub folder: String,
    pub parts: Vec<Part>,
    pub worktrees: Vec<WorktreeUse>,
    /// Saved chats.
    pub chats: u64,
}

/// The size of everything under `path`. Links aren't followed (what they point at isn't ours),
/// and what can't be read counts as nothing.
pub fn size_of(path: &Path) -> Size {
    let mut total = Size::default();
    let Ok(meta) = fs::symlink_metadata(path) else {
        return total;
    };
    if meta.is_file() {
        return Size {
            bytes: meta.len(),
            files: 1,
        };
    }
    if !meta.is_dir() {
        return total;
    }
    let mut stack = vec![path.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                stack.push(entry.path());
            } else if kind.is_file() {
                total.bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
                total.files += 1;
            }
        }
    }
    total
}

/// Which part a top-level entry of the data folder belongs to. `agent` is split by `agent_part`.
fn data_part(name: &str) -> &'static str {
    match name {
        "extensions" | "plugins" => "extensions.installed",
        "extension-storage" | "extension-host" => "extensions.data",
        "acp-agents" | "bin" => "tools.agents",
        "speech" => "tools.speech",
        "history" => "files.history",
        "trash" => "files.trash",
        "logs" => "app.logs",
        "workspaces" => "app.state",
        "sync" => "app.sync",
        _ => "app.other",
    }
}

fn agent_part(name: &str) -> &'static str {
    match name {
        "sessions" => "chats.history",
        "media" | "files" => "chats.media",
        "checkpoints" => "chats.checkpoints",
        "scratch" => "chats.scratch",
        _ => "chats.other",
    }
}

fn names(dir: &Path) -> Vec<(String, PathBuf)> {
    fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path()))
                .collect()
        })
        .unwrap_or_default()
}

/// The cache folders inside a web view's profile folder (not looked into further).
fn web_cache_dirs(root: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        for (name, path) in names(&dir) {
            if !path.is_dir() || fs::symlink_metadata(&path).is_ok_and(|m| m.is_symlink()) {
                continue;
            }
            if WEB_CACHES.contains(&name.as_str()) {
                found.push(path);
            } else if depth < 4 {
                stack.push((path, depth + 1));
            }
        }
    }
    found
}

/// Where the web view keeps its own files outside the data folder: `profile` folders hold
/// sign-ins and page storage beside caches, `caches` hold caches only.
#[derive(Debug, Clone, Default)]
pub struct WebDirs {
    pub profile: Vec<PathBuf>,
    pub caches: Vec<PathBuf>,
}

impl WebDirs {
    /// From the platform's folders for this app: the local data folder (WebView2's profile on
    /// Windows) and the cache folder (a cache only where it is a folder of its own). Folders
    /// that are the data folder itself, or inside it, are already counted.
    pub fn new(data: &Path, local: Option<PathBuf>, cache: Option<PathBuf>) -> Self {
        let outside = |p: &PathBuf| !p.starts_with(data) && !data.starts_with(p);
        let local = local.filter(outside);
        let cache = cache.filter(outside);
        let mut dirs = WebDirs::default();
        match (local, cache) {
            (Some(l), Some(c)) if l == c => dirs.profile.push(l),
            (l, c) => {
                dirs.profile.extend(l);
                dirs.caches.extend(c);
            }
        }
        dirs
    }

    fn cache_folders(&self) -> Vec<PathBuf> {
        let mut all: Vec<PathBuf> = self.caches.clone();
        for p in &self.profile {
            all.extend(web_cache_dirs(p));
        }
        all
    }
}

/// The sizes of the data folder's parts and of the web view's files.
pub fn measure_data(data: &Path, web: &WebDirs) -> (Vec<Part>, u64) {
    let mut totals: Vec<(&'static str, Size)> = Vec::new();
    let mut add = |id: &'static str, size: Size| match totals.iter_mut().find(|(i, _)| *i == id) {
        Some((_, total)) => total.add(size),
        None => totals.push((id, size)),
    };
    let mut chats = 0;
    for (name, path) in names(data) {
        if name == "agent" {
            for (inner, inner_path) in names(&path) {
                if inner == "sessions" {
                    chats = names(&inner_path)
                        .iter()
                        .filter(|(n, _)| n.ends_with(".json") && !n.starts_with("index"))
                        .count() as u64;
                }
                add(agent_part(&inner), size_of(&inner_path));
            }
        } else {
            add(data_part(&name), size_of(&path));
        }
    }
    let mut cache = Size::default();
    for dir in web.cache_folders() {
        cache.add(size_of(&dir));
    }
    let mut profile = Size::default();
    for dir in &web.profile {
        profile.add(size_of(dir));
    }
    // The profile's caches are counted as caches, not twice.
    let in_profile: u64 = web
        .profile
        .iter()
        .flat_map(|p| web_cache_dirs(p))
        .map(|d| size_of(&d).bytes)
        .sum();
    profile.bytes = profile.bytes.saturating_sub(in_profile);
    add("app.webCache", cache);
    add("app.webData", profile);
    let parts = totals
        .into_iter()
        .map(|(id, size)| Part {
            id,
            bytes: size.bytes,
            files: size.files,
        })
        .collect();
    (parts, chats)
}

/// Whether `folder` is a linked git worktree: its `.git` is a file that points at the
/// repository. A repository's own folder (`.git` is a folder) is never one, so clearing can't
/// reach a project the user works in.
pub fn is_linked_worktree(folder: &Path) -> bool {
    let git = folder.join(".git");
    fs::symlink_metadata(&git).is_ok_and(|m| m.is_file())
        && fs::read_to_string(&git).is_ok_and(|text| text.trim_start().starts_with("gitdir:"))
}

/// Whether the folder `name` in `parent` is a package or build folder that its tools make
/// again: installed packages, a build's output, a language's caches. `dist` and `build` are
/// left: people keep files there.
fn is_package_dir(parent: &Path, name: &str, path: &Path) -> bool {
    match name {
        "node_modules" | "__pycache__" | ".next" | ".nuxt" | ".turbo" | ".parcel-cache"
        | ".gradle" | ".pytest_cache" | ".mypy_cache" | ".ruff_cache" => true,
        "target" => parent.join("Cargo.toml").is_file(),
        ".venv" | "venv" => path.join("pyvenv.cfg").is_file(),
        _ => false,
    }
}

/// The package and build folders of a worktree, at most `PACKAGE_DEPTH` folders down.
pub fn package_dirs(folder: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut stack = vec![(folder.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        for (name, path) in names(&dir) {
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if !meta.is_dir() || name == ".git" {
                continue;
            }
            if is_package_dir(&dir, &name, &path) {
                found.push(path);
            } else if depth + 1 < PACKAGE_DEPTH {
                stack.push((path, depth + 1));
            }
        }
    }
    found.sort();
    found
}

fn modified_ms(path: &Path) -> u64 {
    fs::symlink_metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn measure_worktree(folder: &str) -> WorktreeUse {
    let root = Path::new(folder);
    let mut used = WorktreeUse {
        folder: folder.to_string(),
        worktree: is_linked_worktree(root),
        bytes: 0,
        dirs: Vec::new(),
        last_used_ms: 0,
    };
    if !used.worktree {
        return used;
    }
    used.last_used_ms = names(root)
        .iter()
        .map(|(_, p)| modified_ms(p))
        .max()
        .unwrap_or(0)
        .max(modified_ms(root));
    for dir in package_dirs(root) {
        used.bytes += size_of(&dir).bytes;
        used.dirs.push(
            dir.strip_prefix(root)
                .unwrap_or(&dir)
                .to_string_lossy()
                .replace('\\', "/"),
        );
    }
    used
}

pub fn measure(data: &Path, web: &WebDirs, worktrees: &[String]) -> Report {
    let (parts, chats) = measure_data(data, web);
    Report {
        folder: data.to_string_lossy().into_owned(),
        parts,
        worktrees: worktrees.iter().map(|w| measure_worktree(w)).collect(),
        chats,
    }
}

#[derive(Debug, Default, Clone, Copy, Serialize)]
pub struct Cleared {
    pub bytes: u64,
    pub folders: u64,
}

/// Deletes the package and build folders of each linked worktree given. Anything else (a
/// folder that is gone, a repository's own folder) is skipped.
pub fn clear_worktree_packages(folders: &[String]) -> Cleared {
    let mut cleared = Cleared::default();
    for folder in folders {
        let root = Path::new(folder);
        if !is_linked_worktree(root) {
            continue;
        }
        for dir in package_dirs(root) {
            let size = size_of(&dir).bytes;
            if fs::remove_dir_all(&dir).is_ok() {
                cleared.bytes += size;
                cleared.folders += 1;
            }
        }
    }
    cleared
}

/// Leaves the marker: the next start clears the caches before a window opens (the web view
/// holds them open while it runs).
pub fn mark_clear(data: &Path) -> Result<()> {
    fs::write(data.join(CLEAR_MARKER), b"").map_err(Error::from)
}

/// At the start, before this session's log opens: when the last run asked for it, deletes the
/// web view's caches and the logs of earlier sessions. Returns the bytes freed, or None when
/// nothing was asked. What another window still holds open stays.
pub fn clear_marked(data: &Path, web: &WebDirs, logs: &Path) -> Option<u64> {
    let marker = data.join(CLEAR_MARKER);
    if !marker.exists() {
        return None;
    }
    let _ = fs::remove_file(&marker);
    let mut freed = 0;
    for dir in web.cache_folders() {
        let before = size_of(&dir).bytes;
        let _ = fs::remove_dir_all(&dir);
        freed += before.saturating_sub(size_of(&dir).bytes);
    }
    for (_, path) in names(logs) {
        let before = size_of(&path).bytes;
        let gone = if path.is_dir() {
            fs::remove_dir_all(&path).is_ok()
        } else {
            fs::remove_file(&path).is_ok()
        };
        if gone {
            freed += before;
        }
    }
    Some(freed)
}

#[cfg(test)]
mod tests;
