//! OpenAI-compatible Chat Completions (`/v1/models`, `/v1/chat/completions` with SSE). Tool-call
//! arguments arrive as string fragments per index and are assembled before being emitted.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use super::{
    error_body, http_error, openai_api, parse_pricing, ChatEvent, ChatRequest, LineBuffer, Message,
    ModelInfo,
};
use crate::error::Result;

fn with_key(builder: reqwest::RequestBuilder, key: Option<String>) -> reqwest::RequestBuilder {
    match key.filter(|k| !k.is_empty()) {
        Some(k) => builder.bearer_auth(k),
        None => builder,
    }
}

/// `base` may or may not end with "/v1" (people paste both), or name its own version (D212).
fn api(base: &str, path: &str) -> String {
    openai_api(base, path)
}

pub async fn list_models(
    client: &reqwest::Client,
    base: &str,
    key: Option<String>,
) -> Result<Vec<ModelInfo>> {
    let response = with_key(client.get(api(base, "models")), key)
        .send()
        .await
        .map_err(http_error)?;
    if !response.status().is_success() {
        return Err(error_body(response).await);
    }
    let body: Value = response.json().await.map_err(http_error)?;
    Ok(body
        .get("data")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|m| {
                    Some(ModelInfo {
                        id: m.get("id")?.as_str()?.to_string(),
                        remote: true,
                        pricing: parse_pricing(m.get("pricing")),
                        output_images: m
                            .pointer("/architecture/output_modalities")
                            .and_then(Value::as_array)
                            .is_some_and(|a| a.iter().any(|x| x == "image")),
                        ..ModelInfo::default()
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

/// Whose API `base` is, where one differs from plain Chat Completions in what it must be sent.
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Dialect {
    #[default]
    Plain,
    /// OpenAI's own API: `max_completion_tokens`, `reasoning_effort`.
    OpenAi,
    /// DeepSeek: thinking is on unless turned off, and with tools every earlier reply's
    /// `reasoning_content` must come back (a 400 otherwise).
    DeepSeek,
    /// Gemini's OpenAI-compatible endpoint: a tool call's thought signature
    /// (`extra_content`) must come back with it (a 400 otherwise), and thinking can only be
    /// lowered (`reasoning_effort`), not turned off, from Gemini 3 on.
    Gemini,
}

pub fn dialect(base: &str) -> Dialect {
    let host = reqwest::Url::parse(base)
        .ok()
        .and_then(|u| u.host_str().map(str::to_ascii_lowercase))
        .unwrap_or_default();
    let is = |domain: &str| host == domain || host.ends_with(&format!(".{domain}"));
    if is("deepseek.com") {
        Dialect::DeepSeek
    } else if host == "generativelanguage.googleapis.com" {
        Dialect::Gemini
    } else if host == "api.openai.com" {
        Dialect::OpenAi
    } else {
        Dialect::Plain
    }
}

/// A reply's `reasoning_content`, kept with the assistant message (`thinking_blocks`) for the
/// APIs that want it back: `{ "type", "text" }`.
pub const REASONING_BLOCK: &str = "reasoning_content";
/// What a provider sent beside a tool call (`extra_content`: Gemini's thought signature), kept
/// the same way: `{ "type", "id", "extra_content" }`.
pub const CALL_EXTRA_BLOCK: &str = "tool_call_extra";
/// Whether a kept block is one of the two above: for this module's APIs only.
pub fn foreign_block(kind: &str) -> bool {
    kind == REASONING_BLOCK || kind == CALL_EXTRA_BLOCK
}
/// What Gemini documents for a call it didn't sign (one from another model, or whose signature
/// was not kept): it skips the check. A last resort, sent only after a refusal.
const UNSIGNED_CALL: &str = "skip_thought_signature_validator";
/// The least output asked for when the model thinks whatever is asked (`think: false` on an API
/// that cannot turn thinking off): thinking counts toward the limit, and a title's 24 tokens
/// were spent before a word of it was written.
pub const SHORT_REPLY_FLOOR: u32 = 1024;

fn message_json(m: &Message, dialect: Dialect) -> Value {
    let content = if m.images.is_empty() {
        json!(m.content)
    } else {
        let mut parts = vec![json!({ "type": "text", "text": m.content })];
        for img in &m.images {
            parts.push(json!({ "type": "image_url", "image_url": { "url": format!("data:image/png;base64,{img}") } }));
        }
        json!(parts)
    };
    let mut v = json!({ "role": m.role, "content": content });
    if !m.tool_calls.is_empty() {
        v["tool_calls"] = m
            .tool_calls
            .iter()
            .map(|c| {
                // Arguments that never became an object (a call cut off at the output limit is
                // kept as its raw text) are sent as none: replayed as a string, a strict server
                // answers 400 to every later request of the chat.
                let arguments = if c.arguments.is_object() {
                    c.arguments.to_string()
                } else {
                    "{}".to_string()
                };
                let mut call = json!({ "id": c.id, "type": "function", "function": { "name": c.name, "arguments": arguments } });
                if dialect == Dialect::Gemini {
                    let extra = m.thinking_blocks.iter().find(|b| {
                        b["type"] == CALL_EXTRA_BLOCK && b["id"].as_str() == Some(c.id.as_str())
                    });
                    if let Some(extra) = extra.map(|b| &b["extra_content"]).filter(|e| e.is_object()) {
                        call["extra_content"] = extra.clone();
                    }
                }
                call
            })
            .collect();
    }
    if dialect == Dialect::DeepSeek && m.role == "assistant" {
        let reasoning: Vec<&str> = m
            .thinking_blocks
            .iter()
            .filter(|b| b["type"] == REASONING_BLOCK)
            .filter_map(|b| b["text"].as_str())
            .collect();
        if !reasoning.is_empty() {
            v["reasoning_content"] = json!(reasoning.concat());
        }
    }
    if let Some(id) = &m.tool_call_id {
        v["tool_call_id"] = json!(id);
    }
    v
}

pub fn request_body(req: &ChatRequest) -> Value {
    let dialect = dialect(&req.provider.base_url);
    let mut body = json!({
        "model": req.model,
        "messages": req.messages.iter().map(|m| message_json(m, dialect)).collect::<Vec<_>>(),
        "stream": true,
        "stream_options": { "include_usage": true },
    });
    if !req.tools.is_empty() {
        body["tools"] = req
            .tools
            .iter()
            .map(|t| json!({ "type": "function", "function": { "name": t.name, "description": t.description, "parameters": t.parameters } }))
            .collect();
    }
    if let Some(t) = req.temperature {
        body["temperature"] = json!(t);
    }
    if !req.no_cache && wants_cache_hints(req) {
        add_cache_hints(&mut body);
    }
    // `think: false` (a title, a suggestion, a summary; or thinking set to off), said the way
    // each API documents. Where thinking can only be lowered, a short reply (a title, a
    // suggestion) is asked at low effort and gets room for the thinking.
    let quiet = req.think == Some(false);
    let short = quiet && req.max_tokens.is_some_and(|n| n < SHORT_REPLY_FLOOR);
    let model = req.model.to_ascii_lowercase();
    let mut floor = false;
    match dialect {
        Dialect::DeepSeek if quiet => body["thinking"] = json!({ "type": "disabled" }),
        // The models before the reasoning ones (gpt-4…) refuse the field.
        Dialect::OpenAi if short && !model.starts_with("gpt-4") => {
            body["reasoning_effort"] = json!("low");
            floor = true;
        }
        Dialect::Gemini if short => {
            // Gemini 2.x takes it as a thinking budget, where "low" could turn thinking on.
            if !model.contains("gemini-2") {
                body["reasoning_effort"] = json!("low");
            }
            floor = true;
        }
        _ => {}
    }
    if let Some(n) = req.max_tokens {
        let n = if floor { n.max(SHORT_REPLY_FLOOR) } else { n };
        // OpenAI's own name for it: its reasoning models refuse `max_tokens`.
        let name = if dialect == Dialect::OpenAi {
            "max_completion_tokens"
        } else {
            "max_tokens"
        };
        body[name] = json!(n);
    }
    if let Some(m) = req.modalities.as_ref().filter(|m| !m.is_empty()) {
        body["modalities"] = json!(m);
    }
    body
}

/// A setting a server's 400 names as one it doesn't take, which the request can do without.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Refused {
    /// `max_tokens`: reasoning models take `max_completion_tokens` instead.
    MaxTokens,
    /// `temperature`: reasoning models only run at their default.
    Temperature,
    /// `reasoning_effort`: a model that doesn't reason, or doesn't take the level.
    ReasoningEffort,
    /// DeepSeek: an earlier reply went without its `reasoning_content` (a chat begun on another
    /// model, or summarized since). Asked again with thinking off, where none is wanted back.
    ReasoningContent,
    /// Gemini: a tool call went without its thought signature (the same ways).
    ThoughtSignature,
}

/// What a 400's message says the server won't take, if it is one of the two settings that
/// titles, summaries and commit messages always send.
pub fn refused_setting(message: &str) -> Option<Refused> {
    let m = message.to_ascii_lowercase();
    // The advice ("use 'max_completion_tokens' instead") must not count as naming `max_tokens`.
    if m.replace("max_completion_tokens", "")
        .contains("max_tokens")
    {
        Some(Refused::MaxTokens)
    } else if m.contains("reasoning_effort") {
        Some(Refused::ReasoningEffort)
    } else if m.contains("reasoning_content") {
        Some(Refused::ReasoningContent)
    } else if m.contains("thought_signature") || m.contains("thought signature") {
        Some(Refused::ThoughtSignature)
    } else if m.contains("temperature") {
        Some(Refused::Temperature)
    } else {
        None
    }
}

/// Changes `body` so it no longer sends what was refused; false when it didn't send it (the
/// refusal is about something else, and asking again would change nothing).
pub fn without_refused(body: &mut Value, refused: Refused) -> bool {
    let Some(map) = body.as_object_mut() else {
        return false;
    };
    match refused {
        Refused::MaxTokens => match map.remove("max_tokens") {
            Some(n) => {
                map.insert("max_completion_tokens".into(), n);
                true
            }
            None => false,
        },
        Refused::Temperature => map.remove("temperature").is_some(),
        Refused::ReasoningEffort => map.remove("reasoning_effort").is_some(),
        Refused::ReasoningContent => {
            if map.get("thinking").is_some_and(|t| t["type"] == "disabled") {
                return false;
            }
            map.insert("thinking".into(), json!({ "type": "disabled" }));
            true
        }
        Refused::ThoughtSignature => {
            let mut changed = false;
            let messages = map.get_mut("messages").and_then(Value::as_array_mut);
            for m in messages.into_iter().flatten() {
                // The first call of a reply carries the signature for all of them.
                let first = m
                    .get_mut("tool_calls")
                    .and_then(Value::as_array_mut)
                    .and_then(|calls| calls.first_mut());
                if let Some(call) = first.filter(|c| c.get("extra_content").is_none()) {
                    call["extra_content"] =
                        json!({ "google": { "thought_signature": UNSIGNED_CALL } });
                    changed = true;
                }
            }
            changed
        }
    }
}

/// Whether a refusal is one this API is known to make: the ones that change what is sent, not
/// only leave something out, are tried only where they are documented.
fn applies(refused: Refused, dialect: Dialect) -> bool {
    match refused {
        Refused::ReasoningContent => dialect == Dialect::DeepSeek,
        Refused::ThoughtSignature => dialect == Dialect::Gemini,
        _ => true,
    }
}

/// An image part of a reply (D381): OpenRouter's `{ "type": "image_url", "image_url": { "url" } }`
/// in `delta.images` or in a `content` array; a `data:` URL gives the bytes, any other a link.
pub fn image_event(part: &Value) -> Option<ChatEvent> {
    let url = part
        .pointer("/image_url/url")
        .or_else(|| part.get("url"))
        .and_then(Value::as_str)?;
    if let Some(rest) = url.strip_prefix("data:") {
        let (head, data) = rest.split_once(',')?;
        let mime = head.trim_end_matches(";base64").to_string();
        if !head.ends_with(";base64") || !mime.starts_with("image/") {
            return None;
        }
        return Some(ChatEvent::Image {
            mime,
            data: data.to_string(),
            url: None,
        });
    }
    (url.starts_with("https://") || url.starts_with("http://")).then(|| ChatEvent::Image {
        mime: "image/png".into(),
        data: String::new(),
        url: Some(url.to_string()),
    })
}

/// OpenRouter passes `cache_control` through to models that need explicit breakpoints (Anthropic,
/// Gemini); other OpenAI-compatible APIs cache prefixes on their own.
fn wants_cache_hints(req: &ChatRequest) -> bool {
    req.provider.base_url.contains("openrouter.ai")
        && (req.model.starts_with("anthropic/") || req.model.starts_with("google/gemini"))
}

/// Breakpoints on the system prompt and on the newest user message (D112).
pub fn add_cache_hints(body: &mut Value) {
    let Some(messages) = body["messages"].as_array_mut() else {
        return;
    };
    let last_user = messages.iter().rposition(|m| m["role"] == "user");
    for (i, m) in messages.iter_mut().enumerate() {
        let first_system = i == 0 && m["role"] == "system";
        if !(first_system || Some(i) == last_user) {
            continue;
        }
        let parts = match m["content"].take() {
            Value::String(text) => vec![json!({ "type": "text", "text": text })],
            Value::Array(parts) => parts,
            other => vec![json!({ "type": "text", "text": other.as_str().unwrap_or_default() })],
        };
        let mut parts = parts;
        if let Some(last) = parts.iter_mut().rev().find(|p| p["type"] == "text") {
            last["cache_control"] = json!({ "type": "ephemeral" });
        }
        m["content"] = Value::Array(parts);
    }
}

#[derive(Default)]
struct PartialCall {
    id: String,
    name: String,
    arguments: String,
    /// What came beside the call (`extra_content`: Gemini's thought signature).
    extra: Option<Value>,
    progress: super::ToolStreamProgress,
}

/// Accumulates SSE `data:` payloads into events.
#[derive(Default)]
pub struct SseParser {
    /// The calls, in the order they started.
    calls: Vec<PartialCall>,
    /// Which call the fragments of a stream `index` belong to now.
    slots: BTreeMap<u64, usize>,
    stop_reason: Option<String>,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cached_tokens: Option<u64>,
    /// OpenRouter's `usage.cost` (dollars).
    cost: Option<f64>,
    finished: bool,
    /// The reply's `reasoning_content`, kept only for an API that wants it back.
    keep_reasoning: bool,
    reasoning: String,
}

impl SseParser {
    /// A parser for replies of the API at `base`.
    pub fn for_base(base: &str) -> Self {
        Self {
            keep_reasoning: dialect(base) == Dialect::DeepSeek,
            ..Self::default()
        }
    }

    pub fn line(&mut self, line: &str) -> Result<Vec<ChatEvent>> {
        let mut out = Vec::new();
        let Some(data) = line.strip_prefix("data:") else {
            return Ok(out);
        };
        let data = data.trim();
        if data == "[DONE]" {
            out.extend(self.finish());
            return Ok(out);
        }
        let v: Value = serde_json::from_str(data)?;
        if let Some(err) = v.get("error") {
            let msg = err
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("provider error");
            return Err(crate::error::Error::Ai(msg.to_string()));
        }
        if let Some(usage) = v.get("usage").filter(|u| u.is_object()) {
            self.input_tokens = usage.get("prompt_tokens").and_then(Value::as_u64);
            self.output_tokens = usage.get("completion_tokens").and_then(Value::as_u64);
            // OpenAI's automatic prefix cache (also DeepSeek's prompt_cache_hit_tokens).
            self.cached_tokens = usage
                .pointer("/prompt_tokens_details/cached_tokens")
                .or_else(|| usage.get("prompt_cache_hit_tokens"))
                .and_then(Value::as_u64);
            self.cost = usage
                .get("cost")
                .and_then(Value::as_f64)
                .filter(|c| *c >= 0.0);
        }
        for choice in v
            .get("choices")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let delta = choice.get("delta").or_else(|| choice.get("message"));
            if let Some(d) = delta {
                for key in ["reasoning_content", "reasoning"] {
                    if let Some(t) = d.get(key).and_then(Value::as_str).filter(|t| !t.is_empty()) {
                        if self.keep_reasoning && key == "reasoning_content" {
                            self.reasoning.push_str(t);
                        }
                        out.push(ChatEvent::Thinking {
                            text: t.to_string(),
                        });
                    }
                }
                match d.get("content") {
                    Some(Value::String(t)) if !t.is_empty() => out.push(ChatEvent::Text {
                        text: t.to_string(),
                    }),
                    // Parts: text and images (some providers answer that way, D381).
                    Some(Value::Array(parts)) => {
                        for p in parts {
                            if let Some(t) = p.get("text").and_then(Value::as_str) {
                                if !t.is_empty() {
                                    out.push(ChatEvent::Text {
                                        text: t.to_string(),
                                    });
                                }
                            } else if let Some(e) = image_event(p) {
                                out.push(e);
                            }
                        }
                    }
                    _ => {}
                }
                // OpenRouter's image models: `images` beside the text (D381).
                for p in d
                    .get("images")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    if let Some(e) = image_event(p) {
                        out.push(e);
                    }
                }
                for (n, call) in d
                    .get("tool_calls")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .enumerate()
                {
                    let index = call
                        .get("index")
                        .and_then(Value::as_u64)
                        .unwrap_or(n as u64);
                    let id = call
                        .get("id")
                        .and_then(Value::as_str)
                        .filter(|id| !id.is_empty());
                    // Some servers send parallel calls with the same index, or none: another
                    // id at an index is another call, not more of the first (which gave one
                    // call named `read_fileread_file` with both argument objects in a row).
                    let slot = match self.slots.get(&index) {
                        Some(&at)
                            if !id.is_some_and(|id| {
                                self.calls
                                    .get(at)
                                    .is_some_and(|c| !c.id.is_empty() && c.id != id)
                            }) =>
                        {
                            at
                        }
                        _ => {
                            self.calls.push(PartialCall::default());
                            self.slots.insert(index, self.calls.len() - 1);
                            self.calls.len() - 1
                        }
                    };
                    let Some(entry) = self.calls.get_mut(slot) else {
                        continue;
                    };
                    if let Some(id) = id {
                        entry.id = id.to_string();
                    }
                    if let Some(extra) = call.get("extra_content").filter(|e| e.is_object()) {
                        entry.extra = Some(extra.clone());
                    }
                    if let Some(f) = call.get("function") {
                        if let Some(name) = f.get("name").and_then(Value::as_str) {
                            entry.name.push_str(name);
                        }
                        match f.get("arguments") {
                            Some(Value::String(s)) => entry.arguments.push_str(s),
                            Some(Value::Object(_)) => entry.arguments = f["arguments"].to_string(),
                            _ => {}
                        }
                    }
                    if let Some(e) = entry
                        .progress
                        .update(&entry.id, &entry.name, &entry.arguments)
                    {
                        out.push(e);
                    }
                }
            }
            if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
                self.stop_reason = Some(reason.to_string());
            }
        }
        Ok(out)
    }

    /// Emits assembled tool calls and the final Done (once).
    pub fn finish(&mut self) -> Vec<ChatEvent> {
        if self.finished {
            return Vec::new();
        }
        self.finished = true;
        self.slots.clear();
        let mut out: Vec<ChatEvent> = Vec::new();
        // What must come back with this reply, kept with it like a thinking block.
        let reasoning = std::mem::take(&mut self.reasoning);
        if !reasoning.is_empty() {
            out.push(ChatEvent::Reasoning {
                block: json!({ "type": REASONING_BLOCK, "text": reasoning }),
            });
        }
        for (i, c) in std::mem::take(&mut self.calls).into_iter().enumerate() {
            let id = if c.id.is_empty() {
                format!("call_{i}")
            } else {
                c.id
            };
            if let Some(extra) = c.extra {
                out.push(ChatEvent::Reasoning {
                    block: json!({ "type": CALL_EXTRA_BLOCK, "id": id, "extra_content": extra }),
                });
            }
            out.push(ChatEvent::ToolCall {
                id,
                name: c.name,
                arguments: if c.arguments.trim().is_empty() {
                    json!({})
                } else {
                    serde_json::from_str(&c.arguments).unwrap_or(Value::String(c.arguments))
                },
            });
        }
        out.push(ChatEvent::Done {
            stop_reason: self.stop_reason.clone().unwrap_or_else(|| "stop".into()),
            input_tokens: self.input_tokens,
            output_tokens: self.output_tokens,
            cache_read_tokens: self.cached_tokens,
            cache_write_tokens: None,
            cost: self.cost,
        });
        out
    }
}

/// An image from OpenAI's Images API (`gpt-image-*`, `dall-e-*`, D381): `/images/generations`,
/// the bytes as base64 (`b64_json`). Its media type and data, one per image asked for.
pub async fn generate_image(
    client: &reqwest::Client,
    base: &str,
    key: Option<String>,
    model: &str,
    prompt: &str,
    size: Option<&str>,
) -> Result<Vec<(String, String)>> {
    let mut body = json!({ "model": model, "prompt": prompt, "n": 1 });
    if let Some(s) = size.filter(|s| !s.is_empty()) {
        body["size"] = json!(s);
    }
    // DALL·E answers with a link unless asked for the bytes; gpt-image always sends them.
    if model.starts_with("dall-e") {
        body["response_format"] = json!("b64_json");
    }
    let response = with_key(client.post(api(base, "images/generations")), key)
        .json(&body)
        .send()
        .await
        .map_err(http_error)?;
    if !response.status().is_success() {
        return Err(error_body(response).await);
    }
    let v: Value = response.json().await.map_err(http_error)?;
    let format = v
        .get("output_format")
        .and_then(Value::as_str)
        .unwrap_or("png")
        .to_string();
    Ok(v.get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|d| d.get("b64_json").and_then(Value::as_str))
        .map(|b| (format!("image/{format}"), b.to_string()))
        .collect())
}

pub async fn chat<F: FnMut(ChatEvent)>(
    client: &reqwest::Client,
    req: &ChatRequest,
    key: Option<String>,
    mut emit: F,
    seen: &mut super::SeenLimits,
) -> Result<()> {
    let mut body = request_body(req);
    let dialect = dialect(&req.provider.base_url);
    // Asked again without a setting the server's 400 names (`refused_setting`), once for each:
    // OpenAI's reasoning models refuse `max_tokens` and `temperature`, which every title,
    // summary and commit message sends.
    let mut tried: Vec<Refused> = Vec::new();
    let response = loop {
        let response = with_key(
            client.post(api(&req.provider.base_url, "chat/completions")),
            key.clone(),
        )
        .json(&body)
        .send()
        .await
        .map_err(http_error)?;
        super::note_limits(seen, &response);
        if response.status().is_success() {
            break response;
        }
        let bad_request = response.status() == reqwest::StatusCode::BAD_REQUEST;
        let err = error_body(response).await;
        match refused_setting(&err.to_string())
            .filter(|r| bad_request && !tried.contains(r) && applies(*r, dialect))
        {
            Some(refused) if without_refused(&mut body, refused) => tried.push(refused),
            _ => return Err(err),
        }
    };
    let mut stream = response.bytes_stream();
    let mut lines = LineBuffer::default();
    let mut parser = SseParser::for_base(&req.provider.base_url);
    while let Some(chunk) = super::next_chunk(&mut stream).await {
        let chunk = chunk?;
        for line in lines.push(&chunk) {
            for event in parser.line(&line)? {
                emit(event);
            }
        }
    }
    if let Some(line) = lines.finish() {
        for event in parser.line(&line)? {
            emit(event);
        }
    }
    // A complete reply has a finish_reason or [DONE]; without either it was cut off.
    if !parser.finished && parser.stop_reason.is_none() {
        return Err(super::cut_off());
    }
    for event in parser.finish() {
        emit(event);
    }
    Ok(())
}
