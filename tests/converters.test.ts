import { describe, expect, it } from 'vitest'
import { convertDocument, formatDocument, parseCsv, suggestedExportName } from '../src/converters'
import { detectDocumentType } from '../src/document-types'
import { countWords } from '../src/text-metrics'

describe('detectDocumentType', () => {
  it('recognizes all supported extensions', () => {
    expect(detectDocumentType('notes.md')).toBe('markdown')
    expect(detectDocumentType('readme.txt')).toBe('plaintext')
    expect(detectDocumentType('config.json')).toBe('json')
    expect(detectDocumentType('config.yaml')).toBe('yaml')
    expect(detectDocumentType('config.yml')).toBe('yaml')
    expect(detectDocumentType('index.html')).toBe('html')
    expect(detectDocumentType('data.csv')).toBe('csv')
    expect(detectDocumentType('data.tsv')).toBe('csv')
    expect(detectDocumentType('feed.xml')).toBe('xml')
    expect(detectDocumentType('Cargo.toml')).toBe('toml')
    expect(detectDocumentType('settings.ini')).toBe('ini')
  })
})

describe('multi-format converters', () => {
  it('converts JSON <-> YAML and formats/minifies JSON', () => {
    const src = '{"name":"雪音筆記","version":3}'
    expect(formatDocument(src, 'json', false)).toContain('\n  "name": "雪音筆記"')
    expect(formatDocument('{\n  "a": 1\n}', 'json', true)).toBe('{"a":1}\n')
    const yaml = convertDocument(src, 'json-to-yaml')
    expect(yaml).toContain('name: 雪音筆記')
    const backJson = convertDocument(yaml, 'yaml-to-json')
    expect(JSON.parse(backJson)).toEqual({ name: '雪音筆記', version: 3 })
  })

  it('parses CSV with quoted commas and converts to Markdown table & JSON', () => {
    const csv = '名稱,說明\n"雪音, 筆記",支援多格式\nJSON,結構化'
    const parsed = parseCsv(csv)
    expect(parsed.rows).toHaveLength(3)
    expect(parsed.rows[1][0]).toBe('雪音, 筆記')

    const md = convertDocument(csv, 'csv-to-md')
    expect(md).toContain('| 名稱 | 說明 |')
    expect(md).toContain('| 雪音, 筆記 | 支援多格式 |')

    const json = JSON.parse(convertDocument(csv, 'csv-to-json'))
    expect(json[0]).toEqual({ 名稱: '雪音, 筆記', 說明: '支援多格式' })
  })

  it('suggests proper export filenames', () => {
    expect(suggestedExportName('note.md', 'html-standalone')).toBe('note.html')
    expect(suggestedExportName('data.json', 'json-to-yaml')).toBe('data.yaml')
    expect(suggestedExportName('table.csv', 'csv-to-md')).toBe('table.md')
  })

  it('counts mixed CJK and English words properly', () => {
    expect(countWords('雪音筆記 Yukine Notes')).toBe(6)
  })
})
