//! SQLite files for the database viewer (D472): the tables and views, a page of a table's rows,
//! and a query of the reader's own. Always read-only: the file is opened that way, a statement
//! that would change it fails, and `ATTACH` is refused (it would open any other file). A query
//! that runs long is stopped. Each call opens the file anew, so nothing stays locked.
use crate::error::{Error, Result};
use rusqlite::hooks::{AuthAction, Authorization};
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::Path;
use std::time::{Duration, Instant};

/// A cell's text past this is cut (the viewer shows that it was).
const MAX_TEXT: usize = 2000;
/// The most rows one call returns.
pub const MAX_ROWS: u32 = 1000;
/// How long a page of rows or a query may run.
const QUERY_TIME: Duration = Duration::from_secs(10);
/// How long counting a table's rows may take (the list shows no count past it).
const COUNT_TIME: Duration = Duration::from_millis(400);

fn bad(e: impl std::fmt::Display) -> Error {
    Error::Exec(e.to_string())
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    pub name: String,
    /// The declared type ("INTEGER", "TEXT", "" when none).
    pub kind: String,
    pub primary_key: bool,
    pub not_null: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Table {
    pub name: String,
    /// "table" or "view".
    pub kind: String,
    /// None when counting took too long.
    pub rows: Option<i64>,
    pub columns: Vec<Column>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub tables: Vec<Table>,
    pub size: u64,
    pub page_size: i64,
    pub encoding: String,
    pub user_version: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Rows {
    pub columns: Vec<String>,
    /// A cell: null, a number, text, `{"int": "…"}` (an integer a JS number can't hold),
    /// `{"blob": bytes}` or `{"text": "…", "more": chars}` (text that was cut).
    pub rows: Vec<Vec<Value>>,
    /// Rows in the table (a table's page); None for a query, or when counting took too long.
    pub total: Option<i64>,
    /// The query has more rows than were returned.
    pub truncated: bool,
}

/// True when the file starts as an SQLite database does.
pub fn is_sqlite(path: &Path) -> bool {
    use std::io::Read;
    let mut head = [0u8; 16];
    std::fs::File::open(path)
        .and_then(|mut f| f.read_exact(&mut head))
        .map(|()| head == *b"SQLite format 3\0")
        .unwrap_or(false)
}

fn open(path: &Path) -> Result<Connection> {
    if !is_sqlite(path) {
        return Err(bad("This file isn't an SQLite database."));
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let mut conn = Connection::open_with_flags(path, flags).map_err(bad)?;
    conn.busy_timeout(Duration::from_millis(1500))
        .map_err(bad)?;
    // A database in WAL mode needs its -shm file, which a folder that can't be written (or a
    // read-only disk) doesn't allow: read the file as it is then.
    if conn
        .query_row("SELECT count(*) FROM sqlite_schema", [], |_| Ok(()))
        .is_err()
    {
        let uri = format!("file:{}?immutable=1", uri_path(path));
        let flags = flags | OpenFlags::SQLITE_OPEN_URI;
        conn = Connection::open_with_flags(uri, flags).map_err(bad)?;
    }
    conn.authorizer(Some(|ctx: rusqlite::hooks::AuthContext<'_>| {
        match ctx.action {
            // Another file through this one.
            AuthAction::Attach { .. } | AuthAction::Detach { .. } => Authorization::Deny,
            // Reads a file by name (when the build has it).
            AuthAction::Function {
                function_name: "load_extension" | "readfile" | "writefile" | "edit",
            } => Authorization::Deny,
            _ => Authorization::Allow,
        }
    }))
    .map_err(bad)?;
    Ok(conn)
}

/// The path as an SQLite URI's (`?`, `#` and `%` escaped; Windows separators as slashes).
fn uri_path(path: &Path) -> String {
    let text = path.to_string_lossy().replace('\\', "/");
    let mut out = String::with_capacity(text.len() + 8);
    if !text.starts_with('/') {
        out.push('/');
    }
    for c in text.chars() {
        match c {
            '?' => out.push_str("%3f"),
            '#' => out.push_str("%23"),
            '%' => out.push_str("%25"),
            c => out.push(c),
        }
    }
    out
}

/// Stops whatever the connection runs once `limit` has passed.
fn limit_time(conn: &mut Connection, limit: Duration) -> Result<()> {
    let started = Instant::now();
    conn.progress_handler(2000, Some(move || started.elapsed() > limit))
        .map_err(bad)
}

/// An identifier in double quotes.
fn quoted(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn columns_of(conn: &Connection, table: &str) -> Result<Vec<Column>> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_xinfo({})", quoted(table)))
        .map_err(bad)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Column {
                name: row.get::<_, String>(1)?,
                kind: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                not_null: row.get::<_, i64>(3)? != 0,
                primary_key: row.get::<_, i64>(5)? != 0,
            })
        })
        .map_err(bad)?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

fn count(conn: &mut Connection, table: &str, limit: Duration) -> Option<i64> {
    limit_time(conn, limit).ok()?;
    conn.query_row(
        &format!("SELECT count(*) FROM {}", quoted(table)),
        [],
        |row| row.get(0),
    )
    .ok()
}

pub fn overview(path: &Path) -> Result<Overview> {
    let mut conn = open(path)?;
    let names: Vec<(String, String)> = {
        let mut stmt = conn
            .prepare(
                "SELECT name, type FROM sqlite_schema WHERE type IN ('table', 'view') \
                 AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type, name COLLATE NOCASE",
            )
            .map_err(bad)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(bad)?;
        rows.filter_map(|r| r.ok()).collect()
    };
    // Counting stops for the whole list after a while: a database of many large tables.
    let started = Instant::now();
    let mut tables = Vec::with_capacity(names.len());
    for (name, kind) in names {
        // A virtual table whose module isn't built in can't be described: shown without columns.
        let columns = columns_of(&conn, &name).unwrap_or_default();
        let rows = if kind == "table" && started.elapsed() < Duration::from_secs(2) {
            count(&mut conn, &name, COUNT_TIME)
        } else {
            None
        };
        tables.push(Table {
            name,
            kind,
            rows,
            columns,
        });
    }
    let pragma_i64 = |name: &str| -> i64 {
        conn.query_row(&format!("PRAGMA {name}"), [], |row| row.get(0))
            .unwrap_or(0)
    };
    Ok(Overview {
        tables,
        size: std::fs::metadata(path).map(|m| m.len()).unwrap_or(0),
        page_size: pragma_i64("page_size"),
        user_version: pragma_i64("user_version"),
        encoding: conn
            .query_row("PRAGMA encoding", [], |row| row.get(0))
            .unwrap_or_default(),
    })
}

fn cell(value: ValueRef<'_>) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        // Past 2^53 a JS number would be another one.
        ValueRef::Integer(n) if n.unsigned_abs() > (1u64 << 53) => json!({ "int": n.to_string() }),
        ValueRef::Integer(n) => json!(n),
        ValueRef::Real(f) if f.is_finite() => json!(f),
        ValueRef::Real(f) => json!(f.to_string()),
        ValueRef::Text(bytes) => {
            let text = String::from_utf8_lossy(bytes);
            let chars = text.chars().count();
            if chars > MAX_TEXT {
                let cut: String = text.chars().take(MAX_TEXT).collect();
                json!({ "text": cut, "more": chars - MAX_TEXT })
            } else {
                json!(text)
            }
        }
        ValueRef::Blob(bytes) => json!({ "blob": bytes.len() }),
    }
}

/// Runs `sql`, skipping `skip` rows and keeping `limit` (one more is looked at, to tell there is).
fn run(conn: &Connection, sql: &str, limit: u32) -> Result<Rows> {
    let mut stmt = conn.prepare(sql).map_err(bad)?;
    if !stmt.readonly() {
        return Err(bad(
            "The viewer only reads: this statement would change the database.",
        ));
    }
    let columns: Vec<String> = stmt.column_names().map(str::to_string).collect();
    let width = columns.len();
    let mut out = Vec::new();
    let mut truncated = false;
    let mut rows = stmt.query([]).map_err(bad)?;
    loop {
        let row = match rows.next() {
            Ok(Some(row)) => row,
            Ok(None) => break,
            Err(rusqlite::Error::SqliteFailure(e, _))
                if e.code == rusqlite::ErrorCode::OperationInterrupted =>
            {
                return Err(bad("The query took too long and was stopped."));
            }
            Err(e) => return Err(bad(e)),
        };
        if out.len() >= limit as usize {
            truncated = true;
            break;
        }
        out.push(
            (0..width)
                .map(|i| row.get_ref(i).map(cell).unwrap_or(Value::Null))
                .collect(),
        );
    }
    Ok(Rows {
        columns,
        rows: out,
        total: None,
        truncated,
    })
}

/// A page of a table's (or view's) rows, optionally sorted by one of its columns.
pub fn rows(
    path: &Path,
    table: &str,
    offset: u64,
    limit: u32,
    order_by: Option<&str>,
    descending: bool,
) -> Result<Rows> {
    let mut conn = open(path)?;
    let known: Option<String> = conn
        .query_row(
            "SELECT name FROM sqlite_schema WHERE type IN ('table', 'view') AND name = ?1",
            [table],
            |row| row.get(0),
        )
        .ok();
    if known.is_none() {
        return Err(bad(format!("The database has no table {table}.")));
    }
    let limit = limit.clamp(1, MAX_ROWS);
    let mut sql = format!("SELECT * FROM {}", quoted(table));
    if let Some(column) = order_by {
        if !columns_of(&conn, table)?.iter().any(|c| c.name == column) {
            return Err(bad(format!("{table} has no column {column}.")));
        }
        sql.push_str(&format!(
            " ORDER BY {} {}",
            quoted(column),
            if descending { "DESC" } else { "ASC" }
        ));
    }
    sql.push_str(&format!(" LIMIT {} OFFSET {offset}", u64::from(limit) + 1));
    let total = count(&mut conn, table, Duration::from_secs(2));
    limit_time(&mut conn, QUERY_TIME)?;
    let mut page = run(&conn, &sql, limit)?;
    page.total = total;
    Ok(page)
}

/// One statement of the reader's own (a SELECT, a PRAGMA that reads, EXPLAIN).
pub fn query(path: &Path, sql: &str, limit: u32) -> Result<Rows> {
    let mut conn = open(path)?;
    let sql = sql.trim().trim_end_matches(';').trim();
    if sql.is_empty() {
        return Err(bad("There is no query to run."));
    }
    limit_time(&mut conn, QUERY_TIME)?;
    run(&conn, sql, limit.clamp(1, MAX_ROWS))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ide-database-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let path = dir.join(name);
        let _ = std::fs::remove_file(&path);
        let conn = Connection::open(&path).expect("create");
        conn.execute_batch(
            "CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT NOT NULL, score REAL, photo BLOB);
             CREATE TABLE \"odd \"\"name\" (big INTEGER, note TEXT);
             CREATE VIEW adults AS SELECT name FROM people WHERE id > 1;
             INSERT INTO people VALUES (1, 'Ada', 9.5, x'010203'), (2, 'Bo', NULL, NULL), (3, 'Cy', 1.25, NULL);
             INSERT INTO \"odd \"\"name\" VALUES (9007199254740993, 'x');",
        )
        .expect("fill");
        conn.execute(
            "INSERT INTO \"odd \"\"name\" VALUES (1, ?1)",
            ["é".repeat(MAX_TEXT + 7)],
        )
        .expect("long");
        path
    }

    #[test]
    fn lists_tables_views_and_columns() {
        let path = sample("overview.db");
        let o = overview(&path).expect("overview");
        let names: Vec<&str> = o.tables.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, ["odd \"name", "people", "adults"]);
        let people = &o.tables[1];
        assert_eq!(people.rows, Some(3));
        assert_eq!(people.columns.len(), 4);
        assert!(people.columns[0].primary_key);
        assert!(people.columns[1].not_null);
        assert_eq!(people.columns[2].kind, "REAL");
        assert_eq!(o.tables[2].kind, "view");
        assert_eq!(o.tables[2].rows, None);
        assert!(o.page_size > 0);
    }

    #[test]
    fn pages_and_sorts_rows() {
        let path = sample("rows.db");
        let page = rows(&path, "people", 0, 2, Some("name"), true).expect("rows");
        assert_eq!(page.columns, ["id", "name", "score", "photo"]);
        assert_eq!(page.total, Some(3));
        assert!(page.truncated);
        assert_eq!(page.rows.len(), 2);
        assert_eq!(page.rows[0][1], json!("Cy"));
        let rest = rows(&path, "people", 2, 2, Some("name"), true).expect("rows");
        assert!(!rest.truncated);
        assert_eq!(
            rest.rows[0],
            vec![json!(1), json!("Ada"), json!(9.5), json!({ "blob": 3 })]
        );
        assert!(rows(&path, "people", 0, 5, Some("nope"), false).is_err());
        assert!(rows(&path, "missing", 0, 5, None, false).is_err());
    }

    #[test]
    fn cells_a_number_cannot_hold_and_long_text() {
        let path = sample("cells.db");
        let page = rows(&path, "odd \"name", 0, 10, None, false).expect("rows");
        assert_eq!(page.rows[0][0], json!({ "int": "9007199254740993" }));
        assert_eq!(page.rows[1][1]["more"], json!(7));
        assert_eq!(
            page.rows[1][1]["text"].as_str().map(|s| s.chars().count()),
            Some(MAX_TEXT)
        );
    }

    #[test]
    fn queries_read_and_never_write() {
        let path = sample("query.db");
        let r = query(&path, "SELECT name FROM adults ORDER BY 1;", 50).expect("query");
        assert_eq!(r.rows, vec![vec![json!("Bo")], vec![json!("Cy")]]);
        assert!(query(&path, "DELETE FROM people", 50).is_err());
        assert!(query(&path, "CREATE TABLE t (a)", 50).is_err());
        assert!(query(&path, "ATTACH 'other.db' AS o", 50).is_err());
        assert!(query(&path, "   ", 50).is_err());
        // Nothing was changed.
        assert_eq!(overview(&path).expect("overview").tables[1].rows, Some(3));
    }

    #[test]
    fn another_file_is_told_apart() {
        let dir = std::env::temp_dir().join(format!("ide-database-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let path = dir.join("not.db");
        std::fs::write(&path, b"just some bytes, long enough to read").expect("write");
        assert!(!is_sqlite(&path));
        assert!(overview(&path).is_err());
    }
}
