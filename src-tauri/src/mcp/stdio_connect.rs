//! The IDE's executable as a stdio MCP server that finds the running IDE by itself (D497):
//! `<the IDE's binary> --mcp [--folder <dir>] [--user-data-dir <dir>]`. That line goes into
//! another app's configuration (Claude Desktop, Claude Code, Cursor…) once and stays right: the
//! server's port and token change with every start, and this proxy reads the current ones from
//! what each window announces in `<data>/mcp/<pid>.json` (mod.rs, written while `mcp.enabled` is
//! on).
//!
//! - **Which window:** with `--folder`, the window that has that folder open; else the one that
//!   had the focus last. The choice holds until that window goes away.
//! - **No window (yet):** the proxy answers `initialize` itself and offers `ide_open`, which
//!   starts the IDE (on a folder, when one is given) and connects; nothing starts unasked,
//!   since apps start their MCP servers when they start themselves. A window that opens later
//!   is found within seconds, and the app is told its tools changed.
//! - **The IDE restarted:** the next call finds the new address, starts a session there and is
//!   sent again.
//!
//! The session with the window's server is the proxy's own (the app's `initialize` is repeated
//! there with the app's name, which the IDE shows when it asks the user). Messages are bridged
//! by `stdio_proxy::Proxy`, as for the IDE's own chats.

use std::collections::HashSet;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use super::handler::{FIND, INSTRUCTIONS, RUN};
use super::stdio_proxy::{check_url, error_reply, stdio, Failure, Proxy};
use super::{read_announcements, Announcement};
use crate::instances::{self, Entry};

/// The flag that turns the binary into this proxy.
pub const FLAG: &str = "--mcp";
/// The proxy's own tool.
pub const OPEN: &str = "ide_open";
/// The id of the proxy's own `initialize` at a window's server (its answer isn't the app's).
const INIT_ID: &str = "ide-connect-initialize";
/// How often a lost or missing window is looked for.
const WATCH_EVERY: Duration = Duration::from_secs(3);
/// How long `ide_open` waits for the window it started.
const START_WAIT: Duration = Duration::from_secs(60);
/// A window's server answers `initialize` within this, or the next one is tried.
const INIT_TIMEOUT: Duration = Duration::from_secs(8);
/// The protocol versions answered as asked; anything else gets the last.
const VERSIONS: [&str; 4] = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];

/// What the command line asked for.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Options {
    /// Only the window with this folder (canonical).
    pub folder: Option<String>,
    /// The profile folder (`--user-data-dir`, test runs).
    pub user_data_dir: Option<PathBuf>,
}

/// The arguments after the flag.
pub fn parse_args(args: impl IntoIterator<Item = OsString>) -> Result<Options, String> {
    let mut options = Options::default();
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        let name = arg.to_string_lossy().into_owned();
        let mut value = |what: &str| {
            args.next()
                .filter(|v| !v.is_empty())
                .ok_or_else(|| format!("{name}: {what} is missing"))
        };
        match name.as_str() {
            "--folder" => options.folder = Some(canonical(Path::new(&value("the folder")?))),
            "--user-data-dir" => {
                options.user_data_dir = Some(PathBuf::from(value("the folder")?));
            }
            other => return Err(format!("{other}: not an option of {FLAG}")),
        }
    }
    Ok(options)
}

fn canonical(path: &Path) -> String {
    std::fs::canonicalize(path)
        .map(crate::store::simplify)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

/// The announced servers to try, the best first. `windows`: the registry's entries with whether
/// each answers. With `folder`, only the windows that have it open; else every window, the one
/// focused last first. An announcement whose window is registered but gone is left out; one
/// with no registration at all (the registry didn't start) comes last.
pub fn order(
    announced: Vec<Announcement>,
    windows: &[(Entry, bool)],
    folder: Option<&str>,
) -> Vec<Announcement> {
    let mut found: Vec<(u64, Announcement)> = announced
        .into_iter()
        .filter_map(|a| {
            let window = windows.iter().find(|(e, _)| e.pid == a.pid);
            match (window, folder) {
                (Some((_, false)), _) => None,
                (Some((entry, true)), Some(folder)) => entry
                    .folder
                    .as_deref()
                    .is_some_and(|f| instances::same_folder(f, folder))
                    .then_some((entry.focused_ms.max(1), a)),
                (Some((entry, true)), None) => Some((entry.focused_ms.max(1), a)),
                (None, Some(_)) => None,
                (None, None) => Some((0, a)),
            }
        })
        .collect();
    found.sort_by_key(|(focused, _)| std::cmp::Reverse(*focused));
    found.into_iter().map(|(_, a)| a).collect()
}

/// What the proxy asks of the computer (the tests stand in for it).
pub trait World: Send + Sync {
    /// The announced servers of live windows, the best first (`order`).
    fn servers(&self, folder: Option<&str>) -> Vec<Announcement>;
    /// The folder the window of `pid` has open.
    fn folder_of(&self, pid: u32) -> Option<String>;
    /// Whether a window is open (with `folder`, when given), announced or not.
    fn window_open(&self, folder: Option<&str>) -> bool;
    /// Whether this announcement still stands.
    fn still_there(&self, server: &Announcement) -> bool;
    /// Starts the IDE, on `folder` when given.
    fn start(&self, folder: Option<&str>) -> Result<(), String>;
}

/// The real computer: the app's data folder.
struct Disk {
    data: PathBuf,
    #[cfg_attr(not(feature = "desktop"), allow(dead_code))]
    user_data_dir: Option<PathBuf>,
}

impl Disk {
    fn windows(&self) -> Vec<Entry> {
        instances::read_entries(&self.data.join("windows"))
            .into_iter()
            .map(|(_, e)| e)
            .collect()
    }
}

impl World for Disk {
    fn servers(&self, folder: Option<&str>) -> Vec<Announcement> {
        let announced = read_announcements(&self.data.join("mcp"));
        // Only the windows that announce a server are asked whether they're there.
        let windows: Vec<(Entry, bool)> = self
            .windows()
            .into_iter()
            .filter(|e| announced.iter().any(|a| a.pid == e.pid))
            .map(|e| {
                let alive = instances::alive(&e);
                (e, alive)
            })
            .collect();
        order(announced, &windows, folder)
    }

    fn folder_of(&self, pid: u32) -> Option<String> {
        self.windows()
            .into_iter()
            .find(|e| e.pid == pid)
            .and_then(|e| e.folder)
    }

    fn window_open(&self, folder: Option<&str>) -> bool {
        self.windows().iter().any(|e| {
            folder.is_none_or(|wanted| {
                e.folder
                    .as_deref()
                    .is_some_and(|f| instances::same_folder(f, wanted))
            }) && instances::alive(e)
        })
    }

    fn still_there(&self, server: &Announcement) -> bool {
        read_announcements(&self.data.join("mcp"))
            .iter()
            .any(|a| a == server)
    }

    fn start(&self, folder: Option<&str>) -> Result<(), String> {
        // A running window starts it: whatever started this proxy (an app that keeps the
        // programs it starts in a sandbox of its own), the new window is the user's own program.
        let mut live: Vec<Entry> = self
            .windows()
            .into_iter()
            .filter(instances::alive)
            .collect();
        live.sort_by_key(|e| std::cmp::Reverse(e.focused_ms));
        let request = instances::Request::Window {
            folder: folder.map(String::from),
        };
        if live.iter().any(|entry| {
            instances::send(entry, &request, Duration::from_secs(5)).is_ok_and(|(r, _)| r.ok)
        }) {
            return Ok(());
        }
        // Started from inside another app's package (Windows), the IDE would read and write
        // that package's copy of its data folder: a second, half-empty profile.
        if self.user_data_dir.is_none() && in_app_package() {
            return Err("The IDE can't be started from this app: the app keeps the programs it starts in a sandbox of its own, where the IDE would get a different data folder. Open the IDE yourself, then try again.".into());
        }
        #[cfg(feature = "desktop")]
        {
            instances::client::start_window(self.user_data_dir.as_deref(), folder.map(Path::new))
                .map_err(|e| format!("The IDE didn't start: {e}"))
        }
        #[cfg(not(feature = "desktop"))]
        {
            Err("This program has no window to start.".into())
        }
    }
}

/// Whether this process runs with another app's package identity (Windows: a program started by
/// a packaged app is kept in that app's container, with the app's own copy of `%APPDATA%`).
fn in_app_package() -> bool {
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

/// The connection to one window's server.
struct Upstream {
    proxy: Arc<Proxy>,
    server: Announcement,
    listener: tokio::task::JoinHandle<()>,
}

/// The proxy's state for one run.
pub struct Connector {
    options: Options,
    world: Arc<dyn World>,
    out: Arc<dyn Fn(String) + Send + Sync>,
    /// The app's `initialize` parameters (its name and what it can do), repeated at a window.
    client: Mutex<Option<Value>>,
    /// The app said `notifications/initialized`: it can be told that its tools changed.
    ready: AtomicBool,
    upstream: tokio::sync::RwLock<Option<Upstream>>,
    /// One search for a window at a time.
    connecting: tokio::sync::Mutex<()>,
    /// The `tools/list` requests a window is answering (their ids as JSON): `ide_open` is
    /// added to the answers.
    listing: Arc<Mutex<HashSet<String>>>,
}

fn text_result(id: &Value, text: &str, is_error: bool) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "result": {
        "content": [{ "type": "text", "text": text }], "isError": is_error } })
    .to_string()
}

fn result(id: &Value, result: Value) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string()
}

/// The proxy's own tool, as `tools/list` gives it.
pub fn open_tool() -> Value {
    json!({
        "name": OPEN,
        "description": "Starts the IDE on this computer when it isn't running, or opens a folder in it (a window that already has the folder is used), and connects to that window. Without a folder it connects to the window used last. The IDE's other tools work once this has succeeded.",
        "inputSchema": { "type": "object", "properties": {
            "folder": { "type": "string", "description": "Absolute path of the folder to open." } } },
    })
}

/// The tools while no window is connected: the proxy's own, and the two that reach every
/// command, so an app that never asks for the list again can still use the IDE afterwards.
pub fn offline_tools() -> Value {
    json!([
        open_tool(),
        { "name": FIND,
          "description": "Search the IDE's commands by words in their id, title or description. Returns ids, descriptions and input schemas. Needs the IDE running: call ide_open first.",
          "inputSchema": { "type": "object", "properties": { "query": { "type": "string" } }, "required": ["query"] } },
        { "name": RUN,
          "description": "Run any IDE command by id (see ide_find_commands) with its input object. Needs the IDE running: call ide_open first.",
          "inputSchema": { "type": "object", "properties": {
              "command": { "type": "string" }, "input": { "type": "object" } }, "required": ["command"] } },
    ])
}

/// The proxy's answer to the app's `initialize`.
pub fn initialize_result(params: Option<&Value>) -> Value {
    let asked = params
        .and_then(|p| p.get("protocolVersion"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let version = VERSIONS
        .iter()
        .find(|v| **v == asked)
        .copied()
        .unwrap_or("2025-06-18");
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": { "listChanged": true }, "resources": { "listChanged": true } },
        "serverInfo": { "name": crate::product_term_program(), "version": env!("CARGO_PKG_VERSION") },
        "instructions": format!("{INSTRUCTIONS} When a tool answers that the IDE isn't running or isn't connected, call {OPEN} (with a folder to open that project), then try again."),
    })
}

impl Connector {
    pub fn new(
        options: Options,
        world: Arc<dyn World>,
        out: Arc<dyn Fn(String) + Send + Sync>,
    ) -> Self {
        Self {
            options,
            world,
            out,
            client: Mutex::new(None),
            ready: AtomicBool::new(false),
            upstream: tokio::sync::RwLock::new(None),
            connecting: tokio::sync::Mutex::new(()),
            listing: Arc::new(Mutex::new(HashSet::new())),
        }
    }

    async fn current(&self) -> Option<(Arc<Proxy>, Announcement)> {
        self.upstream
            .read()
            .await
            .as_ref()
            .map(|up| (up.proxy.clone(), up.server.clone()))
    }

    /// Tells the app its tools and resources changed (a window came or went).
    fn changed(&self) {
        if !self.ready.load(Ordering::SeqCst) {
            return;
        }
        for what in ["tools", "resources"] {
            (self.out)(
                json!({ "jsonrpc": "2.0", "method": format!("notifications/{what}/list_changed") })
                    .to_string(),
            );
        }
    }

    /// What a window's server writes, on its way to the app: the answer to the proxy's own
    /// `initialize` stops here (`initialized` says whether it succeeded), and `ide_open` joins
    /// the answers to `tools/list`.
    fn window_out(
        &self,
        initialized: Arc<Mutex<Option<bool>>>,
    ) -> Arc<dyn Fn(String) + Send + Sync> {
        let out = self.out.clone();
        let listing = self.listing.clone();
        Arc::new(move |line: String| {
            let waiting = initialized.lock().is_ok_and(|i| i.is_none());
            let lists = listing.lock().is_ok_and(|l| !l.is_empty());
            // Everything else passes through unread (a screenshot is megabytes of text).
            if !waiting && !lists {
                return out(line);
            }
            let Ok(mut message) = serde_json::from_str::<Value>(&line) else {
                return out(line);
            };
            if message.get("method").is_some() {
                return out(line);
            }
            let id = message.get("id").cloned().unwrap_or(Value::Null);
            if waiting && id == INIT_ID {
                if let Ok(mut i) = initialized.lock() {
                    *i = Some(message.get("result").is_some());
                }
                return;
            }
            let listed = listing.lock().is_ok_and(|mut l| l.remove(&id.to_string()));
            if listed {
                if let Some(tools) = message
                    .pointer_mut("/result/tools")
                    .and_then(Value::as_array_mut)
                {
                    tools.insert(0, open_tool());
                    return out(message.to_string());
                }
            }
            out(line)
        })
    }

    /// Starts a session at one window's server; None when it doesn't answer as the IDE's.
    async fn connect_to(&self, server: &Announcement) -> Option<Upstream> {
        let url = check_url(&server.url).ok()?;
        let initialized = Arc::new(Mutex::new(None));
        let proxy = Arc::new(Proxy::new(
            url,
            &server.token,
            self.window_out(initialized.clone()),
        ));
        let params = self
            .client
            .lock()
            .ok()
            .and_then(|c| c.clone())
            .unwrap_or_else(|| {
                json!({ "protocolVersion": "2025-06-18", "capabilities": {},
                        "clientInfo": { "name": "MCP client", "version": "0" } })
            });
        let hello =
            json!({ "jsonrpc": "2.0", "id": INIT_ID, "method": "initialize", "params": params })
                .to_string();
        let sent = tokio::time::timeout(INIT_TIMEOUT, proxy.send(hello, true)).await;
        let answered = initialized.lock().ok().and_then(|i| *i) == Some(true);
        // Whatever came (or didn't): nothing later is taken for that answer.
        if let Ok(mut i) = initialized.lock() {
            i.get_or_insert(false);
        }
        if !matches!(sent, Ok(Ok(()))) || !answered {
            return None;
        }
        let ready = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }).to_string();
        proxy.send(ready, false).await.ok()?;
        let listener = tokio::spawn(proxy.clone().listen());
        Some(Upstream {
            proxy,
            server: server.clone(),
            listener,
        })
    }

    /// Puts a connection in place of the current one (which ends).
    async fn adopt(&self, upstream: Upstream) -> Arc<Proxy> {
        let proxy = upstream.proxy.clone();
        let old = self.upstream.write().await.replace(upstream);
        if let Some(old) = old {
            old.listener.abort();
            tokio::spawn(async move { old.proxy.close().await });
        }
        self.changed();
        proxy
    }

    /// The connection, looking for a window when there's none.
    async fn ensure(&self) -> Option<Arc<Proxy>> {
        if let Some((proxy, _)) = self.current().await {
            return Some(proxy);
        }
        let _one = self.connecting.lock().await;
        if let Some((proxy, _)) = self.current().await {
            return Some(proxy);
        }
        for server in self.servers(self.options.folder.clone()).await {
            if let Some(upstream) = self.connect_to(&server).await {
                return Some(self.adopt(upstream).await);
            }
        }
        None
    }

    async fn servers(&self, folder: Option<String>) -> Vec<Announcement> {
        let world = self.world.clone();
        tokio::task::spawn_blocking(move || world.servers(folder.as_deref()))
            .await
            .unwrap_or_default()
    }

    /// Forgets a connection that stopped answering (if it's still the current one).
    async fn lose(&self, proxy: &Arc<Proxy>) {
        let mut guard = self.upstream.write().await;
        if guard
            .as_ref()
            .is_some_and(|up| Arc::ptr_eq(&up.proxy, proxy))
        {
            if let Some(up) = guard.take() {
                up.listener.abort();
            }
            drop(guard);
            self.changed();
        }
    }

    /// Why nothing is connected, in words the model can act on.
    async fn why(&self) -> String {
        let world = self.world.clone();
        let folder = self.options.folder.clone();
        let wanted = folder.clone();
        let open = tokio::task::spawn_blocking(move || {
            (
                world.window_open(wanted.as_deref()),
                wanted.is_some() && world.window_open(None),
            )
        })
        .await
        .unwrap_or((false, false));
        match (open, folder) {
            ((true, _), _) => "The IDE is open, but other apps can't reach it: its MCP server is off. In the IDE, run the command \"Connect another app\" (or turn on the setting mcp.enabled), then try again.".into(),
            ((false, true), Some(folder)) => format!("No window of the IDE has {folder} open. Call {OPEN} to open it there."),
            _ => format!("The IDE isn't running. Call {OPEN} to start it (with a folder to open a project), or open it yourself."),
        }
    }

    /// The answer to a request while no window is connected.
    async fn offline(&self, method: &str, id: &Value) -> String {
        match method {
            "tools/list" => result(id, json!({ "tools": offline_tools() })),
            "resources/list" => result(id, json!({ "resources": [] })),
            "resources/templates/list" => result(id, json!({ "resourceTemplates": [] })),
            "prompts/list" => result(id, json!({ "prompts": [] })),
            "tools/call" => text_result(id, &self.why().await, true),
            _ => error_reply(id, &self.why().await),
        }
    }

    /// `ide_open`: connects to the window with the folder (or any), starting the IDE if needed.
    async fn open(&self, id: &Value, arguments: Option<&Value>) -> String {
        let asked = arguments
            .and_then(|a| a.get("folder"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|f| !f.is_empty());
        let wanted = match asked {
            Some(folder) => {
                let path = Path::new(folder);
                if !path.is_absolute() || !path.is_dir() {
                    return text_result(
                        id,
                        &format!(
                            "{folder}: not a folder on this computer (give its absolute path)."
                        ),
                        true,
                    );
                }
                Some(canonical(path))
            }
            None => None,
        };
        if let (Some(wanted), Some(pinned)) = (&wanted, &self.options.folder) {
            if !instances::same_folder(wanted, pinned) {
                return text_result(
                    id,
                    &format!("This connection is set up for {pinned} only (its --folder option)."),
                    true,
                );
            }
        }
        let target = wanted.or_else(|| self.options.folder.clone());
        let connected = |folder: Option<String>| {
            let place = folder.map_or_else(String::new, |f| format!(" ({f})"));
            format!("Connected to the IDE{place}. Its tools are available now; if they aren't listed, use {FIND} and {RUN}.")
        };
        // Already there?
        if let Some((_, server)) = self.current().await {
            let folder = self.folder_of(server.pid).await;
            let same = match (&target, &folder) {
                (None, _) => true,
                (Some(t), Some(f)) => instances::same_folder(t, f),
                (Some(_), None) => false,
            };
            if same {
                return text_result(id, &connected(folder), false);
            }
        } else if target.is_none() {
            if self.ensure().await.is_some() {
                let folder = match self.current().await {
                    Some((_, server)) => self.folder_of(server.pid).await,
                    None => None,
                };
                return text_result(id, &connected(folder), false);
            }
            let world = self.world.clone();
            let open = tokio::task::spawn_blocking(move || world.window_open(None))
                .await
                .unwrap_or(false);
            if open {
                return text_result(id, &self.why().await, true);
            }
        }
        // The window that has the folder comes forward, or a new one starts.
        let world = self.world.clone();
        let folder = target.clone();
        let started = tokio::task::spawn_blocking(move || world.start(folder.as_deref()))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        if let Err(message) = started {
            return text_result(id, &message, true);
        }
        let deadline = tokio::time::Instant::now() + START_WAIT;
        while tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let _one = self.connecting.lock().await;
            for server in self.servers(target.clone()).await {
                // The window already connected is the one asked for (it took the folder).
                if self.current().await.is_some_and(|(_, s)| s == server) {
                    return text_result(id, &connected(self.folder_of(server.pid).await), false);
                }
                if let Some(upstream) = self.connect_to(&server).await {
                    let pid = upstream.server.pid;
                    self.adopt(upstream).await;
                    return text_result(id, &connected(self.folder_of(pid).await), false);
                }
            }
        }
        text_result(id, "The IDE was started, but no window answered within a minute. If it is open, its MCP server may be off: in the IDE, run the command \"Connect another app\" (or turn on the setting mcp.enabled), then try again.", true)
    }

    async fn folder_of(&self, pid: u32) -> Option<String> {
        let world = self.world.clone();
        tokio::task::spawn_blocking(move || world.folder_of(pid))
            .await
            .ok()
            .flatten()
    }

    /// A request of the app's: answered by the window, or by the proxy when there's none.
    async fn request(&self, method: &str, id: Value, message: &Value, line: String) {
        if method == "ping" {
            return (self.out)(result(&id, json!({})));
        }
        if method == "tools/call"
            && message.pointer("/params/name").and_then(Value::as_str) == Some(OPEN)
        {
            let answer = self.open(&id, message.pointer("/params/arguments")).await;
            return (self.out)(answer);
        }
        let key = id.to_string();
        // Twice: a window that went away (or restarted) is looked for once more.
        for _ in 0..2 {
            let Some(proxy) = self.ensure().await else {
                break;
            };
            if method == "tools/list" {
                if let Ok(mut listing) = self.listing.lock() {
                    listing.insert(key.clone());
                }
            }
            let sent = proxy.send(line.clone(), false).await;
            if sent.is_err() {
                if let Ok(mut listing) = self.listing.lock() {
                    listing.remove(&key);
                }
            }
            match sent {
                Ok(()) => return,
                Err(Failure::Unreachable(_) | Failure::Refused(_)) => self.lose(&proxy).await,
                Err(Failure::Other(message)) => return (self.out)(error_reply(&id, &message)),
            }
        }
        let answer = self.offline(method, &id).await;
        (self.out)(answer);
    }

    /// One line from the app.
    pub async fn handle(self: Arc<Self>, line: String) {
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            eprintln!("{FLAG}: skipped a line that isn't a JSON-RPC message");
            return;
        };
        if !message.is_object() {
            return;
        }
        let method = message.get("method").and_then(Value::as_str);
        let id = message.get("id").filter(|id| !id.is_null()).cloned();
        match (method, id) {
            (Some("initialize"), Some(id)) => {
                let params = message.get("params").cloned();
                (self.out)(result(&id, initialize_result(params.as_ref())));
                if let Ok(mut client) = self.client.lock() {
                    *client = params;
                }
                // The window is looked for now, so the app's first list is the real one.
                self.ensure().await;
            }
            (Some("notifications/initialized"), None) => self.ready.store(true, Ordering::SeqCst),
            (Some(method), Some(id)) => self.request(method, id, &message, line.clone()).await,
            // The app's notifications and its answers to the window's requests: passed on.
            _ => {
                if let Some((proxy, _)) = self.current().await {
                    if let Err(failure) = proxy.send(line, false).await {
                        eprintln!("{FLAG}: {}", failure.message());
                    }
                }
            }
        }
    }

    /// Looks after the connection: a window that went away is noticed, one that opened is found.
    async fn watch(self: Arc<Self>) {
        loop {
            tokio::time::sleep(WATCH_EVERY).await;
            // Before the app said hello there's no name to connect with.
            if self.client.lock().is_ok_and(|c| c.is_none()) {
                continue;
            }
            if let Some((proxy, server)) = self.current().await {
                let world = self.world.clone();
                let there = tokio::task::spawn_blocking(move || world.still_there(&server))
                    .await
                    .unwrap_or(true);
                if there {
                    continue;
                }
                self.lose(&proxy).await;
            }
            self.ensure().await;
        }
    }

    /// Runs until `lines` ends: requests side by side (one waiting for the user's permission
    /// doesn't hold up the rest), everything else in order.
    pub async fn pump(self: Arc<Self>, mut lines: tokio::sync::mpsc::UnboundedReceiver<String>) {
        let watcher = tokio::spawn(self.clone().watch());
        let mut running: Vec<tokio::task::JoinHandle<()>> = Vec::new();
        while let Some(line) = lines.recv().await {
            let request = serde_json::from_str::<Value>(&line).is_ok_and(|m| {
                let method = m.get("method").and_then(Value::as_str);
                method.is_some_and(|name| name != "initialize")
                    && m.get("id").is_some_and(|id| !id.is_null())
            });
            if request {
                running.push(tokio::spawn(self.clone().handle(line)));
            } else {
                self.clone().handle(line).await;
            }
            running.retain(|task| !task.is_finished());
        }
        watcher.abort();
        for task in running {
            task.abort();
        }
        if let Some(up) = self.upstream.write().await.take() {
            up.listener.abort();
            up.proxy.close().await;
        }
    }
}

/// Started as the self-finding proxy: runs it and returns the exit code; None when this isn't
/// such a run.
pub fn client() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    if args.next()? != FLAG {
        return None;
    }
    let mut options = match parse_args(args) {
        Ok(options) => options,
        Err(message) => {
            eprintln!("{FLAG}: {message}");
            return Some(2);
        }
    };
    if options.user_data_dir.is_none() {
        options.user_data_dir = std::env::var_os("IDE_USER_DATA_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
    }
    let data = instances::registry_dir(options.user_data_dir.as_deref())
        .and_then(|windows| windows.parent().map(Path::to_path_buf));
    let Some(data) = data else {
        eprintln!("{FLAG}: the IDE's data folder wasn't found");
        return Some(1);
    };
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(e) => {
            eprintln!("{FLAG}: {e}");
            return Some(1);
        }
    };
    let (out, lines) = stdio(FLAG);
    let world = Arc::new(Disk {
        data,
        user_data_dir: options.user_data_dir.clone(),
    });
    let connector = Arc::new(Connector::new(options, world, out));
    runtime.block_on(connector.pump(lines));
    Some(0)
}

#[cfg(test)]
#[path = "stdio_connect_tests.rs"]
mod tests;
