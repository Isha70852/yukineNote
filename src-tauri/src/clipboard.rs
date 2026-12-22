use arboard::Clipboard;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use image::{ImageBuffer, ImageFormat, Rgba};
use serde::Serialize;
use serde_json::{json, Value};
use std::io::Cursor;

#[derive(Debug, Clone, Serialize)]
pub struct ClipboardTextResult {
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ClipboardImageResult {
    pub name: String,
    pub media_type: String,
    pub encoded_data: String,
    pub width: u32,
    pub height: u32,
}

#[tauri::command]
pub fn read_clipboard_text() -> Result<ClipboardTextResult, String> {
    if let Ok(mut cb) = Clipboard::new() {
        if let Ok(text) = cb.get_text() {
            if !text.is_empty() {
                return Ok(ClipboardTextResult { text });
            }
        }
    }

    #[cfg(windows)]
    {
        if let Some(html_text) = read_windows_cf_html_text() {
            if !html_text.is_empty() {
                return Ok(ClipboardTextResult { text: html_text });
            }
        }
    }

    Ok(ClipboardTextResult {
        text: String::new(),
    })
}

#[tauri::command]
pub fn read_clipboard_image() -> Result<Option<ClipboardImageResult>, String> {
    let mut cb = Clipboard::new().map_err(|e| format!("無法開啟系統剪貼簿：{e}"))?;
    let img = match cb.get_image() {
        Ok(data) => data,
        Err(arboard::Error::ContentNotAvailable) => return Ok(None),
        Err(e) => return Err(format!("無法讀取剪貼簿圖片：{e}")),
    };

    let width = img.width as u32;
    let height = img.height as u32;
    let rgba_bytes = img.bytes.into_owned();
    let buffer: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_raw(width, height, rgba_bytes)
        .ok_or_else(|| "剪貼簿圖片像素資料無效".to_string())?;

    let mut png_bytes = Cursor::new(Vec::new());
    buffer
        .write_to(&mut png_bytes, ImageFormat::Png)
        .map_err(|e| format!("轉換剪貼簿圖片為 PNG 失敗：{e}"))?;

    Ok(Some(ClipboardImageResult {
        name: "clipboard-image.png".to_string(),
        media_type: "image/png".to_string(),
        encoded_data: BASE64.encode(png_bytes.into_inner()),
        width,
        height,
    }))
}

#[tauri::command]
pub fn get_clipboard_diagnostics() -> Value {
    #[cfg(windows)]
    {
        windows_clipboard_diagnostics()
    }
    #[cfg(not(windows))]
    {
        let mut info = json!({
            "platform": std::env::consts::OS,
        });
        if let Ok(mut cb) = Clipboard::new() {
            info["has_text"] = json!(cb.get_text().map(|s| !s.is_empty()).unwrap_or(false));
            info["has_image"] = json!(cb.get_image().is_ok());
        }
        info
    }
}

#[cfg(windows)]
fn strip_html_tags(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    let mut tag_name = String::new();
    let mut collecting_tag = false;
    let mut ignore_depth = 0usize;

    for ch in html.chars() {
        match ch {
            '<' => {
                in_tag = true;
                collecting_tag = true;
                tag_name.clear();
            }
            '>' if in_tag => {
                in_tag = false;
                collecting_tag = false;
                let lower = tag_name.to_lowercase();
                if lower == "script" || lower == "style" {
                    ignore_depth += 1;
                } else if lower == "/script" || lower == "/style" {
                    ignore_depth = ignore_depth.saturating_sub(1);
                } else if ignore_depth == 0
                    && matches!(
                        lower.as_str(),
                        "br" | "br/" | "/p" | "/div" | "/li" | "/tr" | "/h1" | "/h2" | "/h3"
                            | "/h4" | "/h5" | "/h6" | "/blockquote" | "/pre"
                    )
                {
                    out.push('\n');
                }
            }
            _ if in_tag => {
                if collecting_tag {
                    if ch.is_whitespace() {
                        collecting_tag = false;
                    } else {
                        tag_name.push(ch);
                    }
                }
            }
            _ if ignore_depth == 0 => out.push(ch),
            _ => {}
        }
    }

    let decoded = out
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace('\u{00A0}', " ")
        .replace("\r\n", "\n")
        .replace('\r', "\n");

    let mut cleaned = String::with_capacity(decoded.len());
    let mut empty_run = 0usize;
    for line in decoded.lines() {
        let trimmed = line.trim_end();
        if trimmed.is_empty() {
            empty_run += 1;
            if empty_run <= 1 && !cleaned.is_empty() {
                cleaned.push('\n');
            }
        } else {
            empty_run = 0;
            if !cleaned.is_empty() {
                cleaned.push('\n');
            }
            cleaned.push_str(trimmed);
        }
    }
    cleaned.trim().to_string()
}

#[cfg(windows)]
fn extract_cf_html_fragment(raw: &[u8]) -> String {
    let text = String::from_utf8_lossy(raw);
    if let Some(start) = text.find("<!--StartFragment-->") {
        let after = &text[start + "<!--StartFragment-->".len()..];
        let fragment = match after.find("<!--EndFragment-->") {
            Some(end) => &after[..end],
            None => after,
        };
        return strip_html_tags(fragment);
    }
    if let Some(idx) = text.to_lowercase().find("<html") {
        return strip_html_tags(&text[idx..]);
    }
    strip_html_tags(&text)
}

#[cfg(windows)]
fn read_windows_cf_html_text() -> Option<String> {
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
        RegisterClipboardFormatW,
    };
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

    let format_name: Vec<u16> = "HTML Format\0".encode_utf16().collect();
    unsafe {
        let html_fmt = RegisterClipboardFormatW(format_name.as_ptr());
        if html_fmt == 0 {
            return None;
        }
        for _ in 0..10 {
            if OpenClipboard(std::ptr::null_mut()) != 0 {
                let result = if IsClipboardFormatAvailable(html_fmt) != 0 {
                    let handle = GetClipboardData(html_fmt);
                    if !handle.is_null() {
                        let ptr = GlobalLock(handle as *mut _) as *const u8;
                        if !ptr.is_null() {
                            let size = GlobalSize(handle as *mut _);
                            let slice = std::slice::from_raw_parts(ptr, size);
                            let text = extract_cf_html_fragment(slice);
                            GlobalUnlock(handle as *mut _);
                            Some(text)
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                } else {
                    None
                };
                CloseClipboard();
                return result;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }
    None
}

#[cfg(windows)]
fn windows_clipboard_diagnostics() -> Value {
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EnumClipboardFormats, GetClipboardFormatNameW, GetClipboardSequenceNumber,
        OpenClipboard, RegisterClipboardFormatW,
    };

    unsafe {
        let seq = GetClipboardSequenceNumber();
        let mut opened = false;
        for _ in 0..15 {
            if OpenClipboard(std::ptr::null_mut()) != 0 {
                opened = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        if !opened {
            return json!({
                "platform": "windows",
                "sequence": seq,
                "error": "Windows 拒絕開啟剪貼簿，可能正由其他程式占用"
            });
        }

        let mut formats = Vec::new();
        let mut current = 0u32;
        for _ in 0..128 {
            current = EnumClipboardFormats(current);
            if current == 0 {
                break;
            }
            let name = match current {
                1 => "CF_TEXT".to_string(),
                2 => "CF_BITMAP".to_string(),
                7 => "CF_OEMTEXT".to_string(),
                8 => "CF_DIB".to_string(),
                13 => "CF_UNICODETEXT".to_string(),
                15 => "CF_HDROP".to_string(),
                16 => "CF_LOCALE".to_string(),
                17 => "CF_DIBV5".to_string(),
                _ => {
                    let mut buf = [0u16; 256];
                    let len = GetClipboardFormatNameW(current, buf.as_mut_ptr(), buf.len() as i32);
                    if len > 0 {
                        String::from_utf16_lossy(&buf[..len as usize])
                    } else {
                        format!("FORMAT_{current}")
                    }
                }
            };
            formats.push(json!({ "id": current, "name": name }));
        }
        let html_name: Vec<u16> = "HTML Format\0".encode_utf16().collect();
        let html_fmt = RegisterClipboardFormatW(html_name.as_ptr());
        CloseClipboard();

        json!({
            "platform": "windows",
            "sequence": seq,
            "format_count": formats.len(),
            "html_format_id": html_fmt,
            "formats": formats,
        })
    }
}
