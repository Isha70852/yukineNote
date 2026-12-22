mod clipboard;
mod fs_ops;
mod ocr;
mod office;
mod paths;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

pub struct PendingOpenState(pub Mutex<Vec<String>>);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetachedTabPayload {
    pub title: String,
    pub path: Option<String>,
    pub content: String,
    pub saved_content: String,
    pub dirty: bool,
    pub file_type: String,
    pub encoding: String,
    pub has_bom: bool,
    pub eol: String,
}

pub struct DetachedTabsState(pub Mutex<HashMap<String, DetachedTabPayload>>);
static WINDOW_SEQ: AtomicU64 = AtomicU64::new(1);

/// Tracks every editor window: focus order (most recent last) and the documents each one has open.
#[derive(Default)]
pub struct WindowRegistryInner {
    focus_order: Vec<String>,
    open_paths: HashMap<String, Vec<String>>,
}

pub struct WindowRegistry(pub Mutex<WindowRegistryInner>);

/// Height (logical px, from the top of the web content) of the header + tab bar drop zone.
const TAB_DROP_ZONE_HEIGHT: f64 = 170.0;

fn path_key(path: &str) -> String {
    path.trim().replace('\\', "/").to_lowercase()
}

fn lock_registry(registry: &WindowRegistry) -> MutexGuard<'_, WindowRegistryInner> {
    registry.0.lock().unwrap_or_else(|e| e.into_inner())
}

fn note_window_focused(app: &AppHandle, label: &str) {
    if let Some(registry) = app.try_state::<WindowRegistry>() {
        let mut inner = lock_registry(&registry);
        inner.focus_order.retain(|l| l != label);
        inner.focus_order.push(label.to_string());
    }
}

fn forget_window(app: &AppHandle, label: &str) {
    if let Some(registry) = app.try_state::<WindowRegistry>() {
        let mut inner = lock_registry(&registry);
        inner.focus_order.retain(|l| l != label);
        inner.open_paths.remove(label);
    }
    if let Some(state) = app.try_state::<DetachedTabsState>() {
        state
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(label);
    }
}

/// Window labels ordered from most recently focused to least, including never-focused ones.
fn windows_by_recency(app: &AppHandle) -> Vec<String> {
    let mut ordered: Vec<String> = match app.try_state::<WindowRegistry>() {
        Some(registry) => lock_registry(&registry)
            .focus_order
            .iter()
            .rev()
            .cloned()
            .collect(),
        None => Vec::new(),
    };
    let existing = app.webview_windows();
    ordered.retain(|label| existing.contains_key(label));
    let mut rest: Vec<String> = existing
        .keys()
        .filter(|label| !ordered.contains(label))
        .cloned()
        .collect();
    rest.sort();
    ordered.extend(rest);
    ordered
}

fn window_with_path(app: &AppHandle, path: &str, exclude: Option<&str>) -> Option<String> {
    let key = path_key(path);
    let existing = app.webview_windows();
    let registry = app.try_state::<WindowRegistry>()?;
    let inner = lock_registry(&registry);
    inner
        .open_paths
        .iter()
        .find(|(label, paths)| {
            Some(label.as_str()) != exclude
                && existing.contains_key(label.as_str())
                && paths.iter().any(|p| *p == key)
        })
        .map(|(label, _)| label.clone())
}

fn window_is_ready(app: &AppHandle, label: &str) -> bool {
    match app.try_state::<WindowRegistry>() {
        Some(registry) => lock_registry(&registry).open_paths.contains_key(label),
        None => false,
    }
}

fn bring_to_front(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        let _ = window.set_focus();
    }
}

fn cursor_in_window(app: &AppHandle, label: &str, x: f64, y: f64, tab_zone_only: bool) -> bool {
    let Some(window) = app.get_webview_window(label) else {
        return false;
    };
    if window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(true) {
        return false;
    }
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return false;
    };
    let left = pos.x as f64;
    let top = pos.y as f64;
    let right = left + size.width as f64;
    let mut bottom = top + size.height as f64;
    if tab_zone_only {
        let scale = window.scale_factor().unwrap_or(1.0);
        let inner_top = window.inner_position().map(|p| p.y as f64).unwrap_or(top);
        bottom = bottom.min(inner_top + TAB_DROP_ZONE_HEIGHT * scale);
    }
    x >= left && x <= right && y >= top && y <= bottom
}

/// Finds the editor window (other than `source`) whose header / tab bar is under the mouse cursor.
fn window_under_cursor(app: &AppHandle, source: &str) -> Option<String> {
    let cursor = app.cursor_position().ok()?;
    // Still over the window the tab came from: that is a reorder / plain detach, not a merge.
    if cursor_in_window(app, source, cursor.x, cursor.y, false) {
        return None;
    }
    windows_by_recency(app)
        .into_iter()
        .filter(|label| label != source && window_is_ready(app, label))
        .find(|label| cursor_in_window(app, label, cursor.x, cursor.y, true))
}

#[tauri::command]
async fn detach_tab_to_window(
    app: AppHandle,
    state: State<'_, DetachedTabsState>,
    tab: DetachedTabPayload,
    at_cursor: Option<bool>,
) -> Result<String, String> {
    let seq = WINDOW_SEQ.fetch_add(1, Ordering::Relaxed);
    let label = format!("yukine-win-{seq}");
    {
        let mut map = state.0.lock().unwrap_or_else(|e| e.into_inner());
        map.insert(label.clone(), tab.clone());
    }
    let url = WebviewUrl::App(PathBuf::from("index.html"));
    let built = WebviewWindowBuilder::new(&app, &label, url)
        .title(format!("{} — 雪音筆記", tab.title))
        .inner_size(1200.0, 800.0)
        .min_inner_size(760.0, 520.0)
        .resizable(true)
        .disable_drag_drop_handler()
        .build();
    let window = match built {
        Ok(window) => window,
        Err(e) => {
            state
                .0
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&label);
            return Err(format!("無法建立新視窗：{e}"));
        }
    };
    if at_cursor.unwrap_or(false) {
        if let Ok(cursor) = app.cursor_position() {
            let scale = window.scale_factor().unwrap_or(1.0);
            let _ = window.set_position(tauri::PhysicalPosition::new(
                (cursor.x - 180.0 * scale).round() as i32,
                (cursor.y - 40.0 * scale).round() as i32,
            ));
        }
    }
    let _ = window.set_focus();
    Ok(label)
}

#[tauri::command]
fn take_detached_tab(
    state: State<'_, DetachedTabsState>,
    label: String,
) -> Option<DetachedTabPayload> {
    let mut map = state.0.lock().unwrap_or_else(|e| e.into_inner());
    map.remove(&label)
}

/// Each window reports the saved documents it has open (this also marks it ready for events).
#[tauri::command]
fn report_open_paths(
    window: tauri::WebviewWindow,
    registry: State<'_, WindowRegistry>,
    paths: Vec<String>,
) {
    let mut inner = lock_registry(&registry);
    inner.open_paths.insert(
        window.label().to_string(),
        paths.iter().map(|p| path_key(p)).collect(),
    );
}

/// If another window already has `path` open, focus it there instead of opening a duplicate.
#[tauri::command]
fn focus_existing_document(app: AppHandle, window: tauri::WebviewWindow, path: String) -> bool {
    let Some(label) = window_with_path(&app, &path, Some(window.label())) else {
        return false;
    };
    if app
        .emit_to(label.as_str(), "yukine:activate-path", path)
        .is_err()
    {
        return false;
    }
    bring_to_front(&app, &label);
    true
}

fn emit_drop_hover(app: &AppHandle, target: Option<&str>) {
    for label in app.webview_windows().keys() {
        let _ = app.emit_to(
            label.as_str(),
            "yukine:tab-drop-hover",
            Some(label.as_str()) == target,
        );
    }
}

/// Called while a tab is dragged outside its window; highlights the window it would merge into.
#[tauri::command]
fn tab_drag_hover(app: AppHandle, window: tauri::WebviewWindow, active: bool) -> Option<String> {
    let target = if active {
        window_under_cursor(&app, window.label())
    } else {
        None
    };
    emit_drop_hover(&app, target.as_deref());
    target
}

#[tauri::command]
fn transfer_tab_to_window(
    app: AppHandle,
    target: String,
    tab: DetachedTabPayload,
) -> Result<(), String> {
    emit_drop_hover(&app, None);
    if app.get_webview_window(&target).is_none() || !window_is_ready(&app, &target) {
        return Err("找不到目標視窗".to_string());
    }
    app.emit_to(target.as_str(), "yukine:receive-tab", tab)
        .map_err(|e| format!("無法移動分頁：{e}"))?;
    bring_to_front(&app, &target);
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
pub struct WindowSummary {
    pub label: String,
    pub title: String,
}

#[tauri::command]
fn list_other_windows(app: AppHandle, window: tauri::WebviewWindow) -> Vec<WindowSummary> {
    windows_by_recency(&app)
        .into_iter()
        .filter(|label| label != window.label() && window_is_ready(&app, label))
        .filter_map(|label| {
            let title = app.get_webview_window(&label)?.title().unwrap_or_default();
            Some(WindowSummary { label, title })
        })
        .collect()
}

#[derive(Debug, Clone, Serialize)]
pub struct PlatformCapabilities {
    pub platform: String,
    pub office_import: bool,
    pub portable: bool,
    pub version: String,
}

#[tauri::command]
fn get_platform_capabilities() -> PlatformCapabilities {
    PlatformCapabilities {
        platform: std::env::consts::OS.to_string(),
        office_import: cfg!(windows),
        portable: paths::is_portable_mode(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

#[tauri::command]
fn consume_open_requests(state: State<'_, PendingOpenState>) -> Vec<fs_ops::OpenedFile> {
    let raw_paths = {
        let mut guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut *guard)
    };
    fs_ops::open_paths(raw_paths)
}

fn collect_cli_file_args(args: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for arg in args.iter().skip(1) {
        if arg.starts_with('-') {
            continue;
        }
        let path = PathBuf::from(arg);
        if path.is_file() {
            if let Ok(resolved) = std::fs::canonicalize(&path) {
                out.push(fs_ops::normalize_display_path(&resolved));
            }
        }
    }
    out
}

/// A second launch (e.g. double-clicking a file in Explorer) hands its files to the running app.
/// Each file goes to exactly one window: the one that already has it open, otherwise the most
/// recently used window, where it opens as a new tab.
fn handle_second_instance(app: &AppHandle, argv: Vec<String>) {
    let paths = collect_cli_file_args(&argv);
    let recency = windows_by_recency(app);
    let default_target = recency
        .iter()
        .find(|label| window_is_ready(app, label))
        .cloned();
    let mut focus_label = default_target.clone().or_else(|| recency.first().cloned());

    let mut routed: Vec<(String, Vec<String>)> = Vec::new();
    let mut pending: Vec<String> = Vec::new();
    for path in paths {
        let target = window_with_path(app, &path, None).or_else(|| default_target.clone());
        match target {
            Some(label) => {
                focus_label = Some(label.clone());
                match routed.iter_mut().find(|(l, _)| *l == label) {
                    Some((_, list)) => list.push(path),
                    None => routed.push((label, vec![path])),
                }
            }
            None => pending.push(path),
        }
    }
    for (label, list) in routed {
        if app
            .emit_to(label.as_str(), "yukine:open-paths", list.clone())
            .is_err()
        {
            pending.extend(list);
        }
    }
    if !pending.is_empty() {
        // No window is listening yet (still starting up): it will pick these up itself.
        if let Some(state) = app.try_state::<PendingOpenState>() {
            state
                .0
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .extend(pending);
        }
    }
    if let Some(label) = focus_label {
        bring_to_front(app, &label);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_args: Vec<String> = std::env::args().collect();
    let initial_files = collect_cli_file_args(&initial_args);

    tauri::Builder::default()
        // Registered first so a second launch hands its files over before anything else runs.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            handle_second_instance(app, argv);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                // Only the main window remembers its geometry; detached windows open where dropped.
                .with_filter(|label| label == "main")
                .build(),
        )
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Focused(true) => {
                note_window_focused(window.app_handle(), window.label())
            }
            tauri::WindowEvent::Destroyed => forget_window(window.app_handle(), window.label()),
            _ => {}
        })
        .manage(PendingOpenState(Mutex::new(initial_files)))
        .manage(DetachedTabsState(Mutex::new(HashMap::new())))
        .manage(WindowRegistry(Mutex::new(WindowRegistryInner::default())))
        .invoke_handler(tauri::generate_handler![
            get_platform_capabilities,
            consume_open_requests,
            detach_tab_to_window,
            take_detached_tab,
            report_open_paths,
            focus_existing_document,
            tab_drag_hover,
            transfer_tab_to_window,
            list_other_windows,
            fs_ops::open_path,
            fs_ops::open_paths,
            fs_ops::open_linked_file,
            fs_ops::save_file,
            fs_ops::get_recent_files,
            fs_ops::remember_recent_file,
            fs_ops::resolve_image_path,
            fs_ops::copy_pasted_image,
            fs_ops::read_image_for_preview,
            fs_ops::get_manual_path,
            clipboard::read_clipboard_text,
            clipboard::read_clipboard_image,
            clipboard::get_clipboard_diagnostics,
            office::detect_recent_office_application,
            office::import_powerpoint_selection,
            office::import_excel_selection,
            ocr::load_ocr_image_info,
            ocr::run_ocr,
            ocr::run_ocr_data,
            ocr::release_ocr_engine,
        ])
        .run(tauri::generate_context!())
        .expect("啟動雪音筆記時發生錯誤");
}
