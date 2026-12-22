import { dump as dumpYaml, load as loadYaml } from 'js-yaml'
import { type DocumentTypeId } from './document-types'
import { renderMarkdown } from './markdown'

export type ExportTarget =
  | 'portable'
  | 'obsidian'
  | 'github'
  | 'txt'
  | 'html-standalone'
  | 'txt-raw'
  | 'json-pretty'
  | 'json-minify'
  | 'json-to-yaml'
  | 'yaml-pretty'
  | 'yaml-to-json'
  | 'html-to-md'
  | 'html-to-txt'
  | 'csv-to-md'
  | 'csv-to-json'
  | 'csv-to-tsv'
  | 'xml-pretty'

const IMAGE_EXTENSIONS = /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i

function encodeMarkdownPath(path: string): string {
  const [filePart, fragment] = path.split('#', 2)
  let normalized = filePart.replace(/\\/g, '/')
  if (normalized && !/\.[a-z0-9]+$/i.test(normalized)) normalized += '.md'
  normalized = normalized
    .split('/')
    .map((segment) => encodeURIComponent(segment).replace(/%2F/gi, '/'))
    .join('/')
  return fragment ? `${normalized}#${encodeURIComponent(fragment).replace(/%20/g, '-')}` : normalized
}

function convertWikiSyntax(source: string): string {
  source = source.replace(/!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, destination: string, option?: string) => {
    const clean = destination.trim()
    if (IMAGE_EXTENSIONS.test(clean)) {
      const alt = option?.trim() && !/^\d+(?:x\d+)?$/.test(option.trim()) ? option.trim() : clean.split('/').pop()!
      return `![${alt}](${encodeMarkdownPath(clean)})`
    }
    const label = option?.trim() || clean.split('#').pop() || clean
    return `[${label}](${encodeMarkdownPath(clean)})`
  })
  return source.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, destination: string, label?: string) => {
    const clean = destination.trim()
    const text = label?.trim() || clean.split('#').pop() || clean
    return `[${text}](${encodeMarkdownPath(clean)})`
  })
}

function removeObsidianComments(source: string): string {
  return source.replace(/%%[\s\S]*?%%/g, '')
}

function convertHighlights(source: string): string {
  return source.replace(/==([^=\n]+)==/g, '**$1**')
}

function normalizeCallouts(source: string): string {
  const typeMap: Record<string, string> = {
    abstract: 'NOTE', bug: 'CAUTION', caution: 'CAUTION', check: 'TIP', danger: 'CAUTION',
    done: 'TIP', error: 'CAUTION', example: 'NOTE', failure: 'CAUTION', faq: 'NOTE',
    help: 'NOTE', hint: 'TIP', important: 'IMPORTANT', info: 'NOTE', missing: 'CAUTION',
    note: 'NOTE', question: 'NOTE', quote: 'NOTE', success: 'TIP', summary: 'NOTE',
    tip: 'TIP', tldr: 'NOTE', todo: 'IMPORTANT', warning: 'WARNING',
  }
  return source.replace(
    /^(\s*>\s*)\[!([a-z]+)\][+-]?([^\r\n]*)/gim,
    (_m, prefix: string, type: string, title: string) => `${prefix}[!${typeMap[type.toLowerCase()] ?? 'NOTE'}]${title}`,
  )
}

function convertInlineFootnotes(source: string): string {
  const definitions: string[] = []
  const converted = source.replace(/\^\[([^\]\n]+)\]/g, (_m, text: string) => {
    const id = `inline-${definitions.length + 1}`
    definitions.push(`[^${id}]: ${text}`)
    return `[^${id}]`
  })
  if (definitions.length === 0) return converted
  return `${converted.trimEnd()}\n\n${definitions.join('\n')}\n`
}

function transformOutsideFences(source: string, transform: (chunk: string) => string): string {
  const lines = source.split(/\r?\n/)
  const output: string[] = []
  let plain: string[] = []
  let fence: { marker: string; length: number } | null = null

  const flushPlain = () => {
    if (plain.length > 0) {
      output.push(...transform(plain.join('\n')).split('\n'))
      plain = []
    }
  }

  for (const line of lines) {
    const match = line.match(/^\s*(`{3,}|~{3,})/)
    if (!fence && match) {
      flushPlain()
      fence = { marker: match[1][0], length: match[1].length }
      output.push(line)
      continue
    }
    if (fence) {
      output.push(line)
      const close = line.match(/^\s*(`{3,}|~{3,})\s*$/)
      if (close && close[1][0] === fence.marker && close[1].length >= fence.length) fence = null
      continue
    }
    plain.push(line)
  }
  flushPlain()
  return output.join('\n')
}

function convertForGitHub(source: string): string {
  return transformOutsideFences(source, (chunk) => {
    let out = removeObsidianComments(chunk)
    out = convertWikiSyntax(out)
    out = convertHighlights(out)
    out = normalizeCallouts(out)
    out = convertInlineFootnotes(out)
    return out
  })
}

function normalizeForObsidian(source: string): string {
  return transformOutsideFences(source, (chunk) =>
    chunk.replace(
      /^(\s*>\s*)\[!(CAUTION|IMPORTANT|NOTE|TIP|WARNING)\]([^\r\n]*)/gim,
      (_m, prefix: string, type: string, title: string) => `${prefix}[!${type.toLowerCase()}]${title}`,
    ),
  )
}

function convertMarkdownToPlainText(source: string): string {
  let out = source
  out = out.replace(/!\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, (_m, path: string) => `[圖片：${path.trim()}]`)
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g, (_m, _a: string, path: string) => `[圖片：${path}]`)
  out = out.replace(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi, (_m, path: string) => `[圖片：${path}]`)
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, dest: string) => `${label}（${dest}）`)
  out = out.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, dest: string, label?: string) => label?.trim() || dest.trim())
  out = out.replace(/^\s*(`{3,}|~{3,})[^\r\n]*$/gm, '')
  out = out.replace(/^\s{0,3}#{1,6}\s+/gm, '')
  out = out.replace(/^\s*>\s?/gm, '')
  out = out.replace(/^\s*[-*_]{3,}\s*$/gm, '────────')
  out = out.replace(/(`+)(.*?)\1/g, '$2')
  out = out.replace(/\*\*\*([^*\n]+)\*\*\*/g, '$1')
  out = out.replace(/___([^_\n]+)___/g, '$1')
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '$1')
  out = out.replace(/__([^_\n]+)__/g, '$1')
  out = out.replace(/~~([^~\n]+)~~/g, '$1')
  out = out.replace(/==([^=\n]+)==/g, '$1')
  out = out.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '$1')
  out = out.replace(/(?<!_)_([^_\n]+)_(?!_)/g, '$1')
  out = out.replace(/%%[\s\S]*?%%/g, '')
  out = out.replace(/^---\s*\n([\s\S]*?)\n---\s*\n?/, (_m, props: string) => `${props.trim()}\n\n`)
  out = out.replace(/\n{3,}/g, '\n\n')
  return `${out.trim()}\n`
}

export function buildStandaloneHtml(title: string, markdownSource: string): string {
  const body = typeof document !== 'undefined' ? renderMarkdown(markdownSource) : markdownSource
  const safeTitle = title.replace(/[<>&"]/g, '')
  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${safeTitle}</title>
<style>
  body { max-width: 860px; margin: 40px auto; padding: 0 24px; font-family: "Microsoft JhengHei", "Noto Sans TC", system-ui, sans-serif; line-height: 1.75; color: #1f2328; background: #ffffff; }
  pre { background: #f6f8fa; padding: 14px; border-radius: 8px; overflow-x: auto; }
  code { font-family: "Cascadia Code", Consolas, monospace; font-size: 0.92em; }
  table { border-collapse: collapse; width: 100%; margin: 1em 0; }
  th, td { border: 1px solid #d0d7de; padding: 6px 12px; text-align: left; }
  th { background: #f6f8fa; }
  blockquote { border-left: 4px solid #0969da; margin: 1em 0; padding: 4px 16px; color: #57606a; background: #f6f8fa; }
  img { max-width: 100%; height: auto; }
</style>
</head>
<body>
${body}
</body>
</html>
`
}

export function stripJsonComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
}

export function parseCsv(source: string, delimiter?: string): { rows: string[][]; delimiter: string } {
  const text = source.replace(/\r\n?/g, '\n')
  const firstLine = text.split('\n')[0] || ''
  const sep = delimiter ?? (firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === sep) {
      row.push(cell)
      cell = ''
    } else if (ch === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return { rows: rows.filter((r) => !(r.length === 1 && r[0] === '')), delimiter: sep }
}

export function htmlToMarkdown(htmlSource: string): string {
  if (typeof DOMParser === 'undefined') {
    return htmlSource.replace(/<[^>]+>/g, '').trim() + '\n'
  }
  const doc = new DOMParser().parseFromString(htmlSource, 'text/html')
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent || ''
    if (node.nodeType !== Node.ELEMENT_NODE) return ''
    const el = node as HTMLElement
    const tag = el.tagName.toLowerCase()
    if (['script', 'style', 'noscript'].includes(tag)) return ''
    const inner = Array.from(el.childNodes).map(walk).join('')
    switch (tag) {
      case 'h1': return `\n# ${inner.trim()}\n\n`
      case 'h2': return `\n## ${inner.trim()}\n\n`
      case 'h3': return `\n### ${inner.trim()}\n\n`
      case 'h4': return `\n#### ${inner.trim()}\n\n`
      case 'h5': return `\n##### ${inner.trim()}\n\n`
      case 'h6': return `\n###### ${inner.trim()}\n\n`
      case 'p': return `\n${inner.trim()}\n\n`
      case 'br': return '  \n'
      case 'hr': return '\n---\n\n'
      case 'strong':
      case 'b': return `**${inner.trim()}**`
      case 'em':
      case 'i': return `*${inner.trim()}*`
      case 'del':
      case 's': return `~~${inner.trim()}~~`
      case 'code':
        return el.parentElement?.tagName.toLowerCase() === 'pre' ? inner : `\`${inner}\``
      case 'pre': return `\n\`\`\`\n${inner.trim()}\n\`\`\`\n\n`
      case 'blockquote':
        return `\n${inner.trim().split('\n').map((l) => `> ${l}`).join('\n')}\n\n`
      case 'a': {
        const href = el.getAttribute('href') || ''
        return href ? `[${inner.trim() || href}](${href})` : inner
      }
      case 'img': {
        const src = el.getAttribute('src') || ''
        const alt = el.getAttribute('alt') || ''
        return src ? `![${alt}](${src})` : ''
      }
      case 'li': {
        const parentTag = el.parentElement?.tagName.toLowerCase()
        const prefix = parentTag === 'ol' ? '1. ' : '- '
        return `${prefix}${inner.trim()}\n`
      }
      case 'ul':
      case 'ol': return `\n${inner}\n`
      default: return inner
    }
  }
  return `${walk(doc.body).replace(/\n{3,}/g, '\n\n').trim()}\n`
}

export function formatXml(source: string): string {
  const cleaned = source.replace(/>\s*</g, '><').trim()
  const tokens = cleaned.split(/(<[^>]+>)/g).filter((t) => t.length > 0)
  let indent = 0
  const lines: string[] = []
  for (const token of tokens) {
    if (token.startsWith('</')) {
      indent = Math.max(0, indent - 1)
      lines.push(`${'  '.repeat(indent)}${token}`)
    } else if (token.startsWith('<') && !token.startsWith('<?') && !token.startsWith('<!') && !token.endsWith('/>')) {
      lines.push(`${'  '.repeat(indent)}${token}`)
      indent++
    } else {
      lines.push(`${'  '.repeat(indent)}${token}`)
    }
  }
  return `${lines.join('\n')}\n`
}

export function formatDocument(source: string, typeId: DocumentTypeId, minify = false): string {
  if (typeId === 'json') {
    const parsed = JSON.parse(stripJsonComments(source))
    return `${JSON.stringify(parsed, null, minify ? 0 : 2)}\n`
  }
  if (typeId === 'yaml') {
    const parsed = loadYaml(source)
    return dumpYaml(parsed, { indent: 2, lineWidth: 120, noRefs: true })
  }
  if (typeId === 'xml') {
    return formatXml(source)
  }
  return source
}

export function convertDocument(
  source: string,
  target: ExportTarget,
  fileName = 'document',
): string {
  const normalized = source.replace(/\r\n?/g, '\n')
  switch (target) {
    case 'txt':
      return convertMarkdownToPlainText(normalized)
    case 'obsidian':
      return normalizeForObsidian(normalized)
    case 'github':
    case 'portable':
      return convertForGitHub(normalized)
    case 'html-standalone':
      return buildStandaloneHtml(fileName, normalized)
    case 'txt-raw':
      return normalized
    case 'json-pretty':
      return formatDocument(normalized, 'json', false)
    case 'json-minify':
      return formatDocument(normalized, 'json', true)
    case 'json-to-yaml': {
      const parsed = JSON.parse(stripJsonComments(normalized))
      return dumpYaml(parsed, { indent: 2, lineWidth: 120, noRefs: true })
    }
    case 'yaml-pretty':
      return formatDocument(normalized, 'yaml', false)
    case 'yaml-to-json': {
      const parsed = loadYaml(normalized)
      return `${JSON.stringify(parsed, null, 2)}\n`
    }
    case 'html-to-md':
      return htmlToMarkdown(normalized)
    case 'html-to-txt':
      return `${normalized.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}\n`
    case 'csv-to-md': {
      const { rows } = parseCsv(normalized)
      if (rows.length === 0) return ''
      const cols = Math.max(...rows.map((r) => r.length))
      const pad = (r: string[]) => [...r, ...Array(Math.max(0, cols - r.length)).fill('')]
      const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, '<br>')
      const header = pad(rows[0]).map(esc)
      const lines = [
        `| ${header.join(' | ')} |`,
        `| ${header.map(() => '---').join(' | ')} |`,
        ...rows.slice(1).map((r) => `| ${pad(r).map(esc).join(' | ')} |`),
      ]
      return `${lines.join('\n')}\n`
    }
    case 'csv-to-json': {
      const { rows } = parseCsv(normalized)
      if (rows.length < 2) return '[]\n'
      const headers = rows[0]
      const records = rows.slice(1).map((r) => {
        const obj: Record<string, string> = {}
        headers.forEach((h, idx) => {
          obj[h || `col_${idx + 1}`] = r[idx] ?? ''
        })
        return obj
      })
      return `${JSON.stringify(records, null, 2)}\n`
    }
    case 'csv-to-tsv': {
      const { rows } = parseCsv(normalized)
      return `${rows.map((r) => r.map((c) => c.replace(/\t/g, ' ').replace(/\n/g, ' ')).join('\t')).join('\n')}\n`
    }
    case 'xml-pretty':
      return formatXml(normalized)
    default:
      return normalized
  }
}

export function suggestedExportName(fileName: string, target: ExportTarget): string {
  const base = fileName.replace(/\.[a-z0-9]+$/i, '') || 'document'
  switch (target) {
    case 'txt':
    case 'txt-raw':
    case 'html-to-txt':
      return `${base}.txt`
    case 'portable':
      return `${base}.portable.md`
    case 'obsidian':
      return `${base}.obsidian.md`
    case 'github':
      return `${base}.github.md`
    case 'html-standalone':
      return `${base}.html`
    case 'json-pretty':
      return `${base}.formatted.json`
    case 'json-minify':
      return `${base}.min.json`
    case 'json-to-yaml':
    case 'yaml-pretty':
      return `${base}.yaml`
    case 'yaml-to-json':
    case 'csv-to-json':
      return `${base}.json`
    case 'html-to-md':
    case 'csv-to-md':
      return `${base}.md`
    case 'csv-to-tsv':
      return `${base}.tsv`
    case 'xml-pretty':
      return `${base}.formatted.xml`
    default:
      return `${base}.txt`
  }
}
