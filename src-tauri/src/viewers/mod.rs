//! What the file viewers need from the backend (D472): archives' lists, pictures decoded for the
//! web view, SQLite files read, and (in the desktop app) large audio and video served from disk.
pub mod archives;
pub mod database;
pub mod images;
#[cfg(feature = "desktop")]
pub mod media;
