use std::convert::Infallible;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Request, Response};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};

use super::*;

fn announced(pid: u32) -> Announcement {
    Announcement {
        url: format!("http://127.0.0.1:{}/mcp", 4000 + pid),
        token: "t".into(),
        pid,
    }
}

fn window(pid: u32, folder: Option<&str>, focused_ms: u64) -> Entry {
    Entry {
        pid,
        port: 1,
        token: "w".into(),
        folder: folder.map(String::from),
        focused_ms,
    }
}

#[test]
fn the_window_used_last_comes_first_and_a_folder_picks_its_window() {
    let windows = [
        (window(1, Some("C:/work/api"), 10), true),
        (window(2, Some("C:/work/site"), 30), true),
        (window(3, Some("C:/work/old"), 99), false),
    ];
    let all = vec![announced(1), announced(2), announced(3), announced(4)];
    // The last focused first; a registered window that's gone is left out; one that never
    // registered comes last.
    let pids = |list: Vec<Announcement>| list.iter().map(|a| a.pid).collect::<Vec<_>>();
    assert_eq!(pids(order(all.clone(), &windows, None)), [2, 1, 4]);
    // Pinned to a folder: only its window, however the path is written.
    assert_eq!(
        pids(order(all.clone(), &windows, Some("C:\\work\\api\\"))),
        [1]
    );
    assert_eq!(
        pids(order(all, &windows, Some("C:/elsewhere"))),
        [] as [u32; 0]
    );
}

#[test]
fn the_options_after_the_flag() {
    let args = |list: &[&str]| list.iter().map(OsString::from).collect::<Vec<_>>();
    assert_eq!(parse_args(args(&[])), Ok(Options::default()));
    let parsed = parse_args(args(&[
        "--user-data-dir",
        "/p",
        "--folder",
        "/no/such/folder",
    ]));
    assert_eq!(
        parsed,
        Ok(Options {
            folder: Some("/no/such/folder".into()),
            user_data_dir: Some(PathBuf::from("/p")),
        })
    );
    assert!(parse_args(args(&["--folder"])).is_err());
    assert!(parse_args(args(&["--port", "1"])).is_err());
}

#[test]
fn the_proxy_answers_initialize_in_the_version_asked() {
    let known = initialize_result(Some(&json!({ "protocolVersion": "2025-03-26" })));
    assert_eq!(known["protocolVersion"], "2025-03-26");
    let unknown = initialize_result(Some(&json!({ "protocolVersion": "1999-01-01" })));
    assert_eq!(unknown["protocolVersion"], "2025-06-18");
    assert_eq!(unknown["capabilities"]["tools"]["listChanged"], true);
    assert!(unknown["instructions"].as_str().unwrap().contains(OPEN));
}

/// The computer as a test sees it.
#[derive(Default)]
struct FakeWorld {
    servers: Mutex<Vec<Announcement>>,
    /// What `start` makes appear.
    after_start: Mutex<Vec<Announcement>>,
    started: Mutex<Vec<Option<String>>>,
    window_open: AtomicBool,
}

impl World for FakeWorld {
    fn servers(&self, _folder: Option<&str>) -> Vec<Announcement> {
        self.servers.lock().unwrap().clone()
    }
    fn folder_of(&self, _pid: u32) -> Option<String> {
        Some("/work/api".into())
    }
    fn window_open(&self, _folder: Option<&str>) -> bool {
        self.window_open.load(Ordering::SeqCst)
    }
    fn still_there(&self, server: &Announcement) -> bool {
        self.servers.lock().unwrap().contains(server)
    }
    fn start(&self, folder: Option<&str>) -> Result<(), String> {
        self.started.lock().unwrap().push(folder.map(String::from));
        let mut appear = self.after_start.lock().unwrap();
        self.servers.lock().unwrap().append(&mut appear);
        Ok(())
    }
}

/// A stand-in for a window's server: it knows `initialize`, `tools/list` and `tools/call`,
/// and answers 404 to everything once `gone` (a server that restarted).
async fn fake_server(
    name: &'static str,
    gone: Arc<AtomicBool>,
    seen: Arc<Mutex<Vec<String>>>,
) -> Announcement {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                return;
            };
            let gone = gone.clone();
            let seen = seen.clone();
            tokio::spawn(async move {
                let service = service_fn(move |req: Request<Incoming>| {
                    let gone = gone.clone();
                    let seen = seen.clone();
                    async move {
                        let auth = req
                            .headers()
                            .get("authorization")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_string();
                        let http_method = req.method().to_string();
                        let body = req.into_body().collect().await.unwrap().to_bytes();
                        let msg: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                        let method = msg["method"].as_str().unwrap_or("").to_string();
                        let response = Response::builder();
                        let plain = |status: u16| {
                            Ok::<_, Infallible>(
                                Response::builder()
                                    .status(status)
                                    .body(Full::new(Bytes::new()))
                                    .unwrap(),
                            )
                        };
                        if auth != "Bearer t0k" {
                            return plain(401);
                        }
                        if gone.load(Ordering::SeqCst) {
                            return plain(404);
                        }
                        if http_method == "GET" {
                            return plain(405);
                        }
                        if http_method == "DELETE" {
                            return plain(200);
                        }
                        let id = msg["id"].clone();
                        let reply = match method.as_str() {
                            "initialize" => {
                                seen.lock().unwrap().push(format!(
                                    "{name} initialize {}",
                                    msg["params"]["clientInfo"]["name"].as_str().unwrap_or("-")
                                ));
                                json!({ "jsonrpc": "2.0", "id": id, "result": { "protocolVersion": "2025-06-18" } })
                            }
                            "tools/list" => json!({ "jsonrpc": "2.0", "id": id, "result": {
                                "tools": [{ "name": format!("{name}_tool") }] } }),
                            "tools/call" => json!({ "jsonrpc": "2.0", "id": id, "result": {
                                "content": [{ "type": "text", "text": format!("{name} ran") }] } }),
                            _ => return plain(202),
                        };
                        Ok(response
                            .header("content-type", "application/json")
                            .header("mcp-session-id", name)
                            .body(Full::new(Bytes::from(reply.to_string())))
                            .unwrap())
                    }
                });
                let _ = http1::Builder::new()
                    .serve_connection(TokioIo::new(stream), service)
                    .await;
            });
        }
    });
    Announcement {
        url: format!("http://127.0.0.1:{port}/mcp"),
        token: "t0k".into(),
        pid: u32::from(port),
    }
}

type Lines = Arc<Mutex<Vec<Value>>>;

fn connector(world: Arc<FakeWorld>) -> (Arc<Connector>, Lines) {
    let lines: Lines = Arc::default();
    let sink = lines.clone();
    let out: Arc<dyn Fn(String) + Send + Sync> = Arc::new(move |line: String| {
        sink.lock()
            .unwrap()
            .push(serde_json::from_str(&line).unwrap());
    });
    (
        Arc::new(Connector::new(Options::default(), world, out)),
        lines,
    )
}

async fn say(connector: &Arc<Connector>, message: Value) {
    connector.clone().handle(message.to_string()).await;
}

async fn hello(connector: &Arc<Connector>) {
    say(
        connector,
        json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "clientInfo": { "name": "desk-app", "version": "1" } } }),
    )
    .await;
    say(
        connector,
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
    )
    .await;
}

fn answer(lines: &Lines, id: i64) -> Value {
    lines
        .lock()
        .unwrap()
        .iter()
        .find(|m| m["id"] == id)
        .cloned()
        .unwrap_or(Value::Null)
}

fn tool_names(answer: &Value) -> Vec<String> {
    answer["result"]["tools"]
        .as_array()
        .map(|tools| {
            tools
                .iter()
                .filter_map(|t| t["name"].as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

#[tokio::test(flavor = "multi_thread")]
async fn with_no_window_the_proxy_answers_itself_and_says_what_to_do() {
    let world = Arc::new(FakeWorld::default());
    let (connector, lines) = connector(world.clone());
    hello(&connector).await;
    assert_eq!(
        answer(&lines, 0)["result"]["serverInfo"]["version"],
        env!("CARGO_PKG_VERSION")
    );
    say(
        &connector,
        json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
    )
    .await;
    assert_eq!(tool_names(&answer(&lines, 1)), [OPEN, FIND, RUN]);
    say(
        &connector,
        json!({ "jsonrpc": "2.0", "id": 2, "method": "resources/list" }),
    )
    .await;
    assert_eq!(answer(&lines, 2)["result"]["resources"], json!([]));
    say(
        &connector,
        json!({ "jsonrpc": "2.0", "id": 3, "method": "ping" }),
    )
    .await;
    assert_eq!(answer(&lines, 3)["result"], json!({}));
    let call = json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call",
        "params": { "name": RUN, "arguments": { "command": "editor.openFile" } } });
    say(&connector, call.clone()).await;
    let closed = answer(&lines, 4);
    assert_eq!(closed["result"]["isError"], true);
    assert!(closed["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("isn't running"));
    // A window that's open without its server: the answer says how to turn it on.
    world.window_open.store(true, Ordering::SeqCst);
    let mut again = call;
    again["id"] = json!(5);
    say(&connector, again).await;
    assert!(answer(&lines, 5)["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("mcp.enabled"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_running_window_is_found_and_its_tools_come_with_ide_open() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let server = fake_server("one", Arc::default(), seen.clone()).await;
    let world = Arc::new(FakeWorld::default());
    world.servers.lock().unwrap().push(server);
    let (connector, lines) = connector(world);
    hello(&connector).await;
    // The proxy's own session carries the app's name (the IDE shows it when it asks the user),
    // and its answer isn't passed on as the app's.
    assert_eq!(*seen.lock().unwrap(), ["one initialize desk-app"]);
    assert_eq!(
        lines
            .lock()
            .unwrap()
            .iter()
            .filter(|m| m["id"] == INIT_ID)
            .count(),
        0
    );
    say(
        &connector,
        json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
    )
    .await;
    assert_eq!(tool_names(&answer(&lines, 1)), [OPEN, "one_tool"]);
    say(
        &connector,
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "one_tool" } }),
    )
    .await;
    assert_eq!(answer(&lines, 2)["result"]["content"][0]["text"], "one ran");
    // Already connected: ide_open says so and starts nothing.
    say(
        &connector,
        json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": OPEN } }),
    )
    .await;
    assert!(answer(&lines, 3)["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .starts_with("Connected to the IDE (/work/api)"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_restarted_ide_is_found_again_and_the_call_is_sent_once_more() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let gone = Arc::new(AtomicBool::new(false));
    let first = fake_server("one", gone.clone(), seen.clone()).await;
    let second = fake_server("two", Arc::default(), seen.clone()).await;
    let world = Arc::new(FakeWorld::default());
    world.servers.lock().unwrap().push(first);
    let (connector, lines) = connector(world.clone());
    hello(&connector).await;
    // The IDE restarts: another port, another token (here the same), the old session unknown.
    gone.store(true, Ordering::SeqCst);
    *world.servers.lock().unwrap() = vec![second];
    say(
        &connector,
        json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": { "name": "x" } }),
    )
    .await;
    assert_eq!(answer(&lines, 7)["result"]["content"][0]["text"], "two ran");
    assert_eq!(
        *seen.lock().unwrap(),
        ["one initialize desk-app", "two initialize desk-app"]
    );
    // The app is told its tools changed (gone, then back).
    let changes = lines
        .lock()
        .unwrap()
        .iter()
        .filter(|m| m["method"] == "notifications/tools/list_changed")
        .count();
    assert!(changes >= 2, "{changes} list_changed");
}

#[tokio::test(flavor = "multi_thread")]
async fn ide_open_starts_the_ide_and_connects_to_its_window() {
    let server = fake_server("one", Arc::default(), Arc::default()).await;
    let world = Arc::new(FakeWorld::default());
    world.after_start.lock().unwrap().push(server);
    let (connector, lines) = connector(world.clone());
    hello(&connector).await;
    say(
        &connector,
        json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": OPEN, "arguments": {} } }),
    )
    .await;
    let opened = answer(&lines, 1);
    assert_eq!(opened["result"]["isError"], false, "{opened}");
    assert_eq!(*world.started.lock().unwrap(), [None]);
    say(
        &connector,
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
    )
    .await;
    assert_eq!(tool_names(&answer(&lines, 2)), [OPEN, "one_tool"]);
    // A folder that isn't one is refused before anything starts.
    say(
        &connector,
        json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call",
            "params": { "name": OPEN, "arguments": { "folder": "relative/path" } } }),
    )
    .await;
    assert_eq!(answer(&lines, 3)["result"]["isError"], true);
    assert_eq!(world.started.lock().unwrap().len(), 1);
}
