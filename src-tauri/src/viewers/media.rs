//! Audio and video played from disk (D472): the player gets a URL of the app's own scheme and
//! asks for the parts it plays (`Range`), so a file of any size starts at once and seeking
//! works, instead of the whole file being read into the page first (which stopped at 50 MB).
//! Only files in scope are served (the open folder, files the user opened), and only to a
//! request carrying this run's token: a site shown in a browser tab can't name a file and read
//! it.
use crate::error::{Error, Result};
use crate::AppState;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::OnceLock;
use tauri::http::{header, Request, Response, StatusCode};

pub const SCHEME: &str = "media-file";
/// The most one answer carries: the player asks for the next part as it plays.
const MAX_PART: u64 = 4 << 20;
/// A file asked for whole (no `Range`) is sent only up to this.
const MAX_WHOLE: u64 = 64 << 20;

fn token() -> &'static str {
    static TOKEN: OnceLock<String> = OnceLock::new();
    TOKEN.get_or_init(|| {
        let mut bytes = [0u8; 16];
        // Without randomness nothing is served (no request can carry an empty token's match).
        if getrandom::fill(&mut bytes).is_err() {
            return String::new();
        }
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    })
}

/// The URL the player loads `path` from.
pub fn url_for(path: &str) -> Result<String> {
    let token = token();
    if token.is_empty() {
        return Err(Error::Invalid("no randomness for the media address".into()));
    }
    let mut encoded = String::with_capacity(path.len() * 3);
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(char::from(byte));
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    // How the framework spells a custom scheme: a host name on Windows, a scheme elsewhere.
    Ok(if cfg!(windows) {
        format!("http://{SCHEME}.localhost/{token}/{encoded}")
    } else {
        format!("{SCHEME}://localhost/{token}/{encoded}")
    })
}

fn mime(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "mp3" => "audio/mpeg",
        "wav" | "wave" => "audio/wav",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "m4a" | "m4b" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "weba" => "audio/webm",
        "aif" | "aiff" | "aifc" => "audio/aiff",
        "wma" => "audio/x-ms-wma",
        "amr" => "audio/amr",
        "mid" | "midi" => "audio/midi",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        "mov" | "qt" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "wmv" => "video/x-ms-wmv",
        "flv" => "video/x-flv",
        "mpg" | "mpeg" => "video/mpeg",
        "3gp" => "video/3gpp",
        "3g2" => "video/3gpp2",
        _ => "application/octet-stream",
    }
}

/// `bytes=a-b`, `bytes=a-` or `bytes=-n` as (first, last) within a file of `len` bytes.
pub fn parse_range(value: &str, len: u64) -> Option<(u64, u64)> {
    let spec = value.trim().strip_prefix("bytes=")?;
    // Several ranges in one request: only the first is answered.
    let spec = spec.split(',').next()?.trim();
    let (first, last) = spec.split_once('-')?;
    if len == 0 {
        return None;
    }
    if first.is_empty() {
        let suffix: u64 = last.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        return Some((len.saturating_sub(suffix), len - 1));
    }
    let first: u64 = first.parse().ok()?;
    if first >= len {
        return None;
    }
    let last = if last.is_empty() {
        len - 1
    } else {
        last.parse::<u64>().ok()?.min(len - 1)
    };
    (last >= first).then_some((first, last))
}

fn plain(status: StatusCode) -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = status;
    response
}

/// Answers one request of the scheme.
pub fn respond(state: &AppState, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let Some((given, encoded)) = request.uri().path().trim_start_matches('/').split_once('/')
    else {
        return plain(StatusCode::NOT_FOUND);
    };
    if token().is_empty() || given != token() {
        return plain(StatusCode::FORBIDDEN);
    }
    let Ok(path) = crate::ipc::fs::percent_decode(encoded) else {
        return plain(StatusCode::BAD_REQUEST);
    };
    if crate::remote::is_remote_path(&path) {
        return plain(StatusCode::NOT_FOUND);
    }
    let Ok(resolved) = crate::ipc::settings::resolve_path(state, &path) else {
        return plain(StatusCode::FORBIDDEN);
    };
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok());
    match serve(&resolved, range) {
        Ok(response) => response,
        Err(_) => plain(StatusCode::NOT_FOUND),
    }
}

fn serve(path: &Path, range: Option<&str>) -> Result<Response<Vec<u8>>> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let builder = Response::builder()
        .header(header::CONTENT_TYPE, mime(path))
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store");
    let built = match range {
        None if len > MAX_WHOLE => Response::builder()
            .status(StatusCode::PAYLOAD_TOO_LARGE)
            .body(Vec::new()),
        None => {
            let mut body = Vec::with_capacity(len as usize);
            file.read_to_end(&mut body)?;
            builder
                .header(header::CONTENT_LENGTH, body.len())
                .body(body)
        }
        Some(value) => match parse_range(value, len) {
            None => builder
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{len}"))
                .body(Vec::new()),
            Some((first, last)) => {
                // A shorter part than was asked for is a valid answer: the player asks again.
                let last = last.min(first + MAX_PART - 1);
                let mut body = Vec::with_capacity((last - first + 1) as usize);
                file.seek(SeekFrom::Start(first))?;
                file.take(last - first + 1).read_to_end(&mut body)?;
                let last = first + (body.len() as u64).max(1) - 1;
                builder
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header(header::CONTENT_RANGE, format!("bytes {first}-{last}/{len}"))
                    .header(header::CONTENT_LENGTH, body.len())
                    .body(body)
            }
        },
    };
    built.map_err(|e| Error::Invalid(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-", 100), Some((0, 99)));
        assert_eq!(parse_range("bytes=10-19", 100), Some((10, 19)));
        assert_eq!(parse_range("bytes=90-500", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=-30", 100), Some((70, 99)));
        assert_eq!(parse_range("bytes=-300", 100), Some((0, 99)));
        assert_eq!(parse_range("bytes=0-0, 5-9", 100), Some((0, 0)));
        assert_eq!(parse_range("bytes=100-", 100), None);
        assert_eq!(parse_range("bytes=20-10", 100), None);
        assert_eq!(parse_range("bytes=-0", 100), None);
        assert_eq!(parse_range("items=0-1", 100), None);
        assert_eq!(parse_range("bytes=0-", 0), None);
    }

    #[test]
    fn serves_parts_of_a_file() {
        let dir = std::env::temp_dir().join(format!("ide-media-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let path = dir.join("clip.mp4");
        let bytes: Vec<u8> = (0..=255u8).cycle().take(1000).collect();
        std::fs::write(&path, &bytes).expect("write");

        let part = serve(&path, Some("bytes=10-19")).expect("part");
        assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(part.body(), &bytes[10..20]);
        assert_eq!(part.headers()[header::CONTENT_RANGE], "bytes 10-19/1000");
        assert_eq!(part.headers()[header::CONTENT_TYPE], "video/mp4");

        let rest = serve(&path, Some("bytes=990-")).expect("rest");
        assert_eq!(rest.body(), &bytes[990..]);
        assert_eq!(rest.headers()[header::CONTENT_RANGE], "bytes 990-999/1000");

        let whole = serve(&path, None).expect("whole");
        assert_eq!(whole.status(), StatusCode::OK);
        assert_eq!(whole.body().len(), 1000);

        let past = serve(&path, Some("bytes=5000-")).expect("past");
        assert_eq!(past.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert!(serve(&dir.join("missing.mp4"), None).is_err());
    }

    #[test]
    fn addresses_carry_the_token_and_the_escaped_path() {
        let url = url_for("C:\\My Videos\\a b#1.mp4").expect("url");
        assert!(url.contains(token()));
        assert!(url.ends_with("/C%3A%5CMy%20Videos%5Ca%20b%231.mp4"));
        assert_eq!(
            crate::ipc::fs::percent_decode("C%3A%5CMy%20Videos%5Ca%20b%231.mp4")
                .ok()
                .as_deref(),
            Some("C:\\My Videos\\a b#1.mp4")
        );
    }
}
