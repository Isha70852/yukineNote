import {
  autocompletion,
  completionKeymap,
  startCompletion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from '@codemirror/commands'
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language'
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from '@codemirror/search'
import { Compartment, EditorSelection, EditorState, type Extension } from '@codemirror/state'
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view'
import { tags } from '@lezer/highlight'

import { choosePasteContent } from './clipboard'
import { convertDocument, formatDocument, suggestedExportName, type ExportTarget } from './converters'
import {
  desktopApi,
  isTauriRuntime,
  type DetachedTabPayload,
  type OcrItem,
  type OpenedFile,
  type RecentFile,
} from './desktop-api'
import {
  detectDocumentType,
  getDocumentType,
  type DocumentTypeId,
} from './document-types'
import { prepareEditorInsertion } from './editor-insertion'
import { applyLocale as applyInterfaceLocale, onLocaleChanged, t, type LocaleCode } from './i18n'
import { renderDocumentPreview } from './preview'
import { selectionAutoScrollSpeed } from './selection-scroll'
import { countWords } from './text-metrics'
import './styles.css'

interface DocumentTab {
  id: string
  title: string
  path: string | null
  fileType: DocumentTypeId
  encoding: string
  hasBom: boolean
  eol: string
  state: EditorState
  savedContent: string
  dirty: boolean
}

type ViewMode = 'edit' | 'split' | 'preview'
type ThemePreference = 'light' | 'dark'

const tabs: DocumentTab[] = []
let activeTabId: string | null = null
let editorView: EditorView
let viewMode: ViewMode = (localStorage.getItem('view-mode') as ViewMode) || 'edit'
let theme: ThemePreference =
  localStorage.getItem('theme') === 'dark'
    ? 'dark'
    : localStorage.getItem('theme') === 'light'
      ? 'light'
      : window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
let untitledCounter = 1
let editorFontSize = Number(localStorage.getItem('editor-font-size')) || 15
let editorFontFamily = localStorage.getItem('editor-font-family') || 'Cascadia Code'
let previewFontFamily = localStorage.getItem('preview-font-family') || 'Microsoft JhengHei'
let pasteImageCopyEnabled = localStorage.getItem('paste-image-copy-enabled') !== 'false'
let pasteImageSubfolder = localStorage.getItem('paste-image-subfolder') ?? 'assets'
let showLineNumbers = localStorage.getItem('show-line-numbers') !== 'false'
let wordWrapEnabled = localStorage.getItem('word-wrap-enabled') !== 'false'
let syntaxHintsEnabled = localStorage.getItem('syntax-hints-enabled') !== 'false'
let showToasts = localStorage.getItem('show-toasts') !== 'false'
let officeImportSupported = false
let previewTimer: number | undefined
let previewVersion = 0
let toastTimer: number | undefined

// OCR state
let ocrImagePath = ''
let ocrImageEncodedData = ''
let ocrImageWidth = 0
let ocrImageHeight = 0
let ocrItems: OcrItem[] = []
const selectedOcrItems = new Set<number>()
let ocrSelectionStart: { x: number; y: number } | null = null

// CodeMirror compartments
const syntaxTheme = new Compartment()
const lineNumberSettings = new Compartment()
const wordWrapSettings = new Compartment()
const completionSettings = new Compartment()
const searchPhraseSettings = new Compartment()
const languageSettings = new Compartment()

function mustEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id)
  if (!el) throw new Error(`Missing element #${id}`)
  return el as T
}

const workspace = mustEl<HTMLElement>('workspace')
const tabList = mustEl<HTMLElement>('tab-list')
const editorHost = mustEl<HTMLElement>('editor')
const preview = mustEl<HTMLElement>('preview')
const documentPathEl = mustEl<HTMLElement>('document-path')
const statusMessage = mustEl<HTMLElement>('status-message')
const statusPosition = mustEl<HTMLElement>('status-position')
const statusCount = mustEl<HTMLElement>('status-count')
const statusMode = mustEl<HTMLSelectElement>('status-mode')
const statusEncoding = mustEl<HTMLSelectElement>('status-encoding')
const statusEol = mustEl<HTMLSelectElement>('status-eol')
const statusWrap = mustEl<HTMLButtonElement>('status-wrap')
const exportTarget = mustEl<HTMLSelectElement>('export-target')
const moreExportTarget = mustEl<HTMLSelectElement>('more-export-target')
const recentMenu = mustEl<HTMLDetailsElement>('recent-menu')
const recentFileList = mustEl<HTMLElement>('recent-file-list')
const moreToolsMenu = mustEl<HTMLDetailsElement>('more-tools-menu')
const toastRegion = mustEl<HTMLElement>('toast-region')
const confirmDialog = mustEl<HTMLDialogElement>('confirm-dialog')
const confirmTitle = mustEl<HTMLElement>('confirm-title')
const confirmMessage = mustEl<HTMLElement>('confirm-message')
const clipboardErrorDialog = mustEl<HTMLDialogElement>('clipboard-error-dialog')
const clipboardErrorSummary = mustEl<HTMLElement>('clipboard-error-summary')
const clipboardErrorDetails = mustEl<HTMLElement>('clipboard-error-details')
const helpDialog = mustEl<HTMLDialogElement>('help-dialog')
const settingsDialog = mustEl<HTMLDialogElement>('settings-dialog')
const excelDialog = mustEl<HTMLDialogElement>('excel-dialog')
const ocrDialog = mustEl<HTMLDialogElement>('ocr-dialog')
const ocrSelectImageButton = mustEl<HTMLButtonElement>('ocr-select-image')
const ocrPasteImageButton = mustEl<HTMLButtonElement>('ocr-paste-image')
const ocrRunButton = mustEl<HTMLButtonElement>('ocr-run')
const ocrImageName = mustEl<HTMLElement>('ocr-image-name')
const ocrWorkspace = mustEl<HTMLElement>('ocr-workspace')
const ocrImageStage = mustEl<HTMLElement>('ocr-image-stage')
const ocrImageElement = mustEl<HTMLImageElement>('ocr-image')
const ocrOverlay = mustEl<HTMLElement>('ocr-overlay')
const ocrSelectionRect = mustEl<HTMLElement>('ocr-selection-rect')
const ocrTextResult = mustEl<HTMLTextAreaElement>('ocr-text-result')
const imageDialog = mustEl<HTMLDialogElement>('image-dialog')
const tableDialog = mustEl<HTMLDialogElement>('table-dialog')
const editorContextMenu = mustEl<HTMLElement>('editor-context-menu')

/** Re-read the paste-image settings: another window may have changed them. */
function refreshPasteImageSettings(): void {
  pasteImageCopyEnabled = localStorage.getItem('paste-image-copy-enabled') !== 'false'
  pasteImageSubfolder = localStorage.getItem('paste-image-subfolder') ?? 'assets'
}

/** Save the paste-image settings as soon as they are edited (an empty folder means "next to the document"). */
function persistPasteImageSettings(): void {
  pasteImageCopyEnabled = mustEl<HTMLInputElement>('paste-image-copy-enabled').checked
  pasteImageSubfolder = mustEl<HTMLInputElement>('paste-image-subfolder').value.trim()
  localStorage.setItem('paste-image-copy-enabled', String(pasteImageCopyEnabled))
  localStorage.setItem('paste-image-subfolder', pasteImageSubfolder)
}

function openImageDialog(): void {
  refreshPasteImageSettings()
  mustEl<HTMLInputElement>('paste-image-copy-enabled').checked = pasteImageCopyEnabled
  mustEl<HTMLInputElement>('paste-image-subfolder').value = pasteImageSubfolder
  imageDialog.showModal()
}

function createId(): string {
  return crypto.randomUUID?.() ?? `tab-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function activeTab(): DocumentTab | null {
  return tabs.find((item) => item.id === activeTabId) ?? null
}

function contentOf(tab: DocumentTab): string {
  return tab.id === activeTabId && editorView
    ? editorView.state.doc.toString()
    : tab.state.doc.toString()
}

function showToast(message: string, kind: 'info' | 'error' = 'info'): void {
  statusMessage.textContent = message
  if (!showToasts && kind !== 'error') return
  toastRegion.textContent = message
  toastRegion.className = `toast-region visible ${kind}`
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toastRegion.className = 'toast-region'
  }, 3200)
}

function editorHighlightExtension(dark: boolean): Extension {
  if (!dark) return syntaxHighlighting(defaultHighlightStyle, { fallback: true })
  return syntaxHighlighting(
    HighlightStyle.define([
      { tag: tags.comment, color: '#6a9955', fontStyle: 'italic' },
      { tag: [tags.heading1, tags.heading2, tags.heading3, tags.heading4], color: '#569cd6', fontWeight: '700' },
      { tag: tags.emphasis, color: '#dcdcaa', fontStyle: 'italic' },
      { tag: tags.strong, color: '#dcdcaa', fontWeight: '700' },
      { tag: tags.link, color: '#4ec9b0', textDecoration: 'underline' },
      { tag: tags.url, color: '#9cdcfe' },
      { tag: [tags.string, tags.special(tags.string)], color: '#ce9178' },
      { tag: [tags.number, tags.integer, tags.float], color: '#b5cea8' },
      { tag: [tags.bool, tags.null, tags.keyword], color: '#569cd6' },
      { tag: [tags.propertyName, tags.attributeName], color: '#9cdcfe' },
      { tag: tags.tagName, color: '#569cd6' },
      { tag: tags.monospace, color: '#ce9178' },
      { tag: tags.quote, color: '#6a9955' },
    ]),
    { fallback: true },
  )
}

function localizedSearchPhrases(): Extension {
  return EditorState.phrases.of({
    Find: t('尋找'),
    Replace: t('取代'),
    next: t('下一個'),
    previous: t('上一個'),
    all: t('全部'),
    'match case': t('區分大小寫'),
    'by word': t('全字拼寫'),
    regexp: t('正規表示式'),
    replace: t('取代'),
    'replace all': t('全部取代'),
    close: t('關閉'),
  })
}

const markdownSnippets = [
  { label: '# 標題 1', apply: '# ' },
  { label: '## 標題 2', apply: '## ' },
  { label: '### 標題 3', apply: '### ' },
  { label: '**粗體**', apply: '**粗體**' },
  { label: '*斜體*', apply: '*斜體*' },
  { label: '==螢光標記==', apply: '==標記==' },
  { label: '- [ ] 任務清單', apply: '- [ ] ' },
  { label: '```程式碼區塊```', apply: '```\n\n```' },
  { label: '> [!note] Callout', apply: '> [!note] 標題\n> 內容' },
  { label: '[[內部連結]]', apply: '[[目標文件]]' },
  { label: '$$數學公式$$', apply: '$$\n\n$$' },
  { label: '```mermaid 圖表```', apply: '```mermaid\nflowchart TD\n  A[開始] --> B[結束]\n```' },
]

function markdownCompletionSource(context: CompletionContext): CompletionResult | null {
  const tab = activeTab()
  if (tab && tab.fileType !== 'markdown') return null
  const before = context.matchBefore(/  $/)
  if (before) {
    return { from: before.from, options: markdownSnippets, filter: false }
  }
  if (!context.explicit) return null
  return { from: context.pos, options: markdownSnippets, filter: false }
}

function completionExtension(): Extension {
  return autocompletion({
    override: [markdownCompletionSource],
    activateOnTyping: false,
  })
}

function createEditorState(content: string, tabId: string, fileType: DocumentTypeId): EditorState {
  const spec = getDocumentType(fileType)
  return EditorState.create({
    doc: content,
    extensions: [
      lineNumberSettings.of(showLineNumbers ? lineNumbers() : []),
      wordWrapSettings.of(wordWrapEnabled ? EditorView.lineWrapping : []),
      languageSettings.of(spec.createLanguageExtension()),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      foldGutter(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      syntaxTheme.of(editorHighlightExtension(theme === 'dark')),
      bracketMatching(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      completionSettings.of(completionExtension()),
      searchPhraseSettings.of(localizedSearchPhrases()),
      keymap.of([
        { key: 'Alt-/', run: startCompletion },
        indentWithTab,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap,
      ]),
      EditorView.updateListener.of((update) => {
        if (activeTabId !== tabId) return
        const tab = activeTab()
        if (!tab) return
        tab.state = update.state
        if (update.docChanged) {
          if (syntaxHintsEnabled && tab.fileType === 'markdown') {
            const cursor = update.state.selection.main.head
            if (cursor > 1 && update.state.doc.sliceString(cursor - 2, cursor) === '  ') {
              window.setTimeout(() => startCompletion(update.view), 0)
            }
          }
          tab.dirty = update.state.doc.toString() !== tab.savedContent
          renderTabs()
          updateDocumentStatus()
          schedulePreview(false)
        }
        if (update.selectionSet || update.docChanged) {
          updateCursorStatus(update.state)
        }
      }),
      EditorView.theme({
        '&': { height: '100%', fontSize: 'var(--editor-font-size)' },
        '.cm-scroller': { fontFamily: 'var(--editor-font-family)' },
        '.cm-content': { padding: '24px 0 40vh' },
        '.cm-line': { padding: '0 28px' },
        '.cm-gutters': { paddingLeft: '8px' },
      }),
    ],
  })
}

function reconfigureAllTabs(compartment: Compartment, extension: Extension): void {
  const effect = compartment.reconfigure(extension)
  for (const tab of tabs) {
    if (tab.id === activeTabId && editorView) {
      editorView.dispatch({ effects: effect })
      tab.state = editorView.state
    } else {
      tab.state = tab.state.update({ effects: effect }).state
    }
  }
}

function updateEncodingSelect(tab: DocumentTab): void {
  const encKey = tab.encoding === 'utf-8' && tab.hasBom ? 'utf-8-bom' : tab.encoding
  if (Array.from(statusEncoding.options).some((o) => o.value === encKey)) {
    statusEncoding.value = encKey
  } else {
    statusEncoding.value = 'utf-8'
  }
  statusEol.value = tab.eol === 'crlf' ? 'crlf' : 'lf'
  statusMode.value = tab.fileType
}

function syncToolbarForTab(tab: DocumentTab): void {
  const spec = getDocumentType(tab.fileType)
  const isMd = spec.supportsMarkdownTools
  mustEl('insert-image-button').hidden = !isMd
  mustEl('insert-table-button').hidden = !isMd
  mustEl('more-image-button').hidden = !isMd
  mustEl('more-table-button').hidden = !isMd
  mustEl('format-button').hidden = !spec.supportsFormat
  mustEl('more-format-button').hidden = !spec.supportsFormat
  mustEl('minify-button').hidden = !spec.supportsMinify
  mustEl('more-minify-button').hidden = !spec.supportsMinify

  mustEl('powerpoint-button').hidden = !officeImportSupported
  mustEl('excel-button').hidden = !officeImportSupported
  mustEl('more-powerpoint-button').hidden = !officeImportSupported
  mustEl('more-excel-button').hidden = !officeImportSupported

  // Update export dropdown options
  const prevVal = exportTarget.value
  exportTarget.replaceChildren()
  moreExportTarget.replaceChildren()
  for (const opt of spec.exportOptions) {
    const o1 = document.createElement('option')
    o1.value = opt.id
    o1.textContent = t(opt.label)
    const o2 = o1.cloneNode(true) as HTMLOptionElement
    exportTarget.append(o1)
    moreExportTarget.append(o2)
  }
  if (spec.exportOptions.some((o) => o.id === prevVal)) {
    exportTarget.value = prevVal
    moreExportTarget.value = prevVal
  } else if (spec.exportOptions.length > 0) {
    exportTarget.value = spec.exportOptions[0].id
    moreExportTarget.value = spec.exportOptions[0].id
  }

  // Disable split/preview buttons for plaintext if no preview
  document.querySelectorAll<HTMLButtonElement>('.view-button').forEach((btn) => {
    const m = btn.dataset.mode as ViewMode
    btn.disabled = !spec.hasPreview && m !== 'edit'
  })
  if (!spec.hasPreview && viewMode !== 'edit') {
    workspace.className = 'workspace mode-edit'
  } else {
    workspace.className = `workspace mode-${viewMode}`
  }

  updateEncodingSelect(tab)
}

function newDocument(fileType: DocumentTypeId = 'markdown'): void {
  const spec = getDocumentType(fileType)
  const id = createId()
  const title = t('未命名 {number}.{ext}', { number: untitledCounter++, ext: spec.defaultExt })
  const tab: DocumentTab = {
    id,
    title,
    path: null,
    fileType,
    encoding: 'utf-8',
    hasBom: false,
    eol: 'lf',
    state: createEditorState('', id, fileType),
    savedContent: '',
    dirty: false,
  }
  tabs.push(tab)
  activateTab(id)
}

function addOpenedFile(file: OpenedFile): void {
  const normalizedPath = file.path.toLowerCase().replace(/\\/g, '/')
  const existing = tabs.find((tab) => tab.path?.toLowerCase().replace(/\\/g, '/') === normalizedPath)
  if (existing) {
    void rememberRecentFile(file.path, file.name)
    activateTab(existing.id)
    return
  }
  const id = createId()
  const fileType = detectDocumentType(file.name || file.path)
  const tab: DocumentTab = {
    id,
    title: file.name,
    path: file.path,
    fileType,
    encoding: file.encoding || 'utf-8',
    hasBom: Boolean(file.has_bom),
    eol: file.eol || 'lf',
    state: createEditorState(file.content, id, fileType),
    savedContent: file.content,
    dirty: false,
  }
  tabs.push(tab)
  void rememberRecentFile(file.path, file.name)
  activateTab(id)
}

function activateTab(id: string): void {
  const tab = tabs.find((item) => item.id === id)
  if (!tab) return
  const current = activeTab()
  if (current && editorView) current.state = editorView.state
  activeTabId = id
  if (editorView) editorView.setState(tab.state)
  renderTabs()
  syncToolbarForTab(tab)
  updateDocumentStatus()
  updateCursorStatus(tab.state)
  schedulePreview(true)
  requestAnimationFrame(() => {
    document
      .querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    editorView.focus()
  })
}

function normalizePathKey(path: string): string {
  return path.toLowerCase().replace(/\\/g, '/')
}

function tabPayload(tab: DocumentTab): DetachedTabPayload {
  return {
    title: tab.title,
    path: tab.path,
    content: contentOf(tab),
    saved_content: tab.savedContent,
    dirty: tab.dirty,
    file_type: tab.fileType,
    encoding: tab.encoding,
    has_bom: tab.hasBom,
    eol: tab.eol,
  }
}

/** Remove a tab that now lives in another window; closes this window when nothing is left. */
async function removeMovedTab(tab: DocumentTab): Promise<void> {
  const index = tabs.indexOf(tab)
  if (index < 0) return
  tabs.splice(index, 1)
  if (tabs.length === 0) {
    activeTabId = null
    renderTabs()
    await desktopApi.destroyCurrentWindow()
    return
  }
  if (tab.id === activeTabId) {
    activeTabId = null
    activateTab(tabs[Math.min(index, tabs.length - 1)].id)
  } else {
    renderTabs()
  }
}

async function detachTabToNewWindow(tab: DocumentTab, atCursor = false): Promise<void> {
  if (!isTauriRuntime() || tabs.length <= 1) return
  try {
    await desktopApi.detachTabToWindow(tabPayload(tab), atCursor)
    await removeMovedTab(tab)
    showToast(t('已將「{name}」移至新視窗', { name: tab.title }))
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), 'error')
  }
}

/** Move a tab into another existing window (merging windows back together). */
async function moveTabToWindow(tab: DocumentTab, targetLabel: string): Promise<void> {
  if (!isTauriRuntime()) return
  try {
    await desktopApi.transferTabToWindow(targetLabel, tabPayload(tab))
    await removeMovedTab(tab)
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), 'error')
  }
}

/** A tab arriving from another window. */
function receiveTransferredTab(payload: DetachedTabPayload): void {
  if (payload.path && !payload.dirty) {
    const key = normalizePathKey(payload.path)
    const existing = tabs.find((item) => item.path && normalizePathKey(item.path) === key)
    if (existing) {
      activateTab(existing.id)
      return
    }
  }
  // Replace a lone untouched "untitled" placeholder instead of keeping it around.
  if (tabs.length === 1 && !tabs[0].path && !tabs[0].dirty && contentOf(tabs[0]) === '') {
    tabs.length = 0
    activeTabId = null
  }
  const id = createId()
  const fileType = (payload.file_type as DocumentTypeId) || detectDocumentType(payload.title)
  tabs.push({
    id,
    title: payload.title,
    path: payload.path,
    fileType,
    encoding: payload.encoding || 'utf-8',
    hasBom: Boolean(payload.has_bom),
    eol: payload.eol || 'lf',
    state: createEditorState(payload.content, id, fileType),
    savedContent: payload.saved_content,
    dirty: payload.dirty,
  })
  activateTab(id)
  showToast(t('已將「{name}」移入此視窗', { name: payload.title }))
}

/** Open a file as a tab here, unless another window already has it (then just focus it there). */
async function addOpenedFileRouted(file: OpenedFile): Promise<void> {
  const key = normalizePathKey(file.path)
  const here = tabs.some((item) => item.path && normalizePathKey(item.path) === key)
  if (!here && (await desktopApi.focusExistingDocument(file.path).catch(() => false))) return
  addOpenedFile(file)
}

let reportedPathsKey: string | null = null
let reportedWindowTitle = ''

/** Keep the backend's per-window document list and the native window title in sync. */
function syncWindowState(): void {
  if (!isTauriRuntime()) return
  const paths = tabs.map((item) => item.path).filter((item): item is string => Boolean(item))
  const key = paths.join('\n')
  if (key !== reportedPathsKey) {
    reportedPathsKey = key
    void desktopApi.reportOpenPaths(paths).catch(() => {
      reportedPathsKey = null
    })
  }
  const tab = activeTab()
  const title = tab ? `${tab.dirty ? '● ' : ''}${tab.title} — ${t('雪音筆記')}` : t('雪音筆記')
  if (title !== reportedWindowTitle) {
    reportedWindowTitle = title
    void desktopApi.setWindowTitle(title).catch(() => {})
  }
}

// Tab context menu (move to new window / merge into another window / close)
let tabContextMenu: HTMLDivElement | null = null

function closeTabContextMenu(): void {
  tabContextMenu?.remove()
  tabContextMenu = null
}

function windowDisplayName(title: string, fallback: string): string {
  return title.replace(/\s+—\s+[^—]*$/, '').replace(/^●\s+/, '') || fallback
}

async function openTabContextMenu(tab: DocumentTab, x: number, y: number): Promise<void> {
  closeTabContextMenu()
  const others = await desktopApi.listOtherWindows().catch(() => [])
  if (!tabs.includes(tab)) return
  const menu = document.createElement('div')
  menu.className = 'context-menu tab-context-menu'
  menu.setAttribute('role', 'menu')
  const addItem = (label: string, action: () => void): void => {
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('role', 'menuitem')
    button.textContent = label
    button.onclick = () => {
      closeTabContextMenu()
      action()
    }
    menu.append(button)
  }
  if (isTauriRuntime() && tabs.length > 1) {
    addItem(t('移至新視窗'), () => void detachTabToNewWindow(tab))
  }
  for (const other of others) {
    const name = windowDisplayName(other.title, other.label)
    addItem(t('移至視窗：{name}', { name }), () => void moveTabToWindow(tab, other.label))
  }
  if (others.length > 0 && tabs.length > 1) {
    const first = others[0]
    addItem(
      t('將所有分頁併入視窗：{name}', { name: windowDisplayName(first.title, first.label) }),
      () => {
        void (async () => {
          for (const item of [...tabs]) await moveTabToWindow(item, first.label)
        })()
      },
    )
  }
  if (menu.childElementCount > 0) {
    const separator = document.createElement('span')
    separator.className = 'context-separator'
    menu.append(separator)
  }
  addItem(t('關閉分頁'), () => void closeTab(tab.id))
  document.body.append(menu)
  menu.style.left = `${Math.max(4, Math.min(window.innerWidth - menu.offsetWidth - 4, x))}px`
  menu.style.top = `${Math.max(4, Math.min(window.innerHeight - menu.offsetHeight - 4, y))}px`
  tabContextMenu = menu
}

let tabPointerDrag: {
  tabId: string
  title: string
  startX: number
  startY: number
  active: boolean
  ghost: HTMLDivElement | null
  dropTargetId: string | null
  dropBefore: boolean
  detachReady: boolean
  outside: boolean
  mergeTarget: string | null
  hoverBusy: boolean
  hoverAt: number
  pointerId: number
} | null = null

function clearTabDragVisuals(): void {
  document
    .querySelectorAll('.document-tab')
    .forEach((el) => el.classList.remove('dragging', 'drag-before', 'drag-after'))
  document.querySelectorAll('.tab-drag-ghost').forEach((el) => el.remove())
}

function updateTabDragGhost(drag: NonNullable<typeof tabPointerDrag>, outside: boolean): void {
  if (!drag.ghost) return
  const merging = outside && drag.mergeTarget !== null
  drag.ghost.classList.toggle('detach-ready', drag.detachReady || merging)
  drag.ghost.textContent = merging
    ? t('⇄ 放開以併入該視窗：{name}', { name: drag.title })
    : drag.detachReady
      ? t('↗ 放開以在新視窗開啟：{name}', { name: drag.title })
      : outside
        ? t('拖到其他視窗的分頁列即可合併：{name}', { name: drag.title })
        : drag.title
}

function handleTabPointerMove(event: PointerEvent): void {
  const drag = tabPointerDrag
  if (!drag) return
  const dx = event.clientX - drag.startX
  const dy = event.clientY - drag.startY
  if (!drag.active) {
    if (Math.hypot(dx, dy) < 6) return
    drag.active = true
    const ghost = document.createElement('div')
    ghost.className = 'tab-drag-ghost'
    ghost.textContent = drag.title
    document.body.append(ghost)
    drag.ghost = ghost
    document
      .querySelector<HTMLElement>(`.document-tab[data-tab-id="${CSS.escape(drag.tabId)}"]`)
      ?.classList.add('dragging')
    // Keep receiving pointer events while the cursor travels over other windows.
    try {
      tabList.setPointerCapture(drag.pointerId)
    } catch {
      // capture is best-effort
    }
  }

  const tabBarRect = tabList.getBoundingClientRect()
  const outside =
    isTauriRuntime() &&
    (event.clientY < 0 ||
      event.clientX < 0 ||
      event.clientX > window.innerWidth ||
      event.clientY > window.innerHeight)
  const detachReady =
    tabs.length > 1 &&
    isTauriRuntime() &&
    (event.clientY > tabBarRect.bottom + 54 ||
      event.clientY < -10 ||
      event.clientX < -10 ||
      event.clientX > window.innerWidth + 10)
  drag.detachReady = detachReady

  // Outside this window: ask the backend whether another window's tab bar is under the cursor.
  if (!outside) {
    if (drag.outside) {
      drag.outside = false
      drag.mergeTarget = null
      void desktopApi.tabDragHover(false).catch(() => null)
    }
  } else {
    drag.outside = true
    const now = performance.now()
    if (!drag.hoverBusy && now - drag.hoverAt > 70) {
      drag.hoverBusy = true
      drag.hoverAt = now
      void desktopApi
        .tabDragHover(true)
        .catch(() => null)
        .then((target) => {
          drag.hoverBusy = false
          if (tabPointerDrag !== drag || !drag.outside) return
          drag.mergeTarget = target
          updateTabDragGhost(drag, true)
        })
    }
  }

  if (drag.ghost) {
    drag.ghost.style.left = `${Math.max(8, Math.min(window.innerWidth - 8, event.clientX))}px`
    drag.ghost.style.top = `${Math.max(8, Math.min(window.innerHeight - 8, event.clientY))}px`
  }
  updateTabDragGhost(drag, outside)

  document
    .querySelectorAll('.document-tab')
    .forEach((el) => el.classList.remove('drag-before', 'drag-after'))
  drag.dropTargetId = null

  if (detachReady || outside) return

  const tabEls = Array.from(tabList.querySelectorAll<HTMLElement>('.document-tab'))
  for (const el of tabEls) {
    const id = el.dataset.tabId
    if (!id || id === drag.tabId) continue
    const rect = el.getBoundingClientRect()
    if (event.clientX >= rect.left && event.clientX <= rect.right) {
      const before = event.clientX < rect.left + rect.width / 2
      drag.dropTargetId = id
      drag.dropBefore = before
      el.classList.toggle('drag-before', before)
      el.classList.toggle('drag-after', !before)
      break
    }
  }
}

function handleTabPointerUp(event: PointerEvent): void {
  const drag = tabPointerDrag
  if (!drag) return
  tabPointerDrag = null
  window.removeEventListener('pointermove', handleTabPointerMove)
  window.removeEventListener('pointerup', handleTabPointerUp)
  window.removeEventListener('pointercancel', handleTabPointerUp)
  try {
    if (tabList.hasPointerCapture(drag.pointerId)) tabList.releasePointerCapture(drag.pointerId)
  } catch {
    // ignore
  }
  clearTabDragVisuals()

  if (!drag.active) return

  const source = tabs.find((c) => c.id === drag.tabId)
  if (!source) return

  if (event.type === 'pointercancel') {
    if (drag.outside) void desktopApi.tabDragHover(false).catch(() => null)
    return
  }

  const outside =
    isTauriRuntime() &&
    (event.clientY < 0 ||
      event.clientX < 0 ||
      event.clientX > window.innerWidth ||
      event.clientY > window.innerHeight)

  if (outside) {
    // Dropped outside this window: merge into the window under the cursor, else open a new one.
    void (async () => {
      const target = await desktopApi.tabDragHover(true).catch(() => null)
      await desktopApi.tabDragHover(false).catch(() => null)
      if (!tabs.includes(source)) return
      if (target) await moveTabToWindow(source, target)
      else if (tabs.length > 1) await detachTabToNewWindow(source, true)
      else showToast(t('將分頁拖到另一個視窗的分頁列即可合併視窗'))
    })()
    return
  }

  if (drag.detachReady && tabs.length > 1 && isTauriRuntime()) {
    void detachTabToNewWindow(source, true)
    return
  }

  if (drag.dropTargetId) {
    const target = tabs.find((c) => c.id === drag.dropTargetId)
    if (target && target !== source) {
      tabs.splice(tabs.indexOf(source), 1)
      let targetIndex = tabs.indexOf(target)
      if (!drag.dropBefore) targetIndex += 1
      tabs.splice(targetIndex, 0, source)
      renderTabs()
      return
    }
  }

  // If dragged past the right edge of the last tab or left edge of the first tab
  const tabBarRect = tabList.getBoundingClientRect()
  if (event.clientY >= tabBarRect.top - 20 && event.clientY <= tabBarRect.bottom + 40) {
    const firstEl = tabList.firstElementChild?.getBoundingClientRect()
    const lastEl = tabList.lastElementChild?.getBoundingClientRect()
    if (firstEl && event.clientX < firstEl.left) {
      tabs.splice(tabs.indexOf(source), 1)
      tabs.unshift(source)
      renderTabs()
    } else if (lastEl && event.clientX > lastEl.right) {
      tabs.splice(tabs.indexOf(source), 1)
      tabs.push(source)
      renderTabs()
    }
  }
}

function renderTabs(): void {
  tabList.replaceChildren()
  for (const tab of tabs) {
    const item = document.createElement('div')
    item.className = `document-tab${tab.id === activeTabId ? ' active' : ''}`
    item.dataset.tabId = tab.id
    item.setAttribute('role', 'tab')
    item.setAttribute('aria-selected', String(tab.id === activeTabId))
    item.title = `${tab.path || tab.title}${t('（可拖曳排序；拉出視窗可開新視窗，拖到其他視窗的分頁列可合併；右鍵有更多選項）')}`
    item.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return
      if ((event.target as HTMLElement).closest('.tab-close')) return
      tabPointerDrag = {
        tabId: tab.id,
        title: tab.title,
        startX: event.clientX,
        startY: event.clientY,
        active: false,
        ghost: null,
        dropTargetId: null,
        dropBefore: true,
        detachReady: false,
        outside: false,
        mergeTarget: null,
        hoverBusy: false,
        hoverAt: 0,
        pointerId: event.pointerId,
      }
      window.addEventListener('pointermove', handleTabPointerMove)
      window.addEventListener('pointerup', handleTabPointerUp)
      window.addEventListener('pointercancel', handleTabPointerUp)
    })
    item.addEventListener('contextmenu', (event) => {
      event.preventDefault()
      void openTabContextMenu(tab, event.clientX, event.clientY)
    })

    const dirty = document.createElement('span')
    dirty.className = `tab-dirty${tab.dirty ? ' visible' : ''}`
    dirty.textContent = '●'
    const label = document.createElement('span')
    label.className = 'tab-label'
    label.textContent = tab.title
    label.onclick = () => activateTab(tab.id)
    const close = document.createElement('button')
    close.className = 'tab-close'
    close.textContent = '×'
    close.title = t('關閉 {name}', { name: tab.title })
    close.onclick = (event) => {
      event.stopPropagation()
      void closeTab(tab.id)
    }
    item.append(dirty, label, close)
    tabList.append(item)
  }
  syncWindowState()
}

function askUnsaved(
  title: string,
  message: string,
  saveLabel = t('儲存'),
): Promise<'cancel' | 'discard' | 'save'> {
  confirmTitle.textContent = title
  confirmMessage.textContent = message
  confirmDialog.querySelector<HTMLButtonElement>('[value="save"]')!.textContent = saveLabel
  confirmDialog.returnValue = 'cancel'
  confirmDialog.showModal()
  return new Promise((resolve) => {
    confirmDialog.addEventListener(
      'close',
      () => {
        const result = confirmDialog.returnValue
        resolve(result === 'save' || result === 'discard' ? result : 'cancel')
      },
      { once: true },
    )
  })
}

async function closeTab(id: string): Promise<void> {
  const tab = tabs.find((item) => item.id === id)
  if (!tab) return
  if (tab.dirty) {
    const action = await askUnsaved(
      t('未儲存的變更'),
      t('「{name}」還有未儲存的變更。', { name: tab.title }),
    )
    if (action === 'cancel') return
    if (action === 'save') {
      if (!(await saveTab(tab))) return
    }
  }
  const index = tabs.indexOf(tab)
  tabs.splice(index, 1)
  if (id === activeTabId) {
    const replacement = tabs[Math.min(index, tabs.length - 1)]
    activeTabId = null
    if (replacement) activateTab(replacement.id)
    else newDocument()
  } else {
    renderTabs()
  }
}

async function handleAppCloseRequest(): Promise<boolean> {
  const dirtyTabs = tabs.filter((tab) => tab.dirty)
  if (dirtyTabs.length === 0) return true
  const action = await askUnsaved(
    t('關閉雪音筆記？'),
    t('目前有 {count} 個分頁尚未儲存。可以全部儲存、直接捨棄，或取消關閉。', {
      count: dirtyTabs.length,
    }),
    t('全部儲存'),
  )
  if (action === 'cancel') return false
  if (action === 'save') {
    for (const tab of dirtyTabs) {
      if (!(await saveTab(tab))) return false
    }
  }
  return true
}

function updateDocumentStatus(): void {
  const tab = activeTab()
  if (!tab) return
  documentPathEl.textContent = tab.path || t('尚未儲存')
  documentPathEl.title = tab.path || tab.title
  const text = contentOf(tab)
  statusCount.textContent = t('{count}個字', { count: countWords(text) })
}

function updateCursorStatus(state: EditorState): void {
  const pos = state.selection.main.head
  const line = state.doc.lineAt(pos)
  statusPosition.textContent = t('第 {line} 行，第 {column} 欄', {
    line: line.number,
    column: pos - line.from + 1,
  })
}

function schedulePreview(immediate: boolean): void {
  window.clearTimeout(previewTimer)
  const tab = activeTab()
  if (!tab) return
  const spec = getDocumentType(tab.fileType)
  if (!spec.hasPreview || viewMode === 'edit') return

  const run = async () => {
    const version = ++previewVersion
    await renderDocumentPreview(preview, contentOf(tab), tab.fileType, tab.title, theme === 'dark')
    if (version !== previewVersion) return
    if (tab.fileType === 'markdown') {
      await resolvePreviewImages(tab)
    }
  }
  if (immediate) void run()
  else previewTimer = window.setTimeout(() => void run(), 180)
}

async function resolvePreviewImages(tab: DocumentTab): Promise<void> {
  if (!isTauriRuntime()) return
  const nodes = preview.querySelectorAll<HTMLElement>('[data-image-source]')
  for (const node of Array.from(nodes)) {
    const source = node.dataset.imageSource
    if (!source) continue
    try {
      const dataUrl = await desktopApi.readImageForPreview(tab.path, source)
      if (node.tagName === 'IMG') {
        ;(node as HTMLImageElement).src = dataUrl
      } else {
        const img = document.createElement('img')
        img.src = dataUrl
        img.alt = node.dataset.imageAlt || ''
        node.replaceWith(img)
      }
    } catch {
      // Leave broken image placeholder quietly
    }
  }
}

async function openFiles(): Promise<void> {
  if (isTauriRuntime()) {
    try {
      const opened = await desktopApi.openFilesDialog()
      if (!opened || opened.length === 0) return
      for (const file of opened) await addOpenedFileRouted(file)
      showToast(t('已開啟 {count} 個文件', { count: opened.length }))
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error')
    }
    return
  }

  // Web fallback
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  input.onchange = async () => {
    for (const file of Array.from(input.files || [])) {
      const content = await file.text()
      addOpenedFile({
        path: file.name,
        name: file.name,
        content,
        encoding: 'utf-8',
        has_bom: false,
        eol: 'lf',
      })
    }
  }
  input.click()
}

async function saveTab(tab: DocumentTab, forceDialog = false): Promise<boolean> {
  const content = contentOf(tab)
  const spec = getDocumentType(tab.fileType)

  if (!isTauriRuntime()) {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = tab.title
    a.click()
    URL.revokeObjectURL(a.href)
    tab.savedContent = content
    tab.dirty = false
    renderTabs()
    showToast(t('已下載 {name}', { name: tab.title }))
    return true
  }

  try {
    const result =
      !forceDialog && tab.path
        ? await desktopApi.saveFile(tab.path, content, tab.encoding, tab.hasBom, tab.eol)
        : await desktopApi.saveFileDialog(
            content,
            tab.title,
            tab.encoding,
            tab.hasBom,
            tab.eol,
            spec.defaultExt,
          )
    if (!result) return false
    tab.path = result.path
    tab.title = result.name
    tab.savedContent = content
    tab.dirty = false
    const detected = detectDocumentType(result.name)
    if (detected !== tab.fileType) {
      setTabFileType(tab, detected)
    }
    renderTabs()
    updateDocumentStatus()
    void rememberRecentFile(result.path, result.name)
    showToast(t('已儲存 {name}', { name: result.name }))
    return true
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), 'error')
    return false
  }
}

function setTabFileType(tab: DocumentTab, nextType: DocumentTypeId): void {
  tab.fileType = nextType
  const spec = getDocumentType(nextType)
  const effect = languageSettings.reconfigure(spec.createLanguageExtension())
  if (tab.id === activeTabId && editorView) {
    editorView.dispatch({ effects: effect })
    tab.state = editorView.state
    syncToolbarForTab(tab)
    schedulePreview(true)
  } else {
    tab.state = tab.state.update({ effects: effect }).state
  }
}

async function exportActiveDocument(): Promise<void> {
  const tab = activeTab()
  if (!tab) return
  const target = exportTarget.value as ExportTarget
  try {
    const converted = convertDocument(contentOf(tab), target, tab.title)
    const suggested = suggestedExportName(tab.title, target)
    if (isTauriRuntime()) {
      const res = await desktopApi.saveExportDialog(converted, suggested)
      if (res) showToast(t('已輸出 {name}', { name: res.name }))
    } else {
      const blob = new Blob([converted], { type: 'text/plain;charset=utf-8' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = suggested
      a.click()
      URL.revokeObjectURL(a.href)
      showToast(t('已輸出 {name}', { name: suggested }))
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), 'error')
  }
}

function formatActiveDocument(minify = false): void {
  const tab = activeTab()
  if (!tab) return
  try {
    const formatted = formatDocument(contentOf(tab), tab.fileType, minify)
    editorView.dispatch({
      changes: { from: 0, to: editorView.state.doc.length, insert: formatted },
    })
    showToast(minify ? t('已壓縮文件') : t('已格式化文件'))
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), 'error')
  }
}

function insertTextAtCursor(value: string): void {
  if (!editorView) return
  const { from, to } = editorView.state.selection.main
  const prepared = prepareEditorInsertion(editorView.state, value)
  editorView.dispatch({
    changes: { from, to, insert: prepared.text },
    selection: EditorSelection.cursor(from + prepared.length),
    scrollIntoView: true,
  })
  editorView.focus()
}

// Recent files
async function loadRecentFiles(): Promise<void> {
  const list = await desktopApi.getRecentFiles()
  renderRecentFiles(list)
}

async function rememberRecentFile(path: string, name: string): Promise<void> {
  const list = await desktopApi.rememberRecentFile(path, name)
  renderRecentFiles(list)
}

function renderRecentFiles(list: RecentFile[]): void {
  recentFileList.replaceChildren()
  if (list.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'recent-empty'
    empty.textContent = t('尚無最近開啟的文件')
    recentFileList.append(empty)
    return
  }
  for (const item of list) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.role = 'menuitem'
    btn.className = 'recent-file'
    btn.textContent = item.name
    btn.title = item.path
    btn.onclick = async () => {
      recentMenu.open = false
      try {
        const opened = await desktopApi.openPath(item.path)
        await addOpenedFileRouted(opened)
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), 'error')
      }
    }
    recentFileList.append(btn)
  }
}

// Theme, font, view mode
function setViewMode(mode: ViewMode): void {
  viewMode = mode
  localStorage.setItem('view-mode', mode)
  document.querySelectorAll<HTMLButtonElement>('.view-button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === mode)
  })
  const tab = activeTab()
  if (tab) syncToolbarForTab(tab)
  else workspace.className = `workspace mode-${mode}`
  schedulePreview(true)
}

function applyTheme(next: ThemePreference): void {
  theme = next
  localStorage.setItem('theme', theme)
  document.documentElement.dataset.theme = theme
  reconfigureAllTabs(syntaxTheme, editorHighlightExtension(theme === 'dark'))
  schedulePreview(true)
}

function applyFontSize(next: number): void {
  editorFontSize = Math.min(72, Math.max(8, Math.round(next || 15)))
  document.documentElement.style.setProperty('--editor-font-size', `${editorFontSize}px`)
  document.documentElement.style.setProperty('--preview-font-size', `${editorFontSize}px`)
  localStorage.setItem('editor-font-size', String(editorFontSize))
  mustEl<HTMLInputElement>('font-size-input').value = String(editorFontSize)
}

function applyFontFamilies(): void {
  editorFontFamily = editorFontFamily.trim() || 'Cascadia Code'
  previewFontFamily = previewFontFamily.trim() || 'Microsoft JhengHei'
  document.documentElement.style.setProperty(
    '--editor-font-family',
    `${JSON.stringify(editorFontFamily)}, "SFMono-Regular", Consolas, monospace`,
  )
  document.documentElement.style.setProperty(
    '--preview-font-family',
    `${JSON.stringify(previewFontFamily)}, "Noto Sans TC", system-ui, sans-serif`,
  )
  localStorage.setItem('editor-font-family', editorFontFamily)
  localStorage.setItem('preview-font-family', previewFontFamily)
  mustEl<HTMLInputElement>('editor-font-family').value = editorFontFamily
  mustEl<HTMLInputElement>('preview-font-family').value = previewFontFamily
}

function applyWordWrap(enabled: boolean): void {
  wordWrapEnabled = enabled
  localStorage.setItem('word-wrap-enabled', String(enabled))
  mustEl<HTMLInputElement>('enable-word-wrap').checked = enabled
  statusWrap.textContent = enabled ? t('自動換行：開') : t('自動換行：關')
  reconfigureAllTabs(wordWrapSettings, enabled ? EditorView.lineWrapping : [])
}

// Clipboard & Office import
async function showClipboardFailure(stage: string, err: unknown): Promise<void> {
  let diagnostics: Record<string, unknown> = {}
  if (isTauriRuntime()) {
    try {
      diagnostics = await desktopApi.getClipboardDiagnostics()
    } catch {
      // ignore
    }
  }
  clipboardErrorSummary.textContent = t('失敗階段：{stage}', { stage })
  clipboardErrorDetails.textContent = JSON.stringify(
    { error: err instanceof Error ? err.message : String(err), clipboard: diagnostics },
    null,
    2,
  )
  if (clipboardErrorDialog.open) clipboardErrorDialog.close()
  clipboardErrorDialog.showModal()
}

async function importPowerPointSelection(): Promise<void> {
  const tab = activeTab()
  if (!tab) return
  refreshPasteImageSettings()
  try {
    const res = await desktopApi.importPowerPointSelection(tab.path, pasteImageSubfolder)
    insertTextAtCursor(res.markdown)
    const warn = res.warnings.length > 0 ? `（${res.warnings[0]}）` : ''
    showToast(
      t('已從 PowerPoint 匯入 {text} 項文字與 {images} 張圖片{warn}', {
        text: res.text_items,
        images: res.image_items,
        warn,
      }),
    )
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), 'error')
  }
}

function openExcelDialog(): void {
  const tab = activeTab()
  if (tab?.fileType === 'csv') {
    mustEl<HTMLSelectElement>('excel-import-format').value = 'csv'
  }
  excelDialog.showModal()
}

async function confirmExcelImport(): Promise<void> {
  const fmt = mustEl<HTMLSelectElement>('excel-import-format').value as 'markdown' | 'text' | 'csv'
  const firstRowHeader = mustEl<HTMLInputElement>('excel-first-row-header').checked
  const includeHidden = mustEl<HTMLInputElement>('excel-include-hidden').checked
  const formulaMode = mustEl<HTMLSelectElement>('excel-formula-mode').value as 'result' | 'formula'
  try {
    const res = await desktopApi.importExcelSelection(fmt, firstRowHeader, includeHidden, formulaMode)
    excelDialog.close()
    insertTextAtCursor(res.markdown)
    showToast(t('已從 Excel 匯入 {rows} 列 × {cols} 欄', { rows: res.rows, cols: res.columns }))
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), 'error')
  }
}

async function tryImportRecentOfficeOnPaste(): Promise<boolean> {
  if (!officeImportSupported || !isTauriRuntime()) return false
  try {
    const detected = await desktopApi.detectRecentOfficeApplication()
    if (detected.source === 'powerpoint') {
      await importPowerPointSelection()
      return true
    }
    if (detected.source === 'excel') {
      openExcelDialog()
      return true
    }
  } catch {
    // Fallback to normal paste
  }
  return false
}

async function pastePlainTextFromSystem(): Promise<void> {
  try {
    const text = isTauriRuntime()
      ? (await desktopApi.readClipboardText()).text
      : await navigator.clipboard.readText()
    if (!text) {
      showToast(t('剪貼簿中沒有可貼上的文字'), 'error')
      return
    }
    insertTextAtCursor(text)
  } catch (err) {
    await showClipboardFailure('read_clipboard_text', err)
  }
}

async function handleImageBlobPaste(file: File): Promise<boolean> {
  refreshPasteImageSettings()
  const tab = activeTab()
  if (!tab || !pasteImageCopyEnabled || !isTauriRuntime()) return false
  if (tab.fileType !== 'markdown' && tab.fileType !== 'html') return false
  const buf = await file.arrayBuffer()
  const bytes = new Uint8Array(buf)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  const encoded = btoa(binary)
  try {
    const saved = await desktopApi.copyPastedImage(
      tab.path,
      pasteImageSubfolder,
      file.name || 'pasted-image.png',
      file.type || 'image/png',
      encoded,
    )
    const snippet =
      tab.fileType === 'html'
        ? `<img src="${saved.path}" alt="${saved.name}" />`
        : `![${saved.name}](${saved.path})`
    insertTextAtCursor(snippet)
    showToast(t('已複製圖片至 {path}', { path: saved.path }))
    return true
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), 'error')
    return true
  }
}

// OCR UI
function setOcrSource(dataUrl: string, name: string, width: number, height: number, path = '', encoded = ''): void {
  ocrImagePath = path
  ocrImageEncodedData = encoded
  ocrImageWidth = width
  ocrImageHeight = height
  ocrItems = []
  selectedOcrItems.clear()
  ocrImageName.textContent = name
  ocrImageElement.src = dataUrl
  ocrWorkspace.hidden = false
  ocrOverlay.replaceChildren()
  ocrTextResult.value = ''
  ocrRunButton.disabled = false
}

function updateOcrTextOutput(): void {
  const chosen = ocrItems.filter((_, idx) => selectedOcrItems.has(idx))
  ocrTextResult.value = chosen.map((item) => item.text).join('\n')
}

function renderOcrOverlay(): void {
  ocrOverlay.replaceChildren()
  if (!ocrImageWidth || !ocrImageHeight) return
  ocrItems.forEach((item, index) => {
    const xs = item.points.map((p) => p[0])
    const ys = item.points.map((p) => p[1])
    const minX = Math.min(...xs)
    const maxX = Math.max(...xs)
    const minY = Math.min(...ys)
    const maxY = Math.max(...ys)
    const box = document.createElement('button')
    box.type = 'button'
    box.className = `ocr-box${selectedOcrItems.has(index) ? ' selected' : ''}`
    box.style.left = `${(minX / ocrImageWidth) * 100}%`
    box.style.top = `${(minY / ocrImageHeight) * 100}%`
    box.style.width = `${((maxX - minX) / ocrImageWidth) * 100}%`
    box.style.height = `${((maxY - minY) / ocrImageHeight) * 100}%`
    box.title = `${item.text} (${Math.round(item.score * 100)}%)`
    box.onclick = (event) => {
      event.stopPropagation()
      if (selectedOcrItems.has(index)) selectedOcrItems.delete(index)
      else selectedOcrItems.add(index)
      box.classList.toggle('selected', selectedOcrItems.has(index))
      updateOcrTextOutput()
    }
    ocrOverlay.append(box)
  })
}

async function runOcrNow(): Promise<void> {
  if (!isTauriRuntime()) {
    showToast(t('OCR 需要在桌面版執行'), 'error')
    return
  }
  ocrRunButton.disabled = true
  ocrTextResult.value = t('正在辨識文字…')
  try {
    const res = ocrImagePath
      ? await desktopApi.runOcr(ocrImagePath)
      : await desktopApi.runOcrData(ocrImageEncodedData)
    ocrItems = res.items
    selectedOcrItems.clear()
    ocrItems.forEach((_, idx) => selectedOcrItems.add(idx))
    renderOcrOverlay()
    updateOcrTextOutput()
    showToast(
      t('OCR 辨識完成：共 {count} 筆（{sec} 秒）', {
        count: res.items.length,
        sec: res.elapsed.toFixed(2),
      }),
    )
  } catch (err) {
    ocrTextResult.value = ''
    showToast(err instanceof Error ? err.message : String(err), 'error')
  } finally {
    ocrRunButton.disabled = false
  }
}

async function pasteOcrClipboardImage(): Promise<void> {
  if (!isTauriRuntime()) return
  try {
    const img = await desktopApi.readClipboardImage()
    if (!img) {
      showToast(t('剪貼簿中沒有圖片'), 'error')
      return
    }
    setOcrSource(
      `data:${img.media_type};base64,${img.encoded_data}`,
      img.name,
      img.width,
      img.height,
      '',
      img.encoded_data,
    )
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), 'error')
  }
}

// Image & Table dialogs
function insertImageFromDialog(): void {
  const source = mustEl<HTMLInputElement>('image-source').value.trim()
  if (!source) {
    showToast(t('請輸入圖片路徑或網址'), 'error')
    return
  }
  const alt = mustEl<HTMLInputElement>('image-alt').value.trim()
  const title = mustEl<HTMLInputElement>('image-title').value.trim()
  const width = mustEl<HTMLInputElement>('image-width').value.trim()
  const unit = mustEl<HTMLSelectElement>('image-width-unit').value
  const align = mustEl<HTMLSelectElement>('image-align').value

  persistPasteImageSettings()

  let snippet: string
  if (width || align !== 'none') {
    const attrs = [`src="${source}"`, `alt="${alt}"`]
    if (title) attrs.push(`title="${title}"`)
    if (width) attrs.push(`width="${width}${unit === '%' ? '%' : ''}"`)
    const imgTag = `<img ${attrs.join(' ')} />`
    snippet = align !== 'none' ? `<p align="${align}">${imgTag}</p>` : imgTag
  } else {
    snippet = title ? `![${alt}](${source} "${title}")` : `![${alt}](${source})`
  }
  imageDialog.close()
  insertTextAtCursor(snippet)
}

function insertTableFromDialog(): void {
  const cols = Math.min(20, Math.max(1, Number(mustEl<HTMLInputElement>('table-columns').value) || 3))
  const rows = Math.min(100, Math.max(1, Number(mustEl<HTMLInputElement>('table-rows').value) || 3))
  const numbered = mustEl<HTMLInputElement>('table-numbered-headings').checked
  const headers = Array.from({ length: cols }, (_, i) => (numbered ? `欄位 ${i + 1}` : `標題 ${i + 1}`))
  const lines = [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...Array.from({ length: rows }, () => `| ${Array(cols).fill(' ').join(' | ')} |`),
  ]
  tableDialog.close()
  insertTextAtCursor(`\n${lines.join('\n')}\n`)
}

// Initialization & event binding
async function init(): Promise<void> {
  const caps = await desktopApi.getPlatformCapabilities()
  officeImportSupported = caps.office_import

  const initialId = createId()
  const initialTab: DocumentTab = {
    id: initialId,
    title: t('未命名 {number}.md', { number: untitledCounter++ }),
    path: null,
    fileType: 'markdown',
    encoding: 'utf-8',
    hasBom: false,
    eol: 'lf',
    state: createEditorState('', initialId, 'markdown'),
    savedContent: '',
    dirty: false,
  }
  tabs.push(initialTab)
  activeTabId = initialId

  editorView = new EditorView({
    state: initialTab.state,
    parent: editorHost,
  })

  // Apply persisted preferences
  applyTheme(theme)
  applyFontSize(editorFontSize)
  applyFontFamilies()
  applyWordWrap(wordWrapEnabled)
  mustEl<HTMLInputElement>('show-line-numbers').checked = showLineNumbers
  mustEl<HTMLInputElement>('enable-syntax-hints').checked = syntaxHintsEnabled
  mustEl<HTMLInputElement>('show-toasts').checked = showToasts
  mustEl<HTMLInputElement>('paste-image-copy-enabled').checked = pasteImageCopyEnabled
  mustEl<HTMLInputElement>('paste-image-subfolder').value = pasteImageSubfolder

  const langSelect = mustEl<HTMLSelectElement>('interface-language')
  langSelect.value = localStorage.getItem('interface-language') || 'zh-Hant'
  applyInterfaceLocale(langSelect.value as LocaleCode, false)
  onLocaleChanged(() => {
    reconfigureAllTabs(searchPhraseSettings, localizedSearchPhrases())
    const tab = activeTab()
    if (tab) {
      syncToolbarForTab(tab)
      updateDocumentStatus()
      updateCursorStatus(tab.state)
    }
    applyWordWrap(wordWrapEnabled)
  })

  renderTabs()
  syncToolbarForTab(initialTab)
  setViewMode(viewMode)
  updateDocumentStatus()
  updateCursorStatus(initialTab.state)

  // Toolbar bindings
  mustEl('new-button').onclick = () => newDocument()
  mustEl('add-tab-button').onclick = () => newDocument()
  mustEl('open-button').onclick = () => void openFiles()
  mustEl('save-button').onclick = () => {
    const tab = activeTab()
    if (tab) void saveTab(tab, false)
  }
  mustEl('save-as-button').onclick = () => {
    const tab = activeTab()
    if (tab) void saveTab(tab, true)
  }
  mustEl('more-save-as-button').onclick = () => {
    moreToolsMenu.open = false
    const tab = activeTab()
    if (tab) void saveTab(tab, true)
  }
  mustEl('insert-image-button').onclick = () => openImageDialog()
  mustEl('more-image-button').onclick = () => {
    moreToolsMenu.open = false
    openImageDialog()
  }
  // Persist immediately: clearing the folder and closing the dialog must stick too.
  mustEl<HTMLInputElement>('paste-image-subfolder').addEventListener('input', persistPasteImageSettings)
  mustEl<HTMLInputElement>('paste-image-copy-enabled').addEventListener('change', persistPasteImageSettings)
  mustEl('insert-table-button').onclick = () => tableDialog.showModal()
  mustEl('more-table-button').onclick = () => {
    moreToolsMenu.open = false
    tableDialog.showModal()
  }
  mustEl('format-button').onclick = () => formatActiveDocument(false)
  mustEl('more-format-button').onclick = () => {
    moreToolsMenu.open = false
    formatActiveDocument(false)
  }
  mustEl('minify-button').onclick = () => formatActiveDocument(true)
  mustEl('more-minify-button').onclick = () => {
    moreToolsMenu.open = false
    formatActiveDocument(true)
  }
  mustEl('ocr-button').onclick = () => ocrDialog.showModal()
  mustEl('powerpoint-button').onclick = () => void importPowerPointSelection()
  mustEl('excel-button').onclick = () => openExcelDialog()
  mustEl('more-ocr-button').onclick = () => {
    moreToolsMenu.open = false
    ocrDialog.showModal()
  }
  mustEl('more-powerpoint-button').onclick = () => {
    moreToolsMenu.open = false
    void importPowerPointSelection()
  }
  mustEl('more-excel-button').onclick = () => {
    moreToolsMenu.open = false
    openExcelDialog()
  }
  exportTarget.onchange = () => {
    moreExportTarget.value = exportTarget.value
  }
  moreExportTarget.onchange = () => {
    exportTarget.value = moreExportTarget.value
  }
  mustEl('export-button').onclick = () => void exportActiveDocument()
  mustEl('more-export-button').onclick = () => {
    moreToolsMenu.open = false
    void exportActiveDocument()
  }
  mustEl('search-button').onclick = () => {
    openSearchPanel(editorView)
    editorView.focus()
  }
  mustEl('theme-button').onclick = () => applyTheme(theme === 'dark' ? 'light' : 'dark')
  mustEl('settings-button').onclick = () => settingsDialog.showModal()
  mustEl('help-button').onclick = () => helpDialog.showModal()

  // Tab scrolling
  mustEl('scroll-tabs-left').onclick = () => tabList.scrollBy({ left: -200, behavior: 'smooth' })
  mustEl('scroll-tabs-right').onclick = () => tabList.scrollBy({ left: 200, behavior: 'smooth' })

  // View mode buttons
  document.querySelectorAll<HTMLButtonElement>('.view-button').forEach((btn) => {
    btn.onclick = () => setViewMode(btn.dataset.mode as ViewMode)
  })

  // Font controls
  mustEl('font-decrease').onclick = () => applyFontSize(editorFontSize - 1)
  mustEl('font-increase').onclick = () => applyFontSize(editorFontSize + 1)
  const fontSizeInput = mustEl<HTMLInputElement>('font-size-input')
  fontSizeInput.onchange = () => applyFontSize(Number(fontSizeInput.value))

  // Settings controls
  langSelect.onchange = () => applyInterfaceLocale(langSelect.value as LocaleCode, true)
  const editorFontInput = mustEl<HTMLInputElement>('editor-font-family')
  const previewFontInput = mustEl<HTMLInputElement>('preview-font-family')
  editorFontInput.onchange = () => {
    editorFontFamily = editorFontInput.value
    applyFontFamilies()
  }
  previewFontInput.onchange = () => {
    previewFontFamily = previewFontInput.value
    applyFontFamilies()
  }
  mustEl<HTMLInputElement>('show-line-numbers').onchange = (e) => {
    showLineNumbers = (e.target as HTMLInputElement).checked
    localStorage.setItem('show-line-numbers', String(showLineNumbers))
    reconfigureAllTabs(lineNumberSettings, showLineNumbers ? lineNumbers() : [])
  }
  mustEl<HTMLInputElement>('enable-word-wrap').onchange = (e) => {
    applyWordWrap((e.target as HTMLInputElement).checked)
  }
  mustEl<HTMLInputElement>('enable-syntax-hints').onchange = (e) => {
    syntaxHintsEnabled = (e.target as HTMLInputElement).checked
    localStorage.setItem('syntax-hints-enabled', String(syntaxHintsEnabled))
    reconfigureAllTabs(completionSettings, completionExtension())
  }
  mustEl<HTMLInputElement>('show-toasts').onchange = (e) => {
    showToasts = (e.target as HTMLInputElement).checked
    localStorage.setItem('show-toasts', String(showToasts))
  }

  // Status bar selectors
  statusWrap.onclick = () => applyWordWrap(!wordWrapEnabled)
  statusMode.onchange = () => {
    const tab = activeTab()
    if (!tab) return
    setTabFileType(tab, statusMode.value as DocumentTypeId)
  }
  statusEncoding.onchange = () => {
    const tab = activeTab()
    if (!tab) return
    if (statusEncoding.value === 'utf-8-bom') {
      tab.encoding = 'utf-8'
      tab.hasBom = true
    } else {
      tab.encoding = statusEncoding.value
      tab.hasBom = tab.encoding === 'utf-16le'
    }
    tab.dirty = true
    renderTabs()
    showToast(t('已切換存檔編碼為 {enc}', { enc: statusEncoding.selectedOptions[0]?.text || tab.encoding }))
  }
  statusEol.onchange = () => {
    const tab = activeTab()
    if (!tab) return
    tab.eol = statusEol.value
    tab.dirty = true
    renderTabs()
  }

  // Image & Table & Excel dialogs
  mustEl('browse-image-button').onclick = async () => {
    if (!isTauriRuntime()) return
    const tab = activeTab()
    try {
      const chosen = await desktopApi.selectImageFile(tab?.path ?? null)
      if (!chosen) return
      mustEl<HTMLInputElement>('image-source').value = chosen.path
      if (!mustEl<HTMLInputElement>('image-alt').value.trim()) {
        mustEl<HTMLInputElement>('image-alt').value = chosen.name.replace(/\.[^.]+$/, '')
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error')
    }
  }
  mustEl('confirm-image-button').onclick = insertImageFromDialog
  mustEl('confirm-table-button').onclick = insertTableFromDialog
  mustEl('confirm-excel-import').onclick = () => void confirmExcelImport()

  // OCR dialog controls
  ocrSelectImageButton.onclick = async () => {
    if (!isTauriRuntime()) return
    try {
      const info = await desktopApi.selectOcrImage()
      if (!info) return
      setOcrSource(info.data_url, info.name, info.width, info.height, info.path, '')
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error')
    }
  }
  ocrPasteImageButton.onclick = () => void pasteOcrClipboardImage()
  ocrRunButton.onclick = () => void runOcrNow()
  mustEl('ocr-select-all').onclick = () => {
    ocrItems.forEach((_, idx) => selectedOcrItems.add(idx))
    renderOcrOverlay()
    updateOcrTextOutput()
  }
  mustEl('ocr-clear-selection').onclick = () => {
    selectedOcrItems.clear()
    renderOcrOverlay()
    updateOcrTextOutput()
  }
  mustEl('ocr-copy').onclick = async () => {
    if (!ocrTextResult.value) return
    await navigator.clipboard.writeText(ocrTextResult.value)
    showToast(t('已複製 OCR 文字'))
  }
  mustEl('ocr-insert').onclick = () => {
    if (!ocrTextResult.value) return
    ocrDialog.close()
    insertTextAtCursor(ocrTextResult.value)
  }
  ocrDialog.addEventListener('close', () => {
    ocrImagePath = ''
    ocrImageEncodedData = ''
    ocrImageWidth = 0
    ocrImageHeight = 0
    ocrItems = []
    selectedOcrItems.clear()
    ocrOverlay.replaceChildren()
    ocrImageElement.removeAttribute('src')
    ocrWorkspace.hidden = true
    ocrTextResult.value = ''
    ocrImageName.textContent = t('尚未選擇圖片')
    ocrRunButton.disabled = true
    void desktopApi.releaseOcrEngine()
  })

  // OCR drag selection rectangle
  ocrImageStage.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).classList.contains('ocr-box')) return
    const rect = ocrImageStage.getBoundingClientRect()
    ocrSelectionStart = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    ocrSelectionRect.hidden = false
    ocrSelectionRect.style.left = `${ocrSelectionStart.x}px`
    ocrSelectionRect.style.top = `${ocrSelectionStart.y}px`
    ocrSelectionRect.style.width = '0px'
    ocrSelectionRect.style.height = '0px'
  })
  window.addEventListener('pointermove', (e) => {
    if (!ocrSelectionStart) return
    const rect = ocrImageStage.getBoundingClientRect()
    const curX = Math.max(0, Math.min(rect.width, e.clientX - rect.left))
    const curY = Math.max(0, Math.min(rect.height, e.clientY - rect.top))
    const x = Math.min(ocrSelectionStart.x, curX)
    const y = Math.min(ocrSelectionStart.y, curY)
    ocrSelectionRect.style.left = `${x}px`
    ocrSelectionRect.style.top = `${y}px`
    ocrSelectionRect.style.width = `${Math.abs(curX - ocrSelectionStart.x)}px`
    ocrSelectionRect.style.height = `${Math.abs(curY - ocrSelectionStart.y)}px`
  })
  window.addEventListener('pointerup', () => {
    if (!ocrSelectionStart) return
    const stageRect = ocrImageStage.getBoundingClientRect()
    const selRect = ocrSelectionRect.getBoundingClientRect()
    ocrSelectionStart = null
    ocrSelectionRect.hidden = true
    if (selRect.width < 6 || selRect.height < 6) return
    const sx0 = ((selRect.left - stageRect.left) / stageRect.width) * ocrImageWidth
    const sy0 = ((selRect.top - stageRect.top) / stageRect.height) * ocrImageHeight
    const sx1 = ((selRect.right - stageRect.left) / stageRect.width) * ocrImageWidth
    const sy1 = ((selRect.bottom - stageRect.top) / stageRect.height) * ocrImageHeight
    ocrItems.forEach((item, idx) => {
      const xs = item.points.map((p) => p[0])
      const ys = item.points.map((p) => p[1])
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2
      const cy = (Math.min(...ys) + Math.max(...ys)) / 2
      if (cx >= sx0 && cx <= sx1 && cy >= sy0 && cy <= sy1) {
        selectedOcrItems.add(idx)
      }
    })
    renderOcrOverlay()
    updateOcrTextOutput()
  })

  // Preview wikilink click handler
  preview.addEventListener('click', async (event) => {
    const link = (event.target as HTMLElement).closest<HTMLElement>('[data-wikilink]')
    if (!link || !isTauriRuntime()) return
    event.preventDefault()
    const dest = link.dataset.wikilink || ''
    const tab = activeTab()
    try {
      const opened = await desktopApi.openLinkedFile(tab?.path ?? null, dest)
      await addOpenedFileRouted(opened)
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error')
    }
  })

  function tryConvertTabularPaste(text: string, fileType: DocumentTypeId): string | null {
    if (fileType !== 'markdown' && fileType !== 'csv') return null
    if (!text.includes('\t')) return null
    const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
    const tabLines = lines.filter((line) => line.includes('\t'))
    if (tabLines.length === 0) return null
    // Require either multi-row tabular data or at least 2 tab-separated columns
    if (lines.length === 1 && lines[0].split('\t').length < 2) return null
    const rows = lines.map((line) => line.split('\t').map((cell) => cell.trim()))
    const cols = Math.max(...rows.map((r) => r.length))
    if (cols < 2) return null

    if (fileType === 'csv') {
      const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
      return rows.map((r) => [...r, ...Array(cols - r.length).fill('')].map(esc).join(',')).join('\n')
    }
    const pad = (r: string[]) => [...r, ...Array(cols - r.length).fill('')]
    const escMd = (v: string) => v.replace(/\|/g, '\\|')
    const header = pad(rows[0]).map(escMd)
    const body = rows.slice(1).map((r) => `| ${pad(r).map(escMd).join(' | ')} |`)
    return [
      `| ${header.join(' | ')} |`,
      `| ${header.map(() => '---').join(' | ')} |`,
      ...body,
    ].join('\n')
  }

  // Unified smart paste handler:
  // 1) Image in clipboard -> copy & insert image
  // 2) Tabular TSV text (e.g. Excel Ctrl+C) -> instant Markdown table / CSV conversion (0ms!)
  // 3) Regular plain text (e.g. PowerPoint Ctrl+C) -> instant paste (much faster than COM)
  // 4) Empty clipboard -> fallback to Windows Office COM detection (no Ctrl+C needed)
  editorHost.addEventListener(
    'paste',
    async (event) => {
      const files = Array.from(event.clipboardData?.files || []).filter((f) =>
        f.type.startsWith('image/'),
      )
      const plain = event.clipboardData?.getData('text/plain') || ''
      const choice = choosePasteContent(plain, files.length, false)
      if (choice.kind === 'images' && files.length > 0) {
        event.preventDefault()
        for (const f of files) {
          await handleImageBlobPaste(f)
        }
        return
      }
      const tab = activeTab()
      if (plain && tab) {
        const converted = tryConvertTabularPaste(plain, tab.fileType)
        if (converted) {
          event.preventDefault()
          insertTextAtCursor(converted)
          showToast(
            tab.fileType === 'csv'
              ? t('已偵測到表格資料並自動轉為 CSV（純文字請用 Ctrl+Shift+V）')
              : t('已偵測到表格資料並自動轉為 Markdown 表格（純文字請用 Ctrl+Shift+V）'),
          )
          return
        }
        // Regular text (including PowerPoint Ctrl+C): let CodeMirror paste it instantaneously!
        return
      }
      if (!plain && files.length === 0 && officeImportSupported && isTauriRuntime()) {
        const detected = await desktopApi
          .detectRecentOfficeApplication()
          .catch(() => ({ source: 'none' as const }))
        if (detected.source !== 'none') {
          event.preventDefault()
          if (detected.source === 'powerpoint') await importPowerPointSelection()
          else openExcelDialog()
        }
      }
    },
    true,
  )

  // Context menu
  editorHost.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    editorContextMenu.hidden = false
    editorContextMenu.style.left = `${Math.min(window.innerWidth - 180, event.clientX)}px`
    editorContextMenu.style.top = `${Math.min(window.innerHeight - 240, event.clientY)}px`
  })
  document.addEventListener('click', () => {
    editorContextMenu.hidden = true
    closeTabContextMenu()
  })
  window.addEventListener('blur', () => closeTabContextMenu())
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeTabContextMenu()
  })
  editorContextMenu.addEventListener('click', async (event) => {
    const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-command]')
    if (!btn) return
    editorContextMenu.hidden = true
    const cmd = btn.dataset.command
    if (cmd === 'undo') undo(editorView)
    else if (cmd === 'redo') redo(editorView)
    else if (cmd === 'cut') document.execCommand('cut')
    else if (cmd === 'copy') document.execCommand('copy')
    else if (cmd === 'paste') {
      try {
        const text = isTauriRuntime()
          ? (await desktopApi.readClipboardText()).text
          : await navigator.clipboard.readText()
        const tab = activeTab()
        if (text && tab) {
          const converted = tryConvertTabularPaste(text, tab.fileType)
          if (converted) {
            insertTextAtCursor(converted)
            showToast(t('已偵測到表格資料並自動轉為表格（純文字請用「貼上為純文字」）'))
          } else {
            insertTextAtCursor(text)
          }
        } else if (!(await tryImportRecentOfficeOnPaste())) {
          showToast(t('剪貼簿中沒有可貼上的內容'), 'error')
        }
      } catch (err) {
        await showClipboardFailure('context_paste', err)
      }
    } else if (cmd === 'paste-text') {
      await pastePlainTextFromSystem()
    } else if (cmd === 'select-all') {
      editorView.dispatch({
        selection: EditorSelection.single(0, editorView.state.doc.length),
      })
    }
    editorView.focus()
  })

  // Drag selection auto-scroll inside editor
  let dragSelecting = false
  let pointerY = 0
  let rafId = 0
  const tickScroll = () => {
    if (!dragSelecting) return
    const scroller = editorHost.querySelector<HTMLElement>('.cm-scroller')
    if (scroller) {
      const rect = scroller.getBoundingClientRect()
      const speed = selectionAutoScrollSpeed(pointerY, rect.top, rect.bottom)
      if (speed !== 0) scroller.scrollTop += speed
    }
    rafId = requestAnimationFrame(tickScroll)
  }
  editorHost.addEventListener('mousedown', (e) => {
    if (e.button === 0) {
      dragSelecting = true
      pointerY = e.clientY
      rafId = requestAnimationFrame(tickScroll)
    }
  })
  window.addEventListener('mousemove', (e) => {
    pointerY = e.clientY
  })
  window.addEventListener('mouseup', () => {
    dragSelecting = false
    cancelAnimationFrame(rafId)
  })

  // Global keyboard shortcuts (Ctrl on Win/Linux, Cmd on macOS)
  window.addEventListener('keydown', (event) => {
    const mod = event.ctrlKey || event.metaKey
    if (ocrDialog.open && mod && event.key.toLowerCase() === 'v') {
      event.preventDefault()
      void pasteOcrClipboardImage()
      return
    }
    if (!mod) return
    const key = event.key.toLowerCase()
    if (key === 'n') {
      event.preventDefault()
      newDocument()
    } else if (key === 'o') {
      event.preventDefault()
      void openFiles()
    } else if (key === 's') {
      event.preventDefault()
      const tab = activeTab()
      if (tab) void saveTab(tab, event.shiftKey)
    } else if (key === 'w') {
      event.preventDefault()
      if (activeTabId) void closeTab(activeTabId)
    } else if (key === 'f' && event.shiftKey) {
      const tab = activeTab()
      if (tab && getDocumentType(tab.fileType).supportsFormat) {
        event.preventDefault()
        formatActiveDocument(false)
      }
    } else if (key === 'v' && event.shiftKey) {
      event.preventDefault()
      void pastePlainTextFromSystem()
    } else if (key === 'p' && event.altKey && officeImportSupported) {
      event.preventDefault()
      void importPowerPointSelection()
    } else if (key === 'e' && event.altKey && officeImportSupported) {
      event.preventDefault()
      openExcelDialog()
    } else if (key === '=' || key === '+') {
      event.preventDefault()
      applyFontSize(editorFontSize + 1)
    } else if (key === '-') {
      event.preventDefault()
      applyFontSize(editorFontSize - 1)
    }
  })

  // Tauri startup hooks: detached tab, recent files, CLI open requests, single-instance listener, close guard
  if (isTauriRuntime()) {
    // Listeners first, so nothing routed to this window during startup is missed.
    await desktopApi.onExternalOpenPaths(async (paths) => {
      for (const p of paths) {
        try {
          const opened = await desktopApi.openPath(p)
          addOpenedFile(opened)
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), 'error')
        }
      }
    })
    await desktopApi.onReceiveTab(receiveTransferredTab)
    await desktopApi.onActivatePath((path) => {
      const key = normalizePathKey(path)
      const existing = tabs.find((item) => item.path && normalizePathKey(item.path) === key)
      if (existing) activateTab(existing.id)
    })
    const documentBar = tabList.closest<HTMLElement>('.document-bar')
    await desktopApi.onTabDropHover((active) => {
      documentBar?.classList.toggle('tab-drop-target', active)
    })
    await desktopApi.onCloseRequested(handleAppCloseRequest)
    // Settings changed in another window (shared localStorage) apply here too.
    window.addEventListener('storage', (event) => {
      if (event.key === 'theme' && (event.newValue === 'dark' || event.newValue === 'light')) {
        if (event.newValue !== theme) applyTheme(event.newValue)
      } else if (event.key?.startsWith('paste-image-')) {
        refreshPasteImageSettings()
      }
    })

    void loadRecentFiles().catch(() => {})
    const payload = await desktopApi.takeDetachedTab()
    if (payload) {
      const id = createId()
      const fileType = (payload.file_type as DocumentTypeId) || detectDocumentType(payload.title)
      tabs.length = 0
      tabs.push({
        id,
        title: payload.title,
        path: payload.path,
        fileType,
        encoding: payload.encoding || 'utf-8',
        hasBom: Boolean(payload.has_bom),
        eol: payload.eol || 'lf',
        state: createEditorState(payload.content, id, fileType),
        savedContent: payload.saved_content,
        dirty: payload.dirty,
      })
      activeTabId = null
      activateTab(id)
    }
    // Mark this window ready, then pick up files queued before it was listening
    // (the launch arguments, or a second launch that raced with startup).
    reportedPathsKey = null
    syncWindowState()
    const initialOpened = await desktopApi.consumeOpenRequests()
    if (initialOpened.length > 0) {
      if (!payload && tabs.length === 1 && !tabs[0].path && !tabs[0].dirty && contentOf(tabs[0]) === '') {
        tabs.length = 0
        activeTabId = null
      }
      initialOpened.forEach(addOpenedFile)
    }
  }
}

void init()
