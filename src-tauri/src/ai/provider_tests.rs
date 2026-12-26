//! What each provider's API must be sent beyond plain Chat Completions / Messages: reasoning
//! that has to come back (DeepSeek), a tool call's thought signature (Gemini), and how
//! `think: false` is said where thinking is on unless asked otherwise.

use serde_json::{json, Value};

use super::anthropic::{self, thinking_off, ThinkingOff};
use super::openai::{
    self, dialect, refused_setting, without_refused, Dialect, Refused, SseParser, SHORT_REPLY_FLOOR,
};
use super::*;

const DEEPSEEK: &str = "https://api.deepseek.com/v1";
const GEMINI: &str = "https://generativelanguage.googleapis.com/v1beta/openai";
const OPENAI: &str = "https://api.openai.com/v1";

fn message(role: &str, content: &str) -> Message {
    Message {
        role: role.into(),
        content: content.into(),
        tool_calls: vec![],
        tool_call_id: None,
        tool_name: None,
        images: vec![],
        thinking_blocks: vec![],
        tool_refs: vec![],
    }
}

fn request(kind: ProviderKind, base: &str, model: &str) -> ChatRequest {
    ChatRequest {
        provider: Provider {
            id: "p".into(),
            kind,
            base_url: base.into(),
        },
        model: model.into(),
        messages: vec![message("user", "hi")],
        tools: vec![],
        think: None,
        temperature: None,
        context_length: None,
        max_tokens: None,
        cache_ttl: None,
        effort: None,
        keep_alive: None,
        no_cache: true,
        modalities: None,
        hosted_search: None,
        deferred_tools: vec![],
        loaded_tools: vec![],
        trim_at: None,
    }
}

fn tool() -> ToolSpec {
    ToolSpec {
        name: "read_file".into(),
        description: "Read".into(),
        parameters: json!({"type": "object"}),
    }
}

/// A reply that called `read_file`, with what the parser kept beside it.
fn called(blocks: Vec<Value>) -> Message {
    Message {
        tool_calls: vec![ToolCall {
            id: "c1".into(),
            name: "read_file".into(),
            arguments: json!({"path": "a"}),
        }],
        thinking_blocks: blocks,
        ..message("assistant", "")
    }
}

fn events(parser: &mut SseParser, lines: &[&str]) -> Vec<ChatEvent> {
    let mut out = Vec::new();
    for line in lines {
        out.extend(parser.line(line).unwrap());
    }
    out
}

#[test]
fn the_api_is_told_by_its_host() {
    assert_eq!(dialect(DEEPSEEK), Dialect::DeepSeek);
    assert_eq!(dialect("https://api.deepseek.com"), Dialect::DeepSeek);
    assert_eq!(dialect(GEMINI), Dialect::Gemini);
    assert_eq!(dialect(OPENAI), Dialect::OpenAi);
    assert_eq!(dialect("https://openrouter.ai/api/v1"), Dialect::Plain);
    assert_eq!(dialect("http://127.0.0.1:1234/v1"), Dialect::Plain);
    // A name that only ends like one is another host.
    assert_eq!(dialect("https://notdeepseek.com/v1"), Dialect::Plain);
    assert_eq!(dialect("not a url"), Dialect::Plain);
}

#[test]
fn deepseek_reasoning_is_kept_and_comes_back() {
    let lines = [
        r#"data: {"choices":[{"delta":{"reasoning_content":"The file "}}]}"#,
        r#"data: {"choices":[{"delta":{"reasoning_content":"is needed."}}]}"#,
        r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_file","arguments":"{\"path\":\"a\"}"}}]}}]}"#,
        r#"data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}"#,
        "data: [DONE]",
    ];
    let got = events(&mut SseParser::for_base(DEEPSEEK), &lines);
    let block = json!({ "type": "reasoning_content", "text": "The file is needed." });
    assert!(got.contains(&ChatEvent::Reasoning {
        block: block.clone()
    }));
    // Shown as thinking as before.
    assert!(got.contains(&ChatEvent::Thinking {
        text: "The file ".into()
    }));
    // Another server's reasoning is only shown: nothing is kept to send back.
    let plain = events(&mut SseParser::for_base("http://127.0.0.1:8080/v1"), &lines);
    assert!(!plain
        .iter()
        .any(|e| matches!(e, ChatEvent::Reasoning { .. })));

    let mut req = request(ProviderKind::Openai, DEEPSEEK, "deepseek-flash");
    req.tools = vec![tool()];
    req.messages.push(called(vec![block.clone()]));
    let body = openai::request_body(&req);
    assert_eq!(
        body["messages"][1]["reasoning_content"],
        "The file is needed."
    );
    // Thinking is left as the API has it (on) unless it was asked off.
    assert!(body.get("thinking").is_none());
    // Sent to no other API: an unknown field of a message is refused by strict ones.
    req.provider.base_url = OPENAI.into();
    let body = openai::request_body(&req);
    assert!(body["messages"][1].get("reasoning_content").is_none());
}

#[test]
fn deepseek_thinking_is_turned_off_when_asked() {
    let mut req = request(ProviderKind::Openai, DEEPSEEK, "deepseek-flash");
    req.think = Some(false);
    req.max_tokens = Some(24);
    let body = openai::request_body(&req);
    assert_eq!(body["thinking"], json!({ "type": "disabled" }));
    // Off is off: the reply needs no more room than was asked.
    assert_eq!(body["max_tokens"], 24);
    req.think = Some(true);
    assert!(openai::request_body(&req).get("thinking").is_none());
}

#[test]
fn deepseek_refusing_a_reply_without_its_reasoning_is_asked_without_thinking() {
    let refused = refused_setting(
        "The `reasoning_content` in the thinking mode must be passed back to the API. (400)",
    );
    assert_eq!(refused, Some(Refused::ReasoningContent));
    let mut req = request(ProviderKind::Openai, DEEPSEEK, "deepseek-flash");
    req.messages.push(called(vec![]));
    let mut body = openai::request_body(&req);
    assert!(without_refused(&mut body, Refused::ReasoningContent));
    assert_eq!(body["thinking"]["type"], "disabled");
    // Once: a second refusal is the turn's error.
    assert!(!without_refused(&mut body, Refused::ReasoningContent));
}

#[test]
fn gemini_thought_signatures_come_back_with_their_calls() {
    let lines = [
        r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","extra_content":{"google":{"thought_signature":"SIG"}},"function":{"name":"read_file","arguments":"{\"path\":\"a\"}"}}]}}]}"#,
        r#"data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"c2","type":"function","function":{"name":"read_file","arguments":"{\"path\":\"b\"}"}}]}}]}"#,
        r#"data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}"#,
        "data: [DONE]",
    ];
    let got = events(&mut SseParser::for_base(GEMINI), &lines);
    let block = json!({
        "type": "tool_call_extra",
        "id": "c1",
        "extra_content": { "google": { "thought_signature": "SIG" } },
    });
    let kept: Vec<&ChatEvent> = got
        .iter()
        .filter(|e| matches!(e, ChatEvent::Reasoning { .. }))
        .collect();
    // Only the first of parallel calls is signed.
    assert_eq!(
        kept,
        vec![&ChatEvent::Reasoning {
            block: block.clone()
        }]
    );

    let mut req = request(ProviderKind::Openai, GEMINI, "gemini-helium");
    req.messages.push(called(vec![block.clone()]));
    let body = openai::request_body(&req);
    assert_eq!(
        body["messages"][1]["tool_calls"][0]["extra_content"]["google"]["thought_signature"],
        "SIG"
    );
    // Another call's signature isn't this call's.
    req.messages[1].tool_calls[0].id = "other".into();
    let body = openai::request_body(&req);
    assert!(body["messages"][1]["tool_calls"][0]
        .get("extra_content")
        .is_none());
    // And no other API gets the field.
    let mut req = request(ProviderKind::Openai, OPENAI, "gpt-6.2-sol");
    req.messages.push(called(vec![block]));
    let body = openai::request_body(&req);
    assert!(body["messages"][1]["tool_calls"][0]
        .get("extra_content")
        .is_none());
}

#[test]
fn gemini_refusing_an_unsigned_call_is_asked_with_the_documented_placeholder() {
    let refused = refused_setting(
        "Function call is missing a thought_signature in functionCall parts. (400)",
    );
    assert_eq!(refused, Some(Refused::ThoughtSignature));
    let mut req = request(ProviderKind::Openai, GEMINI, "gemini-helium");
    let signed = json!({
        "type": "tool_call_extra",
        "id": "c1",
        "extra_content": { "google": { "thought_signature": "SIG" } },
    });
    req.messages.push(called(vec![signed]));
    req.messages.push(called(vec![]));
    let mut body = openai::request_body(&req);
    assert!(without_refused(&mut body, Refused::ThoughtSignature));
    let signature = |body: &Value, at: usize| {
        body["messages"][at]["tool_calls"][0]["extra_content"]["google"]["thought_signature"]
            .clone()
    };
    // A real signature stays; the call without one gets the placeholder.
    assert_eq!(signature(&body, 1), "SIG");
    assert_eq!(signature(&body, 2), "skip_thought_signature_validator");
    assert!(!without_refused(&mut body, Refused::ThoughtSignature));
}

#[test]
fn a_short_reply_gets_room_where_thinking_cannot_be_turned_off() {
    // OpenAI: its own name for the limit, low effort, and room for the reasoning.
    let mut req = request(ProviderKind::Openai, OPENAI, "gpt-6.2-sol");
    req.think = Some(false);
    req.max_tokens = Some(24);
    let body = openai::request_body(&req);
    assert_eq!(body["reasoning_effort"], "low");
    assert_eq!(body["max_completion_tokens"], SHORT_REPLY_FLOOR);
    assert!(body.get("max_tokens").is_none());
    // A model that doesn't reason is asked as before, by the current name.
    req.model = "gpt-4.1-mini".into();
    let body = openai::request_body(&req);
    assert!(body.get("reasoning_effort").is_none());
    assert_eq!(body["max_completion_tokens"], 24);
    // A summary's own limit and effort stay.
    req.model = "gpt-6.2-sol".into();
    req.max_tokens = Some(1500);
    let body = openai::request_body(&req);
    assert!(body.get("reasoning_effort").is_none());
    assert_eq!(body["max_completion_tokens"], 1500);
    // A turn (thinking not asked off) is untouched.
    req.think = None;
    req.max_tokens = Some(24);
    let body = openai::request_body(&req);
    assert!(body.get("reasoning_effort").is_none());
    assert_eq!(body["max_completion_tokens"], 24);

    // Gemini 3 and later: cannot be turned off, only lowered.
    let mut req = request(ProviderKind::Openai, GEMINI, "gemini-helium");
    req.think = Some(false);
    req.max_tokens = Some(48);
    let body = openai::request_body(&req);
    assert_eq!(body["reasoning_effort"], "low");
    assert_eq!(body["max_tokens"], SHORT_REPLY_FLOOR);
    // Gemini 2.5: "low" is a thinking budget there; only the room.
    req.model = "gemini-2.5-flash-lite".into();
    let body = openai::request_body(&req);
    assert!(body.get("reasoning_effort").is_none());
    assert_eq!(body["max_tokens"], SHORT_REPLY_FLOOR);

    // Any other server: as asked.
    let mut req = request(ProviderKind::Openai, "http://127.0.0.1:1234/v1", "qwen3");
    req.think = Some(false);
    req.max_tokens = Some(24);
    let body = openai::request_body(&req);
    assert_eq!(body["max_tokens"], 24);
    assert!(body.get("reasoning_effort").is_none());
    assert!(body.get("thinking").is_none());
}

#[test]
fn a_refused_reasoning_effort_is_left_out() {
    let refused = refused_setting(
        "Unsupported parameter: 'reasoning_effort' is not supported with this model. (400)",
    );
    assert_eq!(refused, Some(Refused::ReasoningEffort));
    let mut body = json!({ "reasoning_effort": "low" });
    assert!(without_refused(&mut body, Refused::ReasoningEffort));
    assert!(body.get("reasoning_effort").is_none());
    assert!(!without_refused(&mut body, Refused::ReasoningEffort));
}

#[test]
fn which_claude_models_can_stop_thinking() {
    for (model, expected) in [
        ("claude-fable-5-2", ThinkingOff::Never),
        ("claude-mythos-5-2", ThinkingOff::Never),
        ("claude-opus-5-6", ThinkingOff::Never),
        ("claude-opus-5-5", ThinkingOff::Never),
        ("claude-sonnet-5-6", ThinkingOff::Never),
        ("claude-sonnet-5-5", ThinkingOff::Never),
        ("claude-haiku-5-5", ThinkingOff::Disabled),
        ("claude-opus-5", ThinkingOff::DisabledWithoutTools),
        ("claude-sonnet-5", ThinkingOff::Disabled),
        ("claude-sonnet-5-20260301", ThinkingOff::Disabled),
        ("claude-opus-4-8", ThinkingOff::ByDefault),
        ("claude-sonnet-4-6", ThinkingOff::ByDefault),
        ("claude-haiku-4-5-20251001", ThinkingOff::ByDefault),
        ("claude-3-5-haiku-latest", ThinkingOff::ByDefault),
        ("anthropic.claude-opus-5-5", ThinkingOff::Never),
        // One not known yet: the newer models all think.
        ("claude-opus-6", ThinkingOff::Never),
        ("claude-haiku-5-7", ThinkingOff::Never),
    ] {
        assert_eq!(thinking_off(model), expected, "{model}");
    }
}

#[test]
fn claude_is_asked_not_to_think_the_way_each_model_takes_it() {
    let base = "https://api.anthropic.com";
    let title = |model: &str| {
        let mut req = request(ProviderKind::Anthropic, base, model);
        req.think = Some(false);
        req.max_tokens = Some(24);
        req
    };
    // Thinks regardless: room for it, and low effort.
    let body = anthropic::request_body(&title("claude-opus-5-6"), false);
    assert!(body.get("thinking").is_none());
    assert_eq!(body["max_tokens"], SHORT_REPLY_FLOOR);
    assert_eq!(body["output_config"]["effort"], "low");
    // Takes `disabled`: the reply is as short as asked.
    let body = anthropic::request_body(&title("claude-haiku-5-5"), false);
    assert_eq!(body["thinking"], json!({ "type": "disabled" }));
    assert_eq!(body["max_tokens"], 24);
    assert!(body.get("output_config").is_none());
    // Off unless asked: nothing to say.
    let body = anthropic::request_body(&title("claude-opus-4-8"), false);
    assert!(body.get("thinking").is_none());
    assert_eq!(body["max_tokens"], 24);
    assert!(body.get("output_config").is_none());

    // A turn with thinking set to off: turned off where the model takes it with tools…
    let turn = |model: &str, effort: Option<&str>| {
        let mut req = request(ProviderKind::Anthropic, base, model);
        req.think = Some(false);
        req.max_tokens = Some(64_000);
        req.tools = vec![tool()];
        req.effort = effort.map(str::to_string);
        anthropic::request_body(&req, false)
    };
    assert_eq!(
        turn("claude-haiku-5-5", None)["thinking"]["type"],
        "disabled"
    );
    assert_eq!(
        turn("claude-sonnet-5", None)["thinking"]["type"],
        "disabled"
    );
    // …not at the efforts where it is refused, nor on the model that then writes calls as text.
    assert!(turn("claude-haiku-5-5", Some("xhigh"))
        .get("thinking")
        .is_none());
    assert!(turn("claude-opus-5", None).get("thinking").is_none());
    // Where it cannot be: the turn is as the user set it (their effort, their limit).
    let body = turn("claude-sonnet-5-6", None);
    assert!(body.get("thinking").is_none());
    assert!(body.get("output_config").is_none());
    assert_eq!(body["max_tokens"], 64_000);
    let body = turn("claude-sonnet-5-6", Some("high"));
    assert_eq!(body["output_config"]["effort"], "high");

    // Thinking asked for is unchanged.
    let mut req = request(ProviderKind::Anthropic, base, "claude-haiku-5-5");
    req.think = Some(true);
    let body = anthropic::request_body(&req, false);
    assert_eq!(body["thinking"]["type"], "adaptive");
}

#[test]
fn thinking_turned_off_is_not_asked_to_drop_stale_blocks() {
    use super::anthropic::{body_for, Replay};
    let mut req = request(
        ProviderKind::Anthropic,
        "https://api.anthropic.com",
        "claude-haiku-5-5",
    );
    req.think = Some(false);
    // `disabled` takes no other field.
    let body = body_for(&req, Replay::DropStale, false);
    assert_eq!(body["thinking"], json!({ "type": "disabled" }));
    req.think = Some(true);
    let body = body_for(&req, Replay::DropStale, false);
    assert!(body["thinking"]["block_binding"].is_object());
}

#[test]
fn what_another_api_wants_back_is_not_sent_to_claude() {
    let mut req = request(
        ProviderKind::Anthropic,
        "https://api.anthropic.com",
        "claude-sonnet-5-6",
    );
    req.messages.push(Message {
        content: "Reading it.".into(),
        ..called(vec![
            json!({ "type": "reasoning_content", "text": "The file is needed." }),
            json!({ "type": "tool_call_extra", "id": "c1", "extra_content": { "google": {} } }),
        ])
    });
    let body = anthropic::request_body(&req, false);
    let content = body["messages"][1]["content"].as_array().unwrap();
    let kinds: Vec<&str> = content.iter().filter_map(|b| b["type"].as_str()).collect();
    assert_eq!(kinds, vec!["text", "tool_use"]);
}

#[test]
fn the_current_transcription_model_gets_no_single_language() {
    let form = |model: &str| {
        String::from_utf8_lossy(&super::transcribe::multipart(
            "b",
            b"audio",
            "audio/webm",
            model,
            Some("de"),
            Some("names"),
        ))
        .into_owned()
    };
    assert!(form("whisper-large-v3-turbo").contains("name=\"language\""));
    let current = form("gpt-transcribe");
    assert!(!current.contains("name=\"language\""));
    assert!(current.contains("name=\"prompt\""));
    assert!(current.contains("name=\"response_format\""));
}
