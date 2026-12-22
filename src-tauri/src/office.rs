use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OfficeDetectResult {
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PowerPointImportResult {
    pub markdown: String,
    pub text_items: usize,
    pub image_items: usize,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExcelImportResult {
    pub markdown: String,
    pub areas: usize,
    pub rows: usize,
    pub columns: usize,
}

#[tauri::command]
pub fn detect_recent_office_application() -> OfficeDetectResult {
    #[cfg(windows)]
    {
        let prev = previous_office_window_class();
        if prev == "none" {
            return OfficeDetectResult {
                source: "none".to_string(),
            };
        }
        let has_selection = check_office_has_selection(&prev);
        OfficeDetectResult {
            source: if has_selection {
                prev
            } else {
                "none".to_string()
            },
        }
    }
    #[cfg(not(windows))]
    {
        OfficeDetectResult {
            source: "none".to_string(),
        }
    }
}

#[tauri::command]
pub fn import_powerpoint_selection(
    document_path: Option<String>,
    subfolder: String,
) -> Result<PowerPointImportResult, String> {
    #[cfg(windows)]
    {
        run_powerpoint_import(document_path, subfolder)
    }
    #[cfg(not(windows))]
    {
        let _ = (document_path, subfolder);
        Err("PowerPoint 匯入僅支援 Windows 桌面版 Microsoft PowerPoint".to_string())
    }
}

#[tauri::command]
pub fn import_excel_selection(
    output_format: String,
    first_row_header: bool,
    include_hidden: bool,
    formula_mode: String,
) -> Result<ExcelImportResult, String> {
    #[cfg(windows)]
    {
        run_excel_import(&output_format, first_row_header, include_hidden, &formula_mode)
    }
    #[cfg(not(windows))]
    {
        let _ = (output_format, first_row_header, include_hidden, formula_mode);
        Err("Excel 匯入僅支援 Windows 桌面版 Microsoft Excel".to_string())
    }
}

#[cfg(windows)]
fn previous_office_window_class() -> String {
    use std::collections::HashSet;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetWindow, GetWindowTextLengthW,
        GetWindowThreadProcessId, IsWindowVisible, GW_HWNDNEXT,
    };

    unsafe {
        let fg = GetForegroundWindow();
        if fg.is_null() {
            return "none".to_string();
        }
        let mut fg_pid = 0u32;
        GetWindowThreadProcessId(fg, &mut fg_pid);

        let mut current = GetWindow(fg, GW_HWNDNEXT);
        let mut visited = HashSet::new();
        while !current.is_null() && visited.insert(current as usize) {
            let mut pid = 0u32;
            GetWindowThreadProcessId(current, &mut pid);
            if IsWindowVisible(current) != 0
                && pid != fg_pid
                && GetWindowTextLengthW(current) > 0
            {
                let mut buf = [0u16; 256];
                let len = GetClassNameW(current, buf.as_mut_ptr(), buf.len() as i32);
                if len > 0 {
                    let cls = String::from_utf16_lossy(&buf[..len as usize]);
                    if cls == "PPTFrameClass" {
                        return "powerpoint".to_string();
                    }
                    if cls == "XLMAIN" {
                        return "excel".to_string();
                    }
                    return "none".to_string();
                }
            }
            current = GetWindow(current, GW_HWNDNEXT);
        }
    }
    "none".to_string()
}

#[cfg(windows)]
fn run_powershell(script: &str, envs: &[(&str, &str)]) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let wrapped = format!(
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8;\n{script}"
    );
    let mut cmd = Command::new("powershell.exe");
    cmd.creation_flags(CREATE_NO_WINDOW)
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &wrapped]);
    for (k, v) in envs {
        cmd.env(k, v);
    }
    let output = cmd
        .output()
        .map_err(|e| format!("無法執行 PowerShell Office 橋接：{e}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !output.status.success() {
        let raw = if !stderr.is_empty() { stderr } else { stdout };
        // Extract clean first error line instead of raw PowerShell stack trace
        let clean = raw
            .lines()
            .next()
            .unwrap_or("")
            .trim()
            .to_string();
        return Err(if clean.is_empty() {
            "Office 匯入執行失敗".to_string()
        } else {
            clean
        });
    }
    Ok(stdout)
}

#[cfg(windows)]
fn check_office_has_selection(app_kind: &str) -> bool {
    let script = if app_kind == "powerpoint" {
        r#"
try {
  $app = [Runtime.InteropServices.Marshal]::GetActiveObject('PowerPoint.Application')
  if ($null -ne $app.ActiveWindow -and $null -ne $app.ActiveWindow.Selection -and [int]$app.ActiveWindow.Selection.Type -ne 0) {
    Write-Output 'OK'
  }
} catch {}
"#
    } else {
        r#"
try {
  $app = [Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application')
  if ($null -ne $app.Selection) {
    Write-Output 'OK'
  }
} catch {}
"#
    };
    run_powershell(script, &[])
        .map(|s| s.trim() == "OK")
        .unwrap_or(false)
}

#[cfg(windows)]
fn run_powerpoint_import(
    document_path: Option<String>,
    subfolder: String,
) -> Result<PowerPointImportResult, String> {
    let doc = document_path.unwrap_or_default();
    let script = r####"
$ErrorActionPreference = 'Stop'
$docPath = $env:YUKINE_DOC_PATH
$subfolder = $env:YUKINE_SUBFOLDER

function Normalize-Text($v) {
  if ($null -eq $v) { return '' }
  $t = ([string]$v).Replace([char]0x0B, "`n").Replace("`r`n", "`n").Replace("`r", "`n")
  $lines = $t -split "`n" | ForEach-Object { $_.TrimEnd() }
  return ($lines -join "`n").Trim()
}

function Table-Markdown($table) {
  $rows = [int]$table.Rows.Count
  $cols = [int]$table.Columns.Count
  $vals = @()
  for ($r = 1; $r -le $rows; $r++) {
    $cells = @()
    for ($c = 1; $c -le $cols; $c++) {
      $val = Normalize-Text ($table.Cell($r, $c).Shape.TextFrame.TextRange.Text)
      $cells += ($val.Replace('|', '\|').Replace("`n", '<br>'))
    }
    $vals += ,$cells
  }
  if ($vals.Count -eq 0) { return '' }
  $heads = @()
  for ($i = 0; $i -lt $vals[0].Count; $i++) {
    $h = $vals[0][$i]
    if ([string]::IsNullOrEmpty($h)) { $h = "欄位 $($i + 1)" }
    $heads += $h
  }
  $lines = @("| $($heads -join ' | ') |", "| $(($heads | ForEach-Object { '---' }) -join ' | ') |")
  for ($r = 1; $r -lt $vals.Count; $r++) {
    $lines += "| $($vals[$r] -join ' | ') |"
  }
  return ($lines -join "`n")
}

$docDir = $null
$targetDir = $null
if (-not [string]::IsNullOrWhiteSpace($docPath) -and (Test-Path -LiteralPath $docPath)) {
  $docDir = Split-Path -Parent (Resolve-Path -LiteralPath $docPath).Path
  $cleanSub = $subfolder.Trim().Replace('\', '/').Trim('/')
  if ([string]::IsNullOrEmpty($cleanSub)) {
    $targetDir = $docDir
  } else {
    if ($cleanSub -match '(^|/)\.\.(/|$)' -or [System.IO.Path]::IsPathRooted($cleanSub)) {
      throw '圖片子資料夾必須位於文件所在資料夾內'
    }
    $targetDir = Join-Path $docDir $cleanSub
  }
}

try {
  $app = [Runtime.InteropServices.Marshal]::GetActiveObject('PowerPoint.Application')
} catch {
  throw '找不到正在執行的 PowerPoint，請先開啟簡報並選取內容'
}
$win = $app.ActiveWindow
if ($null -eq $win) { throw 'PowerPoint 目前沒有作用中的簡報視窗' }
$sel = $win.Selection
$selType = [int]$sel.Type

$script:blocks = New-Object System.Collections.Generic.List[string]
$script:warnings = New-Object System.Collections.Generic.List[string]
$script:textItems = 0
$script:imageItems = 0
$script:seq = 0

function Add-Text($v) {
  $t = Normalize-Text $v
  if (-not [string]::IsNullOrEmpty($t)) {
    $script:blocks.Add($t)
    $script:textItems++
  }
}

function Export-ShapeImg($shape) {
  if ($null -eq $targetDir) {
    $script:warnings.Add('已略過圖片：請先儲存文件後再匯入 PowerPoint 圖片')
    return
  }
  New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
  $script:seq++
  $rawName = [string]$shape.Name
  $safe = ($rawName -replace '[^0-9A-Za-z\u4e00-\u9fff_-]+', '-').Trim('-_.')
  if ([string]::IsNullOrEmpty($safe)) { $safe = 'selection' }
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $target = Join-Path $targetDir "powerpoint-$stamp-$($script:seq)-$safe.png"
  $dup = 2
  while (Test-Path -LiteralPath $target) {
    $target = Join-Path $targetDir "powerpoint-$stamp-$($script:seq)-$safe-$dup.png"
    $dup++
  }
  try {
    $shape.Export($target, 2)
    $rel = $target.Substring($docDir.Length).TrimStart('\', '/').Replace('\', '/')
    $script:blocks.Add("![PowerPoint 選取物件]($rel)")
    $script:imageItems++
  } catch {
    $script:warnings.Add("無法匯出 $($shape.Name)：$($_.Exception.Message)")
  }
}

function Add-Shape($shape, [bool]$exportGeneric) {
  try {
    $stype = [int]$shape.Type
    if ($stype -eq 6) {
      for ($i = 1; $i -le [int]$shape.GroupItems.Count; $i++) {
        Add-Shape $shape.GroupItems.Item($i) $exportGeneric
      }
      return
    }
    if ($shape.HasTable) {
      $md = Table-Markdown $shape.Table
      if (-not [string]::IsNullOrEmpty($md)) {
        $script:blocks.Add($md)
        $script:textItems++
      }
      return
    }
    if ($shape.HasSmartArt) {
      $found = $false
      for ($i = 1; $i -le [int]$shape.SmartArt.AllNodes.Count; $i++) {
        $txt = Normalize-Text ($shape.SmartArt.AllNodes.Item($i).TextFrame2.TextRange.Text)
        if (-not [string]::IsNullOrEmpty($txt)) {
          Add-Text $txt
          $found = $true
        }
      }
      if ($found) { return }
    }
    if ($shape.HasTextFrame -and $shape.TextFrame.HasText) {
      Add-Text $shape.TextFrame.TextRange.Text
      return
    }
    if ($exportGeneric -or ($stype -in @(11, 13, 28, 29))) {
      Export-ShapeImg $shape
    }
  } catch {
    $script:warnings.Add("無法讀取物件：$($_.Exception.Message)")
  }
}

if ($selType -eq 3) {
  Add-Text $sel.TextRange.Text
} elseif ($selType -eq 2) {
  for ($i = 1; $i -le [int]$sel.ShapeRange.Count; $i++) {
    Add-Shape $sel.ShapeRange.Item($i) $true
  }
} elseif ($selType -eq 1) {
  $count = [int]$sel.SlideRange.Count
  for ($s = 1; $s -le $count; $s++) {
    $slide = $sel.SlideRange.Item($s)
    if ($count -gt 1) { $script:blocks.Add("### 投影片 $($slide.SlideIndex)") }
    for ($i = 1; $i -le [int]$slide.Shapes.Count; $i++) {
      Add-Shape $slide.Shapes.Item($i) $false
    }
  }
} else {
  throw 'PowerPoint 目前沒有選取任何內容'
}

$markdown = ($script:blocks -join "`n`n").Trim()
if ([string]::IsNullOrEmpty($markdown)) {
  throw 'PowerPoint 選取內容中沒有可匯入的文字或圖片'
}
@{
  markdown = $markdown
  text_items = $script:textItems
  image_items = $script:imageItems
  warnings = @($script:warnings)
} | ConvertTo-Json -Depth 4 -Compress
"####;

    let stdout = run_powershell(
        script,
        &[("YUKINE_DOC_PATH", &doc), ("YUKINE_SUBFOLDER", &subfolder)],
    )?;
    serde_json::from_str::<PowerPointImportResult>(&stdout)
        .map_err(|e| format!("解析 PowerPoint 匯入結果失敗：{e}"))
}

#[cfg(windows)]
fn decode_utf16le(bytes: &[u8]) -> String {
    let slice = if bytes.starts_with(&[0xFF, 0xFE]) {
        &bytes[2..]
    } else {
        bytes
    };
    let u16s: Vec<u16> = slice
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    String::from_utf16_lossy(&u16s)
}

#[cfg(windows)]
fn format_excel_areas(
    areas: &[Vec<Vec<String>>],
    output_format: &str,
    first_row_header: bool,
) -> Result<ExcelImportResult, String> {
    let mut blocks = Vec::new();
    let mut imported_rows = 0usize;
    let mut imported_cols = 0usize;

    for values in areas {
        if values.is_empty() || values[0].is_empty() {
            continue;
        }
        let cols = values.iter().map(|r| r.len()).max().unwrap_or(0);
        if cols == 0 {
            continue;
        }
        imported_rows += values.len();
        imported_cols = imported_cols.max(cols);

        let normalized: Vec<Vec<String>> = values
            .iter()
            .map(|r| {
                let mut row = r.clone();
                row.resize(cols, String::new());
                row
            })
            .collect();

        let block = match output_format {
            "markdown" => {
                let (heads, body): (Vec<String>, &[Vec<String>]) = if first_row_header {
                    (normalized[0].clone(), &normalized[1..])
                } else {
                    (vec![String::new(); cols], &normalized[..])
                };
                let esc = |v: &str| v.replace('|', "\\|").replace('\n', "<br>");
                let mut lines = Vec::with_capacity(body.len() + 2);
                lines.push(format!(
                    "| {} |",
                    heads.iter().map(|h| esc(h)).collect::<Vec<_>>().join(" | ")
                ));
                lines.push(format!("| {} |", vec!["---"; cols].join(" | ")));
                for row in body {
                    lines.push(format!(
                        "| {} |",
                        row.iter().map(|c| esc(c)).collect::<Vec<_>>().join(" | ")
                    ));
                }
                lines.join("\n")
            }
            "csv" => {
                let esc_csv = |v: &str| {
                    if v.contains(',') || v.contains('"') || v.contains('\n') || v.contains('\r') {
                        format!("\"{}\"", v.replace('"', "\"\""))
                    } else {
                        v.to_string()
                    }
                };
                normalized
                    .iter()
                    .map(|row| row.iter().map(|c| esc_csv(c)).collect::<Vec<_>>().join(","))
                    .collect::<Vec<_>>()
                    .join("\n")
            }
            _ => normalized
                .iter()
                .map(|row| {
                    row.iter()
                        .map(|c| c.replace('\n', " "))
                        .collect::<Vec<_>>()
                        .join("\t")
                })
                .collect::<Vec<_>>()
                .join("\n"),
        };

        if !block.is_empty() {
            blocks.push(block);
        }
    }

    if blocks.is_empty() {
        return Err("Excel 選取範圍中沒有可匯入的內容".to_string());
    }

    Ok(ExcelImportResult {
        markdown: blocks.join("\n\n"),
        areas: blocks.len(),
        rows: imported_rows,
        columns: imported_cols,
    })
}

#[cfg(windows)]
fn run_excel_import(
    output_format: &str,
    first_row_header: bool,
    include_hidden: bool,
    formula_mode: &str,
) -> Result<ExcelImportResult, String> {
    use std::io::Write;
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    if !matches!(output_format, "markdown" | "text" | "csv") {
        return Err("不支援的 Excel 匯入格式".to_string());
    }
    if !matches!(formula_mode, "result" | "formula") {
        return Err("不支援的公式匯入模式".to_string());
    }

    // Native VBScript uses pure Windows IDispatch (same COM layer as pywin32), avoiding .NET PIA issues.
    let vbs = r#"
On Error Resume Next
Dim app, sel, includeHidden, formulaMode
includeHidden = (WScript.Arguments(0) = "true")
formulaMode = WScript.Arguments(1)

Set app = GetObject(, "Excel.Application")
If Err.Number <> 0 Or app Is Nothing Then
  WScript.StdErr.WriteLine "找不到正在執行的 Excel，請先開啟 Excel 並選取儲存格"
  WScript.Quit 1
End If

Err.Clear
Set sel = app.Selection
If Err.Number <> 0 Or sel Is Nothing Then
  Err.Clear
  Set sel = app.ActiveWindow.RangeSelection
End If

If sel Is Nothing Then
  WScript.StdErr.WriteLine "Excel 目前沒有選取可匯入的儲存格"
  WScript.Quit 1
End If

Dim areasCount, areasObj
Err.Clear
Set areasObj = sel.Areas
areasCount = areasObj.Count
If Err.Number <> 0 Or areasCount <= 0 Then
  Err.Clear
  Set sel = app.ActiveWindow.RangeSelection
  Set areasObj = sel.Areas
  areasCount = areasObj.Count
End If

If Err.Number <> 0 Or areasCount <= 0 Then
  WScript.StdErr.WriteLine "Excel 目前沒有選取可匯入的儲存格"
  WScript.Quit 1
End If

Dim totalCells, a, area, r, c, rCount, cCount
totalCells = 0
For a = 1 To areasCount
  Set area = areasObj.Item(a)
  totalCells = totalCells + (CLng(area.Rows.Count) * CLng(area.Columns.Count))
Next
If totalCells <= 0 Then
  WScript.StdErr.WriteLine "Excel 目前沒有選取可匯入的儲存格"
  WScript.Quit 1
End If
If totalCells > 100000 Then
  WScript.StdErr.WriteLine "Excel 選取範圍超過 100,000 格，請縮小範圍後重試"
  WScript.Quit 1
End If

Dim sepArea, sepRow, sepCell, outArea, outRow, cell, txt, skipCell
sepArea = Chr(29)
sepRow = Chr(30)
sepCell = Chr(31)

For a = 1 To areasCount
  If a > 1 Then WScript.StdOut.Write sepArea
  Set area = areasObj.Item(a)
  rCount = CLng(area.Rows.Count)
  cCount = CLng(area.Columns.Count)
  Dim firstRowOut
  firstRowOut = True
  For r = 1 To rCount
    Dim rowHidden
    rowHidden = False
    If Not includeHidden Then
      Err.Clear
      rowHidden = CBool(area.Rows(r).Hidden)
      If Err.Number <> 0 Then rowHidden = False
    End If
    If Not rowHidden Then
      If Not firstRowOut Then WScript.StdOut.Write sepRow
      firstRowOut = False
      Dim firstColOut
      firstColOut = True
      For c = 1 To cCount
        Dim colHidden
        colHidden = False
        If Not includeHidden Then
          Err.Clear
          colHidden = CBool(area.Columns(c).Hidden)
          If Err.Number <> 0 Then colHidden = False
        End If
        If Not colHidden Then
          If Not firstColOut Then WScript.StdOut.Write sepCell
          firstColOut = False
          Set cell = area.Cells(r, c)
          skipCell = False
          Err.Clear
          If CBool(cell.MergeCells) Then
            If CStr(cell.Address) <> CStr(cell.MergeArea.Cells(1, 1).Address) Then
              skipCell = True
            End If
          End If
          txt = ""
          If Not skipCell Then
            If formulaMode = "formula" Then
              Err.Clear
              txt = CStr(cell.Formula)
              If Err.Number <> 0 Or Left(txt, 1) <> "=" Then
                Err.Clear
                txt = CStr(cell.Text)
                If Err.Number <> 0 Then txt = CStr(cell.Value2)
              End If
            Else
              Err.Clear
              txt = CStr(cell.Text)
              If Err.Number <> 0 Then
                Err.Clear
                txt = CStr(cell.Value2)
              End If
            End If
          End If
          txt = Replace(txt, Chr(11), vbLf)
          txt = Replace(txt, vbCrLf, vbLf)
          txt = Replace(txt, vbCr, vbLf)
          txt = Replace(txt, sepArea, " ")
          txt = Replace(txt, sepRow, " ")
          txt = Replace(txt, sepCell, " ")
          WScript.StdOut.Write Trim(txt)
        End If
      Next
    End If
  Next
Next
"#;

    let mut temp = tempfile::Builder::new()
        .prefix("yukine-excel-")
        .suffix(".vbs")
        .tempfile()
        .map_err(|e| format!("無法建立暫存 Excel 腳本：{e}"))?;
    temp.write_all(vbs.as_bytes())
        .map_err(|e| format!("寫入暫存 Excel 腳本失敗：{e}"))?;
    let script_path = temp.path().to_path_buf();

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = Command::new("cscript.exe")
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "//Nologo",
            "//U",
            &script_path.to_string_lossy(),
            if include_hidden { "true" } else { "false" },
            formula_mode,
        ])
        .output()
        .map_err(|e| format!("無法執行 Windows Script Host：{e}"))?;

    if !output.status.success() {
        let err_text = decode_utf16le(&output.stderr).trim().to_string();
        // Fallback: if clipboard already has TSV tabular data (e.g. copied from Excel/WPS), convert it!
        if let Ok(mut cb) = arboard::Clipboard::new() {
            if let Ok(clip_text) = cb.get_text() {
                if clip_text.contains('\t') {
                    let rows: Vec<Vec<String>> = clip_text
                        .replace("\r\n", "\n")
                        .replace('\r', "\n")
                        .trim_end_matches('\n')
                        .split('\n')
                        .map(|line| line.split('\t').map(|s| s.trim().to_string()).collect())
                        .collect();
                    if !rows.is_empty() {
                        return format_excel_areas(&[rows], output_format, first_row_header);
                    }
                }
            }
        }
        return Err(if err_text.is_empty() {
            "Excel 目前沒有選取可匯入的儲存格".to_string()
        } else {
            err_text
        });
    }

    let raw = decode_utf16le(&output.stdout);
    let areas: Vec<Vec<Vec<String>>> = raw
        .split('\u{001D}')
        .map(|area_str| {
            area_str
                .split('\u{001E}')
                .map(|row_str| row_str.split('\u{001F}').map(|c| c.to_string()).collect())
                .collect()
        })
        .collect();

    format_excel_areas(&areas, output_format, first_row_header)
}
