import { html } from '@codemirror/lang-html'
import { json, jsonParseLinter } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'
import { xml } from '@codemirror/lang-xml'
import { yaml } from '@codemirror/lang-yaml'
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint'
import { type Extension } from '@codemirror/state'
import { load as loadYaml, YAMLException } from 'js-yaml'

export type DocumentTypeId =
  | 'markdown'
  | 'plaintext'
  | 'json'
  | 'yaml'
  | 'html'
  | 'csv'
  | 'xml'
  | 'toml'
  | 'ini'

export interface ExportOption {
  id: string
  label: string
}

export interface DocumentTypeSpec {
  id: DocumentTypeId
  label: string
  defaultExt: string
  extensions: string[]
  hasPreview: boolean
  supportsMarkdownTools: boolean
  supportsFormat: boolean
  supportsMinify: boolean
  exportOptions: ExportOption[]
  createLanguageExtension: () => Extension
}

function yamlLinter() {
  return linter((view) => {
    const diagnostics: Diagnostic[] = []
    const text = view.state.doc.toString()
    if (!text.trim()) return diagnostics
    try {
      loadYaml(text)
    } catch (err) {
      if (err instanceof YAMLException && err.mark) {
        const lineNum = Math.min(view.state.doc.lines, Math.max(1, err.mark.line + 1))
        const line = view.state.doc.line(lineNum)
        const pos = Math.min(line.to, line.from + (err.mark.column || 0))
        diagnostics.push({
          from: pos,
          to: Math.min(view.state.doc.length, pos + 1),
          severity: 'error',
          message: err.reason || err.message,
        })
      } else {
        diagnostics.push({
          from: 0,
          to: Math.min(view.state.doc.length, 1),
          severity: 'error',
          message: err instanceof Error ? err.message : String(err),
        })
      }
    }
    return diagnostics
  })
}

export const DOCUMENT_TYPES: Record<DocumentTypeId, DocumentTypeSpec> = {
  markdown: {
    id: 'markdown',
    label: 'Markdown',
    defaultExt: 'md',
    extensions: ['.md', '.markdown'],
    hasPreview: true,
    supportsMarkdownTools: true,
    supportsFormat: false,
    supportsMinify: false,
    exportOptions: [
      { id: 'portable', label: '通用 Markdown' },
      { id: 'obsidian', label: 'Obsidian' },
      { id: 'github', label: 'GitHub' },
      { id: 'html-standalone', label: '獨立 HTML' },
      { id: 'txt', label: '純文字 TXT' },
    ],
    createLanguageExtension: () => markdown(),
  },
  plaintext: {
    id: 'plaintext',
    label: '純文字 TXT',
    defaultExt: 'txt',
    extensions: ['.txt', '.log'],
    hasPreview: false,
    supportsMarkdownTools: false,
    supportsFormat: false,
    supportsMinify: false,
    exportOptions: [{ id: 'txt-raw', label: '純文字副本 (.txt)' }],
    createLanguageExtension: () => [],
  },
  json: {
    id: 'json',
    label: 'JSON',
    defaultExt: 'json',
    extensions: ['.json', '.jsonc'],
    hasPreview: true,
    supportsMarkdownTools: false,
    supportsFormat: true,
    supportsMinify: true,
    exportOptions: [
      { id: 'json-pretty', label: '格式化 JSON' },
      { id: 'json-minify', label: '壓縮 JSON' },
      { id: 'json-to-yaml', label: '轉換為 YAML' },
    ],
    createLanguageExtension: () => [json(), linter(jsonParseLinter()), lintGutter()],
  },
  yaml: {
    id: 'yaml',
    label: 'YAML',
    defaultExt: 'yaml',
    extensions: ['.yaml', '.yml'],
    hasPreview: true,
    supportsMarkdownTools: false,
    supportsFormat: true,
    supportsMinify: false,
    exportOptions: [
      { id: 'yaml-pretty', label: '標準化 YAML' },
      { id: 'yaml-to-json', label: '轉換為 JSON' },
    ],
    createLanguageExtension: () => [yaml(), yamlLinter(), lintGutter()],
  },
  html: {
    id: 'html',
    label: 'HTML',
    defaultExt: 'html',
    extensions: ['.html', '.htm'],
    hasPreview: true,
    supportsMarkdownTools: false,
    supportsFormat: false,
    supportsMinify: false,
    exportOptions: [
      { id: 'html-to-md', label: '轉換為 Markdown' },
      { id: 'html-to-txt', label: '擷取純文字 (.txt)' },
    ],
    createLanguageExtension: () => html(),
  },
  csv: {
    id: 'csv',
    label: 'CSV / TSV',
    defaultExt: 'csv',
    extensions: ['.csv', '.tsv'],
    hasPreview: true,
    supportsMarkdownTools: false,
    supportsFormat: false,
    supportsMinify: false,
    exportOptions: [
      { id: 'csv-to-md', label: '轉換為 Markdown 表格' },
      { id: 'csv-to-json', label: '轉換為 JSON 陣列' },
      { id: 'csv-to-tsv', label: '轉換為 TSV' },
    ],
    createLanguageExtension: () => [],
  },
  xml: {
    id: 'xml',
    label: 'XML',
    defaultExt: 'xml',
    extensions: ['.xml', '.svg'],
    hasPreview: true,
    supportsMarkdownTools: false,
    supportsFormat: true,
    supportsMinify: false,
    exportOptions: [{ id: 'xml-pretty', label: '格式化 XML' }],
    createLanguageExtension: () => xml(),
  },
  toml: {
    id: 'toml',
    label: 'TOML',
    defaultExt: 'toml',
    extensions: ['.toml'],
    hasPreview: true,
    supportsMarkdownTools: false,
    supportsFormat: false,
    supportsMinify: false,
    exportOptions: [{ id: 'txt-raw', label: '純文字副本' }],
    createLanguageExtension: () => [],
  },
  ini: {
    id: 'ini',
    label: 'INI / ENV',
    defaultExt: 'ini',
    extensions: ['.ini', '.cfg', '.conf', '.env'],
    hasPreview: true,
    supportsMarkdownTools: false,
    supportsFormat: false,
    supportsMinify: false,
    exportOptions: [{ id: 'txt-raw', label: '純文字副本' }],
    createLanguageExtension: () => [],
  },
}

export const ALL_DOCUMENT_TYPES: DocumentTypeSpec[] = Object.values(DOCUMENT_TYPES)

export function detectDocumentType(fileNameOrPath: string | null | undefined): DocumentTypeId {
  if (!fileNameOrPath) return 'markdown'
  const lower = fileNameOrPath.toLowerCase().trim()
  for (const spec of ALL_DOCUMENT_TYPES) {
    if (spec.extensions.some((ext) => lower.endsWith(ext))) {
      return spec.id
    }
  }
  return 'plaintext'
}

export function getDocumentType(id: DocumentTypeId): DocumentTypeSpec {
  return DOCUMENT_TYPES[id] ?? DOCUMENT_TYPES.plaintext
}
