//! Runs the pure search/ranking/radio tests without the Tauri/WebView2 surface.
//!
//! The application library links Tauri, which makes its test executable depend
//! on WebView2Loader on Windows. This target compiles the same `logic.rs`
//! module directly, so the tests execute in a plain console test process.

#[path = "../src/logic.rs"]
mod logic;
