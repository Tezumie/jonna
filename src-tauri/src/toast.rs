//! A notification from the system (D490): what the IDE says when a chat finished or needs an
//! answer while its window isn't in front. Before this, the taskbar button flashed and a
//! notification waited inside the window, which is no help to somebody looking at another
//! program or another desktop.
//!
//! Windows only so far: a toast through the system's own API, by the process's AppUserModelID
//! (`instances::jump_list::app_id`, which the installer's shortcuts carry). The id is also
//! written under `HKCU\Software\Classes\AppUserModelId` with the product's name, so a build
//! started without a shortcut (a portable copy, a development build) may send toasts too.
//! Clicking a toast tells the window that sent it (a channel), which comes to the front and
//! shows the chat. Other systems return `false`: the window's own notification stays the notice.
#![cfg_attr(not(all(windows, feature = "desktop")), allow(dead_code))]

/// A toast's texts with what XML reserves escaped, and cut to what a toast shows.
pub fn toast_xml(title: &str, body: &str) -> String {
    format!(
        "<toast><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual></toast>",
        escape(&clip(title, 120)),
        escape(&clip(body, 300)),
    )
}

fn clip(text: &str, max: usize) -> String {
    // One line: a toast shows a few, and a reply's line breaks would spend them.
    // Control characters aren't valid in XML 1.0 (a toast with one isn't shown at all).
    let plain: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let line = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= max {
        return line;
    }
    let mut out: String = line.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c => out.push(c),
        }
    }
    out
}

#[cfg(all(windows, feature = "desktop"))]
mod windows_toast {
    use std::sync::Mutex;

    use windows::core::{IInspectable, HSTRING};
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

    /// The toasts shown lately: a toast's click only reaches its handler while the toast object
    /// is alive, so the last few are kept (older ones are in the notification center, where a
    /// click then does nothing more than dismiss them).
    static SHOWN: Mutex<Vec<ToastNotification>> = Mutex::new(Vec::new());
    const KEPT: usize = 12;

    pub fn show(
        app_id: &str,
        name: &str,
        xml: &str,
        on_click: impl Fn() + Send + 'static,
    ) -> Result<(), String> {
        // The id's name, for a build no shortcut names (best effort: a toast by an id Windows
        // doesn't know is dropped without an error).
        let _ = crate::file_types::registry::set(
            &format!("Software\\Classes\\AppUserModelId\\{app_id}"),
            Some("DisplayName"),
            name,
        );
        let err = |e: windows::core::Error| e.message();
        let doc = XmlDocument::new().map_err(err)?;
        doc.LoadXml(&HSTRING::from(xml)).map_err(err)?;
        let toast = ToastNotification::CreateToastNotification(&doc).map_err(err)?;
        toast
            .Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
                move |_, _| {
                    on_click();
                    Ok(())
                },
            ))
            .map_err(err)?;
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))
            .map_err(err)?
            .Show(&toast)
            .map_err(err)?;
        if let Ok(mut shown) = SHOWN.lock() {
            shown.push(toast);
            let extra = shown.len().saturating_sub(KEPT);
            shown.drain(..extra);
        }
        Ok(())
    }
}

/// Shows a notification from the system; `on_click` runs when the user clicks it. `Ok(false)`:
/// this system has none (the caller's own notice is all there is).
#[cfg(all(windows, feature = "desktop"))]
pub fn notify(
    identifier: &str,
    title: &str,
    body: &str,
    on_click: impl Fn() + Send + 'static,
) -> Result<bool, String> {
    windows_toast::show(
        &crate::instances::jump_list::app_id(identifier),
        &crate::url_scheme::product_name(),
        &toast_xml(title, body),
        on_click,
    )?;
    Ok(true)
}

#[cfg(not(all(windows, feature = "desktop")))]
pub fn notify(
    _identifier: &str,
    _title: &str,
    _body: &str,
    _on_click: impl Fn() + Send + 'static,
) -> Result<bool, String> {
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_toast_is_valid_xml_whatever_the_reply_says() {
        let xml = toast_xml("Fix <the> \"bug\" & more", "line one\nline two\t\u{1}end");
        assert_eq!(
            xml,
            "<toast><visual><binding template=\"ToastGeneric\"><text>Fix &lt;the&gt; &quot;bug&quot; &amp; more</text><text>line one line two end</text></binding></visual></toast>"
        );
    }

    /// Shows a real toast (run by hand: `cargo test --lib toast -- --ignored`).
    #[test]
    #[ignore]
    fn shows_a_toast() {
        let shown = notify(
            "dev.example.ide",
            "A chat finished",
            "The agent finished.",
            || {},
        );
        assert_eq!(shown, Ok(cfg!(all(windows, feature = "desktop"))));
        std::thread::sleep(std::time::Duration::from_secs(2));
    }

    #[test]
    fn long_texts_are_cut_on_characters_not_bytes() {
        let xml = toast_xml(&"é".repeat(400), "ok");
        let title = xml
            .split("<text>")
            .nth(1)
            .and_then(|t| t.split("</text>").next())
            .unwrap_or_default();
        assert_eq!(title.chars().count(), 120);
        assert!(title.ends_with('…'));
    }
}
