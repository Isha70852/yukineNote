# 雪音筆記 (Yukine Notes)

**雪音筆記**是一款以 **Tauri 2 + Rust + CodeMirror 6** 打造的跨平台、離線優先多格式筆記與文件編輯器（Windows 優先，同時支援 macOS 與 Linux 架構）。

檔案系統、編碼轉換、剪貼簿、單一實例、視窗狀態記憶、Office 匯入與 ONNX Runtime OCR（PP-OCRv6）全部由 Rust 後端處理，啟動快、體積小，所有功能都能離線使用。

---

## 主要功能

### 1. 多格式編輯與即時預覽
支援以下常見純文字與結構化格式（並可透過底部狀態列即時切換語言模式）：

| 格式 | 副檔名 | 語法高亮與檢查 | 預覽模式 | 專屬轉換／工具 |
| :--- | :--- | :--- | :--- | :--- |
| **Markdown** | `.md`, `.markdown` | CodeMirror 6 + 雙空格語法補全 | GFM 表格、任務清單、腳註、Obsidian Properties／Wikilink／Callout／Highlight、KaTeX 數學、Mermaid 圖表 | 圖片與表格插入；輸出通用 MD、Obsidian、GitHub、獨立 HTML、純文字 TXT |
| **純文字** | `.txt`, `.log` | 純文字 + 自動換行切換 | 純編輯模式 | 保留原檔編碼與換行符 |
| **JSON** | `.json`, `.jsonc` | 高亮 + 即時語法錯誤標記（Linter） | 可摺疊樹狀檢視 | 格式化（`Ctrl+Shift+F`）、壓縮（Minify）、轉為 YAML |
| **YAML** | `.yaml`, `.yml` | 高亮 + 即時語法錯誤標記（Linter） | 可摺疊樹狀檢視 | 標準化排版（`Ctrl+Shift+F`）、轉為 JSON |
| **HTML** | `.html`, `.htm` | HTML / CSS / JS 嵌入高亮 | 沙箱 `<iframe>` 安全預覽（預設停用腳本 + 嚴格 CSP） | 轉換為 Markdown、擷取純文字 |
| **CSV / TSV** | `.csv`, `.tsv` | 純文字編輯 | 互動式表格預覽（顯示列數／欄數） | 轉為 Markdown 表格、JSON 陣列、TSV |
| **XML / SVG** | `.xml`, `.svg` | XML 高亮 | 語法檢查 + 可摺疊節點樹狀檢視 | 格式化 XML（`Ctrl+Shift+F`） |
| **TOML / INI** | `.toml`, `.ini`, `.cfg`, `.conf`, `.env` | 純文字編輯 | 區段鍵值表格預覽 | 純文字副本輸出 |

* **通用純文字 Fallback**：支援透過「所有檔案」開啟其他純文字檔，內建 NUL 位元組二進位保護與 50 MB 上限檢查。

### 2. 無損編碼與換行符保留
* 開啟檔案時自動偵測編碼（`UTF-8`、`UTF-8 BOM`、`Big5 / CP950`、`GBK / CP936`、`Shift-JIS`、`UTF-16 LE/BE`）與換行符號（`LF` / `CRLF`）。
* 存檔採用原子寫入（`tempfile` + 磁碟同步取代），預設保留原檔編碼與換行符號，也可於狀態列手動切換轉換。

### 3. 原生 Rust 離線 OCR（PP-OCRv6）
* 直接透過 Rust `ort`（ONNX Runtime 動態載入）執行本機 PP-OCRv6 small 偵測、方向分類與辨識模型，不需要另外安裝任何執行環境。
* 支援從檔案或剪貼簿貼上圖片，辨識後可在圖片上單點或拖曳框選文字區域，一鍵複製或插入文件。
* 支援外部模型替換：將 `config.yaml` 與自訂 `.onnx` 模型放入執行檔同層的 `models/rapidocr/` 即可自動載入。

### 4. Windows Office 整合（PowerPoint / Excel）
* **PowerPoint 匯入**（`Ctrl+Alt+P` 或從 PowerPoint 返回按 `Ctrl+V`）：直接讀取作用中的文字、表格、SmartArt 與圖形／圖片（自動匯出至圖片子資料夾）。
* **Excel 匯入**（`Ctrl+Alt+E` 或從 Excel 返回按 `Ctrl+V`）：直接讀取選取儲存格，支援輸出為 **Markdown 表格**、**CSV** 或 **Tab 分隔純文字**，並可設定表頭、隱藏行列與公式模式。
* 非 Windows 平台會自動隱藏 Office 匯入按鈕，維持跨平台一致體驗。

### 5. 編輯體驗與桌面整合
* 多分頁編輯（獨立 Undo/Redo、可拖曳排序、關閉前未儲存確認）。
* 單一實例（重複開啟文件會自動在最近使用的視窗開新分頁；已在某個視窗開啟的文件會直接切到該視窗）與視窗位置／大小自動記憶。
* 多視窗：把分頁拖出視窗會在放開處開新視窗；把分頁拖到另一個視窗的工具列／分頁列即可併回該視窗（最後一個分頁移走時原視窗自動關閉）。分頁右鍵選單也可「移至新視窗／移至其他視窗／將所有分頁併入」。
* 淺色／深色主題（暗色採 VS Code Dark+ 配色）、自訂編輯器／預覽字體與大小、混合語言字數統計、繁中／簡中／英文／日文四語介面。
* 支援**可攜模式**：若執行檔同層存在 `portable.flag` 或 `models/` 資料夾，設定檔與最近開啟紀錄會保存在執行檔同層；否則保存在作業系統標準設定目錄。

---

## 下載與快速使用（Windows 可攜版）

到 [Releases](https://github.com/Isha70852/yukineNote/releases/latest) 下載 `yukine-notes-v*-windows-x64-portable.zip`，解壓縮到任意資料夾即可，不需要安裝。完整操作說明請看[使用手冊](release/雪音筆記/docs/使用手冊.md)。

解壓縮後的內容：

```text
雪音筆記/
├─ 雪音筆記.exe                      主程式（Tauri 2 + Rust）
├─ onnxruntime.dll                   ONNX Runtime 推論核心
├─ onnxruntime_providers_shared.dll
├─ portable.flag                     啟用可攜模式
├─ models/rapidocr/                  內建 PP-OCRv6 small 模型
│  ├─ PP-OCRv6_det_small.onnx
│  ├─ PP-OCRv6_rec_small.onnx
│  └─ ch_ppocr_mobile_v2.0_cls_mobile.onnx
└─ docs/使用手冊.md
```

直接雙擊 `雪音筆記.exe` 即可使用（Windows 10/11 需已安裝 Microsoft Edge WebView2 Runtime，系統通常已內建）。

---

## 開發與建置

### 環境需求
* Node.js 22+
* Rust 1.85+（含 `cargo`）
* Windows：Visual Studio Build Tools（MSVC）與 WebView2 Runtime
* macOS / Linux：依 [Tauri 2 官方前置需求](https://v2.tauri.app/start/prerequisites/) 安裝系統相依套件

### 常用指令

```powershell
# 1. 安裝前端相依套件
npm install

# 2. 執行前端單元測試與建置
npm run test
npm run build

# 3. 執行 Rust 單元測試
cargo test --manifest-path src-tauri/Cargo.toml

# 4. 啟動開發模式
npm run tauri:dev

# 5. 建置正式執行檔
cargo build --release --features custom-protocol --manifest-path src-tauri/Cargo.toml
# 或產生安裝程式（NSIS）
npm run tauri:build
```

---

## 專案結構

```text
yukine-notes/
├─ src/                          Vite + TypeScript 前端原始碼
│  ├─ main.ts                    主介面、分頁、快速鍵、OCR／Office 對話框
│  ├─ desktop-api.ts             Tauri 2 invoke / dialog / event 橋接層
│  ├─ document-types.ts          多格式文件類型註冊表（CodeMirror 語言與 Linter）
│  ├─ preview.ts                 多格式預覽渲染器（MD / JSON / YAML / HTML / CSV / XML / TOML / INI）
│  ├─ converters.ts              跨格式轉換與格式化（JSON↔YAML、CSV→MD/JSON、HTML→MD、MD→HTML）
│  ├─ markdown.ts                Markdown + Obsidian + KaTeX + Mermaid 渲染器
│  ├─ i18n.ts & locales/         繁中、簡中、英文、日文多語系
│  └─ index.html & styles.css
├─ src-tauri/                    Tauri 2 + Rust 後端
│  ├─ Cargo.toml
│  ├─ tauri.conf.json            視窗、CSP、檔案關聯設定
│  └─ src/
│     ├─ lib.rs                  Tauri 入口、單一實例、視窗狀態與指令註冊
│     ├─ fs_ops.rs               多編碼偵測、二進位保護、原子寫入、圖片與最近檔案
│     ├─ clipboard.rs            跨平台剪貼簿 + Windows CF_HTML 與診斷
│     ├─ ocr.rs                  原生 Rust ONNX Runtime PP-OCRv6 引擎
│     ├─ office.rs               Windows PowerPoint / Excel 匯入整合
│     └─ paths.rs                可攜模式與模型路徑解析
├─ tests/                        Vitest 前端單元測試
└─ release/雪音筆記/             Windows 可攜版輸出資料夾（倉庫內只保留 docs/使用手冊.md）
```

> 倉庫不含執行檔、`onnxruntime*.dll` 與 OCR 模型。自行建置時，請從 [Releases](https://github.com/Isha70852/yukineNote/releases/latest) 的可攜版壓縮檔取得這些檔案放進 `release/雪音筆記/`，再執行 `build-release.ps1` 覆蓋 `雪音筆記.exe`。

---

## 授權

本專案以 [MIT License](LICENSE) 釋出。
