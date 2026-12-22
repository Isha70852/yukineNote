import { load as loadYaml } from 'js-yaml'
import { parseCsv, stripJsonComments } from './converters'
import { type DocumentTypeId } from './document-types'
import { enhancePreview, renderMarkdown } from './markdown'

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderDataTree(value: unknown, keyLabel?: string, depth = 0): string {
  const keyPrefix = keyLabel !== undefined ? `<span class="tree-key">${escapeHtml(keyLabel)}</span>: ` : ''

  if (value === null) {
    return `<div class="tree-leaf">${keyPrefix}<span class="tree-null">null</span></div>`
  }
  if (typeof value === 'boolean') {
    return `<div class="tree-leaf">${keyPrefix}<span class="tree-bool">${value}</span></div>`
  }
  if (typeof value === 'number') {
    return `<div class="tree-leaf">${keyPrefix}<span class="tree-number">${value}</span></div>`
  }
  if (typeof value === 'string') {
    return `<div class="tree-leaf">${keyPrefix}<span class="tree-string">"${escapeHtml(value)}"</span></div>`
  }
  if (Array.isArray(value)) {
    const open = depth < 2 ? ' open' : ''
    const children = value.map((item, idx) => renderDataTree(item, `[${idx}]`, depth + 1)).join('')
    return `<details class="tree-node"${open}><summary>${keyPrefix}<span class="tree-meta">Array(${value.length})</span></summary><div class="tree-children">${children || '<div class="tree-empty">（空陣列）</div>'}</div></details>`
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    const open = depth < 2 ? ' open' : ''
    const children = entries.map(([k, v]) => renderDataTree(v, k, depth + 1)).join('')
    return `<details class="tree-node"${open}><summary>${keyPrefix}<span class="tree-meta">Object(${entries.length})</span></summary><div class="tree-children">${children || '<div class="tree-empty">（空物件）</div>'}</div></details>`
  }
  return `<div class="tree-leaf">${keyPrefix}${escapeHtml(value)}</div>`
}

function renderXmlNode(node: Element, depth = 0): string {
  const attrs = Array.from(node.attributes)
    .map((a) => ` <span class="tree-attr">${escapeHtml(a.name)}</span>=<span class="tree-string">"${escapeHtml(a.value)}"</span>`)
    .join('')
  const childElements = Array.from(node.children)
  const textContent = Array.from(node.childNodes)
    .filter((n) => n.nodeType === Node.TEXT_NODE)
    .map((n) => n.textContent?.trim() || '')
    .join(' ')
    .trim()

  if (childElements.length === 0) {
    return `<div class="tree-leaf"><span class="tree-key">&lt;${escapeHtml(node.tagName)}${attrs}&gt;</span> ${escapeHtml(textContent)} <span class="tree-key">&lt;/${escapeHtml(node.tagName)}&gt;</span></div>`
  }
  const open = depth < 2 ? ' open' : ''
  const childrenHtml = childElements.map((c) => renderXmlNode(c, depth + 1)).join('')
  return `<details class="tree-node"${open}><summary><span class="tree-key">&lt;${escapeHtml(node.tagName)}${attrs}&gt;</span> <span class="tree-meta">(${childElements.length})</span></summary><div class="tree-children">${textContent ? `<div class="tree-leaf">${escapeHtml(textContent)}</div>` : ''}${childrenHtml}</div></details>`
}

function renderKeyValueSections(source: string): string {
  const sections: { name: string; entries: [string, string][] }[] = [{ name: 'General', entries: [] }]
  let current = sections[0]
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    const secMatch = line.match(/^\[+([^\]]+)\]+$/)
    if (secMatch) {
      current = { name: secMatch[1].trim(), entries: [] }
      sections.push(current)
      continue
    }
    const eq = line.indexOf('=')
    if (eq > 0) {
      current.entries.push([line.slice(0, eq).trim(), line.slice(eq + 1).trim()])
    }
  }
  const visible = sections.filter((s) => s.entries.length > 0)
  if (visible.length === 0) {
    return '<p class="preview-hint">尚無可解析的鍵值項目。</p>'
  }
  return visible
    .map(
      (sec) => `
      <details class="properties" open>
        <summary>${escapeHtml(sec.name)} (${sec.entries.length})</summary>
        <table><tbody>
          ${sec.entries.map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td><code>${escapeHtml(v)}</code></td></tr>`).join('')}
        </tbody></table>
      </details>`,
    )
    .join('')
}

function renderCsvPreview(source: string, fileName: string): string {
  const sep = fileName.toLowerCase().endsWith('.tsv') ? '\t' : undefined
  const { rows, delimiter } = parseCsv(source, sep)
  if (rows.length === 0) {
    return '<p class="preview-hint">表格目前是空的。</p>'
  }
  const cols = Math.max(...rows.map((r) => r.length))
  const header = rows[0]
  const body = rows.slice(1)
  const sepLabel = delimiter === '\t' ? 'TSV (Tab)' : 'CSV (逗號)'
  return `
    <div class="structured-preview-header">
      <span class="preview-badge">${sepLabel}</span>
      <span class="preview-badge">${rows.length} 列 × ${cols} 欄</span>
    </div>
    <div class="csv-table-wrap">
      <table class="csv-table">
        <thead><tr><th class="row-num">#</th>${Array.from({ length: cols }, (_, i) => `<th>${escapeHtml(header[i] ?? '')}</th>`).join('')}</tr></thead>
        <tbody>
          ${body
            .slice(0, 2000)
            .map(
              (row, rIdx) =>
                `<tr><td class="row-num">${rIdx + 1}</td>${Array.from({ length: cols }, (_, i) => `<td>${escapeHtml(row[i] ?? '')}</td>`).join('')}</tr>`,
            )
            .join('')}
        </tbody>
      </table>
    </div>
    ${body.length > 2000 ? `<p class="preview-hint">為維持效能，預覽僅顯示前 2,000 列（共 ${body.length} 列）。</p>` : ''}
  `
}

export async function renderDocumentPreview(
  container: HTMLElement,
  source: string,
  typeId: DocumentTypeId,
  fileName: string,
  darkMode: boolean,
): Promise<void> {
  container.className = 'markdown-body'

  if (typeId === 'markdown') {
    container.innerHTML = renderMarkdown(source)
    await enhancePreview(container, darkMode)
    return
  }

  if (typeId === 'json') {
    if (!source.trim()) {
      container.innerHTML = '<p class="preview-hint">JSON 文件為空。</p>'
      return
    }
    try {
      const parsed = JSON.parse(stripJsonComments(source))
      container.innerHTML = `<div class="structured-tree">${renderDataTree(parsed)}</div>`
    } catch (err) {
      container.innerHTML = `<div class="preview-error"><strong>JSON 語法錯誤</strong><pre>${escapeHtml(err instanceof Error ? err.message : String(err))}</pre></div>`
    }
    return
  }

  if (typeId === 'yaml') {
    if (!source.trim()) {
      container.innerHTML = '<p class="preview-hint">YAML 文件為空。</p>'
      return
    }
    try {
      const parsed = loadYaml(source)
      container.innerHTML = `<div class="structured-tree">${renderDataTree(parsed)}</div>`
    } catch (err) {
      container.innerHTML = `<div class="preview-error"><strong>YAML 語法錯誤</strong><pre>${escapeHtml(err instanceof Error ? err.message : String(err))}</pre></div>`
    }
    return
  }

  if (typeId === 'html') {
    container.className = 'markdown-body html-preview-host'
    const frame = document.createElement('iframe')
    frame.className = 'html-preview-frame'
    frame.setAttribute('sandbox', '')
    frame.setAttribute('referrerpolicy', 'no-referrer')
    frame.title = 'HTML 沙箱預覽'
    const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https: http:; style-src 'unsafe-inline'; font-src data:;">`
    frame.srcdoc = source.includes('<head>')
      ? source.replace('<head>', `<head>${cspMeta}`)
      : `<!doctype html><html><head><meta charset="UTF-8">${cspMeta}</head><body>${source}</body></html>`
    container.replaceChildren(frame)
    return
  }

  if (typeId === 'csv') {
    container.innerHTML = renderCsvPreview(source, fileName)
    return
  }

  if (typeId === 'xml') {
    if (!source.trim()) {
      container.innerHTML = '<p class="preview-hint">XML 文件為空。</p>'
      return
    }
    const doc = new DOMParser().parseFromString(source, 'application/xml')
    const parseErr = doc.querySelector('parsererror')
    if (parseErr) {
      container.innerHTML = `<div class="preview-error"><strong>XML 語法錯誤</strong><pre>${escapeHtml(parseErr.textContent)}</pre></div>`
      return
    }
    container.innerHTML = `<div class="structured-tree">${renderXmlNode(doc.documentElement)}</div>`
    return
  }

  if (typeId === 'toml' || typeId === 'ini') {
    container.innerHTML = renderKeyValueSections(source)
    return
  }

  container.innerHTML = `<pre class="plain-preview">${escapeHtml(source)}</pre>`
}
