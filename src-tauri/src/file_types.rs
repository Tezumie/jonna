//! The program as an editor Windows knows (D471): in a file's "Open with" list, in Settings →
//! Default apps, and as "Open with …" in Explorer's menu for files and folders. As VS Code's user
//! installer does, for the current user only (`HKCU\Software\Classes`), with a ProgID per file
//! type (`<Name>.md`) so each has its icon. Never the default by itself: Windows keeps that choice
//! (`UserChoice`) to the user, and this writes nothing there.
//!
//! Written by the installer (`--register-file-types`, `windows/installer-hooks.nsh`) and at start
//! when this version or place hasn't yet (the .msi, a moved copy). Once per version: an entry
//! someone removed by hand stays gone until the next update. The uninstaller runs
//! `--unregister-file-types`, which takes out every key written here and the link scheme's.
//! macOS and Linux declare file types in their bundles.

/// Icon (`filetypes/<icon>.ico` beside the program), what Explorer calls the type, extensions.
#[cfg_attr(not(windows), allow(dead_code))]
const TYPES: &[(&str, &str, &[&str])] = &[
    ("md", "Markdown", &["md", "markdown", "mdx"]),
    (
        "txt",
        "Text",
        &["txt", "text", "log", "rst", "adoc", "srt", "diff", "patch"],
    ),
    ("json", "JSON", &["json", "jsonc", "json5", "jsonl"]),
    ("js", "JavaScript", &["js", "mjs", "cjs"]),
    ("ts", "TypeScript", &["ts", "mts", "cts"]),
    ("jsx", "React", &["jsx", "tsx"]),
    ("py", "Python", &["py", "pyi", "pyw"]),
    ("rs", "Rust", &["rs"]),
    ("html", "HTML", &["html", "htm", "vue", "svelte", "astro"]),
    ("css", "Style Sheet", &["css", "scss", "sass", "less"]),
    (
        "config",
        "Configuration",
        &[
            "toml",
            "yaml",
            "yml",
            "ini",
            "cfg",
            "conf",
            "properties",
            "env",
            "lock",
            "editorconfig",
            "gitignore",
            "gitattributes",
            "npmrc",
        ],
    ),
    (
        "xml",
        "XML",
        &["xml", "xsd", "xsl", "svg", "plist", "csproj"],
    ),
    (
        "sh",
        "Script",
        &[
            "sh", "bash", "zsh", "fish", "ps1", "psm1", "psd1", "bat", "cmd",
        ],
    ),
    ("csv", "Data", &["csv", "tsv"]),
    ("sql", "SQL", &["sql"]),
    (
        "code",
        "Source",
        &[
            "c",
            "h",
            "cc",
            "cpp",
            "cxx",
            "hpp",
            "hh",
            "cs",
            "java",
            "kt",
            "kts",
            "go",
            "rb",
            "php",
            "swift",
            "dart",
            "lua",
            "pl",
            "r",
            "scala",
            "ex",
            "exs",
            "erl",
            "hs",
            "clj",
            "zig",
            "nim",
            "vb",
            "fs",
            "m",
            "mm",
            "gradle",
            "groovy",
            "tf",
            "proto",
            "graphql",
            "gql",
            "glsl",
            "wgsl",
            "hlsl",
            "cmake",
            "dockerfile",
            "ipynb",
        ],
    ),
    ("code", "Workspace", &["code-workspace"]),
];

/// `--register-file-types` / `--unregister-file-types` (the installer's): done, the exit code.
pub fn command() -> Option<i32> {
    let arg = std::env::args().nth(1)?;
    let done = match arg.as_str() {
        "--register-file-types" => register(true),
        "--unregister-file-types" => unregister(),
        _ => return None,
    };
    Some(match done {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("{e}");
            1
        }
    })
}

#[cfg(not(all(windows, feature = "desktop")))]
pub fn register(_always: bool) -> Result<(), String> {
    Ok(())
}
#[cfg(not(all(windows, feature = "desktop")))]
fn unregister() -> Result<(), String> {
    Ok(())
}

#[cfg(all(windows, feature = "desktop"))]
pub use registry::register;
#[cfg(all(windows, feature = "desktop"))]
use registry::unregister;

#[cfg(all(windows, feature = "desktop"))]
pub(crate) mod registry {
    use std::path::{Path, PathBuf};

    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, WIN32_ERROR};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteKeyValueW, RegDeleteKeyW, RegDeleteTreeW,
        RegGetValueW, RegOpenKeyExW, RegQueryInfoKeyW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_READ, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ, RRF_RT_REG_SZ,
    };
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};

    use super::TYPES;
    use crate::url_scheme;

    const CLASSES: &str = "Software\\Classes";
    const REGISTERED: &str = "Software\\RegisteredApplications";
    /// Where Explorer's menu entries hang: files, folders, and the space inside a folder.
    const MENUS: &[(&str, &str)] = &[
        ("*", "%1"),
        ("Directory", "%V"),
        ("Directory\\Background", "%V"),
    ];

    /// The names the keys are made of.
    pub(super) struct App {
        pub exe: PathBuf,
        pub name: String,
        /// `name` as a ProgID's first part and a menu verb: letters and digits only.
        pub id: String,
        /// Everything is written under these classes (a test's own key instead of the real ones).
        pub classes: String,
        pub registered: String,
    }

    impl App {
        fn current() -> Result<App, String> {
            let name = url_scheme::product_name();
            Ok(App {
                exe: std::env::current_exe().map_err(|e| e.to_string())?,
                id: name.chars().filter(char::is_ascii_alphanumeric).collect(),
                name,
                classes: CLASSES.into(),
                registered: REGISTERED.into(),
            })
        }

        /// `Applications\<exe>`: what "Open with" lists, and where the rest of ours is kept.
        fn application(&self) -> String {
            let file = self.exe.file_name().unwrap_or_default().to_string_lossy();
            format!("{}\\Applications\\{file}", self.classes)
        }

        fn command(&self, arg: &str) -> String {
            format!("\"{}\" \"{arg}\"", self.exe.display())
        }

        /// The type's icon beside the program, else the program's own.
        fn icon(&self, icon: &str) -> String {
            let file = self
                .exe
                .parent()
                .unwrap_or(Path::new(""))
                .join("filetypes")
                .join(format!("{icon}.ico"));
            if file.is_file() {
                format!("\"{}\"", file.display())
            } else {
                format!("\"{}\",0", self.exe.display())
            }
        }

        fn stamp(&self) -> String {
            format!("{} {}", env!("CARGO_PKG_VERSION"), self.exe.display())
        }

        pub fn write(&self) -> Result<(), String> {
            let app = self.application();
            set(&app, Some("FriendlyAppName"), &self.name)?;
            set(&format!("{app}\\DefaultIcon"), None, &self.icon(""))?;
            set(
                &format!("{app}\\shell\\open"),
                Some("FriendlyAppName"),
                &self.name,
            )?;
            set(
                &format!("{app}\\shell\\open\\command"),
                None,
                &self.command("%1"),
            )?;
            let capabilities = format!("{app}\\Capabilities");
            set(&capabilities, Some("ApplicationName"), &self.name)?;
            set(
                &capabilities,
                Some("ApplicationDescription"),
                "A code editor with an agent: edit, run and debug any project.",
            )?;
            set(
                &capabilities,
                Some("ApplicationIcon"),
                &format!("{},0", self.exe.display()),
            )?;
            for (icon, kind, extensions) in TYPES {
                for ext in *extensions {
                    let id = format!("{}.{ext}", self.id);
                    let progid = format!("{}\\{id}", self.classes);
                    set(&progid, None, &format!("{kind} File"))?;
                    set(&format!("{progid}\\DefaultIcon"), None, &self.icon(icon))?;
                    set(
                        &format!("{progid}\\shell\\open\\command"),
                        None,
                        &self.command("%1"),
                    )?;
                    set(
                        &format!("{}\\.{ext}\\OpenWithProgids", self.classes),
                        Some(&id),
                        "",
                    )?;
                    set(
                        &format!("{app}\\SupportedTypes"),
                        Some(&format!(".{ext}")),
                        "",
                    )?;
                    set(
                        &format!("{capabilities}\\FileAssociations"),
                        Some(&format!(".{ext}")),
                        &id,
                    )?;
                }
            }
            for (place, arg) in MENUS {
                let verb = format!("{}\\{place}\\shell\\{}", self.classes, self.id);
                set(&verb, None, &format!("Open with {}", self.name))?;
                set(&verb, Some("Icon"), &self.icon(""))?;
                set(&format!("{verb}\\command"), None, &self.command(arg))?;
            }
            set(&self.registered, Some(&self.name), &capabilities)?;
            // Last: a run cut short is done again at the next start.
            set(&app, Some("Registered"), &self.stamp())
        }

        /// Whether the entries are there for this version, at this place.
        pub fn written(&self) -> bool {
            get(&self.application(), Some("Registered")).as_deref() == Some(&self.stamp())
        }

        /// Whether the entries belong to another copy of the program (installed elsewhere).
        fn anothers(&self) -> bool {
            get(
                &format!("{}\\shell\\open\\command", self.application()),
                None,
            )
            .is_some_and(|c| !c.eq_ignore_ascii_case(&self.command("%1")))
        }

        pub fn remove(&self) -> Result<(), String> {
            let _ = delete_value(&self.registered, &self.name);
            for (place, _) in MENUS {
                delete_tree(&format!("{}\\{place}\\shell\\{}", self.classes, self.id))?;
                delete_empty(&self.classes, &format!("{place}\\shell"));
            }
            for ext in TYPES.iter().flat_map(|(_, _, e)| *e) {
                let id = format!("{}.{ext}", self.id);
                delete_tree(&format!("{}\\{id}", self.classes))?;
                let _ = delete_value(&format!("{}\\.{ext}\\OpenWithProgids", self.classes), &id);
                // The extension's own keys only when nothing else is in them.
                delete_empty(&self.classes, &format!(".{ext}\\OpenWithProgids"));
            }
            delete_tree(&self.application())?;
            delete_empty(&self.classes, "Applications");
            Ok(())
        }
    }

    pub fn register(always: bool) -> Result<(), String> {
        let app = App::current()?;
        if !always && app.written() {
            return Ok(());
        }
        app.write()?;
        tell_explorer();
        Ok(())
    }

    pub fn unregister() -> Result<(), String> {
        let app = App::current()?;
        if app.anothers() {
            return Ok(());
        }
        app.remove()?;
        url_scheme::unregister()?;
        tell_explorer();
        Ok(())
    }

    fn tell_explorer() {
        // SAFETY: a plain notification; no items are passed.
        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
    }

    fn ok(code: WIN32_ERROR) -> Result<(), String> {
        code.ok().map_err(|e| e.to_string())
    }

    /// As `ok`; what isn't there counts as removed.
    fn gone(code: WIN32_ERROR) -> Result<(), String> {
        if code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND {
            return Ok(());
        }
        ok(code)
    }

    /// Writes a value (`None`: the key's default) under HKCU, making the key.
    pub(crate) fn set(path: &str, name: Option<&str>, value: &str) -> Result<(), String> {
        let data: Vec<u8> = value
            .encode_utf16()
            .chain(std::iter::once(0))
            .flat_map(u16::to_le_bytes)
            .collect();
        let name = name.map(HSTRING::from);
        let mut key = HKEY::default();
        // SAFETY: plain registry calls with owned UTF-16 strings that outlive each call; the key
        // opened here is closed before returning.
        unsafe {
            ok(RegCreateKeyExW(
                HKEY_CURRENT_USER,
                &HSTRING::from(path),
                None,
                None,
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE | KEY_READ,
                None,
                &mut key,
                None,
            ))?;
            let result = RegSetValueExW(
                key,
                name.as_ref().map_or(PCWSTR::null(), |n| PCWSTR(n.as_ptr())),
                None,
                REG_SZ,
                Some(&data),
            );
            let _ = RegCloseKey(key);
            ok(result)
        }
    }

    /// A string value under HKCU (`None`: the key's default), if it's there.
    pub(crate) fn get(path: &str, name: Option<&str>) -> Option<String> {
        let name = name.map(HSTRING::from);
        let mut buf = [0u16; 2048];
        let mut size = (buf.len() * 2) as u32;
        // SAFETY: the buffer and its size in bytes are ours and outlive the call.
        let read = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                &HSTRING::from(path),
                name.as_ref().map_or(PCWSTR::null(), |n| PCWSTR(n.as_ptr())),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr().cast()),
                Some(&mut size),
            )
        };
        read.is_ok().then(|| {
            let len = (size as usize / 2).saturating_sub(1).min(buf.len());
            String::from_utf16_lossy(&buf[..len])
        })
    }

    pub(crate) fn delete_tree(path: &str) -> Result<(), String> {
        // SAFETY: a plain call with an owned string.
        gone(unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, &HSTRING::from(path)) })
    }

    fn delete_value(path: &str, name: &str) -> Result<(), String> {
        // SAFETY: a plain call with owned strings.
        gone(unsafe {
            RegDeleteKeyValueW(
                HKEY_CURRENT_USER,
                &HSTRING::from(path),
                &HSTRING::from(name),
            )
        })
    }

    /// Deletes `path` under `base` while it holds nothing, then the keys above it, up to `base`.
    fn delete_empty(base: &str, path: &str) {
        let mut path = path;
        loop {
            let full = HSTRING::from(format!("{base}\\{path}"));
            let mut key = HKEY::default();
            let (mut keys, mut values) = (0u32, 0u32);
            // SAFETY: the key opened here is closed before it may be deleted.
            let empty = unsafe {
                RegOpenKeyExW(HKEY_CURRENT_USER, &full, None, KEY_READ, &mut key).is_ok() && {
                    let read = RegQueryInfoKeyW(
                        key,
                        None,
                        None,
                        None,
                        Some(&mut keys),
                        None,
                        None,
                        Some(&mut values),
                        None,
                        None,
                        None,
                        None,
                    );
                    let _ = RegCloseKey(key);
                    read.is_ok() && keys == 0 && values == 0
                }
            };
            // SAFETY: a plain call; RegDeleteKeyW refuses a key with subkeys.
            if !empty || unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, &full) }.is_err() {
                return;
            }
            match path.rsplit_once('\\') {
                Some((parent, _)) => path = parent,
                None => return,
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn what_is_written_is_all_removed_and_nothing_else() {
            let base = format!("Software\\ide-test-{}", std::process::id());
            let app = App {
                exe: PathBuf::from("C:\\Program Files\\Acme IDE\\Acme.exe"),
                name: "Acme IDE".into(),
                id: "AcmeIDE".into(),
                classes: format!("{base}\\Classes"),
                registered: format!("{base}\\Registered"),
            };
            // Another program's, in keys this shares.
            let theirs = format!("{}\\.md\\OpenWithProgids", app.classes);
            set(&theirs, Some("Other.md"), "").unwrap();
            assert!(!app.written());
            app.write().unwrap();
            assert!(app.written());
            assert_eq!(
                get(
                    &format!("{}\\AcmeIDE.rs\\shell\\open\\command", app.classes),
                    None
                )
                .as_deref(),
                Some("\"C:\\Program Files\\Acme IDE\\Acme.exe\" \"%1\"")
            );
            let capabilities = get(&app.registered, Some("Acme IDE")).unwrap();
            assert_eq!(
                get(&format!("{capabilities}\\FileAssociations"), Some(".md")).as_deref(),
                Some("AcmeIDE.md")
            );
            app.remove().unwrap();
            assert!(get(&theirs, Some("AcmeIDE.md")).is_none());
            assert!(get(&theirs, Some("Other.md")).is_some());
            delete_value(&theirs, "Other.md").unwrap();
            delete_empty(&app.classes, ".md\\OpenWithProgids");
            // Nothing is left under either, so both go as empty keys, and the one above them.
            for key in ["Classes", "Registered"] {
                delete_empty(
                    "Software",
                    &format!("ide-test-{}\\{key}", std::process::id()),
                );
            }
            let left = exists(&base);
            let _ = delete_tree(&base);
            assert!(!left);
        }

        fn exists(path: &str) -> bool {
            let mut key = HKEY::default();
            // SAFETY: closed right after it is opened.
            unsafe {
                let open = RegOpenKeyExW(
                    HKEY_CURRENT_USER,
                    &HSTRING::from(path),
                    None,
                    KEY_READ,
                    &mut key,
                );
                let _ = RegCloseKey(key);
                open.is_ok()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::TYPES;

    #[test]
    fn each_extension_is_listed_once_in_lower_case() {
        let mut all: Vec<&str> = TYPES
            .iter()
            .flat_map(|(_, _, e)| e.iter().copied())
            .collect();
        assert!(all
            .iter()
            .all(|e| !e.starts_with('.') && e.to_lowercase() == **e));
        let n = all.len();
        all.sort_unstable();
        all.dedup();
        assert_eq!(all.len(), n);
    }
}
