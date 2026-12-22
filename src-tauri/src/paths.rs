use std::path::{Path, PathBuf};

pub fn exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|parent| parent.to_path_buf()))
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
}

pub fn is_portable_mode() -> bool {
    let dir = exe_dir();
    dir.join("portable.flag").is_file() || dir.join("models").is_dir()
}

pub fn config_dir() -> PathBuf {
    if is_portable_mode() {
        return exe_dir();
    }
    dirs::config_dir()
        .map(|d| d.join("yukine-notes"))
        .unwrap_or_else(exe_dir)
}

pub fn recent_files_path() -> PathBuf {
    config_dir().join("recent-files.json")
}

pub fn models_dir() -> PathBuf {
    let exe = exe_dir();
    let candidates = [
        exe.join("models").join("rapidocr"),
        exe.join("..").join("models").join("rapidocr"),
        config_dir().join("models").join("rapidocr"),
    ];
    for candidate in &candidates {
        if candidate.is_dir() {
            return candidate.clone();
        }
    }
    exe.join("models").join("rapidocr")
}

pub fn find_ort_dylib() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("ORT_DYLIB_PATH") {
        let p = PathBuf::from(env_path);
        if p.is_file() {
            return Some(p);
        }
    }
    let exe = exe_dir();
    #[cfg(target_os = "windows")]
    let names = ["onnxruntime.dll"];
    #[cfg(target_os = "macos")]
    let names = ["libonnxruntime.dylib"];
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let names = ["libonnxruntime.so"];

    for name in names {
        let direct = exe.join(name);
        if direct.is_file() {
            return Some(direct);
        }
        let in_models = exe.join("models").join(name);
        if in_models.is_file() {
            return Some(in_models);
        }
        let in_rapid = exe.join("models").join("rapidocr").join(name);
        if in_rapid.is_file() {
            return Some(in_rapid);
        }
    }
    None
}

pub fn manual_path() -> PathBuf {
    let exe = exe_dir();
    let candidates = [
        exe.join("docs").join("使用手冊.md"),
        exe.join("README.md"),
        exe.join("..").join("README.md"),
        Path::new("README.md").to_path_buf(),
    ];
    for candidate in &candidates {
        if candidate.is_file() {
            return candidate.clone();
        }
    }
    exe.join("README.md")
}
