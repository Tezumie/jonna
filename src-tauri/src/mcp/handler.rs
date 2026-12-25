//! The MCP request handler: lists tools/resources from the catalog and forwards calls/reads.

use std::sync::{Arc, RwLock};

use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
    ListResourcesResult, ListToolsResult, PaginatedRequestParams, ReadResourceRequestParams,
    ReadResourceResponse, ReadResourceResult, Resource, ResourceContents, ServerCapabilities,
    ServerConfig, Tool,
};
use rmcp::service::RequestContext;
use rmcp::{ErrorData as McpError, RoleServer, ServerHandler};
use serde_json::{json, Map, Value};

use super::{tool_name, Bridge, BridgeRequest, Catalog, ToolSpec};

pub(super) const FIND: &str = "ide_find_commands";
pub(super) const RUN: &str = "ide_run_command";

pub(super) const INSTRUCTIONS: &str =
    "Tools are the IDE's commands (the same ones its UI uses). Core tools are listed; find more with ide_find_commands and run them with ide_run_command. Read ide:// resources for state (ide://workspace, ide://editors/active, ide://diagnostics, ide://terminals, ide://layout…). Paths may be relative to the workspace root. To show the user a file use editor_openFile, and to start, open or switch to a project use agent_openFolder (it opens the folder in the IDE and the chat moves there): not the system's open command, nor a session or directory switch of your own. To show, run or test a page (a dev server, an HTML file, a site) use browser_open: it opens in the IDE's own browser pane, which the user sees, and the browser commands read and drive it; that is the default, not Chrome or the system's browser. To control a real Chrome, Edge or Brave on the user's computer, when the user asks for it or the page needs their own sign-in, use browser_launchExternal (or browser_connectExternal for the window they have open), then the browser commands on tab \"external\"; nothing needs installing. Commands that change things may ask the user first. This IDE is not VS Code: before describing its menus, keys or settings, or changing the IDE itself, run help_agentGuide (what the IDE offers agents and where its documentation is). To add a feature to the IDE (an extension, mod or plugin), run it with { \"topic\": \"extensions\" } first: the IDE has its own extension format and also runs VS Code extensions.";

#[derive(Clone)]
pub struct IdeServer {
    pub catalog: Arc<RwLock<Catalog>>,
    pub bridge: Arc<Bridge>,
}

fn object(schema: Value) -> Arc<Map<String, Value>> {
    match schema {
        Value::Object(map) => Arc::new(map),
        _ => Arc::new(Map::from_iter([("type".to_string(), json!("object"))])),
    }
}

fn tool_for(spec: &ToolSpec) -> Tool {
    Tool::new(
        tool_name(&spec.command),
        format!("{}. {}", spec.title, spec.description),
        object(spec.input_schema.clone()),
    )
}

fn client_name(context: &RequestContext<RoleServer>) -> String {
    context
        .peer
        .peer_info()
        .map(|info| info.client_info.name.clone())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "MCP client".into())
}

/// The chat key the request's token carried (`Bearer <token>.<key>`, D419), if any.
fn chat_of(context: &RequestContext<RoleServer>) -> Option<String> {
    context
        .extensions
        .get::<hyper::http::request::Parts>()
        .and_then(|parts| parts.headers.get(hyper::header::AUTHORIZATION))
        .and_then(|value| super::http::chat_key(value.as_bytes()))
}

/// A picture in a command's result is at most this much base64 (about 9 MB of image).
const MAX_IMAGE_BASE64: usize = 12 * 1024 * 1024;

/// The pictures in a command's result, taken out of it (D489): a `png` field (a screenshot as
/// base64) and an `images` list of `{ mime, data }`. They go to the client as image content,
/// which a model sees; left in the JSON they were a wall of base64 text. Each field is
/// replaced by a note, so the text still says a picture came with it.
fn take_images(value: &mut Value) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let Some(map) = value.as_object_mut() else {
        return out;
    };
    let fits = |data: &str| !data.is_empty() && data.len() <= MAX_IMAGE_BASE64;
    if let Some(Value::String(png)) = map.get("png") {
        if fits(png) {
            out.push(("image/png".to_string(), png.clone()));
            map.insert("png".into(), Value::String("(the picture follows)".into()));
        }
    }
    if let Some(Value::Array(list)) = map.get("images") {
        let found: Vec<(String, String)> = list
            .iter()
            .filter_map(|entry| {
                let data = entry.get("data")?.as_str()?;
                let mime = entry.get("mime")?.as_str()?;
                (fits(data) && mime.starts_with("image/"))
                    .then(|| (mime.to_string(), data.to_string()))
            })
            .take(8)
            .collect();
        if !found.is_empty() && found.len() == list.len() {
            let note = format!("({} picture(s) follow)", found.len());
            map.insert("images".into(), Value::String(note));
            out.extend(found);
        }
    }
    out
}

fn text_result(value: &Value, is_error: bool) -> CallToolResponse {
    let mut value = value.clone();
    let images = take_images(&mut value);
    let text = match &value {
        Value::String(s) => s.clone(),
        Value::Null => "done".into(),
        other => serde_json::to_string_pretty(other).unwrap_or_default(),
    };
    let mut content = vec![ContentBlock::text(text)];
    content.extend(
        images
            .into_iter()
            .map(|(mime, data)| ContentBlock::image(data, mime)),
    );
    if is_error {
        CallToolResult::error(content).into()
    } else {
        CallToolResult::success(content).into()
    }
}

impl IdeServer {
    fn tools(&self) -> Vec<ToolSpec> {
        self.catalog
            .read()
            .map(|c| c.tools.clone())
            .unwrap_or_default()
    }

    async fn run(
        &self,
        client: String,
        chat: Option<String>,
        command: String,
        input: Value,
    ) -> CallToolResponse {
        let id = self.bridge.next_id();
        let request = BridgeRequest::Call {
            id,
            client,
            chat,
            command,
            input,
        };
        match self.bridge.ask(id, request).await {
            Ok(value) => text_result(&value, false),
            Err(message) => text_result(&Value::String(message), true),
        }
    }

    fn find(&self, query: &str) -> Value {
        let q = query.to_lowercase();
        let words: Vec<&str> = q.split_whitespace().collect();
        let hits: Vec<Value> = self
            .tools()
            .into_iter()
            .filter(|t| {
                let hay = format!("{} {} {}", t.command, t.title, t.description).to_lowercase();
                words.iter().all(|w| hay.contains(w))
            })
            .take(30)
            .map(|t| {
                json!({ "command": t.command, "title": t.title, "description": t.description,
                        "inputSchema": t.input_schema, "readOnly": t.read_only })
            })
            .collect();
        json!({ "commands": hits, "note": "Run one with ide_run_command { command, input }." })
    }
}

impl ServerHandler for IdeServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(
            ServerCapabilities::builder()
                .enable_tools()
                .enable_resources()
                .build(),
        )
        .with_server_info(Implementation::new(
            crate::product_term_program(),
            env!("CARGO_PKG_VERSION"),
        ))
        .with_instructions(INSTRUCTIONS)
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, McpError> {
        let mut tools: Vec<Tool> = self
            .tools()
            .iter()
            .filter(|t| t.core)
            .map(tool_for)
            .collect();
        tools.push(Tool::new(
            FIND,
            "Search the IDE's commands (beyond the listed tools) by words in their id, title or description. Returns ids, descriptions and input schemas.",
            object(json!({ "type": "object", "properties": { "query": { "type": "string" } }, "required": ["query"] })),
        ));
        tools.push(Tool::new(
            RUN,
            "Run any IDE command by id (see ide_find_commands) with its input object.",
            object(json!({ "type": "object", "properties": {
                "command": { "type": "string" }, "input": { "type": "object" } }, "required": ["command"] })),
        ));
        Ok(ListToolsResult::with_all_items(tools))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, McpError> {
        let args = Value::Object(request.arguments.clone().unwrap_or_default());
        let client = client_name(&context);
        let chat = chat_of(&context);
        let name = request.name.as_ref();
        if name == FIND {
            let query = args
                .get("query")
                .and_then(Value::as_str)
                .unwrap_or_default();
            return Ok(text_result(&self.find(query), false));
        }
        if name == RUN {
            let command = args
                .get("command")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if !self.tools().iter().any(|t| t.command == command) {
                return Ok(text_result(
                    &json!(format!(
                        "Unknown command \"{command}\"; use ide_find_commands."
                    )),
                    true,
                ));
            }
            let input = args.get("input").cloned().unwrap_or_else(|| json!({}));
            return Ok(self.run(client, chat, command.to_string(), input).await);
        }
        match self
            .tools()
            .into_iter()
            .find(|t| tool_name(&t.command) == name)
        {
            Some(tool) => Ok(self.run(client, chat, tool.command, args).await),
            None => Err(McpError::invalid_params(
                format!("unknown tool {name}"),
                None,
            )),
        }
    }

    async fn list_resources(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListResourcesResult, McpError> {
        let resources = self
            .catalog
            .read()
            .map(|c| c.resources.clone())
            .unwrap_or_default()
            .into_iter()
            .map(|r| {
                Resource::new(r.uri.clone(), r.uri)
                    .with_description(r.description)
                    .with_mime_type("application/json")
            })
            .collect();
        Ok(ListResourcesResult::with_all_items(resources))
    }

    async fn read_resource(
        &self,
        request: ReadResourceRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<ReadResourceResponse, McpError> {
        let uri = request.uri.clone();
        let id = self.bridge.next_id();
        let ask = BridgeRequest::Read {
            id,
            client: client_name(&context),
            chat: chat_of(&context),
            uri: uri.clone(),
        };
        match self.bridge.ask(id, ask).await {
            Ok(value) => {
                let text = serde_json::to_string_pretty(&value).unwrap_or_default();
                let contents = ResourceContents::text(text, uri).with_mime_type("application/json");
                Ok(ReadResourceResult::new(vec![contents]).into())
            }
            Err(message) => Err(McpError::resource_not_found(message, None)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn pictures_leave_the_text_and_come_as_images() {
        let mut shot = json!({ "png": "AAAA", "width": 10 });
        assert_eq!(
            take_images(&mut shot),
            vec![("image/png".to_string(), "AAAA".to_string())]
        );
        assert_eq!(shot["png"], "(the picture follows)");
        assert_eq!(shot["width"], 10);

        let mut made = json!({
            "result": "ok",
            "images": [{ "mime": "image/jpeg", "data": "BBBB" }, { "mime": "image/png", "data": "CC" }]
        });
        assert_eq!(take_images(&mut made).len(), 2);
        assert_eq!(made["images"], "(2 picture(s) follow)");

        // A count, a list of names, or anything that isn't pictures stays as it was.
        let mut other = json!({ "images": 3, "png": "" });
        assert!(take_images(&mut other).is_empty());
        assert_eq!(other["images"], 3);
        let mut mixed = json!({ "images": [{ "mime": "text/plain", "data": "x" }] });
        assert!(take_images(&mut mixed).is_empty());
        assert!(mixed["images"].is_array());
        let mut text = json!("just text");
        assert!(take_images(&mut text).is_empty());
    }
}
