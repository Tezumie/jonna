//! MCP server (Model Context Protocol, `rmcp`, Streamable HTTP) so external agents such as Claude
//! Code can drive the IDE. Off by default; when started it listens on 127.0.0.1 on a random port
//! and requires the per-session token as `Authorization: Bearer <token>`.
//!
//! Tools are dispatcher commands (`agent: "core"` listed directly; `discoverable` ones through
//! `ide_find_commands` / `ide_run_command`), resources are `ide://` state paths. Both live in the
//! frontend, so the catalog is pushed here (`mcp_set_catalog`) and every call is forwarded to the
//! webview over a Channel (`bridge.rs`) and answered with `mcp_respond`; the frontend runs it as
//! caller `{ kind: "mcp", client }` under the permission policy.

mod bridge;
mod handler;
mod http;
pub mod ide_ws;
pub mod oauth;
pub mod remote;
pub mod stdio_connect;
pub mod stdio_proxy;
pub mod stream;

use std::sync::{Arc, Mutex, RwLock};

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio_util::sync::CancellationToken;

use crate::error::{Error, Result};
pub use bridge::{Bridge, BridgeRequest};

/// One command offered as a tool.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSpec {
    /// Command id, e.g. "editor.openFile" (the MCP tool name is derived: dots → underscores).
    pub command: String,
    pub title: String,
    pub description: String,
    /// JSON Schema of the input (an object schema).
    pub input_schema: serde_json::Value,
    /// "core" tools are listed; "discoverable" ones are found with `ide_find_commands`.
    pub core: bool,
    pub read_only: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ResourceSpec {
    pub uri: String,
    pub description: String,
}

#[derive(Debug, Default)]
pub struct Catalog {
    pub tools: Vec<ToolSpec>,
    pub resources: Vec<ResourceSpec>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpInfo {
    pub url: String,
    pub port: u16,
    pub token: String,
}

struct Running {
    info: McpInfo,
    cancel: CancellationToken,
    info_file: std::path::PathBuf,
    /// Where this window is announced to other apps (`announce`), while it is.
    announced: Option<std::path::PathBuf>,
}

/// A window's server as other apps find it (D497): `<data>/mcp/<pid>.json`, written while the
/// server runs with `mcp.enabled` on. The self-finding proxy (stdio_connect.rs) reads these.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Announcement {
    pub url: String,
    pub token: String,
    pub pid: u32,
}

/// The announcements in `dir` (unreadable ones are skipped).
pub fn read_announcements(dir: &std::path::Path) -> Vec<Announcement> {
    let Ok(list) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    list.flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| {
            let text = std::fs::read_to_string(e.path()).ok()?;
            serde_json::from_str::<Announcement>(&text).ok()
        })
        .collect()
}

/// Announcements left by windows that are gone (a crash): nothing listens on their port.
fn remove_dead_announcements(dir: &std::path::Path, own: u32) {
    let Ok(list) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in list.flatten() {
        let path = entry.path();
        if path.extension().is_none_or(|x| x != "json") {
            continue;
        }
        let announced = std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str::<Announcement>(&text).ok());
        let listening = announced.as_ref().is_some_and(|a| {
            a.pid != own
                && reqwest::Url::parse(&a.url)
                    .ok()
                    .and_then(|u| u.port())
                    .is_some_and(|port| {
                        std::net::TcpStream::connect_timeout(
                            &std::net::SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, port)),
                            std::time::Duration::from_millis(200),
                        )
                        .is_ok()
                    })
        });
        if !listening {
            let _ = std::fs::remove_file(&path);
        }
    }
}

fn write_info_file(path: &std::path::Path, info: &McpInfo) -> Result<()> {
    let json = serde_json::to_vec_pretty(info)?;
    crate::store::atomic_write_private(path, &json)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

#[derive(Default)]
pub struct McpService {
    running: Mutex<Option<Running>>,
    catalog: Arc<RwLock<Catalog>>,
    bridge: Arc<Bridge>,
    /// OAuth sign-ins to remote MCP servers under way (D204).
    pub oauth: oauth::Flows,
    /// Claude Code's IDE integration: the lock file and its WebSocket server (D204).
    pub ide: ide_ws::IdeIntegration,
    /// Remote servers' standing GET streams (D207).
    pub streams: stream::Streams,
}

/// MCP tool names allow `[a-zA-Z0-9_-]`; command ids use dots.
pub fn tool_name(command: &str) -> String {
    command.replace('.', "_")
}

fn new_token() -> Result<String> {
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|e| Error::Invalid(format!("no randomness: {e}")))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

impl McpService {
    /// Starts the server (or returns the running one). `requests` receives forwarded calls.
    /// The URL and token are also written to `info_file` (readable only by the user on Unix) so
    /// tools on this machine can connect without copying them from the UI.
    pub async fn start(
        &self,
        requests: Channel<BridgeRequest>,
        info_file: std::path::PathBuf,
    ) -> Result<McpInfo> {
        self.bridge.set_channel(requests);
        if let Some(running) = self.lock()?.as_ref() {
            return Ok(running.info.clone());
        }
        let token = new_token()?;
        let cancel = CancellationToken::new();
        let port = http::serve(
            self.catalog.clone(),
            self.bridge.clone(),
            token.clone(),
            cancel.clone(),
        )
        .await?;
        let info = McpInfo {
            url: format!("http://127.0.0.1:{port}/mcp"),
            port,
            token,
        };
        write_info_file(&info_file, &info)?;
        *self.lock()? = Some(Running {
            info: info.clone(),
            cancel,
            info_file,
            announced: None,
        });
        Ok(info)
    }

    /// Announces this window's server to other apps on this computer (`on`), or takes the
    /// announcement back. `dir` is `<data>/mcp`; a server that isn't running announces nothing.
    pub fn announce(&self, dir: &std::path::Path, on: bool) -> Result<()> {
        let mut guard = self.lock()?;
        let Some(running) = guard.as_mut() else {
            return Ok(());
        };
        if let Some(path) = running.announced.take() {
            let _ = std::fs::remove_file(path);
        }
        if !on {
            return Ok(());
        }
        let pid = std::process::id();
        std::fs::create_dir_all(dir)?;
        remove_dead_announcements(dir, pid);
        let path = dir.join(format!("{pid}.json"));
        let json = serde_json::to_vec_pretty(&Announcement {
            url: running.info.url.clone(),
            token: running.info.token.clone(),
            pid,
        })?;
        crate::store::atomic_write_private(&path, &json)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
        }
        running.announced = Some(path);
        Ok(())
    }

    pub fn stop(&self) -> Result<()> {
        if let Some(running) = self.lock()?.take() {
            running.cancel.cancel();
            // Another window's server may have written the file since: only ours is removed.
            let ours = std::fs::read_to_string(&running.info_file)
                .ok()
                .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
                .is_none_or(|v| {
                    v.get("token").and_then(|t| t.as_str()) == Some(&running.info.token)
                });
            if ours {
                let _ = std::fs::remove_file(&running.info_file);
            }
            if let Some(path) = &running.announced {
                let _ = std::fs::remove_file(path);
            }
        }
        self.bridge.fail_all("The IDE's MCP server stopped.");
        Ok(())
    }

    pub fn info(&self) -> Result<Option<McpInfo>> {
        Ok(self.lock()?.as_ref().map(|r| r.info.clone()))
    }

    pub fn set_catalog(&self, tools: Vec<ToolSpec>, resources: Vec<ResourceSpec>) -> Result<()> {
        let mut catalog = self
            .catalog
            .write()
            .map_err(|_| Error::Invalid("catalog lock poisoned".into()))?;
        *catalog = Catalog { tools, resources };
        Ok(())
    }

    pub fn respond(&self, id: u64, result: std::result::Result<serde_json::Value, String>) {
        self.bridge.respond(id, result);
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Option<Running>>> {
        self.running
            .lock()
            .map_err(|_| Error::Invalid("mcp lock poisoned".into()))
    }
}

#[cfg(test)]
mod tests;
