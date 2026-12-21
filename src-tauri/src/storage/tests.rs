use super::*;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("ide-storage-test-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir)
        .map(|_| dir)
        .unwrap_or_else(|e| panic!("{e}"))
}

fn put(path: &Path, bytes: usize) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap_or_else(|e| panic!("{e}"));
    }
    fs::write(path, vec![b'x'; bytes]).unwrap_or_else(|e| panic!("{e}"));
}

fn part(parts: &[Part], id: &str) -> u64 {
    parts.iter().find(|p| p.id == id).map_or(0, |p| p.bytes)
}

#[test]
fn sizes_count_files_in_folders() {
    let dir = temp_dir("size");
    put(&dir.join("a.txt"), 10);
    put(&dir.join("deep/er/b.txt"), 5);
    assert_eq!(
        size_of(&dir),
        Size {
            bytes: 15,
            files: 2
        }
    );
    assert_eq!(size_of(&dir.join("a.txt")).bytes, 10);
    assert_eq!(size_of(&dir.join("missing")), Size::default());
}

#[test]
fn the_data_folder_is_measured_by_part() {
    let root = temp_dir("parts");
    let data = root.join("data");
    put(&data.join("agent/sessions/a.json"), 100);
    put(&data.join("agent/sessions/b.json"), 50);
    put(&data.join("agent/sessions/index.json"), 7);
    put(&data.join("agent/media/a/pic.png"), 30);
    put(&data.join("agent/files/a/doc.txt"), 3);
    put(&data.join("agent/checkpoints/a/1"), 8);
    put(&data.join("agent/usage/log.jsonl"), 2);
    put(&data.join("extensions/x/main.js"), 40);
    put(&data.join("history/h/1"), 9);
    put(&data.join("logs/one.log"), 4);
    put(&data.join("state.json"), 1);
    let local = root.join("local");
    put(&local.join("EBWebView/Default/Cache/data_1"), 60);
    put(&local.join("EBWebView/Default/Local Storage/db"), 11);
    put(&local.join("EBWebView/GrShaderCache/x"), 6);
    let web = WebDirs::new(&data, Some(local.clone()), Some(local));
    let (parts, chats) = measure_data(&data, &web);
    assert_eq!(chats, 2);
    assert_eq!(part(&parts, "chats.history"), 157);
    assert_eq!(part(&parts, "chats.media"), 33);
    assert_eq!(part(&parts, "chats.checkpoints"), 8);
    assert_eq!(part(&parts, "chats.other"), 2);
    assert_eq!(part(&parts, "extensions.installed"), 40);
    assert_eq!(part(&parts, "files.history"), 9);
    assert_eq!(part(&parts, "app.logs"), 4);
    assert_eq!(part(&parts, "app.other"), 1);
    assert_eq!(part(&parts, "app.webCache"), 66);
    assert_eq!(part(&parts, "app.webData"), 11);
}

#[test]
fn web_folders_inside_the_data_folder_are_not_counted_twice() {
    let data = PathBuf::from("/home/me/.local/share/app");
    let web = WebDirs::new(
        &data,
        Some(data.clone()),
        Some(PathBuf::from("/home/me/.cache/app")),
    );
    assert!(web.profile.is_empty());
    assert_eq!(web.caches, vec![PathBuf::from("/home/me/.cache/app")]);
}

#[test]
fn only_a_linked_worktree_has_packages_to_clear() {
    let root = temp_dir("worktree");
    let tree = root.join("tree");
    put(&tree.join(".git"), 0);
    fs::write(tree.join(".git"), "gitdir: /repo/.git/worktrees/tree\n")
        .unwrap_or_else(|e| panic!("{e}"));
    put(&tree.join("node_modules/a/index.js"), 20);
    put(&tree.join("web/node_modules/b/index.js"), 5);
    put(&tree.join("Cargo.toml"), 1);
    put(&tree.join("target/debug/app"), 100);
    put(&tree.join("docs/target/kept.txt"), 9);
    put(&tree.join("dist/made-by-hand.txt"), 9);
    put(&tree.join("venv/notes.txt"), 9);
    put(&tree.join("src/main.rs"), 3);
    let folder = tree.to_string_lossy().into_owned();
    let used = measure_worktree(&folder);
    assert!(used.worktree);
    assert_eq!(used.bytes, 125);
    assert_eq!(
        used.dirs,
        vec!["node_modules", "target", "web/node_modules"]
    );
    assert!(used.last_used_ms > 0);

    // A repository's own folder is never cleared.
    let repo = root.join("repo");
    put(&repo.join(".git/HEAD"), 4);
    put(&repo.join("node_modules/a/index.js"), 20);
    let repo_folder = repo.to_string_lossy().into_owned();
    assert!(!measure_worktree(&repo_folder).worktree);

    let cleared = clear_worktree_packages(&[folder, repo_folder, "/nowhere".to_string()]);
    assert_eq!(cleared.bytes, 125);
    assert_eq!(cleared.folders, 3);
    assert!(!tree.join("node_modules").exists());
    assert!(!tree.join("target").exists());
    assert!(tree.join("docs/target/kept.txt").exists());
    assert!(tree.join("dist/made-by-hand.txt").exists());
    assert!(tree.join("venv/notes.txt").exists());
    assert!(tree.join("src/main.rs").exists());
    assert!(repo.join("node_modules/a/index.js").exists());
}

#[test]
fn caches_are_cleared_only_when_marked() {
    let root = temp_dir("marked");
    let data = root.join("data");
    let logs = data.join("logs");
    put(&logs.join("old.log"), 10);
    put(&logs.join("channels/old/git.log"), 5);
    let local = root.join("local");
    put(&local.join("EBWebView/Default/Cache/data_1"), 60);
    put(&local.join("EBWebView/Default/Local Storage/db"), 11);
    let web = WebDirs::new(&data, Some(local.clone()), None);
    assert_eq!(clear_marked(&data, &web, &logs), None);
    assert!(logs.join("old.log").exists());

    mark_clear(&data).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(clear_marked(&data, &web, &logs), Some(75));
    assert!(!logs.join("old.log").exists());
    assert!(!local.join("EBWebView/Default/Cache").exists());
    assert!(local.join("EBWebView/Default/Local Storage/db").exists());
    // Once: the marker is gone.
    assert_eq!(clear_marked(&data, &web, &logs), None);
}
