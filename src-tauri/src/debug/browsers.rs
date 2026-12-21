//! Where Chrome or Edge is installed, for launching one to debug a page (D143's browser
//! launcher). The page can't look: fs access is scoped to the workspace and the app's folders, so
//! checking `C:\Program Files\…` from there always said "not found". Only these fixed names are
//! looked up, so this answers nothing about other paths on the machine.

use std::path::{Path, PathBuf};

/// The browser's executable, or None. `kind`: "chrome" or "edge" (Chromium counts as Chrome
/// where Chrome isn't installed, as VS Code's js-debug does on Linux).
pub fn find(kind: &str) -> Option<PathBuf> {
    if kind.eq_ignore_ascii_case("brave") {
        return brave_candidates()
            .into_iter()
            .find(|p| p.is_file())
            .or_else(|| {
                ["brave", "brave-browser"]
                    .iter()
                    .find_map(|n| crate::exec::format::find_program(n))
                    .filter(|p| is_exe(p))
            });
    }
    let edge = kind.eq_ignore_ascii_case("edge");
    candidates(edge)
        .into_iter()
        .find(|p| p.is_file())
        .or_else(|| registered(edge))
        .or_else(|| on_path(edge))
}

#[cfg(windows)]
fn candidates(edge: bool) -> Vec<PathBuf> {
    // Per-machine installs in either Program Files (64-bit Chrome lives in the first, Edge in
    // the x86 one), per-user installs under LOCALAPPDATA.
    let rel: &[&str] = if edge {
        &["Microsoft", "Edge", "Application", "msedge.exe"]
    } else {
        &["Google", "Chrome", "Application", "chrome.exe"]
    };
    let mut roots: Vec<PathBuf> = [
        "ProgramFiles",
        "ProgramW6432",
        "ProgramFiles(x86)",
        "LOCALAPPDATA",
    ]
    .iter()
    .filter_map(std::env::var_os)
    .map(PathBuf::from)
    .collect();
    roots.extend(["C:\\Program Files", "C:\\Program Files (x86)"].map(PathBuf::from));
    let mut out: Vec<PathBuf> = Vec::new();
    for root in roots {
        let p = rel.iter().fold(root, |p, part| p.join(part));
        if !out.contains(&p) {
            out.push(p);
        }
    }
    out
}

#[cfg(target_os = "macos")]
fn candidates(edge: bool) -> Vec<PathBuf> {
    let apps: &[&str] = if edge {
        &["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
    } else {
        &[
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
    };
    let mut out: Vec<PathBuf> = apps.iter().map(PathBuf::from).collect();
    if let Some(home) = std::env::var_os("HOME") {
        let home = PathBuf::from(home);
        out.extend(apps.iter().map(|a| home.join(a.trim_start_matches('/'))));
    }
    out
}

#[cfg(not(any(windows, target_os = "macos")))]
fn candidates(edge: bool) -> Vec<PathBuf> {
    let paths: &[&str] = if edge {
        &[
            "/usr/bin/microsoft-edge",
            "/usr/bin/microsoft-edge-stable",
            "/opt/microsoft/msedge/msedge",
        ]
    } else {
        &[
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/opt/google/chrome/chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/snap/bin/chromium",
        ]
    };
    paths.iter().map(PathBuf::from).collect()
}

/// Windows' "App Paths" registration (what `start chrome` uses), per user then per machine.
#[cfg(windows)]
fn registered(edge: bool) -> Option<PathBuf> {
    use windows::core::HSTRING;
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
    };
    let exe = if edge { "msedge.exe" } else { "chrome.exe" };
    let key = HSTRING::from(format!(
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\{exe}"
    ));
    for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let mut buf = [0u16; 1024];
        let mut size = u32::try_from(std::mem::size_of_val(&buf)).unwrap_or(0);
        // SAFETY: the buffer and its byte size are passed together; the default value is read.
        let status = unsafe {
            RegGetValueW(
                hive,
                &key,
                windows::core::PCWSTR::null(),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr().cast()),
                Some(&mut size),
            )
        };
        if status.is_err() {
            continue;
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let text = String::from_utf16_lossy(&buf[..len]);
        let path = PathBuf::from(text.trim().trim_matches('"'));
        if is_exe(&path) {
            return Some(path);
        }
    }
    None
}

#[cfg(not(windows))]
fn registered(_edge: bool) -> Option<PathBuf> {
    None
}

fn on_path(edge: bool) -> Option<PathBuf> {
    let names: &[&str] = if edge {
        &["msedge", "microsoft-edge", "microsoft-edge-stable"]
    } else {
        &[
            "chrome",
            "google-chrome",
            "google-chrome-stable",
            "chromium",
            "chromium-browser",
        ]
    };
    names
        .iter()
        .find_map(|n| crate::exec::format::find_program(n))
        .filter(|p| is_exe(p))
}

fn env_dirs(names: &[&str]) -> Vec<PathBuf> {
    names
        .iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from)
        .collect()
}

fn brave_candidates() -> Vec<PathBuf> {
    if cfg!(windows) {
        let mut roots = env_dirs(&[
            "ProgramFiles",
            "ProgramW6432",
            "ProgramFiles(x86)",
            "LOCALAPPDATA",
        ]);
        roots.extend(["C:\\Program Files", "C:\\Program Files (x86)"].map(PathBuf::from));
        roots
            .into_iter()
            .map(|r| {
                r.join("BraveSoftware")
                    .join("Brave-Browser")
                    .join("Application")
                    .join("brave.exe")
            })
            .collect()
    } else if cfg!(target_os = "macos") {
        vec![PathBuf::from(
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        )]
    } else {
        [
            "/usr/bin/brave-browser",
            "/usr/bin/brave",
            "/snap/bin/brave",
        ]
        .iter()
        .map(PathBuf::from)
        .collect()
    }
}

/// Where the browser keeps its everyday profile ("chrome", "edge" or "brave"): the folder its
/// `DevToolsActivePort` file is written to while remote debugging is on.
fn profile_dirs(kind: &str) -> Vec<PathBuf> {
    let kind = kind.to_ascii_lowercase();
    if cfg!(windows) {
        let rel: &[&str] = match kind.as_str() {
            "edge" => &["Microsoft", "Edge", "User Data"],
            "brave" => &["BraveSoftware", "Brave-Browser", "User Data"],
            _ => &["Google", "Chrome", "User Data"],
        };
        env_dirs(&["LOCALAPPDATA"])
            .into_iter()
            .map(|r| rel.iter().fold(r, |p, part| p.join(part)))
            .collect()
    } else if cfg!(target_os = "macos") {
        let rel: &[&str] = match kind.as_str() {
            "edge" => &["Microsoft Edge"],
            "brave" => &["BraveSoftware", "Brave-Browser"],
            _ => &["Google", "Chrome"],
        };
        env_dirs(&["HOME"])
            .into_iter()
            .map(|h| {
                rel.iter()
                    .fold(h.join("Library").join("Application Support"), |p, part| {
                        p.join(part)
                    })
            })
            .collect()
    } else {
        let names: &[&str] = match kind.as_str() {
            "edge" => &["microsoft-edge"],
            "brave" => &["BraveSoftware/Brave-Browser"],
            _ => &["google-chrome", "chromium"],
        };
        env_dirs(&["HOME"])
            .into_iter()
            .flat_map(|h| names.iter().map(move |n| h.join(".config").join(n)))
            .collect()
    }
}

/// The text of the running browser's `DevToolsActivePort` file (its debugging port, then the
/// path of its socket), or None while remote debugging is off. Only that one small file of the
/// browser's own profile folder is read.
pub fn active_port(kind: &str) -> Option<String> {
    profile_dirs(kind)
        .into_iter()
        .find_map(|dir| active_port_in(&dir))
}

/// The same file of the profile folder `dir` (the IDE's own browser profile).
pub fn active_port_in(dir: &Path) -> Option<String> {
    let file = dir.join("DevToolsActivePort");
    let size = std::fs::metadata(&file).ok()?.len();
    if size == 0 || size > 1024 {
        return None;
    }
    std::fs::read_to_string(file).ok()
}

/// The IDE's own profile folder for `kind` (logins kept across projects, D493).
pub fn own_profile(data: &Path, kind: &str) -> PathBuf {
    let kind = match kind.to_ascii_lowercase().as_str() {
        "edge" => "edge",
        "brave" => "brave",
        _ => "chrome",
    };
    data.join("browser-profile").join(kind)
}

fn is_exe(path: &Path) -> bool {
    path.is_absolute() && path.is_file()
}

/// The name people call a browser, from how the system registers it as the handler of web
/// links (Windows' ProgId, `FirefoxURL-308046B0AF4A39CB`; a Linux desktop file,
/// `google-chrome.desktop`). None for one this list doesn't know: the menu then says "your
/// browser" (D514).
pub fn browser_name(id: &str) -> Option<&'static str> {
    let id = id.to_ascii_lowercase();
    const KNOWN: &[(&str, &str)] = &[
        ("firefox", "Firefox"),
        ("msedge", "Edge"),
        ("microsoft-edge", "Edge"),
        ("brave", "Brave"),
        ("vivaldi", "Vivaldi"),
        ("opera", "Opera"),
        ("chromium", "Chromium"),
        ("chrome", "Chrome"),
        ("safari", "Safari"),
    ];
    KNOWN
        .iter()
        .find(|(part, _)| id.contains(part))
        .map(|(_, name)| *name)
}

/// The browser that opens web links on this computer, by name, when the system says which one
/// and it is one we know.
#[cfg(windows)]
pub fn default_name() -> Option<&'static str> {
    use windows::core::{w, PCWSTR};
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};
    let key: PCWSTR =
        w!("Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice");
    let mut buf = [0u16; 256];
    let mut size = u32::try_from(std::mem::size_of_val(&buf)).unwrap_or(0);
    // SAFETY: the buffer and its byte size are passed together; one text value is read.
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key,
            w!("ProgId"),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    if status.is_err() {
        return None;
    }
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    browser_name(&String::from_utf16_lossy(&buf[..len]))
}

/// As on Windows, from the desktop's own setting (`xdg-settings`); None where that isn't there.
#[cfg(all(unix, not(target_os = "macos")))]
pub fn default_name() -> Option<&'static str> {
    let out = std::process::Command::new("xdg-settings")
        .args(["get", "default-web-browser"])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    browser_name(String::from_utf8_lossy(&out.stdout).trim())
}

/// macOS keeps this where only its own frameworks read it: the menu says "your browser".
#[cfg(target_os = "macos")]
pub fn default_name() -> Option<&'static str> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_browser_is_named_from_how_the_system_registers_it() {
        assert_eq!(browser_name("FirefoxURL-308046B0AF4A39CB"), Some("Firefox"));
        assert_eq!(browser_name("ChromeHTML"), Some("Chrome"));
        assert_eq!(browser_name("MSEdgeHTM"), Some("Edge"));
        assert_eq!(browser_name("BraveHTML"), Some("Brave"));
        assert_eq!(browser_name("google-chrome.desktop"), Some("Chrome"));
        assert_eq!(browser_name("chromium-browser.desktop"), Some("Chromium"));
        assert_eq!(browser_name("microsoft-edge.desktop"), Some("Edge"));
        assert_eq!(browser_name("AppXq0fevzme2pys62n3e0fbqa7peapykr8v"), None);
        assert_eq!(browser_name(""), None);
    }

    #[test]
    fn candidates_name_the_right_browser() {
        let chrome = candidates(false);
        let edge = candidates(true);
        assert!(!chrome.is_empty() && !edge.is_empty());
        assert!(chrome
            .iter()
            .all(|p| !p.to_string_lossy().to_lowercase().contains("edge")));
        assert!(edge
            .iter()
            .all(|p| p.to_string_lossy().to_lowercase().contains("edge")));
    }

    #[cfg(windows)]
    #[test]
    fn both_program_files_folders_are_searched() {
        let chrome: Vec<String> = candidates(false)
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        assert!(chrome.iter().any(|p| p.starts_with("C:\\Program Files\\")));
        assert!(chrome
            .iter()
            .any(|p| p.starts_with("C:\\Program Files (x86)\\")));
    }
}
