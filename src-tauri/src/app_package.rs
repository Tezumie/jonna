//! Windows: a program started by a packaged app (an MSIX app with a terminal or a tool runner of
//! its own) stays in that app's container, where `%APPDATA%` is a mix: files the container wrote
//! earlier are its own copies, everything else is the real folder, and deleting goes through to
//! the real one. The IDE run that way read an old copy of its secrets file beside the real sync
//! state, took the keys for lost and deleted the real state (D501). So a window never runs in
//! there: started inside such a container, the IDE says so and ends. (Windows offers a way to
//! start a program outside a package, PROC_THREAD_ATTRIBUTE_DESKTOP_APP_POLICY; tried, the
//! program it starts from a container's helper is still inside.)

/// Whether this process runs in another app's container: with its package identity, or (what
/// such an app's helpers and everything they start get) without one but with its view of the
/// files.
pub fn inside() -> bool {
    has_identity() || appdata_is_redirected()
}

/// Whether a file made in `%APPDATA%` lands somewhere else (the container's own copy of it).
/// Asked of the file system itself: the place a new file really has.
fn appdata_is_redirected() -> bool {
    #[cfg(windows)]
    {
        let Some(base) = std::env::var_os("APPDATA").map(std::path::PathBuf::from) else {
            return false;
        };
        let file = base.join(format!(".ide-where-{}", std::process::id()));
        if std::fs::write(&file, b"").is_err() {
            return false;
        }
        let real = std::fs::canonicalize(&file);
        let _ = std::fs::remove_file(&file);
        match (real, std::fs::canonicalize(&base)) {
            (Ok(real), Ok(base)) => real.parent() != Some(base.as_path()),
            _ => false,
        }
    }
    #[cfg(not(windows))]
    {
        false
    }
}

fn has_identity() -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;
        /// APPMODEL_ERROR_NO_PACKAGE: the process has no package identity.
        const NO_PACKAGE: u32 = 15700;
        let mut length = 0u32;
        // SAFETY: a length of 0 and no buffer asks only whether there is a package.
        let answer = unsafe { GetCurrentPackageFullName(&mut length, None) };
        answer.0 != NO_PACKAGE
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Started inside another app's container: says so in a message box and returns true (this
/// run should end). False when there is none.
pub fn refuse_inside(product: &str) -> bool {
    if !inside() {
        return false;
    }
    let text = format!(
        "{product} was started from inside another app, which keeps the programs it starts in a sandbox of its own. In there {product} would see a mixed-up copy of its settings and data.\n\nStart {product} from the Start menu, the taskbar or your own terminal instead."
    );
    eprintln!("{text}");
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONWARNING, MB_OK};
        let wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
        let (text, title) = (wide(&text), wide(product));
        // SAFETY: both strings are zero-terminated and live until the call returns.
        unsafe {
            MessageBoxW(
                None,
                PCWSTR(text.as_ptr()),
                PCWSTR(title.as_ptr()),
                MB_OK | MB_ICONWARNING,
            );
        }
    }
    true
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// Where the tests run decides the answer; the two ways of asking must not fail.
    #[test]
    fn asking_where_this_runs_leaves_nothing_behind() {
        let _ = inside();
        let base = std::path::PathBuf::from(std::env::var_os("APPDATA").unwrap());
        let probe = base.join(format!(".ide-where-{}", std::process::id()));
        assert!(!probe.exists());
    }
}
