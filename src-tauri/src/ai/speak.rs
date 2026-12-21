//! Text to speech for reading answers aloud (D502): OpenAI-compatible `/audio/speech` (OpenAI,
//! and the local servers that speak the same form: Kokoro, Piper and others behind one). The
//! text comes from the page; the audio goes back to it base64-encoded, to play there.

use super::{error_body, http_error, openai_api};
use crate::error::{Error, Result};

/// One request's text. Services stop near 4,096 characters; the page sends less at a time.
pub const MAX_TEXT_CHARS: usize = 4096;
/// A reply larger than this isn't a spoken paragraph.
const MAX_AUDIO_BYTES: usize = 32 * 1024 * 1024;

/// What the page may ask for; anything else is sent as mp3.
const FORMATS: [(&str, &str); 5] = [
    ("mp3", "audio/mpeg"),
    ("wav", "audio/wav"),
    ("opus", "audio/ogg"),
    ("aac", "audio/aac"),
    ("flac", "audio/flac"),
];

/// The format as the service names it, and the type the page plays it as.
pub fn format_of(asked: Option<&str>) -> (&'static str, &'static str) {
    let asked = asked.unwrap_or("").trim().to_ascii_lowercase();
    FORMATS
        .iter()
        .find(|(name, _)| *name == asked)
        .copied()
        .unwrap_or(FORMATS[0])
}

#[derive(Debug, Default)]
pub struct Options<'a> {
    pub model: &'a str,
    pub voice: &'a str,
    pub format: Option<&'a str>,
    /// 0.25 to 4; left out at 1 (servers that don't know the field then never see it).
    pub speed: Option<f64>,
    /// How to say it ("calm, a little slower"), for the models that take it.
    pub instructions: Option<&'a str>,
}

/// The request's JSON body.
pub fn body(text: &str, options: &Options<'_>) -> serde_json::Value {
    let (format, _) = format_of(options.format);
    let mut body = serde_json::json!({
        "model": options.model,
        "input": text,
        "voice": options.voice,
        "response_format": format,
    });
    if let Some(speed) = options.speed.filter(|s| s.is_finite()) {
        let speed = speed.clamp(0.25, 4.0);
        if (speed - 1.0).abs() > 0.001 {
            body["speed"] = serde_json::json!(speed);
        }
    }
    if let Some(how) = options
        .instructions
        .map(str::trim)
        .filter(|h| !h.is_empty())
    {
        body["instructions"] = serde_json::json!(how);
    }
    body
}

/// Sends `text` to be spoken; the audio and its type.
pub async fn speak(
    client: &reqwest::Client,
    base: &str,
    key: Option<String>,
    text: &str,
    options: &Options<'_>,
) -> Result<(Vec<u8>, &'static str)> {
    let text = text.trim();
    if text.is_empty() {
        return Err(Error::Invalid("there is nothing to read aloud".into()));
    }
    if text.chars().count() > MAX_TEXT_CHARS {
        return Err(Error::Invalid(format!(
            "the text is too long to speak at once ({MAX_TEXT_CHARS} characters at most)"
        )));
    }
    if options.model.trim().is_empty() || options.voice.trim().is_empty() {
        return Err(Error::Invalid(
            "reading aloud with a speech service needs a model and a voice".into(),
        ));
    }
    let (_, mime) = format_of(options.format);
    let mut request = client
        .post(openai_api(base, "audio/speech"))
        .json(&body(text, options))
        // A server that hangs mustn't leave the answer "reading" forever.
        .timeout(std::time::Duration::from_secs(120));
    if let Some(k) = key.filter(|k| !k.is_empty()) {
        request = request.bearer_auth(k);
    }
    let response = request.send().await.map_err(http_error)?;
    if !response.status().is_success() {
        return Err(error_body(response).await);
    }
    let bytes = response.bytes().await.map_err(http_error)?;
    if bytes.is_empty() {
        return Err(Error::Invalid("the speech service sent no audio".into()));
    }
    if bytes.len() > MAX_AUDIO_BYTES {
        return Err(Error::Invalid(
            "the speech service sent too much audio".into(),
        ));
    }
    Ok((bytes.to_vec(), mime))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_request_names_what_was_asked_and_leaves_out_what_wasnt() {
        let plain = body(
            "Hello.",
            &Options {
                model: "tts-1",
                voice: "alloy",
                ..Default::default()
            },
        );
        assert_eq!(
            plain,
            serde_json::json!({ "model": "tts-1", "input": "Hello.", "voice": "alloy", "response_format": "mp3" })
        );
        let full = body(
            "Hello.",
            &Options {
                model: "m",
                voice: "v",
                format: Some("WAV"),
                speed: Some(9.0),
                instructions: Some("  calm  "),
            },
        );
        assert_eq!(full["response_format"], "wav");
        assert_eq!(full["speed"], 4.0);
        assert_eq!(full["instructions"], "calm");
        // Speed 1 and an unknown format: as if not asked.
        let same = body(
            "x",
            &Options {
                model: "m",
                voice: "v",
                format: Some("exe"),
                speed: Some(1.0),
                instructions: Some(" "),
            },
        );
        assert!(same.get("speed").is_none() && same.get("instructions").is_none());
        assert_eq!(format_of(Some("exe")), ("mp3", "audio/mpeg"));
        assert_eq!(format_of(Some("opus")), ("opus", "audio/ogg"));
    }
}
