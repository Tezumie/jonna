//! Links to the IDE from other programs (D255): `<urlScheme>://<extension id>/…` (product.json's
//! `urlScheme`) reach the extension's URI handler (`ide.ui.registerUriHandler`). The OS starts the
//! program with the link as its argument (`cli.rs` reads it); a running window takes it over the
//! instance protocol. On Windows the IDE registers the scheme for the current user at start
//! (`HKCU\Software\Classes\<scheme>`, as VS Code's user installer does), pointing at this
//! program; macOS (`CFBundleURLTypes`) and Linux (`x-scheme-handler/<scheme>` in the `.desktop`
//! file) declare it in their bundles.

/// product.json's `urlScheme` (lowercase), or None when it has none.
pub fn scheme() -> Option<&'static str> {
    static SCHEME: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    SCHEME
        .get_or_init(|| {
            serde_json::from_str::<serde_json::Value>(include_str!("../../product.json"))
                .ok()
                .and_then(|v| {
                    v.get("urlScheme")
                        .and_then(|s| s.as_str())
                        .map(str::to_lowercase)
                })
                .filter(|s| valid_scheme(s))
        })
        .as_deref()
}

fn valid_scheme(s: &str) -> bool {
    let mut chars = s.chars();
    chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '+' | '-' | '.'))
}

/// Whether a command-line argument is a link to the IDE (`<scheme>://…`).
pub fn is_link(arg: &str) -> bool {
    scheme().is_some_and(|s| is_link_for(arg, s))
}

fn is_link_for(arg: &str, scheme: &str) -> bool {
    // `get`, not a slice: a path like `acmé.txt` has no character boundary there (a panic at
    // start, from a file name on the command line).
    arg.len() > scheme.len() + 3
        && arg
            .get(..scheme.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(scheme))
        && arg[scheme.len()..].starts_with("://")
}

/// Registers the scheme for the current user, pointing at this program (Windows; once per start,
/// only when it points elsewhere or nowhere). Errors are only logged by the caller.
#[cfg(all(windows, feature = "desktop"))]
pub fn register() -> Result<(), String> {
    use crate::file_types::registry::{get, set};
    let Some(scheme) = scheme() else {
        return Ok(());
    };
    let command = link_command()?;
    let base = format!("Software\\Classes\\{scheme}");
    let open = format!("{base}\\shell\\open\\command");
    // Already this program's: nothing to write.
    if get(&open, None).is_some_and(|c| c.eq_ignore_ascii_case(&command)) {
        return Ok(());
    }
    set(&base, None, &format!("URL:{}", product_name()))?;
    set(&base, Some("URL Protocol"), "")?;
    set(&open, None, &command)
}

/// Takes the scheme out again when it points at this program (the uninstaller, D471).
#[cfg(all(windows, feature = "desktop"))]
pub fn unregister() -> Result<(), String> {
    use crate::file_types::registry::{delete_tree, get};
    let Some(scheme) = scheme() else {
        return Ok(());
    };
    let base = format!("Software\\Classes\\{scheme}");
    let command = link_command()?;
    match get(&format!("{base}\\shell\\open\\command"), None) {
        Some(c) if c.eq_ignore_ascii_case(&command) => delete_tree(&base),
        _ => Ok(()),
    }
}

/// `--` first (as VS Code's `--open-url --`): a program that hands over a link with a raw `"`
/// in it would otherwise let the link's text add flags (`--run-test-script`, `--user-data-dir`).
#[cfg(all(windows, feature = "desktop"))]
fn link_command() -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(format!("\"{}\" -- \"%1\"", exe.display()))
}

#[cfg(all(windows, feature = "desktop"))]
pub fn product_name() -> String {
    serde_json::from_str::<serde_json::Value>(include_str!("../../product.json"))
        .ok()
        .and_then(|v| {
            v.get("nameShort")
                .and_then(|s| s.as_str())
                .map(String::from)
        })
        .unwrap_or_else(|| "IDE".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_are_the_scheme_and_more() {
        assert!(is_link_for("acme://pub.ext/open?x=1", "acme"));
        assert!(is_link_for("ACME://pub.ext", "acme"));
        assert!(!is_link_for("acme://", "acme"));
        assert!(!is_link_for("acmex://pub.ext", "acme"));
        assert!(!is_link_for("C:\\acme\\file.txt", "acme"));
        assert!(!is_link_for("acmé-notes.txt", "acme"));
        assert!(valid_scheme("acme-ide"));
        assert!(!valid_scheme("1acme"));
        assert!(!valid_scheme("ac me"));
    }
}
