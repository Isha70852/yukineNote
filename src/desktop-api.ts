import { invoke } from '@tauri-apps/api/core'
import type { UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { open, save } from '@tauri-apps/plugin-dialog'

export interface OpenedFile {
  path: string
  name: string
  content: string
  encoding: string
  has_bom: boolean
  eol: 'lf' | 'crlf' | string
  size_bytes?: number
}

export interface SaveResult {
  success: boolean
  path: string
  name: string
}

export interface RecentFile {
  path: string
  name: string
}

export interface OcrItem {
  text: string
  score: number
  points: number[][]
}

export interface OcrResult {
  items: OcrItem[]
  text: string
  elapsed: number
}

export interface OcrImageInfo {
  path: string
  name: string
  width: number
  height: number
  data_url: string
}

export interface PlatformCapabilities {
  platform: string
  office_import: boolean
  portable: boolean
  version: string
}

export interface PowerPointImportResult {
  markdown: string
  text_items: number
  image_items: number
  warnings: string[]
}

export interface ExcelImportResult {
  markdown: string
  areas: number
  rows: number
  columns: number
}

export interface ClipboardImageResult {
  name: string
  media_type: string
  encoded_data: string
  width: number
  height: number
}

export interface DetachedTabPayload {
  title: string
  path: string | null
  content: string
  saved_content: string
  dirty: boolean
  file_type: string
  encoding: string
  has_bom: boolean
  eol: string
}

export interface WindowSummary {
  label: string
  title: string
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export const desktopApi = {
  async getPlatformCapabilities(): Promise<PlatformCapabilities> {
    if (!isTauriRuntime()) {
      return { platform: 'web', office_import: false, portable: false, version: '3.0.0' }
    }
    return invoke<PlatformCapabilities>('get_platform_capabilities')
  },

  async consumeOpenRequests(): Promise<OpenedFile[]> {
    if (!isTauriRuntime()) return []
    return invoke<OpenedFile[]>('consume_open_requests')
  },

  async onExternalOpenPaths(handler: (paths: string[]) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {}
    // Window-scoped: the backend routes each file to exactly one window.
    return getCurrentWindow().listen<string[]>('yukine:open-paths', (event) => {
      if (Array.isArray(event.payload) && event.payload.length > 0) {
        handler(event.payload)
      }
    })
  },

  async onCloseRequested(handler: () => Promise<boolean>): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {}
    const win = getCurrentWindow()
    let bypassing = false
    return win.onCloseRequested(async (event) => {
      if (bypassing) return
      event.preventDefault()
      const allowClose = await handler()
      if (allowClose) {
        bypassing = true
        await win.close()
      }
    })
  },

  async openFilesDialog(): Promise<OpenedFile[] | null> {
    if (!isTauriRuntime()) return null
    const selected = await open({
      multiple: true,
      filters: [
        {
          name: '支援的文字與文件格式',
          extensions: [
            'md', 'markdown', 'txt', 'log', 'json', 'jsonc',
            'yaml', 'yml', 'html', 'htm', 'csv', 'tsv',
            'xml', 'svg', 'toml', 'ini', 'cfg', 'conf', 'env',
          ],
        },
        { name: 'Markdown 文件', extensions: ['md', 'markdown'] },
        { name: '純文字與記錄', extensions: ['txt', 'log'] },
        { name: 'JSON / YAML / TOML / INI', extensions: ['json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf'] },
        { name: 'HTML / XML', extensions: ['html', 'htm', 'xml', 'svg'] },
        { name: 'CSV / TSV 表格', extensions: ['csv', 'tsv'] },
        { name: '所有檔案', extensions: ['*'] },
      ],
    })
    if (!selected) return null
    const paths = Array.isArray(selected) ? selected : [selected]
    const opened: OpenedFile[] = []
    for (const p of paths) {
      const file = await invoke<OpenedFile>('open_path', { path: p })
      opened.push(file)
    }
    return opened
  },

  async openPath(path: string): Promise<OpenedFile> {
    return invoke<OpenedFile>('open_path', { path })
  },

  async openLinkedFile(currentPath: string | null, destination: string): Promise<OpenedFile> {
    return invoke<OpenedFile>('open_linked_file', { currentPath, destination })
  },

  async saveFile(
    path: string,
    content: string,
    encoding: string,
    hasBom: boolean,
    eol: string,
  ): Promise<SaveResult> {
    return invoke<SaveResult>('save_file', {
      path,
      content,
      encoding,
      hasBom,
      eol,
    })
  },

  async saveFileDialog(
    content: string,
    suggestedName: string,
    encoding: string,
    hasBom: boolean,
    eol: string,
    defaultExt = 'md',
  ): Promise<SaveResult | null> {
    const selected = await save({
      defaultPath: suggestedName,
      filters: [
        { name: 'Markdown 文件', extensions: ['md', 'markdown'] },
        { name: '純文字文件', extensions: ['txt', 'log'] },
        { name: 'JSON 資料檔', extensions: ['json', 'jsonc'] },
        { name: 'YAML 設定檔', extensions: ['yaml', 'yml'] },
        { name: 'HTML 網頁檔', extensions: ['html', 'htm'] },
        { name: 'CSV / TSV 表格', extensions: ['csv', 'tsv'] },
        { name: 'XML / TOML / INI', extensions: ['xml', 'toml', 'ini'] },
        { name: '所有檔案', extensions: ['*'] },
      ],
    })
    if (!selected) return null
    const finalPath = selected.includes('.') ? selected : `${selected}.${defaultExt}`
    return invoke<SaveResult>('save_file', {
      path: finalPath,
      content,
      encoding,
      hasBom,
      eol,
    })
  },

  async saveExportDialog(content: string, suggestedName: string): Promise<SaveResult | null> {
    const ext = suggestedName.split('.').pop()?.toLowerCase() || 'txt'
    const selected = await save({
      defaultPath: suggestedName,
      filters: [
        { name: `${ext.toUpperCase()} 檔案`, extensions: [ext] },
        { name: '所有檔案', extensions: ['*'] },
      ],
    })
    if (!selected) return null
    return invoke<SaveResult>('save_file', {
      path: selected,
      content,
      encoding: 'utf-8',
      hasBom: false,
      eol: 'lf',
    })
  },

  async getRecentFiles(): Promise<RecentFile[]> {
    if (!isTauriRuntime()) return []
    return invoke<RecentFile[]>('get_recent_files')
  },

  async rememberRecentFile(path: string, name: string): Promise<RecentFile[]> {
    if (!isTauriRuntime()) return []
    return invoke<RecentFile[]>('remember_recent_file', { path, name })
  },

  async selectImageFile(documentPath: string | null): Promise<{ path: string; name: string } | null> {
    const selected = await open({
      multiple: false,
      filters: [
        {
          name: '圖片檔案',
          extensions: ['avif', 'bmp', 'gif', 'ico', 'jpeg', 'jpg', 'png', 'svg', 'webp'],
        },
        { name: '所有檔案', extensions: ['*'] },
      ],
    })
    if (!selected || Array.isArray(selected)) return null
    return invoke<{ path: string; name: string }>('resolve_image_path', {
      documentPath,
      imagePath: selected,
    })
  },

  async copyPastedImage(
    documentPath: string | null,
    subfolder: string,
    originalName: string,
    mediaType: string,
    encodedData: string,
  ): Promise<{ path: string; name: string }> {
    return invoke<{ path: string; name: string }>('copy_pasted_image', {
      documentPath,
      subfolder,
      originalName,
      mediaType,
      encodedData,
    })
  },

  async readImageForPreview(documentPath: string | null, source: string): Promise<string> {
    return invoke<string>('read_image_for_preview', { documentPath, source })
  },

  async readClipboardText(): Promise<{ text: string }> {
    return invoke<{ text: string }>('read_clipboard_text')
  },

  async readClipboardImage(): Promise<ClipboardImageResult | null> {
    return invoke<ClipboardImageResult | null>('read_clipboard_image')
  },

  async getClipboardDiagnostics(): Promise<Record<string, unknown>> {
    return invoke<Record<string, unknown>>('get_clipboard_diagnostics')
  },

  async selectOcrImage(): Promise<OcrImageInfo | null> {
    const selected = await open({
      multiple: false,
      filters: [
        { name: 'OCR 圖片', extensions: ['bmp', 'jpeg', 'jpg', 'png', 'tif', 'tiff', 'webp'] },
        { name: '所有檔案', extensions: ['*'] },
      ],
    })
    if (!selected || Array.isArray(selected)) return null
    return invoke<OcrImageInfo>('load_ocr_image_info', { imagePath: selected })
  },

  async runOcr(imagePath: string): Promise<OcrResult> {
    return invoke<OcrResult>('run_ocr', { imagePath })
  },

  async runOcrData(encodedData: string): Promise<OcrResult> {
    return invoke<OcrResult>('run_ocr_data', { encodedData })
  },

  async releaseOcrEngine(): Promise<boolean> {
    if (!isTauriRuntime()) return false
    return invoke<boolean>('release_ocr_engine')
  },

  async detectRecentOfficeApplication(): Promise<{ source: 'powerpoint' | 'excel' | 'none' }> {
    if (!isTauriRuntime()) return { source: 'none' }
    return invoke<{ source: 'powerpoint' | 'excel' | 'none' }>('detect_recent_office_application')
  },

  async importPowerPointSelection(
    documentPath: string | null,
    subfolder: string,
  ): Promise<PowerPointImportResult> {
    return invoke<PowerPointImportResult>('import_powerpoint_selection', {
      documentPath,
      subfolder,
    })
  },

  async importExcelSelection(
    outputFormat: 'markdown' | 'text' | 'csv',
    firstRowHeader: boolean,
    includeHidden: boolean,
    formulaMode: 'result' | 'formula',
  ): Promise<ExcelImportResult> {
    return invoke<ExcelImportResult>('import_excel_selection', {
      outputFormat,
      firstRowHeader,
      includeHidden,
      formulaMode,
    })
  },

  async getManualPath(): Promise<string> {
    if (!isTauriRuntime()) return ''
    return invoke<string>('get_manual_path')
  },

  async detachTabToWindow(tab: DetachedTabPayload, atCursor = false): Promise<string> {
    return invoke<string>('detach_tab_to_window', { tab, atCursor })
  },

  /** Tell the backend which saved documents this window has open (also marks the window ready). */
  async reportOpenPaths(paths: string[]): Promise<void> {
    if (!isTauriRuntime()) return
    await invoke('report_open_paths', { paths })
  },

  /** Focus `path` in another window if it is already open there. Returns true when handled. */
  async focusExistingDocument(path: string): Promise<boolean> {
    if (!isTauriRuntime()) return false
    return invoke<boolean>('focus_existing_document', { path })
  },

  /** While dragging a tab outside this window: returns the window it would merge into, if any. */
  async tabDragHover(active: boolean): Promise<string | null> {
    if (!isTauriRuntime()) return null
    return invoke<string | null>('tab_drag_hover', { active })
  },

  async transferTabToWindow(target: string, tab: DetachedTabPayload): Promise<void> {
    await invoke('transfer_tab_to_window', { target, tab })
  },

  async listOtherWindows(): Promise<WindowSummary[]> {
    if (!isTauriRuntime()) return []
    return invoke<WindowSummary[]>('list_other_windows')
  },

  async onReceiveTab(handler: (tab: DetachedTabPayload) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {}
    return getCurrentWindow().listen<DetachedTabPayload>('yukine:receive-tab', (event) => {
      if (event.payload) handler(event.payload)
    })
  },

  async onActivatePath(handler: (path: string) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {}
    return getCurrentWindow().listen<string>('yukine:activate-path', (event) => {
      if (typeof event.payload === 'string') handler(event.payload)
    })
  },

  async onTabDropHover(handler: (active: boolean) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {}
    return getCurrentWindow().listen<boolean>('yukine:tab-drop-hover', (event) => {
      handler(Boolean(event.payload))
    })
  },

  async setWindowTitle(title: string): Promise<void> {
    if (!isTauriRuntime()) return
    await getCurrentWindow().setTitle(title)
  },

  /** Close this window immediately, skipping the unsaved-changes guard. */
  async destroyCurrentWindow(): Promise<void> {
    if (!isTauriRuntime()) return
    await getCurrentWindow().destroy()
  },

  async takeDetachedTab(label?: string): Promise<DetachedTabPayload | null> {
    if (!isTauriRuntime()) return null
    const winLabel = label ?? getCurrentWindow().label
    if (!winLabel || winLabel === 'main') return null
    return invoke<DetachedTabPayload | null>('take_detached_tab', { label: winLabel })
  },
}
