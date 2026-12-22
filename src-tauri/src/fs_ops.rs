use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use encoding_rs::{Encoding, BIG5, GBK, SHIFT_JIS, UTF_16BE, UTF_16LE, UTF_8};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use tempfile::NamedTempFile;

use crate::paths;

pub const MAX_PREVIEW_IMAGE_BYTES: u64 = 25 * 1024 * 1024;
pub const MAX_TEXT_FILE_BYTES: u64 = 50 * 1024 * 1024;

pub const IMAGE_EXTENSIONS: &[&str] = &[
    "avif", "bmp", "gif", "ico", "jpeg", "jpg", "png", "svg", "tif", "tiff", "webp",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenedFile {
    pub path: String,
    pub name: String,
    pub content: String,
    pub encoding: String,
    pub has_bom: bool,
    pub eol: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecentFile {
    pub path: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveResult {
    pub success: bool,
    pub path: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImagePathResult {
    pub path: String,
    pub name: String,
}

pub fn normalize_display_path(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    #[cfg(windows)]
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        return stripped.to_string();
    }
    s
}

pub fn decode_text_bytes(bytes: &[u8]) -> Result<(String, String, bool, String), String> {
    if bytes.is_empty() {
        return Ok((String::new(), "utf-8".to_string(), false, "lf".to_string()));
    }

    // Check BOMs first
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let rest = &bytes[3..];
        if is_likely_binary(rest) {
            return Err("此檔案疑似二進位檔案，無法以文字模式開啟".to_string());
        }
        let (cow, _, _) = UTF_8.decode(rest);
        let text = cow.into_owned();
        let eol = detect_eol(&text);
        return Ok((normalize_to_lf(&text), "utf-8".to_string(), true, eol));
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (cow, _, _) = UTF_16LE.decode(&bytes[2..]);
        let text = cow.into_owned();
        let eol = detect_eol(&text);
        return Ok((normalize_to_lf(&text), "utf-16le".to_string(), true, eol));
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (cow, _, _) = UTF_16BE.decode(&bytes[2..]);
        let text = cow.into_owned();
        let eol = detect_eol(&text);
        return Ok((normalize_to_lf(&text), "utf-16be".to_string(), true, eol));
    }

    if is_likely_binary(bytes) {
        return Err("此檔案包含二進位內容（NUL 位元組），無法以文字模式開啟".to_string());
    }

    // Try strict UTF-8
    if let Ok(text) = std::str::from_utf8(bytes) {
        let eol = detect_eol(text);
        return Ok((normalize_to_lf(text), "utf-8".to_string(), false, eol));
    }

    // Try Big5 (CP950), GBK (CP936), Shift_JIS
    let fallbacks: &[(&'static Encoding, &str)] = &[
        (BIG5, "big5"),
        (GBK, "gbk"),
        (SHIFT_JIS, "shift_jis"),
    ];
    for (enc, label) in fallbacks {
        let (cow, _, had_errors) = enc.decode(bytes);
        if !had_errors {
            let text = cow.into_owned();
            let eol = detect_eol(&text);
            return Ok((normalize_to_lf(&text), (*label).to_string(), false, eol));
        }
    }

    // Lossy UTF-8 fallback
    let text = String::from_utf8_lossy(bytes).into_owned();
    let eol = detect_eol(&text);
    Ok((normalize_to_lf(&text), "utf-8".to_string(), false, eol))
}

fn is_likely_binary(bytes: &[u8]) -> bool {
    let sample_len = bytes.len().min(8192);
    bytes[..sample_len].contains(&0)
}

fn detect_eol(text: &str) -> String {
    if text.contains("\r\n") {
        "crlf".to_string()
    } else {
        "lf".to_string()
    }
}

fn normalize_to_lf(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

pub fn encode_text_bytes(content: &str, encoding: &str, has_bom: bool, eol: &str) -> Vec<u8> {
    let normalized = normalize_to_lf(content);
    let with_eol = if eol.eq_ignore_ascii_case("crlf") {
        normalized.replace('\n', "\r\n")
    } else {
        normalized
    };

    let mut out = Vec::with_capacity(with_eol.len() + 4);
    match encoding.to_lowercase().as_str() {
        "big5" | "cp950" => {
            let (cow, _, _) = BIG5.encode(&with_eol);
            out.extend_from_slice(&cow);
        }
        "gbk" | "cp936" | "gb18030" => {
            let (cow, _, _) = GBK.encode(&with_eol);
            out.extend_from_slice(&cow);
        }
        "shift_jis" | "sjis" | "cp932" => {
            let (cow, _, _) = SHIFT_JIS.encode(&with_eol);
            out.extend_from_slice(&cow);
        }
        "utf-16le" => {
            if has_bom {
                out.extend_from_slice(&[0xFF, 0xFE]);
            }
            for unit in with_eol.encode_utf16() {
                out.extend_from_slice(&unit.to_le_bytes());
            }
        }
        "utf-16be" => {
            if has_bom {
                out.extend_from_slice(&[0xFE, 0xFF]);
            }
            for unit in with_eol.encode_utf16() {
                out.extend_from_slice(&unit.to_be_bytes());
            }
        }
        _ => {
            if has_bom {
                out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            }
            out.extend_from_slice(with_eol.as_bytes());
        }
    }
    out
}

pub fn atomic_write_bytes(target: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("無法建立資料夾：{e}"))?;
        }
    }
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let mut temp = NamedTempFile::new_in(parent).map_err(|e| format!("無法建立暫存檔：{e}"))?;
    temp.write_all(data).map_err(|e| format!("寫入檔案失敗：{e}"))?;
    temp.as_file()
        .sync_all()
        .map_err(|e| format!("同步磁碟失敗：{e}"))?;
    temp.persist(target)
        .map_err(|e| format!("取代目標檔案失敗：{}", e.error))?;
    Ok(())
}

pub fn read_file_payload(raw_path: &str) -> Result<OpenedFile, String> {
    let path = PathBuf::from(raw_path);
    let resolved = fs::canonicalize(&path).map_err(|e| format!("找不到檔案或無法讀取：{e}"))?;
    let meta = fs::metadata(&resolved).map_err(|e| format!("無法讀取檔案資訊：{e}"))?;
    if !meta.is_file() {
        return Err("目標不是一般檔案".to_string());
    }
    if meta.len() > MAX_TEXT_FILE_BYTES {
        return Err("檔案超過 50 MB，未載入以避免記憶體不足".to_string());
    }
    let bytes = fs::read(&resolved).map_err(|e| format!("讀取檔案失敗：{e}"))?;
    let (content, encoding, has_bom, eol) = decode_text_bytes(&bytes)?;
    let name = resolved
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "untitled.txt".to_string());
    Ok(OpenedFile {
        path: normalize_display_path(&resolved),
        name,
        content,
        encoding,
        has_bom,
        eol,
        size_bytes: meta.len(),
    })
}

#[tauri::command]
pub fn open_path(path: String) -> Result<OpenedFile, String> {
    read_file_payload(&path)
}

#[tauri::command]
pub fn open_paths(paths: Vec<String>) -> Vec<OpenedFile> {
    let mut opened = Vec::new();
    for p in paths {
        if let Ok(file) = read_file_payload(&p) {
            opened.push(file);
        }
    }
    opened
}

#[tauri::command]
pub fn open_linked_file(current_path: Option<String>, destination: String) -> Result<OpenedFile, String> {
    let clean = destination
        .split('#')
        .next()
        .unwrap_or("")
        .trim();
    if clean.is_empty() {
        return Err("連結沒有指定文件".to_string());
    }
    let decoded = percent_decode(clean);
    let mut linked = PathBuf::from(decoded.replace('/', std::path::MAIN_SEPARATOR_STR));
    if linked.extension().is_none() {
        linked.set_extension("md");
    }
    if !linked.is_absolute() {
        let base = current_path
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "請先儲存目前文件，才能解析相對內部連結".to_string())?;
        let base_dir = Path::new(base)
            .parent()
            .ok_or_else(|| "無法取得目前文件所在資料夾".to_string())?;
        linked = base_dir.join(linked);
    }
    read_file_payload(&linked.to_string_lossy())
}

#[tauri::command]
pub fn save_file(
    path: String,
    content: String,
    encoding: Option<String>,
    has_bom: Option<bool>,
    eol: Option<String>,
) -> Result<SaveResult, String> {
    let target = PathBuf::from(&path);
    let enc = encoding.as_deref().unwrap_or("utf-8");
    let bom = has_bom.unwrap_or(false);
    let line_end = eol.as_deref().unwrap_or("lf");
    let bytes = encode_text_bytes(&content, enc, bom, line_end);
    atomic_write_bytes(&target, &bytes)?;
    let resolved = fs::canonicalize(&target).unwrap_or(target);
    let name = resolved
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "document".to_string());
    Ok(SaveResult {
        success: true,
        path: normalize_display_path(&resolved),
        name,
    })
}

#[tauri::command]
pub fn get_recent_files() -> Vec<RecentFile> {
    let path = paths::recent_files_path();
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<RecentFile>>(&raw)
        .unwrap_or_default()
        .into_iter()
        .take(10)
        .collect()
}

#[tauri::command]
pub fn remember_recent_file(path: String, name: String) -> Vec<RecentFile> {
    if path.is_empty() || name.is_empty() {
        return get_recent_files();
    }
    let resolved = fs::canonicalize(&path)
        .map(|p| normalize_display_path(&p))
        .unwrap_or(path);
    let key = resolved.to_lowercase();
    let mut list: Vec<RecentFile> = get_recent_files()
        .into_iter()
        .filter(|item| item.path.to_lowercase() != key)
        .collect();
    list.insert(
        0,
        RecentFile {
            path: resolved,
            name,
        },
    );
    list.truncate(10);
    if let Ok(json) = serde_json::to_string_pretty(&list) {
        let _ = atomic_write_bytes(&paths::recent_files_path(), format!("{json}\n").as_bytes());
    }
    list
}

fn is_image_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| IMAGE_EXTENSIONS.contains(&e.to_lowercase().as_str()))
        .unwrap_or(false)
}

pub fn relative_posix_path(target: &Path, base_dir: &Path) -> String {
    let target_comps: Vec<Component<'_>> = target.components().collect();
    let base_comps: Vec<Component<'_>> = base_dir.components().collect();

    // Check if prefix/root differs (e.g. different drive letters on Windows)
    if target_comps.first() != base_comps.first() {
        return normalize_display_path(target).replace('\\', "/");
    }

    let mut common = 0;
    while common < target_comps.len()
        && common < base_comps.len()
        && target_comps[common] == base_comps[common]
    {
        common += 1;
    }

    let mut parts: Vec<String> = Vec::new();
    for _ in common..base_comps.len() {
        parts.push("..".to_string());
    }
    for comp in &target_comps[common..] {
        parts.push(comp.as_os_str().to_string_lossy().to_string());
    }
    if parts.is_empty() {
        ".".to_string()
    } else {
        parts.join("/")
    }
}

#[tauri::command]
pub fn resolve_image_path(
    document_path: Option<String>,
    image_path: String,
) -> Result<ImagePathResult, String> {
    let resolved_img =
        fs::canonicalize(&image_path).map_err(|e| format!("找不到圖片檔案：{e}"))?;
    if !resolved_img.is_file() || !is_image_ext(&resolved_img) {
        return Err("不支援的圖片格式".to_string());
    }
    let name = resolved_img
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "image.png".to_string());
    let output_path = if let Some(doc) = document_path.filter(|s| !s.is_empty()) {
        if let Ok(resolved_doc) = fs::canonicalize(&doc) {
            if let Some(doc_dir) = resolved_doc.parent() {
                relative_posix_path(&resolved_img, doc_dir)
            } else {
                normalize_display_path(&resolved_img).replace('\\', "/")
            }
        } else {
            normalize_display_path(&resolved_img).replace('\\', "/")
        }
    } else {
        normalize_display_path(&resolved_img).replace('\\', "/")
    };
    Ok(ImagePathResult {
        path: output_path,
        name,
    })
}

#[tauri::command]
pub fn copy_pasted_image(
    document_path: Option<String>,
    subfolder: String,
    original_name: String,
    media_type: String,
    encoded_data: String,
) -> Result<ImagePathResult, String> {
    let doc_str = document_path
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "請先儲存文件，才能複製貼上的圖片".to_string())?;
    let resolved_doc =
        fs::canonicalize(&doc_str).map_err(|_| "目前文件尚未儲存或找不到路徑".to_string())?;
    let doc_dir = resolved_doc
        .parent()
        .ok_or_else(|| "無法取得文件所在資料夾".to_string())?;

    let normalized_folder = subfolder.trim().replace('\\', "/");
    let trimmed_folder = normalized_folder.trim_matches('/');
    let folder_rel = Path::new(trimmed_folder);
    if folder_rel.is_absolute()
        || folder_rel
            .components()
            .any(|c| matches!(c, Component::ParentDir))
    {
        return Err("圖片子資料夾必須位於文件所在資料夾內".to_string());
    }
    let target_dir = if trimmed_folder.is_empty() {
        doc_dir.to_path_buf()
    } else {
        doc_dir.join(folder_rel)
    };

    let media_clean = media_type
        .to_lowercase()
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    let mut ext = match media_clean.as_str() {
        "image/avif" => Some("avif"),
        "image/bmp" => Some("bmp"),
        "image/gif" => Some("gif"),
        "image/jpeg" => Some("jpg"),
        "image/png" => Some("png"),
        "image/svg+xml" => Some("svg"),
        "image/webp" => Some("webp"),
        _ => None,
    }
    .map(String::from);

    if let Some(supplied_ext) = Path::new(&original_name)
        .extension()
        .and_then(|e| e.to_str())
    {
        let lower = supplied_ext.to_lowercase();
        if IMAGE_EXTENSIONS.contains(&lower.as_str()) {
            ext = Some(lower);
        }
    }
    let ext = ext.ok_or_else(|| "剪貼簿內容不是支援的圖片格式".to_string())?;

    let image_bytes = BASE64
        .decode(encoded_data.trim())
        .map_err(|_| "無法讀取剪貼簿圖片資料".to_string())?;
    if image_bytes.is_empty() {
        return Err("剪貼簿圖片是空的".to_string());
    }
    if image_bytes.len() as u64 > MAX_PREVIEW_IMAGE_BYTES {
        return Err("貼上的圖片超過 25 MB".to_string());
    }

    let raw_stem = Path::new(&original_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("pasted-image");
    let safe_stem: String = raw_stem
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric()
                || ('\u{4E00}'..='\u{9FFF}').contains(&c)
                || c == '_'
                || c == '-'
            {
                c
            } else {
                '-'
            }
        })
        .collect();
    let safe_stem = safe_stem.trim_matches(|c| c == '-' || c == '_' || c == '.');
    let safe_stem = if safe_stem.is_empty() {
        "pasted-image"
    } else {
        safe_stem
    };

    fs::create_dir_all(&target_dir).map_err(|e| format!("無法建立圖片資料夾：{e}"))?;
    let mut target = target_dir.join(format!("{safe_stem}.{ext}"));
    let mut seq = 2u32;
    while target.exists() {
        target = target_dir.join(format!("{safe_stem}-{seq}.{ext}"));
        seq += 1;
    }
    fs::write(&target, &image_bytes).map_err(|e| format!("寫入圖片失敗：{e}"))?;
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let rel = relative_posix_path(&target, doc_dir);
    Ok(ImagePathResult { path: rel, name })
}

#[tauri::command]
pub fn read_image_for_preview(
    document_path: Option<String>,
    source: String,
) -> Result<String, String> {
    let clean = source
        .split('#')
        .next()
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("")
        .trim();
    let decoded = percent_decode(clean);
    let mut img_path = PathBuf::from(decoded.replace('/', std::path::MAIN_SEPARATOR_STR));
    if !img_path.is_absolute() {
        let doc = document_path
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "請先儲存文件，才能載入相對圖片".to_string())?;
        let base_dir = Path::new(&doc)
            .parent()
            .ok_or_else(|| "無法解析文件資料夾".to_string())?;
        img_path = base_dir.join(img_path);
    }
    let resolved = fs::canonicalize(&img_path).map_err(|e| format!("找不到圖片：{e}"))?;
    if !is_image_ext(&resolved) {
        return Err("不支援的圖片格式".to_string());
    }
    let meta = fs::metadata(&resolved).map_err(|e| format!("無法讀取圖片資訊：{e}"))?;
    if meta.len() > MAX_PREVIEW_IMAGE_BYTES {
        return Err("圖片超過 25 MB，未載入預覽".to_string());
    }
    let bytes = fs::read(&resolved).map_err(|e| format!("無法讀取圖片：{e}"))?;
    let mime = mime_guess::from_path(&resolved)
        .first_or_octet_stream()
        .to_string();
    Ok(format!("data:{mime};base64,{}", BASE64.encode(bytes)))
}

#[tauri::command]
pub fn get_manual_path() -> String {
    normalize_display_path(&paths::manual_path())
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_utf8_bom_and_crlf_roundtrip() {
        let raw = b"\xEF\xBB\xBFhello\r\nworld\r\n";
        let (text, enc, bom, eol) = decode_text_bytes(raw).unwrap();
        assert_eq!(text, "hello\nworld\n");
        assert_eq!(enc, "utf-8");
        assert!(bom);
        assert_eq!(eol, "crlf");
        let encoded = encode_text_bytes(&text, &enc, bom, &eol);
        assert_eq!(encoded, raw);
    }

    #[test]
    fn test_big5_roundtrip() {
        let original = "雪音筆記\r\n測試繁體中文";
        let bytes = encode_text_bytes(original, "big5", false, "crlf");
        let (decoded, enc, bom, eol) = decode_text_bytes(&bytes).unwrap();
        assert_eq!(enc, "big5");
        assert!(!bom);
        assert_eq!(eol, "crlf");
        assert_eq!(decoded, "雪音筆記\n測試繁體中文");
    }

    #[test]
    fn test_binary_rejected() {
        let raw = b"PNG\x00\x01\x02binary";
        assert!(decode_text_bytes(raw).is_err());
    }
}
