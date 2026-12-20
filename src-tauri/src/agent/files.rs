//! Files attached to a chat, kept beside it (D485): a song, a video, a PDF, any file the user
//! dropped or picked for a message. Each gets a copy in `agent/files/<chat>/<id>/<name>` in app
//! data, so the chat can still play, open and hand it over after the original moved or was
//! deleted. The copy keeps the file's own name (players and viewers go by the extension). Kept
//! on this computer only: sync leaves these out.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{Error, Result};
use crate::fs::resolve_under;
use crate::store::{atomic_write, simplify};

/// The biggest file a chat keeps a copy of. A larger one is used from where it is.
#[cfg_attr(not(feature = "desktop"), allow(dead_code))]
pub const MAX_KEEP: u64 = 1 << 30;

/// What a chat kept of one attached file.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Kept {
    /// `<id>/<name>` in the chat's files folder; None when the file was too big to copy.
    pub key: Option<String>,
    /// Where the file is now: the copy, or the original when there is no copy.
    pub path: String,
    pub size: u64,
}

pub fn base(data: &Path) -> PathBuf {
    data.join("agent").join("files")
}

fn chat_dir(data: &Path, chat: &str) -> Result<PathBuf> {
    Ok(base(data).join(super::safe_id(chat)?))
}

/// A file name that is safe in every system's folders, with the name's own extension.
pub fn safe_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let clean: String = last
        .chars()
        .filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') && !c.is_control())
        .collect();
    let clean = clean.trim().trim_end_matches('.').trim();
    if clean.is_empty() || clean == ".." {
        "file".into()
    } else {
        // A name near the systems' limit keeps its end (the extension).
        let chars: Vec<char> = clean.chars().collect();
        if chars.len() > 120 {
            chars[chars.len() - 120..].iter().collect()
        } else {
            clean.into()
        }
    }
}

fn target(data: &Path, chat: &str, id: &str, name: &str) -> Result<(PathBuf, String)> {
    let id = super::safe_id(id)?;
    let name = safe_name(name);
    let dir = chat_dir(data, chat)?.join(id);
    fs::create_dir_all(&dir)?;
    Ok((dir.join(&name), format!("{id}/{name}")))
}

fn shown(path: &Path) -> String {
    simplify(fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()))
        .to_string_lossy()
        .into_owned()
}

/// Copies the file at `source` into the chat. One past `MAX_KEEP` isn't copied: its own path
/// comes back, with no key.
#[cfg_attr(not(feature = "desktop"), allow(dead_code))]
pub fn keep_copy(data: &Path, chat: &str, id: &str, source: &Path) -> Result<Kept> {
    let meta = fs::metadata(source)?;
    if !meta.is_file() {
        return Err(Error::Invalid(format!("{} isn't a file", source.display())));
    }
    if meta.len() > MAX_KEEP {
        // Checked like the rest, so a bad chat id doesn't pass because the file is large.
        chat_dir(data, chat)?;
        super::safe_id(id)?;
        return Ok(Kept {
            key: None,
            path: source.to_string_lossy().into_owned(),
            size: meta.len(),
        });
    }
    let name = source
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (file, key) = target(data, chat, id, &name)?;
    // Through a temporary name: a copy cut short (the disk filled up) never looks whole.
    let part = file.with_extension("part-copy");
    if let Err(e) = fs::copy(source, &part).and_then(|_| fs::rename(&part, &file)) {
        let _ = fs::remove_file(&part);
        return Err(e.into());
    }
    Ok(Kept {
        key: Some(key),
        path: shown(&file),
        size: meta.len(),
    })
}

/// Keeps bytes the page holds (a pasted file) as a file of the chat.
pub fn keep_bytes(data: &Path, chat: &str, id: &str, name: &str, bytes: &[u8]) -> Result<Kept> {
    let (file, key) = target(data, chat, id, name)?;
    atomic_write(&file, bytes)?;
    Ok(Kept {
        key: Some(key),
        path: shown(&file),
        size: bytes.len() as u64,
    })
}

/// The kept file a key names, when it is still there.
pub fn path_of(data: &Path, chat: &str, key: &str) -> Result<Option<PathBuf>> {
    let (id, name) = key
        .split_once('/')
        .ok_or_else(|| Error::Invalid(format!("bad file key: {key}")))?;
    if name != safe_name(name) || name.contains(['/', '\\']) {
        return Err(Error::Invalid(format!("bad file key: {key}")));
    }
    let file = chat_dir(data, chat)?.join(super::safe_id(id)?).join(name);
    Ok(file.is_file().then(|| PathBuf::from(shown(&file))))
}

/// Forgets one kept file (its card was removed before the message was sent).
pub fn forget(data: &Path, chat: &str, id: &str) -> Result<()> {
    let _ = fs::remove_dir_all(chat_dir(data, chat)?.join(super::safe_id(id)?));
    Ok(())
}

/// Removes everything the chat kept (the chat was deleted).
pub fn remove(data: &Path, chat: &str) -> Result<()> {
    let _ = fs::remove_dir_all(chat_dir(data, chat)?);
    Ok(())
}

/// A fork gets its own copies: deleting either chat leaves the other's files.
pub fn copy_all(data: &Path, from: &str, to: &str) -> Result<()> {
    let (from, to) = (chat_dir(data, from)?, chat_dir(data, to)?);
    let Ok(ids) = fs::read_dir(&from) else {
        return Ok(());
    };
    for id in ids.flatten() {
        let Ok(files) = fs::read_dir(id.path()) else {
            continue;
        };
        let dir = to.join(id.file_name());
        fs::create_dir_all(&dir)?;
        for file in files.flatten() {
            if file.path().is_file() {
                fs::copy(file.path(), dir.join(file.file_name()))?;
            }
        }
    }
    Ok(())
}

/// Copies a kept file to `dest`, which must not exist yet.
pub fn copy_out(data: &Path, chat: &str, key: &str, dest: &Path) -> Result<()> {
    let source = path_of(data, chat, key)?
        .ok_or_else(|| Error::Invalid("that file is no longer kept with the chat".into()))?;
    if dest.exists() {
        return Err(Error::Invalid(format!("{} already exists", dest.display())));
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::copy(source, dest)?;
    Ok(())
}

/// `path` (canonical) when it is a file some chat kept: what the window may read, play and open
/// in a viewer. The folders themselves and anything reached through a link out are refused.
pub fn in_chat_files(data: &Path, path: &Path) -> Option<PathBuf> {
    let base = simplify(fs::canonicalize(base(data)).ok()?);
    let text = path.to_string_lossy();
    if !path.is_absolute()
        || (crate::fs::is_unc(&text) && !crate::fs::is_unc(&base.to_string_lossy()))
    {
        return None;
    }
    let resolved = resolve_under(&base, &text).ok()?;
    // `<base>/<chat>/<id>/<name>`: a file, three levels down.
    let depth = resolved.strip_prefix(&base).ok()?.components().count();
    (depth == 3 && resolved.is_file()).then_some(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ide-chat-files-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn keeps_a_copy_that_outlives_the_original() -> Result<()> {
        let d = data("keep");
        let song = d.join("My song.mp3");
        fs::write(&song, b"abc")?;
        let kept = keep_copy(&d, "s1", "up1", &song)?;
        assert_eq!(kept.key.as_deref(), Some("up1/My song.mp3"));
        assert_eq!(kept.size, 3);
        fs::remove_file(&song)?;
        let file = path_of(&d, "s1", "up1/My song.mp3")?.expect("kept");
        assert_eq!(fs::read(&file)?, b"abc");
        assert!(in_chat_files(&d, &file).is_some());
        // A fork has its own copy, and each chat's files go with it.
        copy_all(&d, "s1", "s2")?;
        remove(&d, "s1")?;
        assert!(path_of(&d, "s1", "up1/My song.mp3")?.is_none());
        assert!(path_of(&d, "s2", "up1/My song.mp3")?.is_some());
        forget(&d, "s2", "up1")?;
        assert!(path_of(&d, "s2", "up1/My song.mp3")?.is_none());
        let _ = fs::remove_dir_all(&d);
        Ok(())
    }

    #[test]
    fn keys_and_names_stay_inside_the_chat() -> Result<()> {
        let d = data("names");
        let kept = keep_bytes(&d, "s1", "up2", "..\\..\\evil?.txt", b"x")?;
        assert_eq!(kept.key.as_deref(), Some("up2/evil.txt"));
        assert_eq!(safe_name("  "), "file");
        assert_eq!(safe_name("a/b/c.wav"), "c.wav");
        assert!(path_of(&d, "s1", "up2/../../secrets.json").is_err());
        assert!(path_of(&d, "../x", "up2/evil.txt").is_err());
        assert!(path_of(&d, "s1", "nokey").is_err());
        // Only kept files are in scope: not the folders, not the rest of app data.
        fs::write(d.join("secrets.json"), "{}")?;
        assert!(in_chat_files(&d, &d.join("secrets.json")).is_none());
        assert!(in_chat_files(&d, &base(&d).join("s1")).is_none());
        assert!(in_chat_files(&d, &base(&d).join("s1").join("up2")).is_none());
        // Out and into a file that exists: refused.
        let out = d.join("out").join("evil.txt");
        copy_out(&d, "s1", "up2/evil.txt", &out)?;
        assert_eq!(fs::read(&out)?, b"x");
        assert!(copy_out(&d, "s1", "up2/evil.txt", &out).is_err());
        let _ = fs::remove_dir_all(&d);
        Ok(())
    }
}
