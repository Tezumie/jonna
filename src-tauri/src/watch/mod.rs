//! File watching for explorer refresh. Watches only the directories the frontend asks for
//! (the expanded folders), non-recursively. That keeps watch handles proportional to what is on
//! screen, so a 100k-file repo costs the same as a small one. Events are debounced and sent to the
//! frontend in batches over a Tauri Channel.

use std::collections::{BTreeSet, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::{EventKind, PollWatcher, RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{
    new_debouncer, new_debouncer_opt, DebounceEventResult, Debouncer, RecommendedCache,
};
use serde::Serialize;
use tauri::ipc::Channel;

use crate::error::{Error, Result};

const DEBOUNCE: Duration = Duration::from_millis(150);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchBatch {
    /// Directories whose listing may have changed (parents of changed paths).
    pub dirs: Vec<String>,
    /// Paths that changed (created, modified, removed or renamed).
    pub paths: Vec<String>,
}

/// What the batch handler reads of the watcher (it runs on the watcher's own thread).
#[derive(Default)]
struct Seen {
    /// The folders watched now.
    dirs: HashSet<PathBuf>,
    /// Watched folders that were themselves created, removed or renamed (D485): the watch on
    /// one is on the folder that was there before, and says nothing about a new one of the same
    /// name. `set_dirs` watches them again.
    stale: HashSet<PathBuf>,
}

struct Active {
    debouncer: Debouncer<RecommendedWatcher, RecommendedCache>,
    /// For folders in WSL (D192): change notifications don't cross that file share, so those
    /// folders are polled (every 2 s, only the few that are watched).
    poll: Option<Debouncer<PollWatcher, RecommendedCache>>,
    seen: Arc<Mutex<Seen>>,
    mode: RecursiveMode,
}

impl Active {
    fn dirs(&self) -> HashSet<PathBuf> {
        self.seen.lock().map(|s| s.dirs.clone()).unwrap_or_default()
    }

    fn note(&self, dir: &std::path::Path, watched: bool) {
        if let Ok(mut seen) = self.seen.lock() {
            if watched {
                seen.dirs.insert(dir.to_path_buf());
            } else {
                seen.dirs.remove(dir);
            }
            seen.stale.remove(dir);
        }
    }

    fn watch(&mut self, dir: &std::path::Path) -> bool {
        if crate::wsl::of_dir(dir).is_some() {
            return self
                .poll
                .as_mut()
                .is_some_and(|p| p.watch(dir, self.mode).is_ok());
        }
        self.debouncer.watch(dir, self.mode).is_ok()
    }

    fn unwatch(&mut self, dir: &std::path::Path) {
        if crate::wsl::of_dir(dir).is_some() {
            if let Some(p) = self.poll.as_mut() {
                let _ = p.unwatch(dir);
            }
        } else {
            let _ = self.debouncer.unwatch(dir);
        }
    }
}

/// The batch handler: changed paths and their folders, to the frontend.
fn handler(
    channel: Channel<WatchBatch>,
    seen: Arc<Mutex<Seen>>,
) -> impl FnMut(DebounceEventResult) + Send + 'static {
    move |result: DebounceEventResult| {
        let Ok(events) = result else { return };
        let events: Vec<notify::Event> = events.into_iter().map(|e| e.event).collect();
        if let Some(batch) = batch_of(&events, &seen) {
            // The frontend may have gone away (reload); nothing useful to do on failure.
            let _ = channel.send(batch);
        }
    }
}

/// What a run of events means for the frontend, or None when nothing it shows changed.
fn batch_of(events: &[notify::Event], seen: &Mutex<Seen>) -> Option<WatchBatch> {
    {
        let mut dirs = BTreeSet::new();
        let mut paths = BTreeSet::new();
        for event in events {
            if matches!(event.kind, EventKind::Access(_)) {
                continue;
            }
            // Changes came faster than the system could list them (a render writing its frames,
            // an install): which ones isn't known, so every watched folder is listed again
            // (D485: such a batch used to be dropped, and the Explorer missed the new files).
            if event.need_rescan() {
                if let Ok(seen) = seen.lock() {
                    for dir in &seen.dirs {
                        let dir = dir.to_string_lossy().into_owned();
                        paths.insert(dir.clone());
                        dirs.insert(dir);
                    }
                }
                continue;
            }
            let replaced = matches!(event.kind, EventKind::Create(_) | EventKind::Remove(_))
                || matches!(
                    event.kind,
                    EventKind::Modify(notify::event::ModifyKind::Name(_))
                );
            for path in &event.paths {
                if path.components().any(|c| c.as_os_str() == ".git") {
                    continue;
                }
                if let Some(parent) = path.parent() {
                    dirs.insert(parent.to_string_lossy().into_owned());
                }
                paths.insert(path.to_string_lossy().into_owned());
                if replaced {
                    if let Ok(mut seen) = seen.lock() {
                        if seen.dirs.contains(path) {
                            seen.stale.insert(path.clone());
                            // Its own listing too: what a new folder of that name holds.
                            dirs.insert(path.to_string_lossy().into_owned());
                        }
                    }
                }
            }
        }
        (!paths.is_empty()).then(|| WatchBatch {
            dirs: dirs.into_iter().collect(),
            paths: paths.into_iter().collect(),
        })
    }
}

#[derive(Default)]
pub struct Watcher {
    active: Mutex<Option<Active>>,
    /// Each folder with everything below it (the agent's skills folders, D221), not one level.
    recursive: bool,
    /// Where batches go: also a remote window's folders' (D252: the server watches those and
    /// its batches come here).
    channel: Mutex<Option<Channel<WatchBatch>>>,
}

impl Watcher {
    /// A watcher of folders and everything below them (on Windows one handle per folder, on
    /// the folder itself, so what's inside can still be deleted or renamed).
    pub fn recursive() -> Self {
        Self {
            active: Mutex::new(None),
            recursive: true,
            channel: Mutex::new(None),
        }
    }

    /// Whether it watches folders with everything below them.
    pub fn is_recursive(&self) -> bool {
        self.recursive
    }

    /// The channel batches go to (None before `start`).
    pub fn channel(&self) -> Option<Channel<WatchBatch>> {
        self.channel.lock().ok().and_then(|c| c.clone())
    }

    /// Starts (or restarts) the watcher; batches go to `channel`.
    pub fn start(&self, channel: Channel<WatchBatch>) -> Result<()> {
        if let Ok(mut c) = self.channel.lock() {
            *c = Some(channel.clone());
        }
        let seen = Arc::new(Mutex::new(Seen::default()));
        let debouncer = new_debouncer(DEBOUNCE, None, handler(channel.clone(), seen.clone()))
            .map_err(|e| Error::Watch(e.to_string()))?;
        let poll = new_debouncer_opt::<_, PollWatcher, RecommendedCache>(
            DEBOUNCE,
            None,
            handler(channel, seen.clone()),
            RecommendedCache::new(),
            notify::Config::default().with_poll_interval(Duration::from_secs(2)),
        )
        .ok();
        let mut guard = self.lock()?;
        *guard = Some(Active {
            debouncer,
            poll,
            seen,
            mode: if self.recursive {
                RecursiveMode::Recursive
            } else {
                RecursiveMode::NonRecursive
            },
        });
        Ok(())
    }

    /// Replaces the set of watched directories with `dirs` (already scope-checked).
    pub fn set_dirs(&self, dirs: Vec<PathBuf>) -> Result<()> {
        let mut guard = self.lock()?;
        let active = guard
            .as_mut()
            .ok_or_else(|| Error::Watch("watcher not started".into()))?;
        let wanted: HashSet<PathBuf> = dirs.into_iter().filter(|d| d.is_dir()).collect();
        // A folder replaced by a new one of its name (D485) is let go first, so it's watched
        // again below: the old watch was on the folder that is gone.
        let stale = active
            .seen
            .lock()
            .map(|s| s.stale.clone())
            .unwrap_or_default();
        for old in stale {
            active.unwatch(&old);
            active.note(&old, false);
        }
        let have = active.dirs();
        for gone in have.difference(&wanted).cloned().collect::<Vec<_>>() {
            active.unwatch(&gone);
            active.note(&gone, false);
        }
        for new in wanted
            .difference(&active.dirs())
            .cloned()
            .collect::<Vec<_>>()
        {
            // A folder can vanish between the request and now; skip it rather than fail the batch.
            if active.watch(&new) {
                active.note(&new, true);
            }
        }
        Ok(())
    }

    /// Stops watching `path` and the folders under it; returns them (to watch again if needed).
    /// On Windows a watched folder is an open handle, and a folder with an open handle inside
    /// can't be moved or deleted (D190: deleting an expanded folder said "it is in use").
    pub fn release_under(&self, path: &std::path::Path) -> Vec<PathBuf> {
        let Ok(mut guard) = self.lock() else {
            return Vec::new();
        };
        let Some(active) = guard.as_mut() else {
            return Vec::new();
        };
        let under: Vec<PathBuf> = active
            .dirs()
            .into_iter()
            .filter(|d| d.starts_with(path))
            .collect();
        for d in &under {
            active.unwatch(d);
            active.note(d, false);
        }
        under
    }

    /// Watches folders again that `release_under` let go (the delete didn't happen).
    pub fn rewatch(&self, dirs: Vec<PathBuf>) {
        let Ok(mut guard) = self.lock() else { return };
        let Some(active) = guard.as_mut() else { return };
        for d in dirs {
            if active.watch(&d) {
                active.note(&d, true);
            }
        }
    }

    pub fn stop(&self) -> Result<()> {
        let mut guard = self.lock()?;
        if let Some(active) = guard.take() {
            active.debouncer.stop_nonblocking();
            if let Some(p) = active.poll {
                p.stop_nonblocking();
            }
        }
        Ok(())
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Option<Active>>> {
        self.active
            .lock()
            .map_err(|_| Error::Watch("lock poisoned".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, DataChange, Flag, ModifyKind, RemoveKind};
    use notify::Event;

    fn seen(dirs: &[&str]) -> Mutex<Seen> {
        Mutex::new(Seen {
            dirs: dirs.iter().map(PathBuf::from).collect(),
            stale: HashSet::new(),
        })
    }

    #[test]
    fn a_changed_file_names_its_folder() {
        let s = seen(&["/w", "/w/out"]);
        let events = [
            Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Any)))
                .add_path("/w/out/a.mp4".into()),
            Event::new(EventKind::Access(notify::event::AccessKind::Any))
                .add_path("/w/read.txt".into()),
            Event::new(EventKind::Create(CreateKind::File)).add_path("/w/.git/index".into()),
        ];
        let batch = batch_of(&events, &s).expect("a batch");
        assert_eq!(batch.dirs, ["/w/out"]);
        assert_eq!(batch.paths, ["/w/out/a.mp4"]);
        assert!(s.lock().unwrap().stale.is_empty());
        // Only reads, or only what's inside .git: nothing to say.
        assert!(batch_of(&events[1..], &s).is_none());
    }

    #[test]
    fn changes_too_fast_to_list_refresh_every_watched_folder() {
        let s = seen(&["/w", "/w/out"]);
        let events = [Event::new(EventKind::Other).set_flag(Flag::Rescan)];
        let batch = batch_of(&events, &s).expect("a batch");
        assert_eq!(batch.dirs, ["/w", "/w/out"]);
    }

    #[test]
    fn a_watched_folder_made_again_is_listed_and_marked_to_watch_again() {
        let s = seen(&["/w", "/w/out"]);
        let events = [
            Event::new(EventKind::Remove(RemoveKind::Folder)).add_path("/w/out".into()),
            Event::new(EventKind::Create(CreateKind::Folder)).add_path("/w/out".into()),
        ];
        let batch = batch_of(&events, &s).expect("a batch");
        assert_eq!(batch.dirs, ["/w", "/w/out"]);
        assert!(s.lock().unwrap().stale.contains(&PathBuf::from("/w/out")));
        // A file made in a watched folder marks nothing.
        let s = seen(&["/w"]);
        let made = [Event::new(EventKind::Create(CreateKind::File)).add_path("/w/new.txt".into())];
        assert!(batch_of(&made, &s).is_some());
        assert!(s.lock().unwrap().stale.is_empty());
    }
}
