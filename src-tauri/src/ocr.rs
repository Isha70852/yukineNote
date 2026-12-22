use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use image::{imageops::FilterType, DynamicImage, GenericImageView, Rgb, RgbImage};
use ndarray::{Array4, IxDyn};
use once_cell::sync::OnceCell;
use ort::environment::Environment;
use ort::session::Session;
use ort::value::TensorRef;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;

use crate::fs_ops::MAX_PREVIEW_IMAGE_BYTES;
use crate::paths;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrItem {
    pub text: String,
    pub score: f32,
    pub points: [[f32; 2]; 4],
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrResult {
    pub items: Vec<OcrItem>,
    pub text: String,
    pub elapsed: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrImageInfo {
    pub path: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub data_url: String,
}

#[derive(Debug, Clone)]
struct OcrConfig {
    det_path: PathBuf,
    rec_path: PathBuf,
    cls_path: Option<PathBuf>,
    rec_keys_path: Option<PathBuf>,
    text_score: f32,
    thresh: f32,
    box_thresh: f32,
    unclip_ratio: f32,
    cls_thresh: f32,
    limit_side_len: u32,
}

struct OcrEngine {
    det: Session,
    rec: Session,
    cls: Option<Session>,
    charset: Vec<String>,
    cfg: OcrConfig,
}

static ORT_ENV: OnceCell<Environment> = OnceCell::new();
static ENGINE: Mutex<Option<OcrEngine>> = Mutex::new(None);

fn get_ort_env() -> Result<&'static Environment, String> {
    ORT_ENV.get_or_try_init(|| {
        let builder = if let Some(dylib) = paths::find_ort_dylib() {
            ort::init_from(dylib.as_path())
                .map_err(|e| format!("無法載入 ONNX Runtime ({}): {e}", dylib.display()))?
        } else {
            #[cfg(target_os = "windows")]
            let default_lib = "onnxruntime.dll";
            #[cfg(target_os = "macos")]
            let default_lib = "libonnxruntime.dylib";
            #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
            let default_lib = "libonnxruntime.so";

            ort::init_from(default_lib).map_err(|e| {
                format!("找不到 ONNX Runtime 動態函式庫 ({default_lib})，請確認它位於執行檔同層資料夾：{e}")
            })?
        };
        builder
            .build()
            .map_err(|e| format!("建立 ONNX Runtime 環境失敗：{e}"))
    })
}

fn load_ocr_config() -> Result<OcrConfig, String> {
    let root = paths::models_dir();
    let mut det_model_type = "small".to_string();
    let mut rec_model_type = "small".to_string();
    let mut det_path: Option<PathBuf> = None;
    let mut rec_path: Option<PathBuf> = None;
    let mut cls_path: Option<PathBuf> = None;
    let mut rec_keys_path: Option<PathBuf> = None;
    let mut text_score = 0.5f32;
    let mut thresh = 0.3f32;
    let mut box_thresh = 0.5f32;
    let mut unclip_ratio = 1.6f32;
    let mut cls_thresh = 0.9f32;
    let mut limit_side_len = 736u32;

    let cfg_file = root.join("config.yaml");
    if cfg_file.is_file() {
        if let Ok(raw) = fs::read_to_string(&cfg_file) {
            if let Ok(yaml) = serde_yaml::from_str::<serde_yaml::Value>(&raw) {
                if let Some(g) = yaml.get("Global") {
                    if let Some(v) = g.get("text_score").and_then(|v| v.as_f64()) {
                        text_score = v as f32;
                    }
                }
                if let Some(d) = yaml.get("Det") {
                    if let Some(v) = d.get("model_type").and_then(|v| v.as_str()) {
                        det_model_type = v.to_string();
                    }
                    if let Some(v) = d.get("model_path").and_then(|v| v.as_str()) {
                        if !v.trim().is_empty() {
                            det_path = Some(PathBuf::from(v));
                        }
                    }
                    if let Some(v) = d.get("thresh").and_then(|v| v.as_f64()) {
                        thresh = v as f32;
                    }
                    if let Some(v) = d.get("box_thresh").and_then(|v| v.as_f64()) {
                        box_thresh = v as f32;
                    }
                    if let Some(v) = d.get("unclip_ratio").and_then(|v| v.as_f64()) {
                        unclip_ratio = v as f32;
                    }
                    if let Some(v) = d.get("limit_side_len").and_then(|v| v.as_u64()) {
                        limit_side_len = (v as u32).clamp(320, 2048);
                    }
                }
                if let Some(r) = yaml.get("Rec") {
                    if let Some(v) = r.get("model_type").and_then(|v| v.as_str()) {
                        rec_model_type = v.to_string();
                    }
                    if let Some(v) = r.get("model_path").and_then(|v| v.as_str()) {
                        if !v.trim().is_empty() {
                            rec_path = Some(PathBuf::from(v));
                        }
                    }
                    if let Some(v) = r.get("rec_keys_path").and_then(|v| v.as_str()) {
                        if !v.trim().is_empty() {
                            rec_keys_path = Some(PathBuf::from(v));
                        }
                    }
                }
                if let Some(c) = yaml.get("Cls") {
                    if let Some(v) = c.get("model_path").and_then(|v| v.as_str()) {
                        if !v.trim().is_empty() {
                            cls_path = Some(PathBuf::from(v));
                        }
                    }
                    if let Some(v) = c.get("cls_thresh").and_then(|v| v.as_f64()) {
                        cls_thresh = v as f32;
                    }
                }
            }
        }
    }

    let det_final = det_path.unwrap_or_else(|| {
        let preferred = root.join(format!("PP-OCRv6_det_{det_model_type}.onnx"));
        if preferred.is_file() {
            preferred
        } else {
            root.join("PP-OCRv6_det_small.onnx")
        }
    });
    let rec_final = rec_path.unwrap_or_else(|| {
        let preferred = root.join(format!("PP-OCRv6_rec_{rec_model_type}.onnx"));
        if preferred.is_file() {
            preferred
        } else {
            root.join("PP-OCRv6_rec_small.onnx")
        }
    });
    let cls_final = cls_path
        .or_else(|| {
            let p = root.join("ch_ppocr_mobile_v2.0_cls_mobile.onnx");
            if p.is_file() {
                Some(p)
            } else {
                None
            }
        })
        .filter(|p| p.is_file());

    if !det_final.is_file() {
        return Err(format!(
            "找不到 OCR 偵測模型：{}（請確認 models/rapidocr 資料夾）",
            det_final.display()
        ));
    }
    if !rec_final.is_file() {
        return Err(format!(
            "找不到 OCR 辨識模型：{}（請確認 models/rapidocr 資料夾）",
            rec_final.display()
        ));
    }

    Ok(OcrConfig {
        det_path: det_final,
        rec_path: rec_final,
        cls_path: cls_final,
        rec_keys_path,
        text_score,
        thresh,
        box_thresh,
        unclip_ratio,
        cls_thresh,
        limit_side_len,
    })
}

fn build_session(env: &Environment, model_path: &Path) -> Result<Session, String> {
    let threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(1, 8))
        .unwrap_or(4);
    Session::builder(env)
        .map_err(|e| format!("建立 ONNX Session Builder 失敗：{e}"))?
        .with_intra_threads(threads)
        .map_err(|e| format!("設定 ONNX 執行緒失敗：{e}"))?
        .commit_from_file(model_path)
        .map_err(|e| format!("載入模型 {} 失敗：{e}", model_path.display()))
}

fn load_charset(rec_session: &Session, keys_path: Option<&Path>) -> Result<Vec<String>, String> {
    let mut chars = vec!["blank".to_string()];

    if let Some(path) = keys_path {
        if path.is_file() {
            let raw = fs::read_to_string(path)
                .map_err(|e| format!("讀取 OCR 字典檔失敗：{e}"))?;
            for line in raw.lines() {
                chars.push(line.trim_end_matches(&['\r', '\n'][..]).to_string());
            }
            chars.push(" ".to_string());
            return Ok(chars);
        }
    }

    let meta = rec_session
        .metadata()
        .map_err(|e| format!("讀取辨識模型中繼資料失敗：{e}"))?;
    if let Some(raw_chars) = meta.custom("character") {
        for line in raw_chars.lines() {
            chars.push(line.trim_end_matches(&['\r', '\n'][..]).to_string());
        }
        chars.push(" ".to_string());
        return Ok(chars);
    }

    Err("辨識模型未內嵌字元字典，且未在 config.yaml 設定 rec_keys_path".to_string())
}

fn create_engine() -> Result<OcrEngine, String> {
    let env = get_ort_env()?;
    let cfg = load_ocr_config()?;
    let det = build_session(env, &cfg.det_path)?;
    let rec = build_session(env, &cfg.rec_path)?;
    let cls = match &cfg.cls_path {
        Some(p) => Some(build_session(env, p)?),
        None => None,
    };
    let charset = load_charset(&rec, cfg.rec_keys_path.as_deref())?;
    Ok(OcrEngine {
        det,
        rec,
        cls,
        charset,
        cfg,
    })
}

#[tauri::command]
pub fn release_ocr_engine() -> bool {
    if let Ok(mut guard) = ENGINE.lock() {
        *guard = None;
        return true;
    }
    false
}

fn run_det(engine: &mut OcrEngine, rgb: &RgbImage) -> Result<Vec<[[f32; 2]; 4]>, String> {
    let (ori_w, ori_h) = rgb.dimensions();
    if ori_w == 0 || ori_h == 0 {
        return Ok(Vec::new());
    }

    let limit = engine.cfg.limit_side_len as f32;
    let min_side = ori_w.min(ori_h) as f32;
    let max_side = ori_w.max(ori_h) as f32;
    let mut ratio = if min_side < limit {
        limit / min_side
    } else {
        1.0
    };
    if max_side * ratio > 2000.0 {
        ratio = 2000.0 / max_side;
    }

    let resize_w = (((ori_w as f32 * ratio) / 32.0).round() as u32 * 32).max(32);
    let resize_h = (((ori_h as f32 * ratio) / 32.0).round() as u32 * 32).max(32);

    let resized = image::imageops::resize(rgb, resize_w, resize_h, FilterType::Triangle);
    let mut input = Array4::<f32>::zeros((1, 3, resize_h as usize, resize_w as usize));

    // RapidOCR uses OpenCV BGR order with mean=0.5, std=0.5
    for (x, y, px) in resized.enumerate_pixels() {
        let b = (px[2] as f32 / 255.0 - 0.5) / 0.5;
        let g = (px[1] as f32 / 255.0 - 0.5) / 0.5;
        let r = (px[0] as f32 / 255.0 - 0.5) / 0.5;
        input[[0, 0, y as usize, x as usize]] = b;
        input[[0, 1, y as usize, x as usize]] = g;
        input[[0, 2, y as usize, x as usize]] = r;
    }

    let tensor = TensorRef::from_array_view(input.view())
        .map_err(|e| format!("建立 Det 輸入張量失敗：{e}"))?;
    let outputs = engine
        .det
        .run(ort::inputs![tensor])
        .map_err(|e| format!("Det 推論失敗：{e}"))?;

    let pred = outputs[0]
        .try_extract_array::<f32>()
        .map_err(|e| format!("擷取 Det 輸出失敗：{e}"))?;
    let shape = pred.shape();
    let (h, w) = (shape[shape.len() - 2], shape[shape.len() - 1]);
    let prob_map: Vec<f32> = pred.iter().copied().collect();

    let boxes = db_postprocess(
        &prob_map,
        w,
        h,
        ori_w as f32,
        ori_h as f32,
        engine.cfg.thresh,
        engine.cfg.box_thresh,
        engine.cfg.unclip_ratio,
    );
    Ok(sort_boxes(boxes))
}

#[allow(clippy::too_many_arguments)]
fn db_postprocess(
    prob: &[f32],
    w: usize,
    h: usize,
    ori_w: f32,
    ori_h: f32,
    thresh: f32,
    box_thresh: f32,
    unclip_ratio: f32,
) -> Vec<[[f32; 2]; 4]> {
    let mut mask = vec![false; w * h];
    for i in 0..w * h {
        if prob[i] > thresh {
            mask[i] = true;
        }
    }

    // 3x3 dilation (2x2/3x3 kernel matching RapidOCR use_dilation: true)
    let mut dilated = vec![false; w * h];
    for y in 0..h {
        for x in 0..w {
            if mask[y * w + x] {
                for dy in -1i32..=1 {
                    for dx in -1i32..=1 {
                        let nx = x as i32 + dx;
                        let ny = y as i32 + dy;
                        if nx >= 0 && nx < w as i32 && ny >= 0 && ny < h as i32 {
                            dilated[ny as usize * w + nx as usize] = true;
                        }
                    }
                }
            }
        }
    }

    let mut visited = vec![false; w * h];
    let mut boxes = Vec::new();
    let scale_x = ori_w / w as f32;
    let scale_y = ori_h / h as f32;

    let mut queue = VecDeque::new();
    for y in 0..h {
        for x in 0..w {
            let idx = y * w + x;
            if !dilated[idx] || visited[idx] {
                continue;
            }
            visited[idx] = true;
            queue.clear();
            queue.push_back((x, y));

            let mut min_x = x;
            let mut max_x = x;
            let mut min_y = y;
            let mut max_y = y;
            let mut count = 0usize;
            let mut score_sum = 0.0f32;

            while let Some((cx, cy)) = queue.pop_front() {
                min_x = min_x.min(cx);
                max_x = max_x.max(cx);
                min_y = min_y.min(cy);
                max_y = max_y.max(cy);
                score_sum += prob[cy * w + cx];
                count += 1;

                for dy in -1i32..=1 {
                    for dx in -1i32..=1 {
                        if dx == 0 && dy == 0 {
                            continue;
                        }
                        let nx = cx as i32 + dx;
                        let ny = cy as i32 + dy;
                        if nx >= 0 && nx < w as i32 && ny >= 0 && ny < h as i32 {
                            let nidx = ny as usize * w + nx as usize;
                            if dilated[nidx] && !visited[nidx] {
                                visited[nidx] = true;
                                queue.push_back((nx as usize, ny as usize));
                            }
                        }
                    }
                }
            }

            if count < 6 {
                continue;
            }
            let bw = (max_x - min_x + 1) as f32;
            let bh = (max_y - min_y + 1) as f32;
            if bw.min(bh) < 3.0 {
                continue;
            }
            let mean_score = score_sum / count as f32;
            if mean_score < box_thresh {
                continue;
            }

            // Unclip expansion: d = area * unclip_ratio / perimeter
            let area = bw * bh;
            let perimeter = 2.0 * (bw + bh);
            let expand = (area * unclip_ratio / perimeter.max(1.0)).max(1.0);

            let x0 = ((min_x as f32 - expand).max(0.0) * scale_x).clamp(0.0, ori_w);
            let y0 = ((min_y as f32 - expand).max(0.0) * scale_y).clamp(0.0, ori_h);
            let x1 = ((max_x as f32 + 1.0 + expand).min(w as f32) * scale_x).clamp(0.0, ori_w);
            let y1 = ((max_y as f32 + 1.0 + expand).min(h as f32) * scale_y).clamp(0.0, ori_h);

            if (x1 - x0) >= 4.0 && (y1 - y0) >= 4.0 {
                boxes.push([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
            }
            if boxes.len() >= 1000 {
                return boxes;
            }
        }
    }

    boxes
}

fn sort_boxes(mut boxes: Vec<[[f32; 2]; 4]>) -> Vec<[[f32; 2]; 4]> {
    boxes.sort_by(|a, b| {
        a[0][1]
            .partial_cmp(&b[0][1])
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| {
                a[0][0]
                    .partial_cmp(&b[0][0])
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });
    // Bubble-adjust items on the same horizontal line (within 10px Y)
    let n = boxes.len();
    for i in 0..n.saturating_sub(1) {
        let mut j = i;
        loop {
            if (boxes[j + 1][0][1] - boxes[j][0][1]).abs() < 10.0
                && boxes[j + 1][0][0] < boxes[j][0][0]
            {
                boxes.swap(j, j + 1);
                if j == 0 {
                    break;
                }
                j -= 1;
            } else {
                break;
            }
        }
    }
    boxes
}

fn crop_box(rgb: &RgbImage, quad: &[[f32; 2]; 4]) -> RgbImage {
    let x0 = quad[0][0].floor().max(0.0) as u32;
    let y0 = quad[0][1].floor().max(0.0) as u32;
    let x1 = quad[2][0].ceil().min(rgb.width() as f32) as u32;
    let y1 = quad[2][1].ceil().min(rgb.height() as f32) as u32;
    let w = x1.saturating_sub(x0).max(1);
    let h = y1.saturating_sub(y0).max(1);
    let mut cropped = image::imageops::crop_imm(rgb, x0, y0, w, h).to_image();
    if h as f32 / w as f32 >= 1.5 {
        cropped = image::imageops::rotate270(&cropped);
    }
    cropped
}

fn maybe_rotate_cls(engine: &mut OcrEngine, mut crop: RgbImage) -> RgbImage {
    let Some(cls_session) = engine.cls.as_mut() else {
        return crop;
    };
    let (img_h, img_w) = (48u32, 192u32);
    let (cw, ch) = crop.dimensions();
    let ratio = cw as f32 / ch.max(1) as f32;
    let resized_w = ((img_h as f32 * ratio).ceil() as u32).clamp(1, img_w);
    let resized = image::imageops::resize(&crop, resized_w, img_h, FilterType::Triangle);

    let mut input = Array4::<f32>::zeros((1, 3, img_h as usize, img_w as usize));
    for (x, y, px) in resized.enumerate_pixels() {
        input[[0, 0, y as usize, x as usize]] = (px[2] as f32 / 255.0 - 0.5) / 0.5;
        input[[0, 1, y as usize, x as usize]] = (px[1] as f32 / 255.0 - 0.5) / 0.5;
        input[[0, 2, y as usize, x as usize]] = (px[0] as f32 / 255.0 - 0.5) / 0.5;
    }

    if let Ok(tensor) = TensorRef::from_array_view(input.view()) {
        if let Ok(outputs) = cls_session.run(ort::inputs![tensor]) {
            if let Ok(arr) = outputs[0].try_extract_array::<f32>() {
                let probs: Vec<f32> = arr.iter().copied().collect();
                if probs.len() >= 2 && probs[1] > probs[0] && probs[1] > engine.cfg.cls_thresh {
                    crop = image::imageops::rotate180(&crop);
                }
            }
        }
    }
    crop
}

fn run_rec(engine: &mut OcrEngine, crop: &RgbImage) -> Result<(String, f32), String> {
    let img_h = 48u32;
    let (cw, ch) = crop.dimensions();
    let ratio = cw as f32 / ch.max(1) as f32;
    let target_w = ((img_h as f32 * ratio).ceil() as u32).clamp(32, 2048);
    let resized = image::imageops::resize(crop, target_w, img_h, FilterType::Triangle);

    let mut input = Array4::<f32>::zeros((1, 3, img_h as usize, target_w as usize));
    for (x, y, px) in resized.enumerate_pixels() {
        input[[0, 0, y as usize, x as usize]] = (px[2] as f32 / 255.0 - 0.5) / 0.5;
        input[[0, 1, y as usize, x as usize]] = (px[1] as f32 / 255.0 - 0.5) / 0.5;
        input[[0, 2, y as usize, x as usize]] = (px[0] as f32 / 255.0 - 0.5) / 0.5;
    }

    let tensor = TensorRef::from_array_view(input.view())
        .map_err(|e| format!("建立 Rec 輸入張量失敗：{e}"))?;
    let outputs = engine
        .rec
        .run(ort::inputs![tensor])
        .map_err(|e| format!("Rec 推論失敗：{e}"))?;

    let pred = outputs[0]
        .try_extract_array::<f32>()
        .map_err(|e| format!("擷取 Rec 輸出失敗：{e}"))?;
    let dyn_view = pred.into_dimensionality::<IxDyn>().map_err(|e| e.to_string())?;
    let shape = dyn_view.shape();
    if shape.len() != 3 {
        return Err(format!("Rec 輸出維度非預期：{shape:?}"));
    }
    let steps = shape[1];
    let classes = shape[2];

    let mut text = String::new();
    let mut score_sum = 0.0f32;
    let mut score_count = 0usize;
    let mut prev_idx = 0usize;

    for t in 0..steps {
        let mut best_idx = 0usize;
        let mut best_val = f32::NEG_INFINITY;
        for c in 0..classes {
            let v = dyn_view[[0, t, c]];
            if v > best_val {
                best_val = v;
                best_idx = c;
            }
        }
        if best_idx != 0 && best_idx != prev_idx {
            if let Some(ch) = engine.charset.get(best_idx) {
                text.push_str(ch);
                score_sum += best_val;
                score_count += 1;
            }
        }
        prev_idx = best_idx;
    }

    let avg_score = if score_count > 0 {
        score_sum / score_count as f32
    } else {
        0.0
    };
    Ok((text.trim().to_string(), avg_score))
}

fn recognize_dynamic_image(img: DynamicImage) -> Result<OcrResult, String> {
    let started = Instant::now();
    let rgb = img.to_rgb8();

    // Add small white border padding to improve edge text detection
    let pad = 16u32;
    let mut padded = RgbImage::from_pixel(
        rgb.width() + pad * 2,
        rgb.height() + pad * 2,
        Rgb([255, 255, 255]),
    );
    image::imageops::overlay(&mut padded, &rgb, pad as i64, pad as i64);

    let mut guard = ENGINE
        .lock()
        .map_err(|_| "OCR 引擎鎖定失敗".to_string())?;
    if guard.is_none() {
        *guard = Some(create_engine()?);
    }
    let engine = guard.as_mut().unwrap();

    let boxes = run_det(engine, &padded)?;
    let mut items = Vec::new();
    let text_score = engine.cfg.text_score;

    for b in boxes {
        let crop = crop_box(&padded, &b);
        let oriented = maybe_rotate_cls(engine, crop);
        if let Ok((text, score)) = run_rec(engine, &oriented) {
            if !text.is_empty() && score >= text_score {
                // Shift coordinates back by pad
                let points = [
                    [
                        (b[0][0] - pad as f32).clamp(0.0, rgb.width() as f32),
                        (b[0][1] - pad as f32).clamp(0.0, rgb.height() as f32),
                    ],
                    [
                        (b[1][0] - pad as f32).clamp(0.0, rgb.width() as f32),
                        (b[1][1] - pad as f32).clamp(0.0, rgb.height() as f32),
                    ],
                    [
                        (b[2][0] - pad as f32).clamp(0.0, rgb.width() as f32),
                        (b[2][1] - pad as f32).clamp(0.0, rgb.height() as f32),
                    ],
                    [
                        (b[3][0] - pad as f32).clamp(0.0, rgb.width() as f32),
                        (b[3][1] - pad as f32).clamp(0.0, rgb.height() as f32),
                    ],
                ];
                items.push(OcrItem {
                    text,
                    score,
                    points,
                });
            }
        }
    }

    let joined = items
        .iter()
        .map(|i| i.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    Ok(OcrResult {
        items,
        text: joined,
        elapsed: started.elapsed().as_secs_f64(),
    })
}

#[tauri::command]
pub fn load_ocr_image_info(image_path: String) -> Result<OcrImageInfo, String> {
    let resolved = fs::canonicalize(&image_path).map_err(|e| format!("找不到圖片：{e}"))?;
    let meta = fs::metadata(&resolved).map_err(|e| format!("讀取圖片資訊失敗：{e}"))?;
    if meta.len() > MAX_PREVIEW_IMAGE_BYTES {
        return Err("OCR 圖片超過 25 MB".to_string());
    }
    let bytes = fs::read(&resolved).map_err(|e| format!("讀取圖片失敗：{e}"))?;
    let img = image::load_from_memory(&bytes).map_err(|e| format!("無法解析圖片格式：{e}"))?;
    let (width, height) = img.dimensions();
    let mime = mime_guess::from_path(&resolved)
        .first_or_octet_stream()
        .to_string();
    let name = resolved
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "image.png".to_string());
    Ok(OcrImageInfo {
        path: crate::fs_ops::normalize_display_path(&resolved),
        name,
        width,
        height,
        data_url: format!("data:{mime};base64,{}", BASE64.encode(bytes)),
    })
}

#[tauri::command]
pub fn run_ocr(image_path: String) -> Result<OcrResult, String> {
    let resolved = fs::canonicalize(&image_path).map_err(|e| format!("找不到 OCR 圖片：{e}"))?;
    let bytes = fs::read(&resolved).map_err(|e| format!("讀取 OCR 圖片失敗：{e}"))?;
    let img = image::load_from_memory(&bytes).map_err(|e| format!("解析 OCR 圖片失敗：{e}"))?;
    recognize_dynamic_image(img)
}

#[tauri::command]
pub fn run_ocr_data(encoded_data: String) -> Result<OcrResult, String> {
    let bytes = BASE64
        .decode(encoded_data.trim())
        .map_err(|e| format!("解碼圖片資料失敗：{e}"))?;
    if bytes.is_empty() {
        return Err("剪貼簿圖片沒有內容".to_string());
    }
    if bytes.len() as u64 > MAX_PREVIEW_IMAGE_BYTES {
        return Err("OCR 圖片超過 25 MB".to_string());
    }
    let img = image::load_from_memory(&bytes).map_err(|e| format!("解析剪貼簿圖片失敗：{e}"))?;
    recognize_dynamic_image(img)
}
