//! ACP agent registry commands (D215, `crate::acp_agents`): the registry file and icons, and
//! downloading, cancelling and removing binary agents.

use tauri::ipc::Channel;
use tauri::State;

use crate::acp_agents::{self, InstallRequest, Installed, OnDisk, Progress};
use crate::error::Result;
use crate::AppState;

/// This machine's platform in the registry's terms (`linux-x86_64`…), if it has one.
#[tauri::command]
pub fn acp_registry_platform() -> Option<String> {
    acp_agents::platform().map(str::to_string)
}

/// The registry file, fetched now (and cached); `url` is honored by test builds only.
#[tauri::command]
pub async fn acp_registry_fetch(state: State<'_, AppState>, url: Option<String>) -> Result<String> {
    acp_agents::fetch_registry(&state.dirs.data, url.as_deref()).await
}

/// The registry file fetched last time.
#[tauri::command]
pub fn acp_registry_cached(state: State<'_, AppState>) -> Option<String> {
    acp_agents::cached_registry(&state.dirs.data)
}

/// An agent's icon as SVG text (cached for a week).
#[tauri::command]
pub async fn acp_registry_icon(
    state: State<'_, AppState>,
    id: String,
    url: String,
) -> Result<Option<String>> {
    acp_agents::fetch_icon(&state.dirs.data, &id, &url).await
}

/// Downloads and unpacks a binary agent, streaming progress to `on_progress`.
#[tauri::command]
pub async fn acp_agent_install(
    state: State<'_, AppState>,
    request: InstallRequest,
    on_progress: Channel<Progress>,
) -> Result<Installed> {
    acp_agents::install(&state.dirs.data, request, move |p| {
        let _ = on_progress.send(p);
    })
    .await
}

/// Stops an install under way.
#[tauri::command]
pub fn acp_agent_cancel(id: String) -> bool {
    acp_agents::cancel(&id)
}

/// Deletes a downloaded agent's folder.
#[tauri::command]
pub async fn acp_agent_remove(state: State<'_, AppState>, id: String) -> Result<bool> {
    let data = state.dirs.data.clone();
    tauri::async_runtime::spawn_blocking(move || acp_agents::remove(&data, &id))
        .await
        .map_err(|e| crate::error::Error::Invalid(e.to_string()))?
}

/// The agents downloaded here.
#[tauri::command]
pub fn acp_agents_on_disk(state: State<'_, AppState>) -> Vec<OnDisk> {
    acp_agents::on_disk(&state.dirs.data)
}

/// Most one `acp_task_output_read` returns: the rest is the next call's.
const TASK_OUTPUT_READ_LIMIT: u64 = 256 * 1024;

/// A piece of a background task's output file.
#[derive(Debug, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskOutputSlice {
    /// The bytes read, as text (what isn't UTF-8 is replaced).
    text: String,
    /// Where the next read starts, in bytes.
    next_offset: u64,
    /// The file's size now, in bytes (0 while there is none).
    size: u64,
}

/// The system's temp directories as they really are (links resolved): the only places an
/// agent's task output is read from. On Unix `/tmp` too, where agents write whatever `TMPDIR`
/// says.
fn temp_roots() -> Vec<std::path::PathBuf> {
    let mut roots = vec![std::env::temp_dir()];
    if cfg!(unix) {
        roots.push(std::path::PathBuf::from("/tmp"));
    }
    roots
        .into_iter()
        .filter_map(|root| root.canonicalize().ok())
        .collect()
}

/// Is `path` named as a task's output is: `…/tasks/<name>.output`?
fn named_as_task_output(path: &std::path::Path) -> bool {
    let name_ok = path
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.len() > ".output".len() && name.ends_with(".output"));
    let parent_ok = path
        .parent()
        .and_then(std::path::Path::file_name)
        .is_some_and(|parent| parent == "tasks");
    name_ok && parent_ok
}

/// The file to read for `path`, or `None` while there is no such file. Refused unless it is an
/// absolute `…/tasks/<name>.output`, as asked for and again once links are resolved, a regular
/// file, and under one of `roots`.
fn task_output_file(
    path: &str,
    roots: &[std::path::PathBuf],
) -> Result<Option<std::path::PathBuf>> {
    let refused = || {
        crate::error::Error::Invalid(format!(
            "not a task's output file in the temp directory: {path}"
        ))
    };
    let asked = std::path::Path::new(path);
    if !asked.is_absolute() || !named_as_task_output(asked) {
        return Err(refused());
    }
    let real = match asked.canonicalize() {
        Ok(real) => real,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    // Checked on the resolved path: a link out of the temp directory, or to a file named
    // otherwise, is refused.
    if !named_as_task_output(&real) || !roots.iter().any(|root| real.starts_with(root)) {
        return Err(refused());
    }
    if !real.metadata()?.is_file() {
        return Err(refused());
    }
    Ok(Some(real))
}

/// How much of `bytes` to take so that it doesn't end inside a UTF-8 character (the rest
/// comes with the next read).
fn whole_chars_len(bytes: &[u8]) -> usize {
    let len = bytes.len();
    for back in 1..=len.min(3) {
        let byte = bytes[len - back];
        if byte & 0xC0 == 0x80 {
            continue; // inside a character: look for its first byte
        }
        let needs = match byte {
            0xF0..=0xFF => 4,
            0xE0..=0xEF => 3,
            0xC0..=0xDF => 2,
            _ => 1,
        };
        return if needs > back { len - back } else { len };
    }
    len
}

fn read_task_output(
    path: &str,
    offset: u64,
    roots: &[std::path::PathBuf],
) -> Result<TaskOutputSlice> {
    use std::io::{Read, Seek, SeekFrom};
    let Some(real) = task_output_file(path, roots)? else {
        return Ok(TaskOutputSlice::default());
    };
    let mut file = match std::fs::File::open(&real) {
        Ok(file) => file,
        // Deleted since it was looked at.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(TaskOutputSlice::default()),
        Err(e) => return Err(e.into()),
    };
    let size = file.metadata()?.len();
    // Past its end (the file was written anew): nothing, and on from its end.
    if offset >= size {
        return Ok(TaskOutputSlice {
            text: String::new(),
            next_offset: size,
            size,
        });
    }
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = Vec::new();
    file.take(TASK_OUTPUT_READ_LIMIT).read_to_end(&mut bytes)?;
    bytes.truncate(whole_chars_len(&bytes));
    Ok(TaskOutputSlice {
        text: String::from_utf8_lossy(&bytes).into_owned(),
        next_offset: offset + bytes.len() as u64,
        size,
    })
}

/// Reads what a background command of an external agent printed (D561): up to 256 KiB of its
/// output file from byte `offset`. The agent writes that file in the system's temp directory,
/// outside the workspace, so this reads only there, and only `…/tasks/<name>.output` (see
/// `task_output_file`). No such file yet is an empty answer.
#[tauri::command]
pub async fn acp_task_output_read(path: String, offset: u64) -> Result<TaskOutputSlice> {
    tauri::async_runtime::spawn_blocking(move || read_task_output(&path, offset, &temp_roots()))
        .await
        .map_err(|e| crate::error::Error::Invalid(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::{read_task_output, task_output_file, temp_roots, whole_chars_len};

    #[test]
    fn a_task_output_is_read_only_from_the_temp_directory() {
        let roots = temp_roots();
        let dir = std::env::temp_dir().join(format!("ide-task-output-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let tasks = dir.join("tasks");
        let _ = std::fs::create_dir_all(&tasks);
        let file = tasks.join("b1.output");
        let _ = std::fs::write(&file, "tick 1\ntick 2\n");
        let path = |p: &std::path::Path| p.to_string_lossy().into_owned();

        assert!(matches!(
            task_output_file(&path(&file), &roots),
            Ok(Some(_))
        ));
        // Not there yet: nothing, not an error.
        assert!(matches!(
            task_output_file(&path(&tasks.join("b2.output")), &roots),
            Ok(None)
        ));
        // Another name, another folder, a folder, a relative path.
        let _ = std::fs::write(tasks.join("b1.log"), "x");
        assert!(task_output_file(&path(&tasks.join("b1.log")), &roots).is_err());
        let _ = std::fs::write(tasks.join(".output"), "x");
        assert!(task_output_file(&path(&tasks.join(".output")), &roots).is_err());
        let _ = std::fs::write(dir.join("b1.output"), "x");
        assert!(task_output_file(&path(&dir.join("b1.output")), &roots).is_err());
        let _ = std::fs::create_dir_all(tasks.join("dir.output"));
        assert!(task_output_file(&path(&tasks.join("dir.output")), &roots).is_err());
        assert!(task_output_file("tasks/b1.output", &roots).is_err());
        // A rightly named file that isn't under the roots given.
        assert!(task_output_file(&path(&file), &[dir.join("elsewhere")]).is_err());
        assert!(task_output_file(&path(&file), &[]).is_err());

        // Read from an offset; past the end and a missing file are empty.
        let all = read_task_output(&path(&file), 0, &roots).unwrap_or_default();
        assert_eq!(all.text, "tick 1\ntick 2\n");
        assert_eq!((all.next_offset, all.size), (14, 14));
        let rest = read_task_output(&path(&file), 7, &roots).unwrap_or_default();
        assert_eq!(rest.text, "tick 2\n");
        let none = read_task_output(&path(&file), 99, &roots).unwrap_or_default();
        assert_eq!(
            (none.text.as_str(), none.next_offset, none.size),
            ("", 14, 14)
        );
        let missing = read_task_output(&path(&tasks.join("b2.output")), 0, &roots);
        assert_eq!(missing.ok(), Some(super::TaskOutputSlice::default()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_read_does_not_end_inside_a_character() {
        assert_eq!(whole_chars_len(b"abc"), 3);
        assert_eq!(whole_chars_len(b""), 0);
        let e_acute = "é".as_bytes(); // 2 bytes
        assert_eq!(whole_chars_len(e_acute), 2);
        assert_eq!(whole_chars_len(&e_acute[..1]), 0);
        let euro = "a€".as_bytes(); // 1 + 3 bytes
        assert_eq!(whole_chars_len(euro), 4);
        assert_eq!(whole_chars_len(&euro[..3]), 1);
        assert_eq!(whole_chars_len(&euro[..2]), 1);
        let face = "😀".as_bytes(); // 4 bytes
        assert_eq!(whole_chars_len(face), 4);
        assert_eq!(whole_chars_len(&face[..3]), 0);
    }
}
