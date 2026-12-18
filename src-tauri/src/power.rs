//! Keeping the computer awake (D476): while it is on, the system doesn't sleep and the display
//! stays on, for a long task someone is waiting on. One switch for the whole program; it ends when
//! it is turned off or the program exits.
//!
//! Windows: `SetThreadExecutionState`, which holds for the thread that asked: a thread of its own
//! that waits to be told to stop. macOS: `caffeinate`, Linux: `systemd-inhibit`, each a child that
//! is killed to stop.

use std::sync::Mutex;

use crate::error::{Error, Result};

/// What holds the computer awake, when something does.
static HOLD: Mutex<Option<Hold>> = Mutex::new(None);

#[cfg(windows)]
struct Hold(std::sync::mpsc::Sender<()>);

#[cfg(not(windows))]
struct Hold(std::process::Child);

/// Whether the computer is being kept awake.
pub fn is_on() -> bool {
    HOLD.lock().map(|h| h.is_some()).unwrap_or(false)
}

/// Turns it on or off; returns what it is now.
pub fn set(on: bool) -> Result<bool> {
    let mut hold = HOLD
        .lock()
        .map_err(|_| Error::Invalid("lock poisoned".into()))?;
    if on && hold.is_none() {
        *hold = Some(start()?);
    } else if !on {
        if let Some(h) = hold.take() {
            stop(h);
        }
    }
    Ok(hold.is_some())
}

#[cfg(windows)]
fn start() -> Result<Hold> {
    use windows::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
    };
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    std::thread::Builder::new()
        .name("keep-awake".into())
        .spawn(move || {
            // SAFETY: plain calls with flag values; no pointers.
            unsafe {
                SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED);
            }
            // Until told to stop, or the sender is dropped.
            let _ = rx.recv();
            unsafe {
                SetThreadExecutionState(ES_CONTINUOUS);
            }
        })
        .map_err(Error::Io)?;
    Ok(Hold(tx))
}

#[cfg(windows)]
fn stop(hold: Hold) {
    let _ = hold.0.send(());
}

#[cfg(target_os = "macos")]
fn start() -> Result<Hold> {
    // -d display, -i idle sleep, -s system sleep (on AC power).
    std::process::Command::new("caffeinate")
        .arg("-dis")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(Hold)
        .map_err(|e| Error::Exec(format!("caffeinate didn't start: {e}")))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn start() -> Result<Hold> {
    std::process::Command::new("systemd-inhibit")
        .args([
            "--what=idle:sleep",
            "--who=ide",
            "--why=A task is running",
            "sleep",
            "infinity",
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(Hold)
        .map_err(|e| {
            Error::Exec(format!(
                "systemd-inhibit didn't start (keeping awake needs systemd): {e}"
            ))
        })
}

#[cfg(not(windows))]
fn stop(mut hold: Hold) {
    let _ = hold.0.kill();
    let _ = hold.0.wait();
}

#[cfg(test)]
mod tests {
    #[test]
    #[cfg(windows)]
    fn turns_on_and_off() {
        assert!(!super::is_on());
        assert_eq!(super::set(true).ok(), Some(true));
        assert!(super::is_on());
        // On again: still one hold.
        assert_eq!(super::set(true).ok(), Some(true));
        assert_eq!(super::set(false).ok(), Some(false));
        assert!(!super::is_on());
    }
}
