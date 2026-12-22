import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import footnote from 'markdown-it-footnote'
import mark from 'markdown-it-mark'
import taskLists from 'markdown-it-task-lists'
import texmath from 'markdown-it-texmath'
import katex from 'katex'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import cpp from 'highlight.js/lib/languages/cpp'
import css from 'highlight.js/lib/languages/css'
import go from 'highlight.js/lib/languages/go'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import markdownLanguage from 'highlight.js/lib/languages/markdown'
import powershell from 'highlight.js/lib/languages/powershell'
import python from 'highlight.js/lib/languages/python'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import { load as loadYaml } from 'js-yaml'
import 'katex/dist/katex.min.css'
import 'highlight.js/styles/github-dark.min.css'

const IMAGE_EXTENSIONS = /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i
let mermaidPromise: Promise<(typeof import('mermaid'))['default']> | null = null
let mermaidRenderQueue: Promise<void> = Promise.resolve()
let mermaidRenderSequence = 0

hljs.registerLanguage('bash', bash)
hljs.registerLanguage('shell', bash)
hljs.registerLanguage('cpp', cpp)
hljs.registerLanguage('css', css)
hljs.registerLanguage('go', go)
hljs.registerLanguage('java', java)
hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('js', javascript)
hljs.registerLanguage('json', json)
hljs.registerLanguage('markdown', markdownLanguage)
hljs.registerLanguage('md', markdownLanguage)
hljs.registerLanguage('powershell', powershell)
hljs.registerLanguage('python', python)
hljs.registerLanguage('py', python)
hljs.registerLanguage('rust', rust)
hljs.registerLanguage('sql', sql)
hljs.registerLanguage('typescript', typescript)
hljs.registerLanguage('ts', typescript)
hljs.registerLanguage('html', xml)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('yaml', yaml)

function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function installWikiLinks(md: MarkdownIt): void {
  md.inline.ruler.before('link', 'wikilink', (state, silent) => {
    const start = state.pos
    const embedded = state.src.startsWith('![[', start)
    const offset = embedded ? 3 : 2
    if (!embedded && !state.src.startsWith('[[', start)) return false
    const end = state.src.indexOf(']]', start + offset)
    if (end < 0) return false
    if (silent) return true

    const raw = state.src.slice(start + offset, end)
    const [destinationPart, labelPart] = raw.split('|', 2)
    const destination = destinationPart.trim()
    const label = labelPart?.trim() || destination.split(/[\\/#]/).pop() || destination
    const token = state.push(embedded ? 'wiki_embed' : 'wikilink', '', 0)
    token.meta = { destination, label }
    state.pos = end + 2
    return true
  })

  md.renderer.rules.wikilink = (tokens, index) => {
    const { destination, label } = tokens[index].meta as { destination: string; label: string }
    return `<a href="#" class="wikilink" data-wikilink="${escapeHtml(destination)}">${escapeHtml(label)}</a>`
  }

  md.renderer.rules.wiki_embed = (tokens, index) => {
    const { destination, label } = tokens[index].meta as { destination: string; label: string }
    if (IMAGE_EXTENSIONS.test(destination)) {
      return `<span class="wiki-image" data-image-source="${escapeHtml(destination)}" data-image-alt="${escapeHtml(label)}"></span>`
    }
    return `<a href="#" class="wikilink wiki-embed-link" data-wikilink="${escapeHtml(destination)}">嵌入：${escapeHtml(label)}</a>`
  }
}

const md = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: false,
  breaks: false,
  highlight(code, language) {
    if (language === 'mermaid') return escapeHtml(code)
    if (language && hljs.getLanguage(language)) {
      try {
        return hljs.highlight(code, { language, ignoreIllegals: true }).value
      } catch {
        return escapeHtml(code)
      }
    }
    return escapeHtml(code)
  },
})

installWikiLinks(md)
md.use(taskLists, { enabled: false, label: true, labelAfter: true })
md.use(footnote)
md.use(mark)
md.use(texmath, {
  engine: katex,
  delimiters: 'dollars',
  katexOptions: { throwOnError: false, strict: false },
})

async function getMermaid() {
  mermaidPromise ??= import('mermaid').then((module) => module.default)
  return mermaidPromise
}

function extractFrontmatter(source: string): { body: string; propertiesHtml: string } {
  if (!source.startsWith('---\n') && !source.startsWith('---\r\n')) return { body: source, propertiesHtml: '' }
  const normalized = source.replace(/\r\n?/g, '\n')
  const end = normalized.indexOf('\n---', 4)
  if (end < 0) return { body: source, propertiesHtml: '' }
  const yamlSource = normalized.slice(4, end)
  const body = normalized.slice(end + 4).replace(/^\n/, '')
  try {
    const properties = loadYaml(yamlSource)
    if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return { body, propertiesHtml: '' }
    const rows = Object.entries(properties as Record<string, unknown>)
      .map(([key, value]) => {
        const display = Array.isArray(value) ? value.join(', ') : typeof value === 'object' ? JSON.stringify(value) : String(value ?? '')
        return `<tr><th>${escapeHtml(key)}</th><td>${escapeHtml(display)}</td></tr>`
      })
      .join('')
    return {
      body,
      propertiesHtml: `<details class="properties" open><summary>Properties</summary><table><tbody>${rows}</tbody></table></details>`,
    }
  } catch {
    return {
      body,
      propertiesHtml: '<p class="frontmatter-error">YAML Properties 格式有誤，原始內容仍會完整保留。</p>',
    }
  }
}

function decorateCallouts(root: HTMLElement): void {
  root.querySelectorAll('blockquote').forEach((blockquote) => {
    const first = blockquote.firstElementChild
    if (!first) return
    const match = first.textContent?.trimStart().match(/^\[!([a-z]+)\]([+-])?\s*([^\r\n]*)/i)
    if (!match) return
    const type = match[1].toLowerCase()
    const fold = match[2]
    const title = match[3].trim() || type
    const remainingHtml = first.innerHTML.replace(
      /^\s*\[![a-z]+\][+-]?\s*[^\r\n<]*(?:\r?\n|<br\s*\/?>)?/i,
      '',
    )
    if (remainingHtml.trim()) first.innerHTML = remainingHtml
    else first.remove()
    blockquote.classList.add('callout', `callout-${type}`)
    if (fold) {
      const details = document.createElement('details')
      details.className = blockquote.className
      if (fold === '+') details.open = true
      const summary = document.createElement('summary')
      summary.className = 'callout-title'
      summary.textContent = title
      details.append(summary, ...Array.from(blockquote.children))
      blockquote.replaceWith(details)
    } else {
      const titleElement = document.createElement('p')
      titleElement.className = 'callout-title'
      titleElement.textContent = title
      blockquote.prepend(titleElement)
    }
  })
}

export function renderMarkdown(source: string): string {
  const { body, propertiesHtml } = extractFrontmatter(source)
  const renderedTemplate = document.createElement('template')
  renderedTemplate.innerHTML = `${propertiesHtml}${md.render(body)}`
  renderedTemplate.content.querySelectorAll<HTMLImageElement>('img[src]').forEach((image) => {
    const imageSource = image.getAttribute('src') || ''
    if (imageSource && !/^(?:https?:|data:|blob:)/i.test(imageSource)) {
      image.dataset.imageSource = imageSource
      image.removeAttribute('src')
    }
  })
  const sanitized = DOMPurify.sanitize(renderedTemplate.innerHTML, {
    USE_PROFILES: { html: true, mathMl: true },
    ADD_ATTR: [
      'align',
      'data-wikilink',
      'data-image-source',
      'data-image-alt',
      'height',
      'style',
      'target',
      'width',
    ],
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'style', 'form'],
    FORBID_ATTR: ['onerror', 'onclick', 'onload'],
  })
  const template = document.createElement('template')
  template.innerHTML = sanitized
  template.content.querySelectorAll<HTMLElement>('[style]').forEach((element) => {
    if (!element.closest('.katex')) element.removeAttribute('style')
  })
  return template.innerHTML
}

export async function enhancePreview(root: HTMLElement, darkMode: boolean): Promise<void> {
  decorateCallouts(root)
  root.querySelectorAll<HTMLAnchorElement>('a[href^="http"]').forEach((link) => {
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
  })

  const diagrams = Array.from(root.querySelectorAll<HTMLElement>('pre > code.language-mermaid'))
  if (diagrams.length === 0) return
  const renderJob = mermaidRenderQueue.then(async () => {
    const mermaid = await getMermaid()
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      fontFamily: 'Segoe UI, system-ui, sans-serif',
      themeVariables: darkMode
        ? {
            background: '#1e1e1e',
            primaryColor: '#333333',
            primaryTextColor: '#ededed',
            primaryBorderColor: '#8a8a8a',
            secondaryColor: '#2b2b2b',
            secondaryTextColor: '#ededed',
            tertiaryColor: '#252525',
            tertiaryTextColor: '#ededed',
            lineColor: '#c8c8c8',
            textColor: '#ededed',
            edgeLabelBackground: '#1e1e1e',
          }
        : {
            background: '#ffffff',
            primaryColor: '#e7f3ff',
            primaryTextColor: '#1f2328',
            primaryBorderColor: '#0969da',
            secondaryColor: '#f3f4f6',
            secondaryTextColor: '#1f2328',
            tertiaryColor: '#ffffff',
            tertiaryTextColor: '#1f2328',
            lineColor: '#57606a',
            textColor: '#1f2328',
            edgeLabelBackground: '#ffffff',
          },
      htmlLabels: true,
      flowchart: { htmlLabels: true, useMaxWidth: true },
    })
    for (const code of diagrams) {
      const parent = code.parentElement
      if (!parent || !root.contains(parent)) continue
      try {
        await mermaid.parse(code.textContent || '')
        const id = `mermaid-${++mermaidRenderSequence}`
        const { svg } = await mermaid.render(id, code.textContent || '')
        if (!root.contains(parent)) continue
        const wrapper = document.createElement('div')
        wrapper.className = 'mermaid-diagram'
        wrapper.setAttribute('role', 'img')
      wrapper.setAttribute('aria-label', 'Mermaid 圖表')
      wrapper.innerHTML = svg
      wrapper.querySelectorAll('script, iframe, object, embed, form').forEach((element) => element.remove())
      wrapper.querySelectorAll<HTMLElement>('*').forEach((element) => {
        Array.from(element.attributes).forEach((attribute) => {
          const name = attribute.name.toLowerCase()
          const value = attribute.value.trim()
          if (name.startsWith('on')) element.removeAttribute(attribute.name)
          if ((name === 'href' || name === 'xlink:href' || name === 'src') && /^javascript:/i.test(value)) {
            element.removeAttribute(attribute.name)
          }
        })
      })
      if (!wrapper.querySelector('svg')) throw new Error('Mermaid 沒有產生有效的 SVG')
        parent.replaceWith(wrapper)
      } catch (error) {
        parent.classList.add('render-error')
        parent.setAttribute('data-error', error instanceof Error ? error.message : String(error))
      }
    }
  })
  mermaidRenderQueue = renderJob.catch(() => undefined)
  await renderJob
}
